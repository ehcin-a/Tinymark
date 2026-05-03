import { cloneColor, colorDistance, quantizeChannel } from "./color-tools";
import type { RgbColor } from "./watermark-types";

const MAX_PALETTE_SIZE = 6;
const MIN_PALETTE_SIZE = 4;

type HistogramBucket = {
  color: RgbColor;
  count: number;
};

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new window.Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("图片读取失败。"));
    image.src = src;
  });
}

function collectHistogramBuckets(data: Uint8ClampedArray) {
  const histogram = new Map<string, HistogramBucket>();

  for (let offset = 0; offset < data.length; offset += 4) {
    const alpha = data[offset + 3];

    if (alpha < 200) {
      continue;
    }

    const color = {
      b: quantizeChannel(data[offset + 2]),
      g: quantizeChannel(data[offset + 1]),
      r: quantizeChannel(data[offset]),
    };
    const key = `${color.r}-${color.g}-${color.b}`;
    const bucket = histogram.get(key);

    if (bucket) {
      bucket.count += 1;
    } else {
      histogram.set(key, {
        color,
        count: 1,
      });
    }
  }

  return [...histogram.values()].sort((left, right) => right.count - left.count);
}

function selectDistinctDominantColors(buckets: HistogramBucket[]) {
  const selected: HistogramBucket[] = [];

  for (const bucket of buckets) {
    if (selected.every((current) => colorDistance(current.color, bucket.color) > 46)) {
      selected.push(bucket);
    }

    if (selected.length >= MAX_PALETTE_SIZE) {
      break;
    }
  }

  if (selected.length < MIN_PALETTE_SIZE) {
    for (const bucket of buckets) {
      if (
        selected.some(
          (current) =>
            current.color.r === bucket.color.r &&
            current.color.g === bucket.color.g &&
            current.color.b === bucket.color.b,
        )
      ) {
        continue;
      }

      selected.push(bucket);

      if (selected.length >= MIN_PALETTE_SIZE) {
        break;
      }
    }
  }

  return selected.slice(0, MAX_PALETTE_SIZE);
}

export async function extractDominantColorsFromImage(backgroundSrc: string): Promise<RgbColor[]> {
  const image = await loadImage(backgroundSrc);
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 88 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("图片主色提取失败。");
  }

  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const buckets = collectHistogramBuckets(data);

  return selectDistinctDominantColors(buckets).map((bucket) => cloneColor(bucket.color));
}
