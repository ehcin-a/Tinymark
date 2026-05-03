import { NextResponse } from "next/server";

const MAX_FILE_SIZE = 12 * 1024 * 1024;
const REMOVEBG_ENDPOINT = "https://api.remove.bg/v1.0/removebg";

export const runtime = "nodejs";

type RemoveBgErrorPayload = {
  errors?: Array<{
    code?: string;
    title?: string;
  }>;
};

function mapRemoveBgError(detailText: string, status: number) {
  let payload: RemoveBgErrorPayload | null = null;

  try {
    payload = JSON.parse(detailText) as RemoveBgErrorPayload;
  } catch {
    payload = null;
  }

  const firstError = payload?.errors?.[0];
  const code = firstError?.code?.trim().toLowerCase();
  const title = firstError?.title?.trim().toLowerCase();

  if (code === "insufficient_credits" || title === "insufficient credits") {
    return "remove.bg 额度不足，请更换 API Key 或关闭精确抠图模式。";
  }

  if (code === "unauthorized" || status === 401 || status === 403) {
    return "remove.bg API Key 无效，请检查后重试。";
  }

  if (code === "payment_required" || status === 402) {
    return "remove.bg 当前不可用，请检查账户额度或计费状态。";
  }

  if (status === 429) {
    return "remove.bg 请求过于频繁，请稍后再试。";
  }

  if (status >= 500) {
    return "remove.bg 服务暂时不可用，请稍后再试。";
  }

  return "精确抠图失败，请稍后重试。";
}

export async function POST(request: Request) {
  const formData = await request.formData();
  const file = formData.get("file");
  const formApiKey = formData.get("apiKey");
  const apiKey =
    typeof formApiKey === "string" && formApiKey.trim()
      ? formApiKey.trim()
      : process.env.REMOVEBG_API_KEY;

  if (!apiKey) {
    return NextResponse.json(
      {
        error: "请先填写 remove.bg API Key，或在环境变量中配置 REMOVEBG_API_KEY。",
      },
      { status: 400 },
    );
  }

  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: "请上传有效的图片文件。" },
      { status: 400 },
    );
  }

  if (!file.type.startsWith("image/")) {
    return NextResponse.json(
      { error: "目前只支持图片文件。" },
      { status: 400 },
    );
  }

  if (file.size > MAX_FILE_SIZE) {
    return NextResponse.json(
      {
        error: "图片过大，请控制在 12MB 以内。",
      },
      { status: 400 },
    );
  }

  const upstreamForm = new FormData();
  upstreamForm.append("size", "auto");
  upstreamForm.append("format", "png");
  upstreamForm.append("image_file", file, file.name);

  const response = await fetch(REMOVEBG_ENDPOINT, {
    method: "POST",
    headers: {
      "X-Api-Key": apiKey,
    },
    body: upstreamForm,
    signal: AbortSignal.timeout(45_000),
  });

  if (!response.ok) {
    const detailText = await response.text();

    return NextResponse.json(
      {
        error: mapRemoveBgError(detailText, response.status),
      },
      { status: response.status },
    );
  }

  const imageBuffer = await response.arrayBuffer();

  return new NextResponse(imageBuffer, {
    status: 200,
    headers: {
      "Content-Type": response.headers.get("content-type") ?? "image/png",
      "Cache-Control": "no-store",
    },
  });
}
