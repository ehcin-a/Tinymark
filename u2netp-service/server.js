const Busboy = require("busboy");
const fs = require("fs");
const http = require("http");
const https = require("https");
const os = require("os");
const path = require("path");

const MODEL_INPUT_SIZE = 320;
const MAX_IMAGE_EDGE = 1024;
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const MODEL_PATH = process.env.U2NETP_MODEL_PATH || path.join(os.tmpdir(), "tinymark-u2netp.onnx");
const MODEL_URL =
  process.env.U2NETP_MODEL_URL ||
  "https://cdn.jsdelivr.net/npm/free-background-remover@1.0.6/u2netp.onnx";
const PORT = Number(process.env.PORT || 8787);

let sessionPromise = null;
let modelPromise = null;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(edge0, edge1, value) {
  const normalized = clamp((value - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return normalized * normalized * (3 - 2 * normalized);
}

function fetchBuffer(url, redirects = 4) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { timeout: 60000 }, (response) => {
      if (
        response.statusCode >= 300 &&
        response.statusCode < 400 &&
        response.headers.location &&
        redirects > 0
      ) {
        response.resume();
        fetchBuffer(response.headers.location, redirects - 1).then(resolve, reject);
        return;
      }

      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.resume();
        reject(new Error(`模型下载失败（${response.statusCode}）。`));
        return;
      }

      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve(Buffer.concat(chunks)));
    });

    request.on("timeout", () => request.destroy(new Error("模型下载超时。")));
    request.on("error", reject);
  });
}

async function ensureModelPath() {
  if (fs.existsSync(MODEL_PATH) && fs.statSync(MODEL_PATH).size > 1024 * 1024) {
    return MODEL_PATH;
  }

  if (!modelPromise) {
    modelPromise = fetchBuffer(MODEL_URL)
      .then((model) => {
        fs.mkdirSync(path.dirname(MODEL_PATH), { recursive: true });
        fs.writeFileSync(MODEL_PATH, model);
        return MODEL_PATH;
      })
      .catch((error) => {
        modelPromise = null;
        throw error;
      });
  }

  return modelPromise;
}

async function ensureSession() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const ort = require("onnxruntime-node");
      const modelPath = await ensureModelPath();
      const session = await ort.InferenceSession.create(modelPath, {
        executionProviders: ["cpu"],
      });
      return { ort, session };
    })().catch((error) => {
      sessionPromise = null;
      throw error;
    });
  }

  return sessionPromise;
}

function buildTensorFromRgb(rawRgb, ort) {
  const area = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  const tensorData = new Float32Array(area * 3);
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];

  for (let index = 0, offset = 0; index < area; index += 1, offset += 3) {
    const red = rawRgb[offset] / 255;
    const green = rawRgb[offset + 1] / 255;
    const blue = rawRgb[offset + 2] / 255;
    tensorData[index] = (red - mean[0]) / std[0];
    tensorData[area + index] = (green - mean[1]) / std[1];
    tensorData[area * 2 + index] = (blue - mean[2]) / std[2];
  }

  return new ort.Tensor("float32", tensorData, [1, 3, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE]);
}

function normalizeMaskTensor(tensor) {
  const dims = tensor.dims || [];
  const width = dims.length >= 1 ? dims[dims.length - 1] : MODEL_INPUT_SIZE;
  const height = dims.length >= 2 ? dims[dims.length - 2] : MODEL_INPUT_SIZE;
  const size = width * height;
  const source = tensor.data;
  const values = new Float32Array(size);
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (let index = 0; index < size; index += 1) {
    const value = Number(source[index]);
    values[index] = value;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }

  if (tensor.type === "uint8") {
    for (let index = 0; index < size; index += 1) {
      values[index] /= 255;
    }
  } else if (max - min > 1e-6 && (min < 0 || max > 1)) {
    const range = max - min;
    for (let index = 0; index < size; index += 1) {
      values[index] = (values[index] - min) / range;
    }
  } else {
    for (let index = 0; index < size; index += 1) {
      values[index] = clamp(values[index], 0, 1);
    }
  }

  return { height, values, width };
}

async function buildModelInput(sharp, sourcePng, sourceWidth, sourceHeight) {
  const scale = Math.min(MODEL_INPUT_SIZE / sourceWidth, MODEL_INPUT_SIZE / sourceHeight);
  const drawWidth = Math.max(1, Math.round(sourceWidth * scale));
  const drawHeight = Math.max(1, Math.round(sourceHeight * scale));
  const padX = Math.floor((MODEL_INPUT_SIZE - drawWidth) / 2);
  const padY = Math.floor((MODEL_INPUT_SIZE - drawHeight) / 2);
  const resized = await sharp(sourcePng)
    .resize(drawWidth, drawHeight, { fit: "fill" })
    .removeAlpha()
    .png()
    .toBuffer();
  const rawRgb = await sharp({
    create: {
      background: { b: 0, g: 0, r: 0 },
      channels: 3,
      height: MODEL_INPUT_SIZE,
      width: MODEL_INPUT_SIZE,
    },
  })
    .composite([{ input: resized, left: padX, top: padY }])
    .raw()
    .toBuffer();

  return { drawHeight, drawWidth, padX, padY, rawRgb };
}

async function buildAlphaFromMask(sharp, maskTensor, inputMeta, sourceWidth, sourceHeight) {
  const mask = normalizeMaskTensor(maskTensor);
  const maskBytes = Buffer.alloc(mask.width * mask.height);

  for (let index = 0; index < maskBytes.length; index += 1) {
    maskBytes[index] = Math.round(clamp(mask.values[index], 0, 1) * 255);
  }

  const resizedAlpha = await sharp(maskBytes, {
    raw: {
      channels: 1,
      height: mask.height,
      width: mask.width,
    },
  })
    .extract({
      height: inputMeta.drawHeight,
      left: inputMeta.padX,
      top: inputMeta.padY,
      width: inputMeta.drawWidth,
    })
    .resize(sourceWidth, sourceHeight, { fit: "fill", kernel: "lanczos3" })
    .raw()
    .toBuffer();

  for (let index = 0; index < resizedAlpha.length; index += 1) {
    resizedAlpha[index] = Math.round(smoothstep(0.36, 0.64, resizedAlpha[index] / 255) * 255);
  }

  return resizedAlpha;
}

async function runCutout(fileBuffer) {
  const sharp = require("sharp");
  const { ort, session } = await ensureSession();
  const source = sharp(fileBuffer)
    .rotate()
    .resize({
      fit: "inside",
      height: MAX_IMAGE_EDGE,
      width: MAX_IMAGE_EDGE,
      withoutEnlargement: true,
    });
  const sourcePng = await source.clone().png().toBuffer();
  const rgba = await sharp(sourcePng)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const sourceWidth = rgba.info.width;
  const sourceHeight = rgba.info.height;
  const inputMeta = await buildModelInput(sharp, sourcePng, sourceWidth, sourceHeight);
  const tensor = buildTensorFromRgb(inputMeta.rawRgb, ort);
  const outputs = await session.run({ [session.inputNames[0]]: tensor });
  const outputTensor = outputs[session.outputNames[0]];

  if (!outputTensor) {
    throw new Error("U2NetP 没有返回 mask。");
  }

  const alpha = await buildAlphaFromMask(sharp, outputTensor, inputMeta, sourceWidth, sourceHeight);
  const output = Buffer.alloc(sourceWidth * sourceHeight * 4);

  for (let index = 0, offset = 0; index < sourceWidth * sourceHeight; index += 1, offset += 4) {
    output[offset] = rgba.data[offset];
    output[offset + 1] = rgba.data[offset + 1];
    output[offset + 2] = rgba.data[offset + 2];
    output[offset + 3] = Math.round((rgba.data[offset + 3] * alpha[index]) / 255);
  }

  return sharp(output, {
    raw: {
      channels: 4,
      height: sourceHeight,
      width: sourceWidth,
    },
  })
    .png()
    .toBuffer();
}

function readUpload(request) {
  return new Promise((resolve, reject) => {
    const busboy = Busboy({
      headers: request.headers,
      limits: {
        fileSize: MAX_UPLOAD_BYTES,
        files: 1,
      },
    });
    const chunks = [];
    let hasFile = false;

    busboy.on("file", (_name, file) => {
      hasFile = true;
      file.on("data", (chunk) => chunks.push(chunk));
    });

    busboy.on("error", reject);
    busboy.on("finish", () => {
      if (!hasFile) {
        reject(new Error("没有收到图片文件。"));
        return;
      }

      resolve(Buffer.concat(chunks));
    });

    request.pipe(busboy);
  });
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

const server = http.createServer(async (request, response) => {
  if (request.method === "GET" && (request.url === "/" || request.url === "/health")) {
    sendJson(response, 200, {
      name: "tinymark-u2netp-service",
      ok: true,
    });
    return;
  }

  if (request.method !== "POST") {
    sendJson(response, 405, { error: "只支持 POST。" });
    return;
  }

  try {
    const fileBuffer = await readUpload(request);
    const result = await runCutout(fileBuffer);
    response.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Type": "image/png",
    });
    response.end(result);
  } catch (error) {
    sendJson(response, 500, {
      error: error && error.message ? error.message : "U2NetP 服务处理失败。",
    });
  }
});

server.listen(PORT, () => {
  console.log(`tinymark U2NetP service listening on ${PORT}`);
  ensureSession().catch((error) => {
    console.error("U2NetP warmup failed:", error);
  });
});
