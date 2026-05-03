import { clamp } from "./color-tools";
import type { ContourPath, Point, WatermarkGeometry } from "./watermark-types";

const MAX_PROCESS_DIMENSION = 960;
const ALPHA_THRESHOLD = 24;
const MIN_CONTOUR_AREA = 120;

type Segment = {
  end: Point;
  start: Point;
};

function pointKey(point: Point) {
  return `${point.x},${point.y}`;
}

function samePoint(a: Point, b: Point) {
  return a.x === b.x && a.y === b.y;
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

function hashString(input: string) {
  let hash = 5381;

  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 33) ^ input.charCodeAt(index);
  }

  return (hash >>> 0).toString(36);
}

function getOpaqueBounds(imageData: ImageData) {
  const { width, height, data } = imageData;
  let top = height;
  let right = -1;
  let bottom = -1;
  let left = width;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = data[(y * width + x) * 4 + 3];

      if (alpha <= ALPHA_THRESHOLD) {
        continue;
      }

      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
      left = Math.min(left, x);
    }
  }

  if (right < 0 || bottom < 0) {
    return null;
  }

  return {
    height: bottom - top + 1,
    left,
    top,
    width: right - left + 1,
  };
}

function trimSubject(image: HTMLImageElement) {
  const sourceCanvas = document.createElement("canvas");
  sourceCanvas.width = image.naturalWidth;
  sourceCanvas.height = image.naturalHeight;
  const sourceContext = sourceCanvas.getContext("2d");

  if (!sourceContext) {
    throw new Error("无法初始化源图画布。");
  }

  sourceContext.drawImage(image, 0, 0);
  const bounds = getOpaqueBounds(
    sourceContext.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height),
  );

  if (!bounds) {
    throw new Error("没有检测到清晰主体，请更换图片重试。");
  }

  const padding = Math.max(20, Math.round(Math.max(bounds.width, bounds.height) * 0.06));
  const outputWidth = bounds.width + padding * 2;
  const outputHeight = bounds.height + padding * 2;
  const scale = Math.min(
    1,
    MAX_PROCESS_DIMENSION / Math.max(outputWidth, outputHeight),
  );
  const outputCanvas = document.createElement("canvas");
  outputCanvas.width = Math.max(1, Math.round(outputWidth * scale));
  outputCanvas.height = Math.max(1, Math.round(outputHeight * scale));
  const outputContext = outputCanvas.getContext("2d");

  if (!outputContext) {
    throw new Error("无法初始化处理画布。");
  }

  outputContext.imageSmoothingEnabled = true;
  outputContext.imageSmoothingQuality = "high";
  outputContext.drawImage(
    sourceCanvas,
    bounds.left,
    bounds.top,
    bounds.width,
    bounds.height,
    padding * scale,
    padding * scale,
    bounds.width * scale,
    bounds.height * scale,
  );

  return outputCanvas;
}

function createAlphaMask(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("无法读取主体画布。");
  }

  const { width, height } = canvas;
  const { data } = context.getImageData(0, 0, width, height);
  const mask = new Uint8Array(width * height);

  for (let index = 0; index < width * height; index += 1) {
    mask[index] = data[index * 4 + 3] > ALPHA_THRESHOLD ? 1 : 0;
  }

  return { height, mask, width };
}

function getMaskValue(mask: Uint8Array, width: number, height: number, x: number, y: number) {
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return 0;
  }

  return mask[y * width + x];
}

function extractContourSegments(mask: Uint8Array, width: number, height: number) {
  const segments: Segment[] = [];

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!getMaskValue(mask, width, height, x, y)) {
        continue;
      }

      if (!getMaskValue(mask, width, height, x, y - 1)) {
        segments.push({
          end: { x: x + 1, y },
          start: { x, y },
        });
      }

      if (!getMaskValue(mask, width, height, x + 1, y)) {
        segments.push({
          end: { x: x + 1, y: y + 1 },
          start: { x: x + 1, y },
        });
      }

      if (!getMaskValue(mask, width, height, x, y + 1)) {
        segments.push({
          end: { x, y: y + 1 },
          start: { x: x + 1, y: y + 1 },
        });
      }

      if (!getMaskValue(mask, width, height, x - 1, y)) {
        segments.push({
          end: { x, y },
          start: { x, y: y + 1 },
        });
      }
    }
  }

  return segments;
}

function removeConsecutiveDuplicates(points: Point[]) {
  if (points.length === 0) {
    return points;
  }

  const output = [points[0]];

  for (let index = 1; index < points.length; index += 1) {
    if (!samePoint(points[index], output[output.length - 1])) {
      output.push(points[index]);
    }
  }

  return output;
}

function isCollinear(a: Point, b: Point, c: Point) {
  return (b.x - a.x) * (c.y - a.y) === (b.y - a.y) * (c.x - a.x);
}

function removeCollinearPoints(points: Point[], closed: boolean) {
  if (points.length < 3) {
    return points;
  }

  const working = [...points];
  let changed = true;

  while (changed && working.length >= (closed ? 3 : 2)) {
    changed = false;

    for (let index = 0; index < working.length; index += 1) {
      const prevIndex = index === 0 ? working.length - 1 : index - 1;
      const nextIndex = index === working.length - 1 ? 0 : index + 1;

      if (!closed && (index === 0 || index === working.length - 1)) {
        continue;
      }

      if (isCollinear(working[prevIndex], working[index], working[nextIndex])) {
        working.splice(index, 1);
        changed = true;
        break;
      }
    }
  }

  return working;
}

function perpendicularDistance(point: Point, start: Point, end: Point) {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;

  if (deltaX === 0 && deltaY === 0) {
    return Math.hypot(point.x - start.x, point.y - start.y);
  }

  const numerator = Math.abs(
    deltaY * point.x - deltaX * point.y + end.x * start.y - end.y * start.x,
  );
  const denominator = Math.hypot(deltaX, deltaY);
  return numerator / denominator;
}

function simplifyOpenPath(points: Point[], epsilon: number): Point[] {
  if (points.length <= 2) {
    return points;
  }

  let maxDistance = 0;
  let splitIndex = 0;

  for (let index = 1; index < points.length - 1; index += 1) {
    const distance = perpendicularDistance(
      points[index],
      points[0],
      points[points.length - 1],
    );

    if (distance > maxDistance) {
      maxDistance = distance;
      splitIndex = index;
    }
  }

  if (maxDistance <= epsilon) {
    return [points[0], points[points.length - 1]];
  }

  const left = simplifyOpenPath(points.slice(0, splitIndex + 1), epsilon);
  const right = simplifyOpenPath(points.slice(splitIndex), epsilon);
  return [...left.slice(0, -1), ...right];
}

function simplifyClosedPath(points: Point[], epsilon: number) {
  if (points.length < 4) {
    return points;
  }

  const unique = removeConsecutiveDuplicates(points.slice(0, -1));

  if (unique.length < 3) {
    return null;
  }

  const simplified = simplifyOpenPath([...unique, unique[0]], epsilon).slice(0, -1);
  const cleaned = removeCollinearPoints(simplified, true);

  if (cleaned.length < 3) {
    return null;
  }

  return [...cleaned, cleaned[0]];
}

function smoothClosedPath(points: Point[], iterations: number) {
  const unique = removeConsecutiveDuplicates(points.slice(0, -1));

  if (unique.length < 3) {
    return points;
  }

  let working = unique;

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const next: Point[] = [];

    for (let index = 0; index < working.length; index += 1) {
      const current = working[index];
      const following = working[(index + 1) % working.length];

      next.push({
        x: current.x * 0.75 + following.x * 0.25,
        y: current.y * 0.75 + following.y * 0.25,
      });
      next.push({
        x: current.x * 0.25 + following.x * 0.75,
        y: current.y * 0.25 + following.y * 0.75,
      });
    }

    working = next;
  }

  return [...working, working[0]];
}

function polygonArea(points: Point[]) {
  let area = 0;

  for (let index = 0; index < points.length - 1; index += 1) {
    area += points[index].x * points[index + 1].y;
    area -= points[index + 1].x * points[index].y;
  }

  return Math.abs(area / 2);
}

function traceClosedContours(mask: Uint8Array, width: number, height: number) {
  const segments = extractContourSegments(mask, width, height);
  const startMap = new Map<string, number[]>();
  const visited = new Set<number>();
  const contours: ContourPath[] = [];

  segments.forEach((segment, index) => {
    const key = pointKey(segment.start);
    const bucket = startMap.get(key);

    if (bucket) {
      bucket.push(index);
    } else {
      startMap.set(key, [index]);
    }
  });

  for (let index = 0; index < segments.length; index += 1) {
    if (visited.has(index)) {
      continue;
    }

    visited.add(index);
    const segment = segments[index];
    const points = [segment.start, segment.end];
    let cursor = segment.end;

    while (!samePoint(cursor, points[0])) {
      const candidates = startMap.get(pointKey(cursor)) ?? [];
      const nextIndex = candidates.find((candidate) => !visited.has(candidate));

      if (nextIndex === undefined) {
        break;
      }

      visited.add(nextIndex);
      const nextSegment = segments[nextIndex];
      points.push(nextSegment.end);
      cursor = nextSegment.end;
    }

    if (!samePoint(points[0], points[points.length - 1])) {
      continue;
    }

    contours.push({
      closed: true,
      points,
    });
  }

  const epsilon = Math.max(0.9, Math.min(width, height) / 260);

  return contours
    .map<ContourPath | null>((contour) => {
      const simplified = simplifyClosedPath(smoothClosedPath(contour.points, 2), epsilon);

      if (!simplified) {
        return null;
      }

      return {
        closed: true,
        points: simplified,
      };
    })
    .filter((contour): contour is ContourPath => contour !== null)
    .filter((contour) => polygonArea(contour.points) >= MIN_CONTOUR_AREA);
}

export async function createWatermarkGeometry(subjectBlob: Blob): Promise<WatermarkGeometry> {
  const subjectUrl = URL.createObjectURL(subjectBlob);

  try {
    const image = await loadImage(subjectUrl);
    const trimmedCanvas = trimSubject(image);
    const { height, mask, width } = createAlphaMask(trimmedCanvas);
    const paths = traceClosedContours(mask, width, height);

    if (paths.length === 0) {
      throw new Error("主体轮廓提取失败，请尝试更清晰的图片。");
    }

    const subjectArea = paths.reduce((sum, path) => sum + polygonArea(path.points), 0);
    const signature = hashString(
      JSON.stringify({
        height,
        paths: paths.map((path) =>
          path.points.map((point) => [Number(point.x.toFixed(1)), Number(point.y.toFixed(1))]),
        ),
        width,
      }),
    );

    return {
      height,
      paths,
      signature,
      strokeWidth: clamp(
        Math.round((Math.max(width, height) / 220) * 10) / 10,
        1.8,
        4.8,
      ),
      subjectArea,
      width,
    };
  } finally {
    URL.revokeObjectURL(subjectUrl);
  }
}
