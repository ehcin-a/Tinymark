export type MarkCutoutMode = "api" | "local";

export type MarkCutoutOptions = {
  feather: number;
  strength: number;
  threshold: number;
};

const MODEL_INPUT_SIZE = 320;
const MAX_EDGE = 1024;
const MODEL_SOURCES = [
  {
    label: "jsDelivr",
    url: "https://cdn.jsdelivr.net/npm/free-background-remover@1.0.6/u2netp.onnx",
  },
];
const ORT_WASM_BASE = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.0/dist/";

type OrtModule = typeof import("onnxruntime-web");
type OrtTensor = import("onnxruntime-web").Tensor;
type OrtSession = import("onnxruntime-web").InferenceSession;
type SessionCreateOptions = NonNullable<Parameters<OrtModule["InferenceSession"]["create"]>[1]>;

let ortModulePromise: Promise<OrtModule> | null = null;
let sessionPromise: Promise<OrtSession> | null = null;

async function loadOrtModule() {
  if (!ortModulePromise) {
    ortModulePromise = import("onnxruntime-web").catch((error) => {
      ortModulePromise = null;
      throw error;
    });
  }

  return ortModulePromise;
}

function canvasToBlob(canvas: HTMLCanvasElement, type = "image/png") {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("图片导出失败。"));
        return;
      }

      resolve(blob);
    }, type);
  });
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new window.Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("图片读取失败。"));
    image.src = src;
  });
}

function loadImageFromBlob(blob: Blob) {
  const src = URL.createObjectURL(blob);

  return loadImage(src).finally(() => {
    URL.revokeObjectURL(src);
  });
}

function smoothstep(edge0: number, edge1: number, value: number) {
  const normalized = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return normalized * normalized * (3 - 2 * normalized);
}

function scaleDrawable(drawable: CanvasImageSource & { height: number; width: number }) {
  const width = drawable.width;
  const height = drawable.height;
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("本地抠图初始化失败。");
  }

  canvas.width = targetWidth;
  canvas.height = targetHeight;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(drawable, 0, 0, width, height, 0, 0, targetWidth, targetHeight);
  return canvas;
}

async function decodeAndScaleImage(file: File) {
  if ("createImageBitmap" in window) {
    const bitmap = await createImageBitmap(file);

    try {
      return scaleDrawable(bitmap as CanvasImageSource & { height: number; width: number });
    } finally {
      bitmap.close();
    }
  }

  const sourceUrl = URL.createObjectURL(file);

  try {
    const image = await loadImage(sourceUrl);
    return scaleDrawable(image);
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}

function buildInputTensor(sourceCanvas: HTMLCanvasElement, ort: OrtModule) {
  const sourceWidth = sourceCanvas.width;
  const sourceHeight = sourceCanvas.height;
  const scale = Math.min(MODEL_INPUT_SIZE / sourceWidth, MODEL_INPUT_SIZE / sourceHeight);
  const drawWidth = Math.max(1, Math.round(sourceWidth * scale));
  const drawHeight = Math.max(1, Math.round(sourceHeight * scale));
  const padX = Math.floor((MODEL_INPUT_SIZE - drawWidth) / 2);
  const padY = Math.floor((MODEL_INPUT_SIZE - drawHeight) / 2);
  const modelCanvas = document.createElement("canvas");
  const modelContext = modelCanvas.getContext("2d", { willReadFrequently: true });

  if (!modelContext) {
    throw new Error("模型输入预处理失败。");
  }

  modelCanvas.width = MODEL_INPUT_SIZE;
  modelCanvas.height = MODEL_INPUT_SIZE;
  modelContext.fillStyle = "#000";
  modelContext.fillRect(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
  modelContext.imageSmoothingEnabled = true;
  modelContext.imageSmoothingQuality = "high";
  modelContext.drawImage(
    sourceCanvas,
    0,
    0,
    sourceWidth,
    sourceHeight,
    padX,
    padY,
    drawWidth,
    drawHeight,
  );

  const imageData = modelContext.getImageData(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE).data;
  const area = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  const data = new Float32Array(area * 3);
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];

  for (let index = 0, px = 0; index < area; index += 1, px += 4) {
    const red = imageData[px] / 255;
    const green = imageData[px + 1] / 255;
    const blue = imageData[px + 2] / 255;
    data[index] = (red - mean[0]) / std[0];
    data[area + index] = (green - mean[1]) / std[1];
    data[area * 2 + index] = (blue - mean[2]) / std[2];
  }

  return {
    meta: {
      drawHeight,
      drawWidth,
      padX,
      padY,
      sourceHeight,
      sourceWidth,
    },
    tensor: new ort.Tensor("float32", data, [1, 3, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE]),
  };
}

function normalizeMaskTensor(tensor: OrtTensor) {
  const dims = tensor.dims ?? [];
  const width = dims.length >= 1 ? dims[dims.length - 1] : MODEL_INPUT_SIZE;
  const height = dims.length >= 2 ? dims[dims.length - 2] : MODEL_INPUT_SIZE;
  const size = width * height;
  const source = tensor.data as ArrayLike<number>;
  const values = new Float32Array(size);
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (let index = 0; index < size; index += 1) {
    const value = Number(source[index]);
    values[index] = value;
    if (value < min) {
      min = value;
    }
    if (value > max) {
      max = value;
    }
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
      values[index] = Math.max(0, Math.min(1, values[index]));
    }
  }

  return {
    height,
    values,
    width,
  };
}

function buildBaseMaskCanvas(
  outputTensor: OrtTensor,
  meta: {
    drawHeight: number;
    drawWidth: number;
    padX: number;
    padY: number;
    sourceHeight: number;
    sourceWidth: number;
  },
) {
  const mask = normalizeMaskTensor(outputTensor);
  const rawCanvas = document.createElement("canvas");
  const rawContext = rawCanvas.getContext("2d", { willReadFrequently: true });

  if (!rawContext) {
    throw new Error("原始遮罩生成失败。");
  }

  rawCanvas.width = mask.width;
  rawCanvas.height = mask.height;
  const rawImage = rawContext.createImageData(mask.width, mask.height);

  for (let index = 0; index < mask.values.length; index += 1) {
    const value = Math.max(0, Math.min(255, Math.round(mask.values[index] * 255)));
    const offset = index * 4;
    rawImage.data[offset] = value;
    rawImage.data[offset + 1] = value;
    rawImage.data[offset + 2] = value;
    rawImage.data[offset + 3] = 255;
  }

  rawContext.putImageData(rawImage, 0, 0);

  const fittedCanvas = document.createElement("canvas");
  const fittedContext = fittedCanvas.getContext("2d", { willReadFrequently: true });

  if (!fittedContext) {
    throw new Error("遮罩回投失败。");
  }

  fittedCanvas.width = meta.sourceWidth;
  fittedCanvas.height = meta.sourceHeight;
  fittedContext.imageSmoothingEnabled = true;
  fittedContext.imageSmoothingQuality = "high";
  fittedContext.drawImage(
    rawCanvas,
    meta.padX,
    meta.padY,
    meta.drawWidth,
    meta.drawHeight,
    0,
    0,
    meta.sourceWidth,
    meta.sourceHeight,
  );

  return fittedCanvas;
}

function featherMask(baseMaskCanvas: HTMLCanvasElement, feather: number) {
  const result = document.createElement("canvas");
  const context = result.getContext("2d", { willReadFrequently: true });

  if (!context) {
    throw new Error("遮罩羽化失败。");
  }

  result.width = baseMaskCanvas.width;
  result.height = baseMaskCanvas.height;

  if (feather > 0) {
    context.filter = `blur(${feather}px)`;
  }

  context.drawImage(baseMaskCanvas, 0, 0);
  context.filter = "none";

  const image = context.getImageData(0, 0, result.width, result.height);
  const edge = Math.min(0.26, 0.08 + feather * 0.014);
  const low = 0.5 - edge;
  const high = 0.5 + edge;

  for (let index = 0; index < image.data.length; index += 4) {
    const alpha = smoothstep(low, high, image.data[index] / 255);
    const value = Math.round(alpha * 255);
    image.data[index] = value;
    image.data[index + 1] = value;
    image.data[index + 2] = value;
    image.data[index + 3] = 255;
  }

  context.putImageData(image, 0, 0);
  return result;
}

function composeTransparentCanvas(
  sourceCanvas: HTMLCanvasElement,
  alphaCanvas: HTMLCanvasElement,
) {
  const result = document.createElement("canvas");
  const context = result.getContext("2d", { willReadFrequently: true });

  if (!context) {
    throw new Error("透明图合成失败。");
  }

  result.width = sourceCanvas.width;
  result.height = sourceCanvas.height;
  context.drawImage(sourceCanvas, 0, 0);

  const color = context.getImageData(0, 0, result.width, result.height);
  const alpha = alphaCanvas
    .getContext("2d", { willReadFrequently: true })
    ?.getImageData(0, 0, alphaCanvas.width, alphaCanvas.height).data;

  if (!alpha) {
    throw new Error("透明通道读取失败。");
  }

  for (let index = 0; index < color.data.length; index += 4) {
    const sourceAlpha = color.data[index + 3] / 255;
    color.data[index + 3] = Math.round(alpha[index] * sourceAlpha);
  }

  context.putImageData(color, 0, 0);
  return result;
}

function configureOrtRuntime(ort: OrtModule) {
  ort.env.wasm.wasmPaths = ORT_WASM_BASE;
}

function supportsWebGl() {
  const canvas = document.createElement("canvas");
  return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
}

function buildSessionAttempts(): Array<{
  executionProviders: SessionCreateOptions["executionProviders"];
  proxy: boolean;
}> {
  const attempts: Array<{
    executionProviders: SessionCreateOptions["executionProviders"];
    proxy: boolean;
  }> = [];

  if (supportsWebGl()) {
    attempts.push({
      executionProviders: ["webgl", "wasm"],
      proxy: true,
    });
  }

  attempts.push(
    {
      executionProviders: ["wasm"],
      proxy: true,
    },
    {
      executionProviders: ["wasm"],
      proxy: false,
    },
  );

  return attempts;
}

async function createSession() {
  const ort = await loadOrtModule();
  configureOrtRuntime(ort);
  const attempts = buildSessionAttempts();
  let lastError: unknown = null;

  for (const source of MODEL_SOURCES) {
    for (const attempt of attempts) {
      try {
        ort.env.wasm.proxy = attempt.proxy;
        return await ort.InferenceSession.create(source.url, {
          executionProviders: attempt.executionProviders,
        });
      } catch (error) {
        lastError = error;
      }
    }
  }

  throw lastError ?? new Error("本地抠图模型初始化失败。");
}

async function ensureSession() {
  if (!sessionPromise) {
    sessionPromise = createSession().catch((error) => {
      sessionPromise = null;
      throw error;
    });
  }

  return sessionPromise;
}

async function runLocalCutout(file: File, options: MarkCutoutOptions) {
  const sourceCanvas = await decodeAndScaleImage(file);
  const ort = await loadOrtModule();
  const session = await ensureSession();
  const { meta, tensor } = buildInputTensor(sourceCanvas, ort);
  const feeds = { [session.inputNames[0]]: tensor };
  const outputs = await session.run(feeds);
  const outputTensor = outputs[session.outputNames[0]];

  if (!outputTensor) {
    throw new Error("本地抠图输出为空。");
  }

  const baseMaskCanvas = buildBaseMaskCanvas(outputTensor, meta);
  const featheredMask = featherMask(baseMaskCanvas, Math.max(0, options.feather));
  const cutoutCanvas = composeTransparentCanvas(sourceCanvas, featheredMask);
  return canvasToBlob(cutoutCanvas);
}

export async function requestApiCutout(file: File, apiKey: string) {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("apiKey", apiKey);

  const response = await fetch("/api/remove-background", {
    body: formData,
    method: "POST",
  });

  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.error ?? "外部抠图失败。");
  }

  return response.blob();
}

export async function refineMarkCutoutBlob(blob: Blob, options: MarkCutoutOptions) {
  const image = await loadImageFromBlob(blob);
  const sourceCanvas = document.createElement("canvas");
  const sourceContext = sourceCanvas.getContext("2d", { willReadFrequently: true });

  if (!sourceContext) {
    throw new Error("抠图后处理失败。");
  }

  sourceCanvas.width = image.naturalWidth;
  sourceCanvas.height = image.naturalHeight;
  sourceContext.drawImage(image, 0, 0);

  const alphaCanvas = document.createElement("canvas");
  const alphaContext = alphaCanvas.getContext("2d", { willReadFrequently: true });

  if (!alphaContext) {
    throw new Error("透明通道读取失败。");
  }

  alphaCanvas.width = image.naturalWidth;
  alphaCanvas.height = image.naturalHeight;
  const imageData = sourceContext.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
  const alphaImage = alphaContext.createImageData(alphaCanvas.width, alphaCanvas.height);

  for (let index = 0; index < imageData.data.length; index += 4) {
    const alpha = imageData.data[index + 3];
    alphaImage.data[index] = alpha;
    alphaImage.data[index + 1] = alpha;
    alphaImage.data[index + 2] = alpha;
    alphaImage.data[index + 3] = 255;
  }

  alphaContext.putImageData(alphaImage, 0, 0);
  const featheredMask = featherMask(alphaCanvas, Math.max(0, options.feather));
  const cutoutCanvas = composeTransparentCanvas(sourceCanvas, featheredMask);
  return canvasToBlob(cutoutCanvas);
}

export async function processMarkSource(
  file: File,
  mode: MarkCutoutMode,
  options: MarkCutoutOptions,
  apiKey?: string,
) {
  if (mode === "api") {
    if (!apiKey?.trim()) {
      throw new Error("请先填写 remove.bg API Key。");
    }

    const cutout = await requestApiCutout(file, apiKey.trim());
    return refineMarkCutoutBlob(cutout, options);
  }

  return runLocalCutout(file, options);
}

export async function resizeExportBlob(blob: Blob, maxEdge: number) {
  if (!Number.isFinite(maxEdge) || maxEdge <= 0) {
    return blob;
  }

  const image = await loadImageFromBlob(blob);
  const currentMaxEdge = Math.max(image.naturalWidth, image.naturalHeight);

  if (currentMaxEdge <= maxEdge) {
    return blob;
  }

  const scale = maxEdge / currentMaxEdge;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("导出缩放失败。");
  }

  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvasToBlob(canvas);
}
