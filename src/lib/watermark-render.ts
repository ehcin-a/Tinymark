import { clamp, rgbToCss, rgbToHex } from "./color-tools";
import type {
  CompositeOptions,
  CompositeResult,
  ContourPath,
  GradientDirection,
  OverlayPosition,
  PatternOptions,
  RgbColor,
  TextFontFamily,
  WatermarkBlendMode,
  WatermarkAssets,
  WatermarkFormat,
  WatermarkGeometry,
  WatermarkRenderOptions,
  WatermarkTextStyle,
  WatermarkVisualStyle,
} from "./watermark-types";

const DEFAULT_PATTERN_OPACITY = 0.08;
const WATERMARK_TEXT_FONT_FAMILY =
  "Cormorant Garamond, Georgia, Times New Roman, serif";
const WATERMARK_TEXT_FONT_FAMILY_SANS =
  "Manrope, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Noto Sans SC, sans-serif";
const WATERMARK_TEXT_FONT_FAMILY_MONO =
  "IBM Plex Mono, SFMono-Regular, Consolas, Liberation Mono, monospace";
const WATERMARK_TEXT_FONT_REGULAR_WEIGHT = 500;
const WATERMARK_TEXT_FONT_BOLD_WEIGHT = 700;
const DEFAULT_TEXT_SIZE = 36;

function measureTextMetrics(textStyle: WatermarkTextStyle, size: number) {
  if (!textStyle.enabled || !textStyle.content.trim()) {
    return {
      gap: 0,
      height: 0,
      width: 0,
    };
  }

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");

  if (!context) {
    return {
      gap: 0,
      height: 0,
      width: 0,
    };
  }

  context.font = `${getTextFontWeight(textStyle)} ${size}px ${getTextFontFamily(
    textStyle.fontFamily,
  )}`;
  const metrics = context.measureText(textStyle.content);
  const width = Math.max(1, metrics.width);
  const ascent = metrics.actualBoundingBoxAscent || size * 0.74;
  const descent = metrics.actualBoundingBoxDescent || size * 0.22;

  return {
    gap: Math.max(16, Math.round(size * 0.36)),
    height: ascent + descent,
    width,
  };
}

function resolveTextSizeForWidth(textStyle: WatermarkTextStyle, targetWidth: number) {
  if (!textStyle.enabled || !textStyle.content.trim() || targetWidth <= 0) {
    return textStyle.size;
  }

  const baseSize = 100;
  const measured = measureTextMetrics(textStyle, baseSize);

  if (measured.width <= 0) {
    return textStyle.size;
  }

  return Math.max(10, Math.round((targetWidth / measured.width) * baseSize));
}

function resolveCompositeSizing(
  backgroundWidth: number,
  geometry: WatermarkGeometry,
  textStyle: WatermarkTextStyle,
  overallScale: number,
) {
  const fontScale = clamp(textStyle.size / DEFAULT_TEXT_SIZE, 0.5, 2.3);
  const baseTextTargetWidth = (backgroundWidth / 7) * overallScale;
  const targetTextWidth = baseTextTargetWidth * fontScale;
  const baseTileTargetWidth = backgroundWidth * 0.2 * overallScale;
  const targetTileWidth = baseTileTargetWidth + Math.max(0, targetTextWidth - baseTextTargetWidth);
  const resolvedTextStyle = {
    ...textStyle,
    size: resolveTextSizeForWidth(textStyle, targetTextWidth),
  };
  const metrics = measureTextMetrics(resolvedTextStyle, resolvedTextStyle.size);
  const sideText =
    resolvedTextStyle.enabled &&
    resolvedTextStyle.content.trim() &&
    resolvedTextStyle.placement !== "overlay";
  const graphicWidth = sideText
    ? Math.max(12, targetTileWidth - metrics.gap - metrics.width)
    : Math.max(12, targetTileWidth);

  return {
    graphicScale: graphicWidth / Math.max(geometry.width, 1),
    textStyle: resolvedTextStyle,
  };
}

function getTextFontFamily(fontFamily: TextFontFamily) {
  switch (fontFamily) {
    case "sans":
      return WATERMARK_TEXT_FONT_FAMILY_SANS;
    case "mono":
      return WATERMARK_TEXT_FONT_FAMILY_MONO;
    case "serif":
    default:
      return WATERMARK_TEXT_FONT_FAMILY;
  }
}

function getTextFontWeight(textStyle: Pick<WatermarkTextStyle, "bold">) {
  return textStyle.bold
    ? WATERMARK_TEXT_FONT_BOLD_WEIGHT
    : WATERMARK_TEXT_FONT_REGULAR_WEIGHT;
}

function getCanvasTextFont(textStyle: Pick<WatermarkTextStyle, "bold" | "fontFamily" | "size">) {
  return `${getTextFontWeight(textStyle)} ${textStyle.size}px ${getTextFontFamily(
    textStyle.fontFamily,
  )}`;
}

function canvasToBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("图片导出失败。"));
        return;
      }

      resolve(blob);
    }, "image/png");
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

function pathToD(path: ContourPath) {
  const points = path.closed ? path.points.slice(0, -1) : path.points;

  if (points.length === 0) {
    return "";
  }

  const commands = points.map((point, index) => {
    const x = Number(point.x.toFixed(2));
    const y = Number(point.y.toFixed(2));
    return `${index === 0 ? "M" : "L"} ${x} ${y}`;
  });

  if (path.closed) {
    commands.push("Z");
  }

  return commands.join(" ");
}

function buildPathOnCanvas(context: CanvasRenderingContext2D, path: ContourPath) {
  const points = path.closed ? path.points.slice(0, -1) : path.points;

  if (points.length === 0) {
    return;
  }

  context.beginPath();
  context.moveTo(points[0].x, points[0].y);

  for (let index = 1; index < points.length; index += 1) {
    context.lineTo(points[index].x, points[index].y);
  }

  if (path.closed) {
    context.closePath();
  }
}

function createCanvasGradient(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  fromColor: RgbColor,
  toColor: RgbColor,
  direction: GradientDirection,
  fromOpacity: number,
  toOpacity: number,
) {
  const gradient =
    direction === "vertical"
      ? context.createLinearGradient(0, 0, 0, height)
      : context.createLinearGradient(0, 0, width, 0);

  gradient.addColorStop(0, rgbToCss(fromColor, fromOpacity));
  gradient.addColorStop(1, rgbToCss(toColor, toOpacity));
  return gradient;
}

function drawGraphicPaths(
  context: CanvasRenderingContext2D,
  geometry: WatermarkGeometry,
  style: WatermarkVisualStyle,
  overallOpacity: number,
) {
  const strokeWidth = style.strokeWidth;
  const gradient =
    style.useGradient && style.secondaryColor
      ? createCanvasGradient(
          context,
          geometry.width,
          geometry.height,
          style.fillColor,
          style.secondaryColor,
          style.gradientDirection,
          style.fillOpacity * overallOpacity,
          style.secondaryOpacity * overallOpacity,
        )
      : null;

  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = strokeWidth;

  for (const path of geometry.paths) {
    buildPathOnCanvas(context, path);

    if (style.shapeMode === "fill" && style.fillOpacity > 0) {
      context.fillStyle = gradient ?? rgbToCss(style.fillColor, style.fillOpacity * overallOpacity);
      context.fill();
    }

    if (style.shapeMode === "stroke") {
      if (strokeWidth <= 0) {
        continue;
      }

      context.strokeStyle = rgbToCss(style.outlineColor, style.strokeOpacity * overallOpacity);
      context.stroke();
      continue;
    }

    if (style.outlineEnabled && strokeWidth > 0) {
      context.strokeStyle = rgbToCss(style.outlineColor, style.outlineOpacity * overallOpacity);
      context.stroke();
    }
  }
}

function buildGradientDefinition(
  id: string,
  fromColor: RgbColor,
  toColor: RgbColor,
  direction: GradientDirection,
  fromOpacity: number,
  toOpacity: number,
) {
  const attrs =
    direction === "vertical"
      ? `x1="0%" y1="0%" x2="0%" y2="100%"`
      : `x1="0%" y1="0%" x2="100%" y2="0%"`;

  return `<linearGradient id="${id}" ${attrs}><stop offset="0%" stop-color="${rgbToHex(
    fromColor,
  )}" stop-opacity="${fromOpacity.toFixed(3)}" /><stop offset="100%" stop-color="${rgbToHex(
    toColor,
  )}" stop-opacity="${toOpacity.toFixed(3)}" /></linearGradient>`;
}

function escapeXml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function buildSvgGraphicMarkup(
  geometry: WatermarkGeometry,
  style: WatermarkVisualStyle,
  overallOpacity: number,
) {
  const strokeWidth = style.strokeWidth;
  const gradientId = "wmGradient";
  const defs =
    style.useGradient && style.secondaryColor
      ? `<defs>${buildGradientDefinition(
          gradientId,
          style.fillColor,
          style.secondaryColor,
          style.gradientDirection,
          style.fillOpacity * overallOpacity,
          style.secondaryOpacity * overallOpacity,
        )}</defs>`
      : "";
  const fillPaint =
    style.useGradient && style.secondaryColor ? `url(#${gradientId})` : rgbToHex(style.fillColor);
  const outlinePaint = rgbToHex(style.outlineColor);
  const paths = geometry.paths
    .map((path) => {
      const d = pathToD(path);

      if (!d) {
        return "";
      }

      if (style.shapeMode === "stroke") {
        if (strokeWidth <= 0) {
          return "";
        }

        return `<path d="${d}" fill="none" stroke="${outlinePaint}" stroke-opacity="${(
          style.strokeOpacity * overallOpacity
        ).toFixed(3)}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />`;
      }

      const fillOpacity =
        style.useGradient && style.secondaryColor
          ? "1.000"
          : (style.fillOpacity * overallOpacity).toFixed(3);
      const fillMarkup = `<path d="${d}" fill="${fillPaint}" fill-opacity="${fillOpacity}" stroke="none" />`;
      const outlineMarkup = style.outlineEnabled && strokeWidth > 0
        ? `<path d="${d}" fill="none" stroke="${outlinePaint}" stroke-opacity="${(
            style.outlineOpacity * overallOpacity
          ).toFixed(3)}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" />`
        : "";

      return `${fillMarkup}${outlineMarkup}`;
    })
    .join("");

  return `${defs}${paths}`;
}

function buildTextLayout(
  context: CanvasRenderingContext2D,
  graphicWidth: number,
  graphicHeight: number,
  textStyle: WatermarkTextStyle,
) {
  if (!textStyle.enabled || !textStyle.content.trim()) {
    return null;
  }

  const gap = Math.max(16, Math.round(textStyle.size * 0.36));
  context.font = getCanvasTextFont(textStyle);
  const metrics = context.measureText(textStyle.content);
  const textWidth = Math.max(1, metrics.width);
  const ascent = metrics.actualBoundingBoxAscent || textStyle.size * 0.74;
  const descent = metrics.actualBoundingBoxDescent || textStyle.size * 0.22;
  const textHeight = ascent + descent;
  const tileHeight = Math.max(graphicHeight, textHeight);
  const graphicY = (tileHeight - graphicHeight) / 2;

  if (textStyle.placement === "overlay") {
    const tileWidth = Math.max(graphicWidth, textWidth);
    const graphicX = (tileWidth - graphicWidth) / 2;
    return {
      drawX: tileWidth / 2 - textWidth / 2,
      drawY: tileHeight / 2 + (ascent - descent) / 2,
      graphicX,
      graphicY,
      tileHeight,
      tileWidth,
    };
  }

  if (textStyle.placement === "left") {
    return {
      drawX: 0,
      drawY: tileHeight / 2 + (ascent - descent) / 2,
      graphicX: textWidth + gap,
      graphicY,
      tileHeight,
      tileWidth: textWidth + gap + graphicWidth,
    };
  }

  return {
    drawX: graphicWidth + gap,
    drawY: tileHeight / 2 + (ascent - descent) / 2,
    graphicX: 0,
    graphicY,
    tileHeight,
    tileWidth: graphicWidth + gap + textWidth,
  };
}

export function drawTextWatermark(
  context: CanvasRenderingContext2D,
  textStyle: WatermarkTextStyle,
  overallOpacity: number,
  layout: ReturnType<typeof buildTextLayout>,
) {
  if (!layout || !textStyle.enabled || !textStyle.content.trim()) {
    return;
  }

  context.font = getCanvasTextFont(textStyle);
  context.fillStyle = rgbToCss(textStyle.color, textStyle.opacity * overallOpacity);
  context.textAlign = "left";
  context.textBaseline = "alphabetic";
  context.fillText(textStyle.content, layout.drawX, layout.drawY);
}

function measureWatermarkLayout(
  geometry: WatermarkGeometry,
  textStyle: WatermarkTextStyle | undefined,
  scale: number,
  graphicPadding = 0,
) {
  const graphicWidth = Math.max(1, Math.round(geometry.width * scale));
  const graphicHeight = Math.max(1, Math.round(geometry.height * scale));
  const padding = Math.max(0, Math.ceil(graphicPadding));

  if (!textStyle || !textStyle.enabled || !textStyle.content.trim()) {
    return {
      graphicOffsetX: padding,
      graphicOffsetY: padding,
      graphicHeight,
      graphicWidth,
      layout: null as ReturnType<typeof buildTextLayout>,
      textStyle: null as WatermarkTextStyle | null,
      tileHeight: graphicHeight + padding * 2,
      tileWidth: graphicWidth + padding * 2,
    };
  }

  const measureCanvas = document.createElement("canvas");
  const measureContext = measureCanvas.getContext("2d");

  if (!measureContext) {
    throw new Error("文字布局初始化失败。");
  }

  const scaledTextStyle = {
    ...textStyle,
    size: resolveTextSizeForWidth(textStyle, graphicWidth * 0.64),
  };
  const layout = buildTextLayout(
    measureContext,
    graphicWidth,
    graphicHeight,
    scaledTextStyle,
  );
  const paddedLayout = layout
    ? {
        ...layout,
        drawX: layout.drawX + padding,
        drawY: layout.drawY + padding,
        graphicX: layout.graphicX + padding,
        graphicY: layout.graphicY + padding,
        tileHeight: layout.tileHeight + padding * 2,
        tileWidth: layout.tileWidth + padding * 2,
      }
    : null;

  return {
    graphicOffsetX: paddedLayout?.graphicX ?? padding,
    graphicOffsetY: paddedLayout?.graphicY ?? padding,
    graphicHeight,
    graphicWidth,
    layout: paddedLayout,
    textStyle: scaledTextStyle,
    tileHeight: paddedLayout ? Math.ceil(paddedLayout.tileHeight) : graphicHeight + padding * 2,
    tileWidth: paddedLayout ? Math.ceil(paddedLayout.tileWidth) : graphicWidth + padding * 2,
  };
}

function buildTextSvgMarkup(
  geometry: WatermarkGeometry,
  textStyle: WatermarkTextStyle | undefined,
  options: WatermarkRenderOptions,
  graphicPadding = 0,
) {
  const padding = Math.max(0, Math.ceil(graphicPadding));

  if (!textStyle || !textStyle.enabled || !textStyle.content.trim()) {
    return {
      markup: "",
      tileHeight: geometry.height + padding * 2,
      tileWidth: geometry.width + padding * 2,
      translateX: padding,
      translateY: padding,
    };
  }

  const measureCanvas = document.createElement("canvas");
  const measureContext = measureCanvas.getContext("2d");

  if (!measureContext) {
    throw new Error("文字布局初始化失败。");
  }

  const layout = buildTextLayout(measureContext, geometry.width, geometry.height, textStyle);

  if (!layout) {
    return {
      markup: "",
      tileHeight: geometry.height + padding * 2,
      tileWidth: geometry.width + padding * 2,
      translateX: padding,
      translateY: padding,
    };
  }

  const markup = `<text x="${Number((layout.drawX + padding).toFixed(2))}" y="${Number(
    (layout.drawY + padding).toFixed(2),
  )}" fill="${rgbToHex(textStyle.color)}" fill-opacity="${(
    textStyle.opacity * options.opacity
  ).toFixed(3)}" font-size="${textStyle.size}" font-family="${getTextFontFamily(
    textStyle.fontFamily,
  )}" font-weight="${getTextFontWeight(
    textStyle,
  )}">${escapeXml(
    textStyle.content,
  )}</text>`;

  return {
    markup,
    tileHeight: layout.tileHeight + padding * 2,
    tileWidth: layout.tileWidth + padding * 2,
    translateX: layout.graphicX + padding,
    translateY: layout.graphicY + padding,
  };
}

function buildWatermarkSvgMarkup(
  geometry: WatermarkGeometry,
  style: WatermarkVisualStyle,
  options: WatermarkRenderOptions,
  textStyle?: WatermarkTextStyle,
  graphicPadding = 0,
) {
  const textMarkup = buildTextSvgMarkup(geometry, textStyle, options, graphicPadding);
  const tileWidth = textMarkup.tileWidth;
  const tileHeight = textMarkup.tileHeight;
  const svgWidth = Math.max(1, Math.round(tileWidth * options.scale));
  const svgHeight = Math.max(1, Math.round(tileHeight * options.scale));
  const graphicMarkup = buildSvgGraphicMarkup(geometry, style, options.opacity);
  const translatedGraphic =
    textMarkup.translateX !== 0 || textMarkup.translateY !== 0
      ? `<g transform="translate(${Number(textMarkup.translateX.toFixed(2))} ${Number(
          textMarkup.translateY.toFixed(2),
        )})">${graphicMarkup}</g>`
      : graphicMarkup;

  return `<svg viewBox="0 0 ${Number(tileWidth.toFixed(2))} ${Number(
    tileHeight.toFixed(2),
  )}" width="${svgWidth}" height="${svgHeight}" xmlns="http://www.w3.org/2000/svg">${translatedGraphic}${textMarkup.markup}</svg>`;
}

async function renderWatermarkPngBlob(
  geometry: WatermarkGeometry,
  style: WatermarkVisualStyle,
  options: WatermarkRenderOptions,
  textStyle?: WatermarkTextStyle,
  graphicPadding = 0,
) {
  const measured = measureWatermarkLayout(geometry, textStyle, options.scale, graphicPadding);
  const canvas = document.createElement("canvas");
  canvas.width = measured.tileWidth;
  canvas.height = measured.tileHeight;
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("水印画布初始化失败。");
  }

  context.clearRect(0, 0, canvas.width, canvas.height);
  context.save();
  context.translate(measured.graphicOffsetX, measured.graphicOffsetY);
  context.scale(options.scale, options.scale);
  drawGraphicPaths(context, geometry, style, options.opacity);
  context.restore();

  if (measured.layout && measured.textStyle) {
    drawTextWatermark(context, measured.textStyle, options.opacity, measured.layout);
  }

  return canvasToBlob(canvas);
}

export async function renderWatermarkVariant(
  geometry: WatermarkGeometry,
  style: WatermarkVisualStyle,
  previewOptions?: {
    graphicPadding?: number;
  },
): Promise<WatermarkAssets> {
  const graphicPadding = previewOptions?.graphicPadding ?? 0;
  const blob = await renderWatermarkPngBlob(geometry, style, {
    opacity: 1,
    scale: 1,
  }, undefined, graphicPadding);

  return {
    ...geometry,
    pngUrl: URL.createObjectURL(blob),
    style,
    svgMarkup: buildWatermarkSvgMarkup(geometry, style, {
      opacity: 1,
      scale: 1,
    }, undefined, graphicPadding),
  };
}

export async function exportWatermarkPng(
  assets: WatermarkAssets,
  options: WatermarkRenderOptions,
  textStyle?: WatermarkTextStyle,
) {
  return renderWatermarkPngBlob(assets, assets.style, options, textStyle);
}

export function buildSvgForDownload(
  assets: WatermarkAssets,
  options: WatermarkRenderOptions,
  textStyle?: WatermarkTextStyle,
) {
  return buildWatermarkSvgMarkup(assets, assets.style, options, textStyle);
}

function loadWatermarkGraphicImage(assets: WatermarkAssets, format: WatermarkFormat) {
  if (format === "png") {
    return Promise.resolve({
      cleanup: () => undefined,
      src: assets.pngUrl,
    }).then(async (result) => ({
      cleanup: result.cleanup,
      image: await loadImage(result.src),
    }));
  }

  const blob = new Blob([assets.svgMarkup], {
    type: "image/svg+xml;charset=utf-8",
  });
  const svgUrl = URL.createObjectURL(blob);

  return loadImage(svgUrl)
    .then((image) => ({
      cleanup: () => URL.revokeObjectURL(svgUrl),
      image,
    }))
    .catch((error) => {
      URL.revokeObjectURL(svgUrl);
      throw error;
    });
}

function buildGraphicAndTextTile(
  assets: WatermarkAssets,
  format: WatermarkFormat,
  textStyle: WatermarkTextStyle,
  graphicScale: number,
) {
  return loadWatermarkGraphicImage(assets, format).then(async (graphic) => {
    const graphicWidth = Math.max(1, Math.round(assets.width * graphicScale));
    const graphicHeight = Math.max(1, Math.round(assets.height * graphicScale));
    const tileCanvas = document.createElement("canvas");
    const measureCanvas = document.createElement("canvas");
    const measureContext = measureCanvas.getContext("2d");

    if (!measureContext) {
      graphic.cleanup();
      throw new Error("文字布局初始化失败。");
    }

    const layout = buildTextLayout(
      measureContext,
      graphicWidth,
      graphicHeight,
      textStyle,
    );

    tileCanvas.width = layout ? Math.ceil(layout.tileWidth) : graphicWidth;
    tileCanvas.height = layout ? Math.ceil(layout.tileHeight) : graphicHeight;
    const context = tileCanvas.getContext("2d");

    if (!context) {
      graphic.cleanup();
      throw new Error("叠加画布初始化失败。");
    }

    const graphicX = layout ? layout.graphicX : 0;
    const graphicY = layout ? layout.graphicY : 0;
    context.clearRect(0, 0, tileCanvas.width, tileCanvas.height);
    context.drawImage(graphic.image, graphicX, graphicY, graphicWidth, graphicHeight);

    if (layout) {
      drawTextWatermark(context, textStyle, 1, layout);
    }

    return {
      cleanup: graphic.cleanup,
      height: tileCanvas.height,
      image: tileCanvas,
      width: tileCanvas.width,
    };
  });
}

function resolveOverlayPlacement(
  backgroundWidth: number,
  backgroundHeight: number,
  watermarkWidth: number,
  watermarkHeight: number,
  position: OverlayPosition,
  margin: number,
  customX: number,
  customY: number,
) {
  const padding = clamp(
    margin,
    8,
    Math.round(Math.min(backgroundWidth, backgroundHeight) * 0.18),
  );
  const maxX = Math.max(0, backgroundWidth - watermarkWidth);
  const maxY = Math.max(0, backgroundHeight - watermarkHeight);

  if (position === "custom") {
    return {
      x: clamp((maxX * customX) / 100, 0, maxX),
      y: clamp((maxY * customY) / 100, 0, maxY),
    };
  }

  switch (position) {
    case "top-left":
      return { x: clamp(padding, 0, maxX), y: clamp(padding, 0, maxY) };
    case "top-right":
      return {
        x: clamp(backgroundWidth - watermarkWidth - padding, 0, maxX),
        y: clamp(padding, 0, maxY),
      };
    case "bottom-left":
      return {
        x: clamp(padding, 0, maxX),
        y: clamp(backgroundHeight - watermarkHeight - padding, 0, maxY),
      };
    case "center":
      return { x: maxX / 2, y: maxY / 2 };
    case "bottom-right":
    default:
      return {
        x: clamp(backgroundWidth - watermarkWidth - padding, 0, maxX),
        y: clamp(backgroundHeight - watermarkHeight - padding, 0, maxY),
      };
  }
}

function resolveCanvasBlendMode(mode: WatermarkBlendMode): GlobalCompositeOperation {
  switch (mode) {
    case "multiply":
      return "multiply";
    case "screen":
      return "screen";
    case "overlay":
      return "overlay";
    case "soft-light":
      return "soft-light";
    case "normal":
    default:
      return "source-over";
  }
}

export async function composeWatermarkOnBackground(
  backgroundSrc: string,
  assets: WatermarkAssets,
  textStyle: WatermarkTextStyle,
  options: CompositeOptions,
): Promise<CompositeResult> {
  const backgroundImage = await loadImage(backgroundSrc);
  const canvas = document.createElement("canvas");
  canvas.width = backgroundImage.naturalWidth;
  canvas.height = backgroundImage.naturalHeight;
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("合成画布初始化失败。");
  }

  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(backgroundImage, 0, 0, canvas.width, canvas.height);

  if (options.pattern.enabled) {
    const resolved = resolveCompositeSizing(canvas.width, assets, textStyle, options.scale);
    const tile = await buildGraphicAndTextTile(
      assets,
      options.format,
      resolved.textStyle,
      resolved.graphicScale,
    );

    try {
      const pattern = context.createPattern(tile.image, "repeat");

      if (!pattern) {
        throw new Error("背景平铺生成失败。");
      }

      context.save();
      context.globalCompositeOperation = resolveCanvasBlendMode(options.blendMode);
      context.globalAlpha = clamp(options.pattern.opacity, 0.05, 0.15);
      context.fillStyle = pattern;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.restore();
    } finally {
      tile.cleanup();
    }
  } else {
    let resolved = resolveCompositeSizing(canvas.width, assets, textStyle, options.scale);
    let tile = await buildGraphicAndTextTile(
      assets,
      options.format,
      resolved.textStyle,
      resolved.graphicScale,
    );

    try {
      const fitRatio = Math.min(
        1,
        (canvas.width * 0.54) / Math.max(tile.width, 1),
        (canvas.height * 0.46) / Math.max(tile.height, 1),
      );

      if (fitRatio < 0.999) {
        tile.cleanup();
        resolved = {
          ...resolved,
          graphicScale: resolved.graphicScale * fitRatio,
          textStyle: {
            ...resolved.textStyle,
            size: Math.max(10, Math.round(resolved.textStyle.size * fitRatio)),
          },
        };
        tile = await buildGraphicAndTextTile(
          assets,
          options.format,
          resolved.textStyle,
          resolved.graphicScale,
        );
      }

      const finalWidth = tile.width;
      const finalHeight = tile.height;
      const placement = resolveOverlayPlacement(
        canvas.width,
        canvas.height,
        finalWidth,
        finalHeight,
        options.position,
        options.margin,
        options.customX,
        options.customY,
      );

      context.save();
      context.globalAlpha = clamp(options.opacity, 0, 1);
      context.globalCompositeOperation = resolveCanvasBlendMode(options.blendMode);
      context.translate(placement.x + finalWidth / 2, placement.y + finalHeight / 2);
      context.rotate((options.rotation * Math.PI) / 180);
      context.drawImage(tile.image, -finalWidth / 2, -finalHeight / 2, finalWidth, finalHeight);
      context.restore();
    } finally {
      tile.cleanup();
    }
  }

  const blob = await canvasToBlob(canvas);

  return {
    blob,
    height: canvas.height,
    url: URL.createObjectURL(blob),
    width: canvas.width,
  };
}

export function getDefaultPatternOptions(): PatternOptions {
  return {
    enabled: false,
    opacity: DEFAULT_PATTERN_OPACITY,
  };
}

export function downloadBlob(fileName: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
