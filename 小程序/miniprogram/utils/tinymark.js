const DEFAULT_MARK_COLOR = { r: 22, g: 28, b: 39 };
const DEFAULT_FALLBACK_COLOR = { r: 27, g: 34, b: 48 };
const MAX_MARK_EDGE = 720;
const PRECISE_MARK_EDGE = 960;
const MAX_EXPORT_EDGE = 2400;
const ALPHA_THRESHOLD = 24;
const MIN_CONTOUR_AREA = 120;
const MAX_PALETTE_SIZE = 6;
const MIN_PALETTE_SIZE = 4;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function roundChannel(value) {
  return Math.round(clamp(value, 0, 255));
}

function smoothstep(edge0, edge1, value) {
  const normalized = clamp((value - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return normalized * normalized * (3 - 2 * normalized);
}

function cloneColor(color) {
  return {
    b: color.b,
    g: color.g,
    r: color.r,
  };
}

function rgbToHex(color) {
  return `#${[color.r, color.g, color.b]
    .map((value) => roundChannel(value).toString(16).padStart(2, "0"))
    .join("")}`;
}

function hexToRgb(hex) {
  const normalized = String(hex || "").trim().replace(/[^0-9a-fA-F]/g, "");
  const value =
    normalized.length === 3
      ? normalized
          .split("")
          .map((channel) => `${channel}${channel}`)
          .join("")
      : normalized.padStart(6, "0").slice(0, 6);

  return {
    b: parseInt(value.slice(4, 6), 16),
    g: parseInt(value.slice(2, 4), 16),
    r: parseInt(value.slice(0, 2), 16),
  };
}

function normalizeHexColor(hex, fallback = "#1b2230") {
  const normalized = String(hex || "")
    .trim()
    .replace(/[^0-9a-fA-F]/g, "")
    .slice(0, 6);

  if (normalized.length === 3 || normalized.length === 6) {
    return rgbToHex(hexToRgb(`#${normalized}`));
  }

  return rgbToHex(hexToRgb(fallback));
}

function colorDistance(a, b) {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

function quantizeChannel(channel) {
  return clamp(Math.round(channel / 32) * 32, 0, 255);
}

function getFileName(filePath) {
  const cleanPath = typeof filePath === "string" ? filePath.split("?")[0] : "";
  const segments = cleanPath.split("/");
  return segments[segments.length - 1] || "image";
}

function buildStampText(time, location) {
  return [String(time || "").trim(), String(location || "").trim()]
    .filter(Boolean)
    .join(" ");
}

function getExportSize(width, height) {
  const scale = Math.min(1, MAX_EXPORT_EDGE / Math.max(width, height));
  return {
    height: Math.max(1, Math.round(height * scale)),
    width: Math.max(1, Math.round(width * scale)),
  };
}

function getContainedRect(containerWidth, containerHeight, imageWidth, imageHeight) {
  if (containerWidth <= 0 || containerHeight <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    return { height: 0, left: 0, top: 0, width: 0 };
  }

  const scale = Math.min(containerWidth / imageWidth, containerHeight / imageHeight);
  const width = imageWidth * scale;
  const height = imageHeight * scale;

  return {
    height,
    left: (containerWidth - width) / 2,
    top: (containerHeight - height) / 2,
    width,
  };
}

function readImageInfo(src) {
  return new Promise((resolve, reject) => {
    wx.getImageInfo({
      src,
      success: resolve,
      fail: () => reject(new Error("读取图片信息失败。")),
    });
  });
}

function chooseImages(count) {
  return new Promise((resolve, reject) => {
    wx.chooseMedia({
      count,
      mediaType: ["image"],
      sizeType: ["original", "compressed"],
      sourceType: ["album"],
      success: (result) => resolve(result.tempFiles || []),
      fail: (error) => {
        if (error && (error.errMsg || "").includes("cancel")) {
          resolve([]);
          return;
        }

        reject(new Error("选择图片失败。"));
      },
    });
  });
}

function setDataAsync(scope, patch) {
  return new Promise((resolve) => {
    scope.setData(patch, resolve);
  });
}

function nextTickAsync() {
  return new Promise((resolve) => {
    if (typeof wx.nextTick === "function") {
      wx.nextTick(resolve);
      return;
    }

    setTimeout(resolve, 16);
  });
}

function drawCanvas(scope, canvasId, painter) {
  return new Promise((resolve) => {
    const ctx = wx.createCanvasContext(canvasId, scope);
    painter(ctx);
    ctx.draw(false, resolve);
  });
}

function getCanvasImageData(scope, canvasId, width, height) {
  return new Promise((resolve, reject) => {
    wx.canvasGetImageData(
      {
        canvasId,
        height,
        width,
        x: 0,
        y: 0,
        success: resolve,
        fail: () => reject(new Error("读取画布像素失败。")),
      },
      scope,
    );
  });
}

function canvasToTempFile(scope, canvasId, width, height, destWidth, destHeight) {
  return new Promise((resolve, reject) => {
    wx.canvasToTempFilePath(
      {
        canvasId,
        destHeight,
        destWidth,
        fileType: "png",
        height,
        width,
        x: 0,
        y: 0,
        success: (result) => resolve(result.tempFilePath),
        fail: () => reject(new Error("导出图片失败。")),
      },
      scope,
    );
  });
}

function getOpaqueBoundsFromAlpha(alpha, width, height) {
  let top = height;
  let right = -1;
  let bottom = -1;
  let left = width;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = alpha[y * width + x];

      if (value <= ALPHA_THRESHOLD) {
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
    bottom,
    left,
    right,
    top,
  };
}

function collectEdgeStats(data, width, height) {
  let totalR = 0;
  let totalG = 0;
  let totalB = 0;
  let count = 0;
  const samples = [];

  function pushSample(x, y) {
    const offset = (y * width + x) * 4;
    const alpha = data[offset + 3];

    if (alpha < 200) {
      return;
    }

    const sample = {
      b: data[offset + 2],
      g: data[offset + 1],
      r: data[offset],
    };
    samples.push(sample);
    totalR += sample.r;
    totalG += sample.g;
    totalB += sample.b;
    count += 1;
  }

  for (let x = 0; x < width; x += 1) {
    pushSample(x, 0);
    pushSample(x, height - 1);
  }

  for (let y = 1; y < height - 1; y += 1) {
    pushSample(0, y);
    pushSample(width - 1, y);
  }

  if (count === 0) {
    return {
      average: { r: 255, g: 255, b: 255 },
      spread: 18,
    };
  }

  const average = {
    b: totalB / count,
    g: totalG / count,
    r: totalR / count,
  };
  let totalDistance = 0;

  samples.forEach((sample) => {
    totalDistance += Math.hypot(
      sample.r - average.r,
      sample.g - average.g,
      sample.b - average.b,
    );
  });

  return {
    average,
    spread: totalDistance / count,
  };
}

function buildAlphaMask(data, width, height, precise) {
  const alpha = new Uint8ClampedArray(width * height);
  let hasNativeAlpha = false;

  for (let index = 0; index < alpha.length; index += 1) {
    const sourceAlpha = data[index * 4 + 3];

    if (sourceAlpha < 250) {
      hasNativeAlpha = true;
      break;
    }
  }

  if (hasNativeAlpha) {
    for (let index = 0; index < alpha.length; index += 1) {
      alpha[index] = data[index * 4 + 3];
    }

    return alpha;
  }

  const edge = collectEdgeStats(data, width, height);
  const low = precise ? Math.max(16, edge.spread * 1.15) : Math.max(18, edge.spread * 1.4);
  const high = precise ? low + 34 : low + 42;

  for (let index = 0; index < alpha.length; index += 1) {
    const offset = index * 4;
    const distance = Math.hypot(
      data[offset] - edge.average.r,
      data[offset + 1] - edge.average.g,
      data[offset + 2] - edge.average.b,
    );
    alpha[index] = Math.round(smoothstep(low, high, distance) * 255);
  }

  return alpha;
}

function softenAlphaMask(alpha, width, height, precise) {
  const blurred = new Uint8ClampedArray(alpha.length);
  const mix = precise ? 0.16 : 0.28;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let total = 0;
      let count = 0;

      for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          const nextX = x + offsetX;
          const nextY = y + offsetY;

          if (nextX < 0 || nextY < 0 || nextX >= width || nextY >= height) {
            continue;
          }

          total += alpha[nextY * width + nextX];
          count += 1;
        }
      }

      const index = y * width + x;
      const softened = count > 0 ? total / count : alpha[index];
      blurred[index] = Math.round(alpha[index] * (1 - mix) + softened * mix);
    }
  }

  return blurred;
}

function cropAlphaMask(alpha, width, height, bounds) {
  const padding = Math.max(
    20,
    Math.round(Math.max(bounds.right - bounds.left + 1, bounds.bottom - bounds.top + 1) * 0.06),
  );
  const left = Math.max(0, bounds.left - padding);
  const top = Math.max(0, bounds.top - padding);
  const right = Math.min(width - 1, bounds.right + padding);
  const bottom = Math.min(height - 1, bounds.bottom + padding);
  const outputWidth = right - left + 1;
  const outputHeight = bottom - top + 1;
  const output = new Uint8ClampedArray(outputWidth * outputHeight);

  for (let y = 0; y < outputHeight; y += 1) {
    for (let x = 0; x < outputWidth; x += 1) {
      output[y * outputWidth + x] = alpha[(top + y) * width + left + x];
    }
  }

  return {
    alpha: output,
    height: outputHeight,
    width: outputWidth,
  };
}

function pointKey(point) {
  return `${point.x},${point.y}`;
}

function samePoint(a, b) {
  return a.x === b.x && a.y === b.y;
}

function getMaskValue(mask, width, height, x, y) {
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return 0;
  }

  return mask[y * width + x];
}

function extractContourSegments(mask, width, height) {
  const segments = [];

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

function removeConsecutiveDuplicates(points) {
  if (!points.length) {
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

function isCollinear(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) === (b.y - a.y) * (c.x - a.x);
}

function removeCollinearPoints(points, closed) {
  if (points.length < 3) {
    return points;
  }

  const working = points.slice();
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

function perpendicularDistance(point, start, end) {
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

function simplifyOpenPath(points, epsilon) {
  if (points.length <= 2) {
    return points;
  }

  let maxDistance = 0;
  let splitIndex = 0;

  for (let index = 1; index < points.length - 1; index += 1) {
    const distance = perpendicularDistance(points[index], points[0], points[points.length - 1]);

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
  return left.slice(0, -1).concat(right);
}

function simplifyClosedPath(points, epsilon) {
  if (points.length < 4) {
    return points;
  }

  const unique = removeConsecutiveDuplicates(points.slice(0, -1));

  if (unique.length < 3) {
    return null;
  }

  const simplified = simplifyOpenPath(unique.concat(unique[0]), epsilon).slice(0, -1);
  const cleaned = removeCollinearPoints(simplified, true);

  if (cleaned.length < 3) {
    return null;
  }

  return cleaned.concat(cleaned[0]);
}

function smoothClosedPath(points, iterations) {
  const unique = removeConsecutiveDuplicates(points.slice(0, -1));

  if (unique.length < 3) {
    return points;
  }

  let working = unique;

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const next = [];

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

  return working.concat(working[0]);
}

function polygonArea(points) {
  let area = 0;

  for (let index = 0; index < points.length - 1; index += 1) {
    area += points[index].x * points[index + 1].y;
    area -= points[index + 1].x * points[index].y;
  }

  return Math.abs(area / 2);
}

function traceClosedContours(mask, width, height) {
  const segments = extractContourSegments(mask, width, height);
  const startMap = new Map();
  const visited = new Set();
  const contours = [];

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
      const candidates = startMap.get(pointKey(cursor)) || [];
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
    .map((contour) => {
      const simplified = simplifyClosedPath(smoothClosedPath(contour.points, 2), epsilon);

      if (!simplified) {
        return null;
      }

      return {
        closed: true,
        points: simplified,
      };
    })
    .filter(Boolean)
    .filter((contour) => polygonArea(contour.points) >= MIN_CONTOUR_AREA);
}

function hashString(input) {
  let hash = 5381;

  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 33) ^ input.charCodeAt(index);
  }

  return (hash >>> 0).toString(36);
}

function countMaskNeighbors(mask, width, height, x, y) {
  let count = 0;

  for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
    for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
      const nextX = x + offsetX;
      const nextY = y + offsetY;

      if (nextX < 0 || nextY < 0 || nextX >= width || nextY >= height) {
        continue;
      }

      if (mask[nextY * width + nextX]) {
        count += 1;
      }
    }
  }

  return count;
}

function smoothBinaryMask(mask, width, height, iterations = 1) {
  let working = mask;

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const output = new Uint8Array(working.length);

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x;
        const count = countMaskNeighbors(working, width, height, x, y);

        if (working[index]) {
          output[index] = count >= 3 ? 1 : 0;
        } else {
          output[index] = count >= 6 ? 1 : 0;
        }
      }
    }

    working = output;
  }

  return working;
}

function fillMaskHoles(mask, width, height) {
  const visited = new Uint8Array(mask.length);
  const queue = [];

  function visit(index) {
    if (index < 0 || index >= mask.length || mask[index] || visited[index]) {
      return;
    }

    visited[index] = 1;
    queue.push(index);
  }

  for (let x = 0; x < width; x += 1) {
    visit(x);
    visit((height - 1) * width + x);
  }

  for (let y = 1; y < height - 1; y += 1) {
    visit(y * width);
    visit(y * width + width - 1);
  }

  while (queue.length) {
    const current = queue.pop();
    const x = current % width;
    const y = Math.floor(current / width);

    if (x > 0) visit(current - 1);
    if (x < width - 1) visit(current + 1);
    if (y > 0) visit(current - width);
    if (y < height - 1) visit(current + width);
  }

  const output = new Uint8Array(mask.length);

  for (let index = 0; index < mask.length; index += 1) {
    output[index] = mask[index] || !visited[index] ? 1 : 0;
  }

  return output;
}

function buildCleanContourMask(alpha, width, height, options = {}) {
  const threshold =
    typeof options.threshold === "number"
      ? options.threshold
      : options.precise
        ? 24
        : 30;
  const pixelCount = width * height;
  const firstSmoothIterations = options.fast
    ? 0
    : pixelCount > 420000
      ? 0
      : options.precise
        ? 1
        : 1;
  const finalSmoothIterations = options.fast || pixelCount > 420000 ? 0 : 1;
  let mask = new Uint8Array(width * height);

  for (let index = 0; index < alpha.length; index += 1) {
    mask[index] = alpha[index] > threshold ? 1 : 0;
  }

  if (firstSmoothIterations > 0) {
    mask = smoothBinaryMask(mask, width, height, firstSmoothIterations);
  }
  mask = keepLargestMaskComponent(mask, width, height);
  if (!options.fast && pixelCount <= 520000) {
    mask = fillMaskHoles(mask, width, height);
  }
  if (finalSmoothIterations > 0) {
    mask = smoothBinaryMask(mask, width, height, finalSmoothIterations);
  }
  return keepLargestMaskComponent(mask, width, height);
}

function buildGeometryFromAlpha(alpha, width, height, options = {}) {
  let cleanMask = buildCleanContourMask(alpha, width, height, options);
  let paths = traceClosedContours(cleanMask, width, height);

  if (!paths.length && !options.fast) {
    cleanMask = buildCleanContourMask(alpha, width, height, {
      ...options,
      fast: true,
      threshold: Math.max(12, (options.threshold || ALPHA_THRESHOLD) - 8),
    });
    paths = traceClosedContours(cleanMask, width, height);
  }

  if (!paths.length) {
    throw new Error("主体轮廓提取失败，请换一张更清晰的图片。");
  }

  const outerPath = paths.reduce((best, current) =>
    polygonArea(current.points) > polygonArea(best.points) ? current : best,
  );

  return {
    height,
    paths: [outerPath],
    signature: hashString(
      JSON.stringify(
        [outerPath].map((path) =>
          path.points.map((point) => [Number(point.x.toFixed(1)), Number(point.y.toFixed(1))]),
        ),
      ),
    ),
    strokeWidth: clamp(Math.round((Math.max(width, height) / 220) * 10) / 10, 1.8, 4.8),
    subjectArea: polygonArea(outerPath.points),
    width,
  };
}

function keepLargestMaskComponent(mask, width, height) {
  const visited = new Uint8Array(mask.length);
  const best = [];
  const queue = [];

  for (let index = 0; index < mask.length; index += 1) {
    if (!mask[index] || visited[index]) {
      continue;
    }

    const component = [];
    queue.length = 0;
    queue.push(index);
    visited[index] = 1;

    while (queue.length) {
      const current = queue.pop();
      const x = current % width;
      const y = Math.floor(current / width);
      component.push(current);

      const neighbors = [
        x > 0 ? current - 1 : -1,
        x < width - 1 ? current + 1 : -1,
        y > 0 ? current - width : -1,
        y < height - 1 ? current + width : -1,
      ];

      neighbors.forEach((next) => {
        if (next < 0 || !mask[next] || visited[next]) {
          return;
        }

        visited[next] = 1;
        queue.push(next);
      });
    }

    if (component.length > best.length) {
      best.length = 0;
      component.forEach((value) => best.push(value));
    }
  }

  if (!best.length) {
    return mask;
  }

  const output = new Uint8Array(mask.length);
  best.forEach((index) => {
    output[index] = 1;
  });
  return output;
}

function drawContourPath(ctx, path) {
  const points = path.closed ? path.points.slice(0, -1) : path.points;

  if (!points.length) {
    return;
  }

  ctx.beginPath();

  if (path.closed && points.length > 3 && typeof ctx.quadraticCurveTo === "function") {
    const last = points[points.length - 1];
    const first = points[0];
    ctx.moveTo((last.x + first.x) / 2, (last.y + first.y) / 2);

    for (let index = 0; index < points.length; index += 1) {
      const current = points[index];
      const next = points[(index + 1) % points.length];
      ctx.quadraticCurveTo(
        current.x,
        current.y,
        (current.x + next.x) / 2,
        (current.y + next.y) / 2,
      );
    }

    ctx.closePath();
    return;
  }

  ctx.moveTo(points[0].x, points[0].y);

  for (let index = 1; index < points.length; index += 1) {
    ctx.lineTo(points[index].x, points[index].y);
  }

  if (path.closed) {
    ctx.closePath();
  }
}

async function drawGeometryPreview(scope, canvasId, geometry, colorHex, padding = 0) {
  const canvasWidth = geometry.width + padding * 2;
  const canvasHeight = geometry.height + padding * 2;

  await drawCanvas(scope, canvasId, (ctx) => {
    ctx.clearRect(0, 0, canvasWidth, canvasHeight);
    ctx.translate(padding, padding);
    if (typeof ctx.setLineCap === "function") {
      ctx.setLineCap("round");
    }
    if (typeof ctx.setLineJoin === "function") {
      ctx.setLineJoin("round");
    }
    if (typeof ctx.setLineWidth === "function") {
      ctx.setLineWidth(clamp(geometry.strokeWidth * 1.35, 2, 8));
    }

    geometry.paths.forEach((path) => {
      drawContourPath(ctx, path);
      ctx.setStrokeStyle(colorHex);
      ctx.stroke();
    });
  });
}

async function processMarkImage(scope, sourcePath, options = {}) {
  const precise = Boolean(options.precise);
  const info = await readImageInfo(sourcePath);
  const maxEdge = precise ? PRECISE_MARK_EDGE : MAX_MARK_EDGE;
  const scale = Math.min(1, maxEdge / Math.max(info.width, info.height));
  const width = Math.max(1, Math.round(info.width * scale));
  const height = Math.max(1, Math.round(info.height * scale));

  await setDataAsync(scope, {
    analysisCanvasHeight: height,
    analysisCanvasWidth: width,
  });
  await nextTickAsync();

  await drawCanvas(scope, "analysisCanvas", (ctx) => {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(sourcePath, 0, 0, width, height);
  });

  const image = await getCanvasImageData(scope, "analysisCanvas", width, height);
  const rawAlpha = buildAlphaMask(image.data, width, height, precise);
  const alpha = precise ? softenAlphaMask(rawAlpha, width, height, precise) : rawAlpha;
  const bounds = getOpaqueBoundsFromAlpha(alpha, width, height);

  if (!bounds) {
    throw new Error("没有检测到清晰主体，请换一张图片重试。");
  }

  const cropped = cropAlphaMask(alpha, width, height, bounds);
  const geometry = buildGeometryFromAlpha(cropped.alpha, cropped.width, cropped.height, {
    precise,
  });
  const previewColor = rgbToHex(precise ? DEFAULT_FALLBACK_COLOR : DEFAULT_MARK_COLOR);

  await setDataAsync(scope, {
    markCanvasHeight: cropped.height + 32,
    markCanvasWidth: cropped.width + 32,
  });
  await nextTickAsync();
  await drawGeometryPreview(scope, "markCanvas", geometry, previewColor, 16);

  const tempFilePath = await canvasToTempFile(
    scope,
    "markCanvas",
    cropped.width + 32,
    cropped.height + 32,
    cropped.width + 32,
    cropped.height + 32,
  );

  return {
    geometry,
    height: cropped.height,
    name: getFileName(sourcePath),
    sourcePath,
    tempFilePath,
    width: cropped.width,
  };
}

async function createMarkFromAlpha(scope, alpha, width, height, options = {}) {
  const bounds = getOpaqueBoundsFromAlpha(alpha, width, height);

  if (!bounds) {
    throw new Error("没有检测到手绘区域，请画一个闭合形状。");
  }

  const cropped = cropAlphaMask(alpha, width, height, bounds);
  const geometry = buildGeometryFromAlpha(cropped.alpha, cropped.width, cropped.height, {
    precise: Boolean(options.precise),
  });
  const previewColor = rgbToHex(options.precise ? DEFAULT_FALLBACK_COLOR : DEFAULT_MARK_COLOR);

  await setDataAsync(scope, {
    markCanvasHeight: cropped.height + 32,
    markCanvasWidth: cropped.width + 32,
  });
  await nextTickAsync();
  await drawGeometryPreview(scope, "markCanvas", geometry, previewColor, 16);

  const tempFilePath = await canvasToTempFile(
    scope,
    "markCanvas",
    cropped.width + 32,
    cropped.height + 32,
    cropped.width + 32,
    cropped.height + 32,
  );

  return {
    geometry,
    height: cropped.height,
    name: options.name || "hand-mark",
    sourcePath: options.sourcePath || "",
    tempFilePath,
    width: cropped.width,
  };
}

function collectHistogramBuckets(data) {
  const histogram = new Map();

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

  return Array.from(histogram.values()).sort((left, right) => right.count - left.count);
}

function selectDistinctDominantColors(buckets) {
  const selected = [];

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

async function extractRecommendedColors(scope, src) {
  const info = await readImageInfo(src);
  const scale = Math.min(1, 88 / Math.max(info.width, info.height));
  const width = Math.max(1, Math.round(info.width * scale));
  const height = Math.max(1, Math.round(info.height * scale));

  await setDataAsync(scope, {
    analysisCanvasHeight: height,
    analysisCanvasWidth: width,
  });
  await nextTickAsync();
  await drawCanvas(scope, "analysisCanvas", (ctx) => {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(src, 0, 0, width, height);
  });

  const image = await getCanvasImageData(scope, "analysisCanvas", width, height);
  const buckets = collectHistogramBuckets(image.data);
  return selectDistinctDominantColors(buckets).map((bucket) => rgbToHex(bucket.color));
}

async function sampleBottomRightColor(scope, src) {
  const width = 48;
  const height = 48;
  await setDataAsync(scope, {
    analysisCanvasHeight: height,
    analysisCanvasWidth: width,
  });
  await nextTickAsync();
  await drawCanvas(scope, "analysisCanvas", (ctx) => {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(src, 0, 0, width, height);
  });

  const image = await getCanvasImageData(scope, "analysisCanvas", width, height);
  const sampleWidth = 14;
  const sampleHeight = 14;
  const offsetX = width - sampleWidth;
  const offsetY = height - sampleHeight;
  let totalR = 0;
  let totalG = 0;
  let totalB = 0;
  let count = 0;

  for (let y = 0; y < sampleHeight; y += 1) {
    for (let x = 0; x < sampleWidth; x += 1) {
      const offset = ((offsetY + y) * width + offsetX + x) * 4;
      const alpha = image.data[offset + 3];

      if (alpha < 16) {
        continue;
      }

      totalR += image.data[offset];
      totalG += image.data[offset + 1];
      totalB += image.data[offset + 2];
      count += 1;
    }
  }

  if (!count) {
    return null;
  }

  return rgbToHex({
    b: Math.round(totalB / count),
    g: Math.round(totalG / count),
    r: Math.round(totalR / count),
  });
}

function selectContrastingColor(palette, targetHex, fallbackHex) {
  if (!palette.length) {
    return normalizeHexColor(fallbackHex);
  }

  if (!targetHex) {
    return normalizeHexColor(palette[0]);
  }

  const target = hexToRgb(targetHex);

  return normalizeHexColor(
    palette.reduce((best, color) =>
      colorDistance(hexToRgb(color), target) > colorDistance(hexToRgb(best), target)
        ? color
        : best,
    ),
  );
}

function selectFillColor(palette, outlineHex, fallbackHex) {
  if (!palette.length) {
    return normalizeHexColor(fallbackHex);
  }

  const outline = hexToRgb(outlineHex);
  const fallback = hexToRgb(fallbackHex);
  const picked =
    palette.find((color) => colorDistance(hexToRgb(color), outline) > 18) ||
    palette.find((color) => colorDistance(hexToRgb(color), fallback) > 8) ||
    palette[0];

  return normalizeHexColor(picked);
}

function selectSecondaryGradientColor(palette, primaryHex, fallbackHex) {
  if (!palette.length) {
    return normalizeHexColor(fallbackHex);
  }

  const primary = hexToRgb(primaryHex);
  const fallback = hexToRgb(fallbackHex);
  const picked =
    palette.find((color) => colorDistance(hexToRgb(color), primary) > 18) ||
    palette.find((color) => colorDistance(hexToRgb(color), fallback) > 8) ||
    palette[0];

  return normalizeHexColor(picked);
}

module.exports = {
  buildStampText,
  canvasToTempFile,
  chooseImages,
  clamp,
  cloneColor,
  colorDistance,
  createMarkFromAlpha,
  drawCanvas,
  extractRecommendedColors,
  getContainedRect,
  getExportSize,
  getFileName,
  getCanvasImageData,
  hexToRgb,
  normalizeHexColor,
  processMarkImage,
  readImageInfo,
  rgbToHex,
  sampleBottomRightColor,
  selectContrastingColor,
  selectFillColor,
  selectSecondaryGradientColor,
  setDataAsync,
};
