const cloud = require("wx-server-sdk");
const http = require("http");
const https = require("https");

cloud.init({
  env: cloud.DYNAMIC_CURRENT_ENV,
});

const REMOVE_BG_HOST = "api.remove.bg";
const REMOVE_BG_PATH = "/v1.0/removebg";
const MAX_INPUT_SIZE = 12 * 1024 * 1024;

function sanitizeFileName(fileName) {
  return String(fileName || "mark.png")
    .replace(/[^\w.\-\u4e00-\u9fa5]/g, "_")
    .slice(0, 80);
}

function normalizeServiceUrl(value) {
  const raw = String(value || "").trim();

  if (!raw) {
    return "";
  }

  const parsed = new URL(raw);

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("U2NetP 服务地址必须是 http 或 https。");
  }

  return parsed.toString();
}

function createMultipartBody(fileBuffer, fileName, fieldName = "image_file") {
  const boundary = `----tinymark-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const safeName = sanitizeFileName(fileName);
  const chunks = [
    Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${fieldName}"; filename="${safeName}"\r\n` +
        "Content-Type: application/octet-stream\r\n\r\n",
    ),
    fileBuffer,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ];

  return {
    body: Buffer.concat(chunks),
    boundary,
  };
}

function createRemoveBgMultipartBody(fileBuffer, fileName) {
  const boundary = `----tinymark-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const safeName = sanitizeFileName(fileName);
  const chunks = [
    Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="image_file"; filename="${safeName}"\r\n` +
        "Content-Type: application/octet-stream\r\n\r\n",
    ),
    fileBuffer,
    Buffer.from(
      `\r\n--${boundary}\r\n` +
        'Content-Disposition: form-data; name="size"\r\n\r\n' +
        `auto\r\n--${boundary}\r\n` +
        'Content-Disposition: form-data; name="format"\r\n\r\n' +
        `png\r\n--${boundary}--\r\n`,
    ),
  ];

  return {
    body: Buffer.concat(chunks),
    boundary,
  };
}

function requestBuffer(options, body, timeoutMessage, parseError) {
  const client = options.protocol === "http:" ? http : https;

  return new Promise((resolve, reject) => {
    const request = client.request(options, (response) => {
      const chunks = [];

      response.on("data", (chunk) => {
        chunks.push(chunk);
      });

      response.on("end", () => {
        const result = Buffer.concat(chunks);

        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(result);
          return;
        }

        reject(new Error(parseError(response.statusCode, result)));
      });
    });

    request.on("timeout", () => {
      request.destroy(new Error(timeoutMessage));
    });

    request.on("error", reject);
    request.end(body);
  });
}

function parseTextError(prefix, statusCode, bodyBuffer) {
  const raw = bodyBuffer.toString("utf8").trim();
  return raw ? `${prefix}（${statusCode}）：${raw.slice(0, 160)}` : `${prefix}（${statusCode}）。`;
}

function parseRemoveBgError(statusCode, bodyBuffer) {
  const raw = bodyBuffer.toString("utf8");

  try {
    const parsed = JSON.parse(raw);
    const firstError = parsed && parsed.errors && parsed.errors[0];
    const code = firstError && firstError.code;
    const title = firstError && firstError.title;

    if (code === "insufficient_credits" || statusCode === 402) {
      return "remove.bg 额度不足，请更换 API Key 或充值后再试。";
    }

    if (title) {
      return `remove.bg 处理失败：${title}`;
    }
  } catch {}

  if (statusCode === 401 || statusCode === 403) {
    return "remove.bg API Key 无效或没有权限。";
  }

  if (statusCode === 402) {
    return "remove.bg 额度不足，请更换 API Key 或充值后再试。";
  }

  return parseTextError("remove.bg 处理失败", statusCode, bodyBuffer);
}

function requestU2NetPService(fileBuffer, fileName, serviceUrl) {
  const url = new URL(normalizeServiceUrl(serviceUrl));
  const { body, boundary } = createMultipartBody(fileBuffer, fileName);

  return requestBuffer(
    {
      headers: {
        "Content-Length": body.length,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      },
      hostname: url.hostname,
      method: "POST",
      path: `${url.pathname}${url.search}`,
      port: url.port || undefined,
      protocol: url.protocol,
      timeout: 90000,
    },
    body,
    "U2NetP 服务响应超时，请稍后再试。",
    (statusCode, result) => parseTextError("U2NetP 服务处理失败", statusCode, result),
  );
}

function requestRemoveBg(fileBuffer, fileName, apiKey) {
  const { body, boundary } = createRemoveBgMultipartBody(fileBuffer, fileName);

  return requestBuffer(
    {
      headers: {
        "Content-Length": body.length,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "X-Api-Key": apiKey,
      },
      hostname: REMOVE_BG_HOST,
      method: "POST",
      path: REMOVE_BG_PATH,
      protocol: "https:",
      timeout: 55000,
    },
    body,
    "remove.bg 响应超时，请稍后再试。",
    parseRemoveBgError,
  );
}

exports.main = async (event) => {
  const apiKey = String(event.apiKey || process.env.REMOVE_BG_API_KEY || "").trim();
  const fileID = String(event.fileID || "").trim();
  const fileName = sanitizeFileName(event.fileName);
  let serviceUrl = "";

  try {
    serviceUrl = normalizeServiceUrl(event.u2netpServiceUrl || process.env.U2NETP_SERVICE_URL);
  } catch (error) {
    return {
      error: error && error.message ? error.message : "U2NetP 服务地址无效。",
      success: false,
    };
  }

  try {
    if (!fileID) {
      return {
        error: "没有收到 mark 图片。",
        success: false,
      };
    }

    if (!serviceUrl && !apiKey) {
      return {
        error: "请先填写 U2NetP 服务地址，或填写 remove.bg 备用 Key。",
        success: false,
      };
    }

    const downloaded = await cloud.downloadFile({ fileID });
    const fileBuffer = downloaded.fileContent;

    if (!fileBuffer || !fileBuffer.length) {
      throw new Error("mark 图片读取失败。");
    }

    if (fileBuffer.length > MAX_INPUT_SIZE) {
      throw new Error("mark 图片太大，请换一张更小的图片。");
    }

    let provider = "u2netp-service";
    let resultBuffer;

    try {
      if (!serviceUrl) {
        throw new Error("未配置 U2NetP 服务地址。");
      }

      resultBuffer = await requestU2NetPService(fileBuffer, fileName, serviceUrl);
    } catch (u2netError) {
      if (!apiKey) {
        throw u2netError;
      }

      provider = "remove.bg";
      resultBuffer = await requestRemoveBg(fileBuffer, fileName, apiKey);
    }

    const upload = await cloud.uploadFile({
      cloudPath: `tinymark/${provider}/${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}.png`,
      fileContent: resultBuffer,
    });

    return {
      fileID: upload.fileID,
      provider,
      success: true,
    };
  } catch (error) {
    return {
      error: error && error.message ? error.message : "精确抠图失败。",
      success: false,
    };
  }
};
