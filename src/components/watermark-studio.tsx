"use client";
/* eslint-disable @next/next/no-img-element */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import styles from "./watermark-studio.module.css";
import {
  clamp,
  cloneColor,
  colorDistance,
  DEFAULT_MANUAL_PRIMARY,
  getDefaultManualWatermarkStyle,
  hexToRgb,
  resolveManualVisualStyle,
  rgbToHex,
} from "@/lib/color-tools";
import {
  loadProjectSessionValue,
  removeProjectSessionValue,
  saveProjectSessionValue,
} from "@/lib/project-session";
import { readTinymarkSettings } from "@/lib/tinymark-settings";
import type {
  CompositeOptions,
  ManualWatermarkStyle,
  RgbColor,
  TextFontFamily,
  WatermarkAssets,
  WatermarkGeometry,
  WatermarkTextStyle,
} from "@/lib/watermark-types";

type ToolPage = "apply" | "mark";
type ColorTarget = "fill" | "outline" | "text";

type UploadedImage = {
  file: File;
  height: number;
  id: string;
  name: string;
  size: number;
  url: string;
  width: number;
};

type ElementSize = {
  height: number;
  width: number;
};

type OverlayState = {
  scale: number;
  x: number;
  y: number;
};

type PhotoStamp = {
  location: string;
  time: string;
};

type TextOptions = Omit<WatermarkTextStyle, "content" | "enabled">;

type PointerPoint = {
  x: number;
  y: number;
};

type GestureState = {
  pointers: Map<number, PointerPoint>;
  startCenterX: number;
  startCenterY: number;
  startDistance: number | null;
  startScale: number;
  startX: number;
  startY: number;
};

type PreviewTileLayout = {
  graphicHeight: number;
  graphicWidth: number;
  height: number;
  imageRect: {
    height: number;
    left: number;
    top: number;
    width: number;
  };
  left: number;
  maxX: number;
  maxY: number;
  textPlacement: WatermarkTextStyle["placement"];
  textSize: number;
  top: number;
  width: number;
};

type PersistedUploadedImage = {
  file: File;
  height: number;
  id: string;
  name: string;
  size: number;
  width: number;
};

type PersistedStudioFiles = {
  backgroundImages: PersistedUploadedImage[];
  markGeometry: WatermarkGeometry | null;
};

type PersistedStudioUi = {
  activeColorTarget: ColorTarget;
  manualStyle: ManualWatermarkStyle;
  overlay: OverlayState;
  page: ToolPage;
  selectedIndex: number;
  stampMap: Record<string, PhotoStamp>;
  textOptions: TextOptions;
};

const DEFAULT_OVERLAY: OverlayState = {
  scale: 1,
  x: 100,
  y: 100,
};

const STUDIO_FILES_KEY = "studio.files.v1";
const STUDIO_UI_KEY = "studio.ui.v1";
const BACKGROUND_INPUT_ID = "tinymark-background-input";
const MARK_INPUT_ID = "tinymark-mark-input";

const DEFAULT_STAMP: PhotoStamp = {
  location: "DALIAN",
  time: "9:28 AM",
};

const DEFAULT_MARK_STYLE: ManualWatermarkStyle = {
  ...getDefaultManualWatermarkStyle(),
  fillOpacity: 0.86,
  outlineColor: { r: 31, g: 45, b: 70 },
  outlineEnabled: true,
  outlineOpacity: 0.75,
  primaryColor: { r: 70, g: 94, b: 136 },
  secondaryColor: { r: 70, g: 94, b: 136 },
  secondaryOpacity: 0.86,
  shapeMode: "stroke",
  strokeOpacity: 0.75,
  strokeWidth: 20,
  useGradient: false,
};

const DEFAULT_TEXT_OPTIONS: TextOptions = {
  bold: false,
  color: cloneColor(DEFAULT_MANUAL_PRIMARY),
  fontFamily: "serif",
  opacity: 0.75,
  placement: "right",
  size: 36,
};

const TEXT_FONT_OPTIONS: Array<{ label: string; sample: string; value: TextFontFamily }> = [
  { label: "优雅衬线", sample: "A", value: "serif" },
  { label: "现代无衬线", sample: "A", value: "sans" },
  { label: "等宽", sample: "M", value: "mono" },
];

const UPLOAD_ACCEPT = "image/*";

function isLikelyMobileDevice() {
  if (typeof navigator === "undefined") {
    return false;
  }

  return /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(navigator.userAgent);
}

const EXPORT_OPTIONS_BASE: Omit<CompositeOptions, "customX" | "customY" | "opacity" | "scale"> = {
  blendMode: "normal",
  format: "png",
  margin: 0,
  pattern: {
    enabled: false,
    opacity: 0.08,
  },
  position: "custom",
  rotation: 0,
};

const PREVIEW_TEXT_FONT_FAMILY =
  "Cormorant Garamond, Georgia, Times New Roman, serif";
const PREVIEW_TEXT_FONT_FAMILY_SANS =
  "Manrope, PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Noto Sans SC, sans-serif";
const PREVIEW_TEXT_FONT_FAMILY_MONO =
  "IBM Plex Mono, SFMono-Regular, Consolas, Liberation Mono, monospace";

function buildStaticPreviewStyle(strokeWidth: number) {
  return resolveManualVisualStyle({
    ...getDefaultManualWatermarkStyle(),
    fillOpacity: 0,
    outlineColor: { r: 0, g: 0, b: 0 },
    outlineEnabled: true,
    outlineOpacity: 1,
    primaryColor: { r: 0, g: 0, b: 0 },
    secondaryColor: { r: 0, g: 0, b: 0 },
    secondaryOpacity: 0,
    shapeMode: "stroke",
    strokeOpacity: 1,
    strokeWidth: clamp(strokeWidth, 2.2, 6.2),
    useGradient: false,
  });
}

function useElementSize<T extends HTMLElement>() {
  const [node, setNode] = useState<T | null>(null);
  const [size, setSize] = useState<ElementSize>({
    height: 0,
    width: 0,
  });
  const ref = useCallback((element: T | null) => {
    setNode(element);

    if (!element) {
      setSize({
        height: 0,
        width: 0,
      });
      return;
    }

    const rect = element.getBoundingClientRect();
    setSize({
      height: rect.height,
      width: rect.width,
    });
  }, []);

  useEffect(() => {
    if (!node || typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];

      if (!entry) {
        return;
      }

      setSize({
        height: entry.contentRect.height,
        width: entry.contentRect.width,
      });
    });

    observer.observe(node);

    return () => {
      observer.disconnect();
    };
  }, [node]);

  return [ref, size] as const;
}

function revokeUrl(url: string | null | undefined) {
  if (url?.startsWith("blob:")) {
    URL.revokeObjectURL(url);
  }
}

function createId(file: File) {
  return `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 8)}`;
}

function stripExtension(fileName: string) {
  return fileName.replace(/\.[^.]+$/, "") || "tinymark";
}

function buildExportName(name: string, index: number) {
  return `${stripExtension(name)}-mark-${String(index + 1).padStart(2, "0")}.png`;
}

function formatCount(count: number) {
  return count.toString();
}

function readImageDimensions(src: string) {
  return new Promise<{ height: number; width: number }>((resolve, reject) => {
    const image = new window.Image();
    image.decoding = "async";
    image.onload = () =>
      resolve({
        height: image.naturalHeight,
        width: image.naturalWidth,
      });
    image.onerror = () => reject(new Error("读取图片尺寸失败。"));
    image.src = src;
  });
}

async function readImageDimensionsFromFile(file: File, src: string) {
  if ("createImageBitmap" in window) {
    try {
      const bitmap = await createImageBitmap(file);

      try {
        return {
          height: bitmap.height,
          width: bitmap.width,
        };
      } finally {
        bitmap.close();
      }
    } catch {
      return readImageDimensions(src);
    }
  }

  return readImageDimensions(src);
}

function createPreviewUrl(file: File) {
  try {
    return URL.createObjectURL(file);
  } catch {
    return "";
  }
}

function createUploadedImage(file: File, id = createId(file)) {
  const url = createPreviewUrl(file);

  return {
    file,
    height: 1,
    id,
    name: file.name,
    size: file.size,
    url,
    width: 1,
  } satisfies UploadedImage;
}

function persistUploadedImage(image: UploadedImage): PersistedUploadedImage {
  return {
    file: image.file,
    height: image.height,
    id: image.id,
    name: image.name,
    size: image.size,
    width: image.width,
  };
}

function restoreUploadedImage(image: PersistedUploadedImage) {
  return {
    ...createUploadedImage(image.file, image.id),
    height: image.height,
    name: image.name,
    size: image.size,
    width: image.width,
  } satisfies UploadedImage;
}

async function readUploadedImageSize(file: File, url: string) {
  try {
    return await readImageDimensionsFromFile(file, url);
  } catch {
    return null;
  }
}

function readFileDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("读取图片失败。"));
    reader.readAsDataURL(file);
  });
}

async function hydrateUploadedImage(file: File, initialUrl: string) {
  const previewUrl = initialUrl || (await readFileDataUrl(file).catch(() => ""));
  const size = previewUrl ? await readUploadedImageSize(file, previewUrl) : null;

  return {
    size,
    url: previewUrl,
  };
}

function getImportErrorMessage(error: unknown, kind: "mark" | "background") {
  const fallback =
    kind === "mark"
      ? "这个 mark 文件读取失败了，请换一张 JPG、PNG 或 WebP 试试。"
      : "这张图片读取失败了，请换一张 JPG、PNG 或 WebP 试试。";

  if (!(error instanceof Error) || !error.message.trim()) {
    return fallback;
  }

  if (
    error.message.includes("读取图片尺寸失败") ||
    error.message.includes("读取图片失败") ||
    error.message.includes("could not be read")
  ) {
    return fallback;
  }

  return error.message;
}

function getContainedRect(
  containerWidth: number,
  containerHeight: number,
  imageWidth: number,
  imageHeight: number,
) {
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

function getPreviewTextFontFamily(fontFamily: TextFontFamily) {
  switch (fontFamily) {
    case "sans":
      return PREVIEW_TEXT_FONT_FAMILY_SANS;
    case "mono":
      return PREVIEW_TEXT_FONT_FAMILY_MONO;
    case "serif":
    default:
      return PREVIEW_TEXT_FONT_FAMILY;
  }
}

function getTextFont(size: number, bold: boolean, fontFamily: TextFontFamily) {
  return `${bold ? 700 : 500} ${size}px ${getPreviewTextFontFamily(fontFamily)}`;
}

function measurePreviewText(
  textStyle: WatermarkTextStyle,
  size: number,
  fontFamily = textStyle.fontFamily,
) {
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

  context.font = getTextFont(size, textStyle.bold, fontFamily);
  const metrics = context.measureText(textStyle.content);
  const width = Math.max(1, metrics.width);
  const ascent = metrics.actualBoundingBoxAscent || size * 0.74;
  const descent = metrics.actualBoundingBoxDescent || size * 0.22;

  return {
    gap: Math.max(12, Math.round(size * 0.34)),
    height: ascent + descent,
    width,
  };
}

function resolvePreviewTextSize(textStyle: WatermarkTextStyle, targetWidth: number) {
  if (!textStyle.enabled || !textStyle.content.trim() || targetWidth <= 0) {
    return textStyle.size;
  }

  const baseSize = 100;
  const measured = measurePreviewText(textStyle, baseSize);

  if (measured.width <= 0) {
    return textStyle.size;
  }

  return Math.max(10, Math.round((targetWidth / measured.width) * baseSize));
}

function resolvePreviewWatermarkSizing(
  imageWidth: number,
  markAssets: WatermarkAssets,
  overlayScale: number,
  textStyle: WatermarkTextStyle,
) {
  const fontScale = clamp(textStyle.size / DEFAULT_TEXT_OPTIONS.size, 0.5, 2.3);
  const baseTextWidth = imageWidth / 7;
  const scaledBaseTextWidth = baseTextWidth * overlayScale;
  const targetTextWidth = scaledBaseTextWidth * fontScale;
  const targetTileWidth =
    imageWidth * 0.2 * overlayScale + Math.max(0, targetTextWidth - scaledBaseTextWidth);
  const resolvedTextStyle = {
    ...textStyle,
    size: resolvePreviewTextSize(textStyle, targetTextWidth),
  };
  const textMetrics = measurePreviewText(resolvedTextStyle, resolvedTextStyle.size);
  const sideText =
    resolvedTextStyle.enabled &&
    resolvedTextStyle.content.trim() &&
    resolvedTextStyle.placement !== "overlay";
  const graphicWidth = sideText
    ? Math.max(12, targetTileWidth - textMetrics.gap - textMetrics.width)
    : Math.max(12, targetTileWidth);
  const graphicHeight = Math.max(
    1,
    (graphicWidth / Math.max(markAssets.width, 1)) * markAssets.height,
  );

  return {
    graphicHeight,
    graphicWidth,
    textStyle: resolvedTextStyle,
  };
}

function measurePreviewTextTile(
  graphicWidth: number,
  graphicHeight: number,
  textStyle: WatermarkTextStyle,
) {
  if (!textStyle.enabled || !textStyle.content.trim()) {
    return {
      height: graphicHeight,
      width: graphicWidth,
    };
  }

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");

  if (!context) {
    return {
      height: graphicHeight,
      width: graphicWidth,
    };
  }

  context.font = getTextFont(textStyle.size, textStyle.bold, textStyle.fontFamily);
  const metrics = context.measureText(textStyle.content);
  const textWidth = Math.max(1, metrics.width);
  const ascent = metrics.actualBoundingBoxAscent || textStyle.size * 0.74;
  const descent = metrics.actualBoundingBoxDescent || textStyle.size * 0.22;
  const textHeight = ascent + descent;
  const gap = Math.max(12, Math.round(textStyle.size * 0.34));

  if (textStyle.placement === "overlay") {
    return {
      height: Math.max(graphicHeight, textHeight),
      width: Math.max(graphicWidth, textWidth),
    };
  }

  return {
    height: Math.max(graphicHeight, textHeight),
    width: graphicWidth + gap + textWidth,
  };
}

function getPreviewMarkLayout(
  stageSize: ElementSize,
  background: UploadedImage | null,
  markAssets: WatermarkAssets | null,
  overlay: OverlayState,
  textStyle: WatermarkTextStyle,
): PreviewTileLayout | null {
  if (!background || !markAssets || stageSize.width <= 0 || stageSize.height <= 0) {
    return null;
  }

  const imageRect = getContainedRect(
    stageSize.width,
    stageSize.height,
    background.width,
    background.height,
  );
  const resolved = resolvePreviewWatermarkSizing(
    imageRect.width,
    markAssets,
    overlay.scale,
    textStyle,
  );
  let graphicWidth = resolved.graphicWidth;
  let graphicHeight = resolved.graphicHeight;
  let scaledTextStyle = resolved.textStyle;
  let tile = measurePreviewTextTile(graphicWidth, graphicHeight, scaledTextStyle);
  const fitRatio = Math.min(
    1,
    (imageRect.width * 0.56) / Math.max(tile.width, 1),
    (imageRect.height * 0.48) / Math.max(tile.height, 1),
  );

  graphicWidth = Math.max(1, graphicWidth * fitRatio);
  graphicHeight = Math.max(1, graphicHeight * fitRatio);
  scaledTextStyle = {
    ...textStyle,
    size: Math.max(10, Math.round(scaledTextStyle.size * fitRatio)),
  };
  tile = measurePreviewTextTile(graphicWidth, graphicHeight, scaledTextStyle);

  const maxX = Math.max(0, imageRect.width - tile.width);
  const maxY = Math.max(0, imageRect.height - tile.height);

  return {
    graphicHeight,
    graphicWidth,
    height: tile.height,
    imageRect,
    left: imageRect.left + (maxX * overlay.x) / 100,
    maxX,
    maxY,
    textPlacement: textStyle.placement,
    textSize: scaledTextStyle.size,
    top: imageRect.top + (maxY * overlay.y) / 100,
    width: tile.width,
  };
}

async function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new window.Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("读取图片失败。"));
    image.src = src;
  });
}

async function sampleBottomRightColor(src: string): Promise<RgbColor | null> {
  const image = await loadImage(src);
  const canvas = document.createElement("canvas");
  canvas.width = 48;
  canvas.height = 48;
  const context = canvas.getContext("2d");

  if (!context) {
    return null;
  }

  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const sampleWidth = 14;
  const sampleHeight = 14;
  const offsetX = canvas.width - sampleWidth;
  const offsetY = canvas.height - sampleHeight;
  const { data } = context.getImageData(offsetX, offsetY, sampleWidth, sampleHeight);
  let totalR = 0;
  let totalG = 0;
  let totalB = 0;
  let count = 0;

  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3];

    if (alpha < 16) {
      continue;
    }

    totalR += data[index];
    totalG += data[index + 1];
    totalB += data[index + 2];
    count += 1;
  }

  if (count === 0) {
    return null;
  }

  return {
    b: Math.round(totalB / count),
    g: Math.round(totalG / count),
    r: Math.round(totalR / count),
  };
}

function selectContrastingColor(palette: RgbColor[], target: RgbColor | null, fallback: RgbColor) {
  if (palette.length === 0) {
    return cloneColor(fallback);
  }

  if (!target) {
    return cloneColor(palette[0]);
  }

  return cloneColor(
    palette.reduce((best, color) =>
      colorDistance(color, target) > colorDistance(best, target) ? color : best,
    ),
  );
}

function selectFillColor(palette: RgbColor[], outline: RgbColor, fallback: RgbColor) {
  const picked =
    palette.find((color) => colorDistance(color, outline) > 18) ??
    palette.find((color) => colorDistance(color, fallback) > 8) ??
    palette[0] ??
    fallback;

  return cloneColor(picked);
}

function selectSecondaryGradientColor(
  palette: RgbColor[],
  primary: RgbColor,
  fallback: RgbColor,
) {
  const picked =
    palette.find((color) => colorDistance(color, primary) > 18) ??
    palette.find((color) => colorDistance(color, fallback) > 8) ??
    fallback;

  return cloneColor(picked);
}

async function buildPhotoStamp(file: File): Promise<PhotoStamp> {
  try {
    const { extractPhotoStampInfo } = await import("@/lib/photo-metadata");
    const info = await extractPhotoStampInfo(file);

    return {
      location: info.location?.trim() || DEFAULT_STAMP.location,
      time: info.time?.trim() || DEFAULT_STAMP.time,
    };
  } catch {
    return { ...DEFAULT_STAMP };
  }
}

function buildTextStyle(stamp: PhotoStamp, options: TextOptions): WatermarkTextStyle {
  const time = stamp.time.trim();
  const location = stamp.location.trim();
  const parts = [time, location].filter(Boolean);

  return {
    ...options,
    content: parts.join(" "),
    enabled: parts.length > 0,
  };
}

function normalizeManualStyle(
  style: Partial<ManualWatermarkStyle> | ManualWatermarkStyle | null | undefined,
): ManualWatermarkStyle {
  return {
    ...DEFAULT_MARK_STYLE,
    ...style,
  };
}

function normalizeTextOptions(
  options: Partial<TextOptions> | TextOptions | null | undefined,
): TextOptions {
  return {
    ...DEFAULT_TEXT_OPTIONS,
    ...options,
  };
}

function shouldUsePreciseCutout(settings: ReturnType<typeof readTinymarkSettings>) {
  return settings.advancedMode;
}

function getGestureCenter(points: PointerPoint[]) {
  if (points.length === 0) {
    return { x: 0, y: 0 };
  }

  const total = points.reduce(
    (result, point) => ({
      x: result.x + point.x,
      y: result.y + point.y,
    }),
    { x: 0, y: 0 },
  );

  return {
    x: total.x / points.length,
    y: total.y / points.length,
  };
}

function getGestureDistance(points: PointerPoint[]) {
  if (points.length < 2) {
    return null;
  }

  return Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
}

export function WatermarkStudio() {
  const gestureStateRef = useRef<GestureState | null>(null);
  const styleSeededRef = useRef(false);
  const sessionReadyRef = useRef(false);
  const backgroundUrlMapRef = useRef<Map<string, string>>(new Map());
  const [stageRef, stageSize] = useElementSize<HTMLDivElement>();
  const [page, setPage] = useState<ToolPage>("mark");
  const [markSource, setMarkSource] = useState<UploadedImage | null>(null);
  const [backgroundImages, setBackgroundImages] = useState<UploadedImage[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [markGeometry, setMarkGeometry] = useState<WatermarkGeometry | null>(null);
  const [markPreviewAssets, setMarkPreviewAssets] = useState<WatermarkAssets | null>(null);
  const [markAssets, setMarkAssets] = useState<WatermarkAssets | null>(null);
  const [isProcessingMark, setIsProcessingMark] = useState(false);
  const [overlay, setOverlay] = useState<OverlayState>(DEFAULT_OVERLAY);
  const [statusText, setStatusText] = useState("请选择 mark 和图片。");
  const [errorText, setErrorText] = useState("");
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState("尚未导出");
  const [recommendedColors, setRecommendedColors] = useState<RgbColor[]>([]);
  const [activeColorTarget, setActiveColorTarget] = useState<ColorTarget>("outline");
  const [manualStyle, setManualStyle] = useState<ManualWatermarkStyle>(DEFAULT_MARK_STYLE);
  const [textOptions, setTextOptions] = useState<TextOptions>(DEFAULT_TEXT_OPTIONS);
  const [stampMap, setStampMap] = useState<Record<string, PhotoStamp>>({});
  const [settings] = useState(readTinymarkSettings);

  const selectedBackground = backgroundImages[selectedIndex] ?? null;
  const currentStamp = selectedBackground
    ? stampMap[selectedBackground.id] ?? DEFAULT_STAMP
    : DEFAULT_STAMP;
  const currentTextStyle = useMemo(
    () => buildTextStyle(currentStamp, textOptions),
    [currentStamp, textOptions],
  );
  const previewLayout = useMemo(
    () => getPreviewMarkLayout(stageSize, selectedBackground, markAssets, overlay, currentTextStyle),
    [currentTextStyle, markAssets, overlay, selectedBackground, stageSize],
  );
  const visualStyle = useMemo(() => resolveManualVisualStyle(manualStyle), [manualStyle]);
  const activeColorValue = useMemo(() => {
    if (activeColorTarget === "outline") {
      return rgbToHex(manualStyle.outlineColor);
    }

    if (activeColorTarget === "fill") {
      return rgbToHex(manualStyle.primaryColor);
    }

    return rgbToHex(textOptions.color);
  }, [activeColorTarget, manualStyle.outlineColor, manualStyle.primaryColor, textOptions.color]);

  useEffect(() => {
    let cancelled = false;

    Promise.all([
      loadProjectSessionValue<PersistedStudioFiles>(STUDIO_FILES_KEY),
      loadProjectSessionValue<PersistedStudioUi>(STUDIO_UI_KEY),
    ])
      .then(([storedFiles, storedUi]) => {
        if (cancelled) {
          return;
        }

        const restoredBackgrounds = storedFiles?.backgroundImages.map(restoreUploadedImage) ?? [];
        const restoredGeometry = storedFiles?.markGeometry ?? null;

        if (restoredBackgrounds.length > 0) {
          setBackgroundImages(restoredBackgrounds);
        }

        if (restoredGeometry) {
          setMarkGeometry(restoredGeometry);
        }

        if (storedUi) {
          setActiveColorTarget(storedUi.activeColorTarget);
          setManualStyle(normalizeManualStyle(storedUi.manualStyle));
          setOverlay(storedUi.overlay);
          setSelectedIndex(
            clamp(storedUi.selectedIndex, 0, Math.max(0, restoredBackgrounds.length - 1)),
          );
          setStampMap(storedUi.stampMap);
          setTextOptions(normalizeTextOptions(storedUi.textOptions));
          setPage(
            storedUi.page === "apply" && restoredGeometry && restoredBackgrounds.length > 0
              ? "apply"
              : "mark",
          );
        }

        if (restoredGeometry || restoredBackgrounds.length > 0) {
          styleSeededRef.current = true;
          setStatusText("已恢复上次进度。");
        }

        sessionReadyRef.current = true;
      })
      .catch(() => {
        sessionReadyRef.current = true;
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!sessionReadyRef.current) {
      return;
    }

    if (!markGeometry && backgroundImages.length === 0) {
      removeProjectSessionValue(STUDIO_FILES_KEY).catch(() => {});
      return;
    }

    const timeout = window.setTimeout(() => {
      saveProjectSessionValue<PersistedStudioFiles>(STUDIO_FILES_KEY, {
        backgroundImages: backgroundImages.map(persistUploadedImage),
        markGeometry,
      }).catch(() => {});
    }, 180);

    return () => {
      window.clearTimeout(timeout);
    };
  }, [backgroundImages, markGeometry]);

  useEffect(() => {
    if (!sessionReadyRef.current) {
      return;
    }

    if (!markGeometry && backgroundImages.length === 0) {
      removeProjectSessionValue(STUDIO_UI_KEY).catch(() => {});
      return;
    }

    const timeout = window.setTimeout(() => {
      saveProjectSessionValue<PersistedStudioUi>(STUDIO_UI_KEY, {
        activeColorTarget,
        manualStyle,
        overlay,
        page,
        selectedIndex,
        stampMap,
        textOptions,
      }).catch(() => {});
    }, 180);

    return () => {
      window.clearTimeout(timeout);
    };
  }, [
    activeColorTarget,
    backgroundImages.length,
    manualStyle,
    markGeometry,
    overlay,
    page,
    selectedIndex,
    stampMap,
    textOptions,
  ]);

  useEffect(() => {
    setSelectedIndex((current) => clamp(current, 0, Math.max(0, backgroundImages.length - 1)));

    if (page === "apply" && backgroundImages.length === 0) {
      setPage("mark");
    }
  }, [backgroundImages.length, page]);

  useEffect(() => {
    const nextUrlMap = new Map(backgroundImages.map((image) => [image.id, image.url]));
    const previousUrlMap = backgroundUrlMapRef.current;

    previousUrlMap.forEach((url, id) => {
      const nextUrl = nextUrlMap.get(id);

      if (!nextUrl || nextUrl !== url) {
        revokeUrl(url);
      }
    });

    backgroundUrlMapRef.current = nextUrlMap;
  }, [backgroundImages]);

  useEffect(() => {
    return () => {
      backgroundUrlMapRef.current.forEach((url) => {
        revokeUrl(url);
      });
      backgroundUrlMapRef.current.clear();
    };
  }, []);

  useEffect(() => {
    return () => {
      revokeUrl(markSource?.url);
    };
  }, [markSource?.url]);

  useEffect(() => {
    return () => {
      revokeUrl(markPreviewAssets?.pngUrl);
    };
  }, [markPreviewAssets?.pngUrl]);

  useEffect(() => {
    return () => {
      revokeUrl(markAssets?.pngUrl);
    };
  }, [markAssets?.pngUrl]);

  useEffect(() => {
    if (!markSource) {
      setMarkGeometry(null);
      setMarkPreviewAssets((current) => {
        revokeUrl(current?.pngUrl);
        return null;
      });
      setMarkAssets((current) => {
        revokeUrl(current?.pngUrl);
        return null;
      });
      return;
    }

    let cancelled = false;
    const currentMarkSource = markSource;
    const usePreciseCutout = shouldUsePreciseCutout(settings);
    setIsProcessingMark(true);
    setErrorText("");
    setStatusText(usePreciseCutout ? "正在精确抠图..." : "正在生成 mark...");

    async function run() {
      try {
        const [{ createWatermarkGeometry }, markProcessing] = await Promise.all([
          import("@/lib/watermark-geometry"),
          import("@/lib/mark-processing"),
        ]);
        const transparentBlob = usePreciseCutout
          ? await markProcessing.refineMarkCutoutBlob(
              await markProcessing.requestApiCutout(
                currentMarkSource.file,
                settings.removeBgApiKey,
              ),
              { feather: 3, strength: 58, threshold: 26 },
            )
          : await markProcessing.processMarkSource(currentMarkSource.file, "local", {
              feather: 3,
              strength: 58,
              threshold: 26,
            });
        const nextGeometry = await createWatermarkGeometry(transparentBlob);

        if (cancelled) {
          return;
        }

        setMarkGeometry(nextGeometry);
        setStatusText("mark 已生成。");
      } catch (error) {
        if (cancelled) {
          return;
        }

        const message =
          !usePreciseCutout && isLikelyMobileDevice()
            ? "手机端本地抠图兼容性有限，建议到设置页开启高级模式并填写 remove.bg API Key。"
            : error instanceof Error
              ? error.message
              : "mark 生成失败，请更换图片后重试。";
        setErrorText(message);
        setStatusText("mark 生成失败。");
      } finally {
        if (!cancelled) {
          setIsProcessingMark(false);
        }
      }
    }

    run().catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [markSource, settings]);

  useEffect(() => {
    if (!markGeometry) {
      return;
    }

    let cancelled = false;

    import("@/lib/watermark-render")
      .then(({ renderWatermarkVariant }) =>
        renderWatermarkVariant(
          markGeometry,
          buildStaticPreviewStyle(markGeometry.strokeWidth),
          {
            graphicPadding: Math.max(16, Math.ceil(markGeometry.strokeWidth)),
          },
        ),
      )
      .then((nextAssets) => {
        if (cancelled) {
          revokeUrl(nextAssets.pngUrl);
          return;
        }

        setMarkPreviewAssets((current) => {
          revokeUrl(current?.pngUrl);
          return nextAssets;
        });
      })
      .catch((error) => {
        if (!cancelled) {
          setErrorText(error instanceof Error ? error.message : "mark 预览生成失败。");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [markGeometry]);

  useEffect(() => {
    if (!markGeometry) {
      return;
    }

    let cancelled = false;

    import("@/lib/watermark-render")
      .then(({ renderWatermarkVariant }) => renderWatermarkVariant(markGeometry, visualStyle))
      .then((nextAssets) => {
        if (cancelled) {
          revokeUrl(nextAssets.pngUrl);
          return;
        }

        setMarkAssets((current) => {
          revokeUrl(current?.pngUrl);
          return nextAssets;
        });
      })
      .catch((error) => {
        if (!cancelled) {
          setErrorText(error instanceof Error ? error.message : "mark 渲染失败。");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [markGeometry, visualStyle]);

  useEffect(() => {
    if (!selectedBackground) {
      setRecommendedColors([]);
      return;
    }

    let cancelled = false;

    Promise.all([
      import("@/lib/image-analysis")
        .then(({ extractDominantColorsFromImage }) =>
          extractDominantColorsFromImage(selectedBackground.url),
        )
        .catch(() => []),
      sampleBottomRightColor(selectedBackground.url).catch(() => null),
    ])
      .then(([colors, cornerColor]) => {
        if (cancelled) {
          return;
        }

        setRecommendedColors(colors);

        if (styleSeededRef.current || colors.length === 0) {
          return;
        }

        const outlineColor = selectContrastingColor(
          colors,
          cornerColor,
          DEFAULT_MARK_STYLE.outlineColor,
        );
        const fillColor = selectFillColor(colors, outlineColor, DEFAULT_MARK_STYLE.primaryColor);
        const secondaryColor =
          colors.find((color) => colorDistance(color, fillColor) > 10) ?? fillColor;

        setManualStyle((current) => ({
          ...current,
          outlineColor,
          primaryColor: fillColor,
          secondaryColor: cloneColor(secondaryColor),
        }));
        setTextOptions((current) => ({
          ...current,
          color: cloneColor(outlineColor),
        }));
        styleSeededRef.current = true;
      })
      .catch(() => {
        if (!cancelled) {
          setRecommendedColors([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedBackground]);

  function resetGestureBaseline(pointers: Map<number, PointerPoint>) {
    const points = [...pointers.values()];
    const center = getGestureCenter(points);

    gestureStateRef.current = {
      pointers,
      startCenterX: center.x,
      startCenterY: center.y,
      startDistance: getGestureDistance(points),
      startScale: overlay.scale,
      startX: overlay.x,
      startY: overlay.y,
    };
  }

  async function handleMarkSelect(file: File | null) {
    if (!file) {
      return;
    }

    try {
      setStatusText("正在读取 mark...");
      const nextMark = createUploadedImage(file);
      styleSeededRef.current = false;
      setManualStyle(DEFAULT_MARK_STYLE);
      setTextOptions(DEFAULT_TEXT_OPTIONS);
      setOverlay(DEFAULT_OVERLAY);
      setIsProcessingMark(true);
      setErrorText("");
      setMarkGeometry(null);
      setMarkPreviewAssets((current) => {
        revokeUrl(current?.pngUrl);
        return null;
      });
      setMarkAssets((current) => {
        revokeUrl(current?.pngUrl);
        return null;
      });
      setMarkSource((current) => {
        revokeUrl(current?.url);
        return nextMark;
      });
      setPage("mark");
      setStatusText(shouldUsePreciseCutout(settings) ? "正在精确抠图..." : "正在生成 mark...");

      hydrateUploadedImage(file, nextMark.url)
        .then(({ size, url }) => {
          setMarkSource((current) =>
            current?.id === nextMark.id
              ? {
                  ...current,
                  height: size?.height ?? current.height,
                  url: url || current.url,
                  width: size?.width ?? current.width,
                }
              : current,
          );
        })
        .catch(() => {});
    } catch (error) {
      setErrorText(getImportErrorMessage(error, "mark"));
      setStatusText("mark 导入失败。");
    }
  }

  async function handleBackgroundSelect(files: File[]) {
    if (files.length === 0) {
      return;
    }

    try {
      setStatusText(`正在导入 ${formatCount(files.length)} 张图片...`);
      const items = files.map((file) => createUploadedImage(file));
      const nextCount = backgroundImages.length + items.length;

      setErrorText("");
      setBackgroundImages((current) => [...current, ...items]);
      setStampMap((current) => {
        const next = { ...current };

        items.forEach((item) => {
          next[item.id] = DEFAULT_STAMP;
        });

        return next;
      });
      setSelectedIndex(0);
      setStatusText(`已导入 ${formatCount(nextCount)} 张图片`);

      Promise.all(
        items.map(async (item) => ({
          hydrated: await hydrateUploadedImage(item.file, item.url),
          id: item.id,
          stamp: await buildPhotoStamp(item.file),
        })),
      )
        .then((results) => {
          setBackgroundImages((current) =>
            current.map((image) => {
              const matched = results.find((result) => result.id === image.id);

              if (!matched) {
                return image;
              }

              return {
                ...image,
                height: matched.hydrated.size?.height ?? image.height,
                url: matched.hydrated.url || image.url,
                width: matched.hydrated.size?.width ?? image.width,
              };
            }),
          );
          setStampMap((current) => {
            const next = { ...current };

            results.forEach(({ id, stamp }) => {
              next[id] = stamp;
            });

            return next;
          });
        })
        .catch(() => {});
    } catch (error) {
      setErrorText(getImportErrorMessage(error, "background"));
      setStatusText("图片导入失败");
    }
  }

  function handleOverlayPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    const current = gestureStateRef.current?.pointers ?? new Map<number, PointerPoint>();
    const pointers = new Map(current);
    pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    event.currentTarget.setPointerCapture(event.pointerId);
    resetGestureBaseline(pointers);
  }

  function handleOverlayPointerMove(event: React.PointerEvent<HTMLButtonElement>) {
    if (!selectedBackground || !markAssets) {
      return;
    }

    const current = gestureStateRef.current;

    if (!current || !current.pointers.has(event.pointerId)) {
      return;
    }

    const pointers = new Map(current.pointers);
    pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    const points = [...pointers.values()];

    if (points.length === 0) {
      return;
    }

    const center = getGestureCenter(points);
    const distance = getGestureDistance(points);
    let nextScale = current.startScale;

    if (distance !== null && current.startDistance) {
      nextScale = clamp(current.startScale * (distance / current.startDistance), 0.3, 2.2);
    }

    const nextLayout = getPreviewMarkLayout(
      stageSize,
      selectedBackground,
      markAssets,
      {
        scale: nextScale,
        x: current.startX,
        y: current.startY,
      },
      currentTextStyle,
    );

    if (!nextLayout) {
      return;
    }

    const deltaX = center.x - current.startCenterX;
    const deltaY = center.y - current.startCenterY;
    const nextX =
      nextLayout.maxX <= 0
        ? current.startX
        : current.startX + (deltaX / nextLayout.maxX) * 100;
    const nextY =
      nextLayout.maxY <= 0
        ? current.startY
        : current.startY + (deltaY / nextLayout.maxY) * 100;

    gestureStateRef.current = {
      ...current,
      pointers,
    };
    setOverlay({
      scale: nextScale,
      x: clamp(nextX, 0, 100),
      y: clamp(nextY, 0, 100),
    });
  }

  function handleOverlayPointerEnd(event: React.PointerEvent<HTMLButtonElement>) {
    const current = gestureStateRef.current;

    if (!current) {
      return;
    }

    const pointers = new Map(current.pointers);
    pointers.delete(event.pointerId);

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (pointers.size === 0) {
      gestureStateRef.current = null;
      return;
    }

    resetGestureBaseline(pointers);
  }

  function goToApplyPage() {
    if (backgroundImages.length === 0 && !markAssets) {
      setErrorText("请先添加图片并生成 mark。");
      return;
    }

    if (backgroundImages.length === 0) {
      setErrorText("请先添加图片。");
      return;
    }

    if (!markAssets) {
      setErrorText("请先选择并生成 mark。");
      return;
    }

    setPage("apply");
  }

  function goToPreviousBackground() {
    setSelectedIndex((current) => clamp(current - 1, 0, Math.max(0, backgroundImages.length - 1)));
  }

  function goToNextBackground() {
    setSelectedIndex((current) => clamp(current + 1, 0, Math.max(0, backgroundImages.length - 1)));
  }

  function updateCurrentStamp(partial: Partial<PhotoStamp>) {
    if (!selectedBackground) {
      return;
    }

    setStampMap((current) => ({
      ...current,
      [selectedBackground.id]: {
        ...(current[selectedBackground.id] ?? DEFAULT_STAMP),
        ...partial,
      },
    }));
  }

  function updateBackgroundSize(id: string, width: number, height: number) {
    if (width <= 0 || height <= 0) {
      return;
    }

    setBackgroundImages((current) =>
      current.map((image) =>
        image.id === id && (image.width !== width || image.height !== height)
          ? {
              ...image,
              height,
              width,
            }
          : image,
      ),
    );
  }

  function removeBackgroundImage(id: string) {
    const currentIndex = backgroundImages.findIndex((image) => image.id === id);

    if (currentIndex < 0) {
      return;
    }

    const nextImages = backgroundImages.filter((image) => image.id !== id);

    setBackgroundImages(nextImages);
    setStampMap((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    setSelectedIndex((current) => {
      if (nextImages.length === 0) {
        return 0;
      }

      if (current > currentIndex) {
        return current - 1;
      }

      if (current === currentIndex) {
        return Math.min(current, nextImages.length - 1);
      }

      return current;
    });

    if (nextImages.length === 0) {
      setStatusText("已移除全部图片。");
      return;
    }

    setStatusText(`已移除 1 张图片，还剩 ${formatCount(nextImages.length)} 张。`);
  }

  function updateActiveColor(color: RgbColor) {
    if (activeColorTarget === "outline") {
      setManualStyle((current) => ({
        ...current,
        outlineColor: cloneColor(color),
      }));
      return;
    }

    if (activeColorTarget === "fill") {
      setManualStyle((current) => ({
        ...current,
        primaryColor: cloneColor(color),
      }));
      return;
    }

    setTextOptions((current) => ({
      ...current,
      color: cloneColor(color),
    }));
  }

  function resetFileInputValue(event: React.MouseEvent<HTMLInputElement>) {
    event.currentTarget.value = "";
  }

  function handleBackgroundInputChange(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);

    if (files.length === 0) {
      return;
    }

    setStatusText(`已选中 ${formatCount(files.length)} 张图片`);
    handleBackgroundSelect(files).catch(() => {});
  }

  function handleMarkInputChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = Array.from(event.currentTarget.files ?? [])[0] ?? null;

    if (!file) {
      return;
    }

    setStatusText(`已选择 mark：${file.name}`);
    handleMarkSelect(file).catch(() => {});
  }

  async function handleExport() {
    if (!markAssets || !selectedBackground || isExporting) {
      return;
    }

    setIsExporting(true);
    setErrorText("");

    try {
      const { composeWatermarkOnBackground, downloadBlob } = await import(
        "@/lib/watermark-render"
      );
      setExportProgress("正在保存当前图片...");

      const result = await composeWatermarkOnBackground(
        selectedBackground.url,
        markAssets,
        buildTextStyle(stampMap[selectedBackground.id] ?? DEFAULT_STAMP, textOptions),
        {
          ...EXPORT_OPTIONS_BASE,
          customX: overlay.x,
          customY: overlay.y,
          opacity: 1,
          scale: overlay.scale,
        },
      );

      downloadBlob(buildExportName(selectedBackground.name, selectedIndex), result.blob);
      revokeUrl(result.url);

      const doneMessage = "当前图片已保存。";
      setExportProgress(doneMessage);
      setStatusText(doneMessage);
    } catch (error) {
      const message = error instanceof Error ? error.message : "保存失败，请稍后再试。";
      setErrorText(message);
      setExportProgress("保存失败。");
      setStatusText("保存失败。");
    } finally {
      setIsExporting(false);
    }
  }

  return (
    <main className={styles.app}>
      <div className={styles.shell}>
        {errorText ? <div className={styles.errorBar}>{errorText}</div> : null}

        {page === "mark" ? (
          <section className={styles.page}>
            <input
              accept={UPLOAD_ACCEPT}
              className={styles.fileInput}
              id={BACKGROUND_INPUT_ID}
              multiple
              onChange={handleBackgroundInputChange}
              onClick={resetFileInputValue}
              type="file"
            />
            <input
              accept={UPLOAD_ACCEPT}
              className={styles.fileInput}
              id={MARK_INPUT_ID}
              onChange={handleMarkInputChange}
              onClick={resetFileInputValue}
              type="file"
            />

            <header className={styles.topRow}>
              <div className={styles.topTitle}>
                <span className={styles.topTitleText}>
                  <span>tiny</span>
                  <span className={styles.topTitleMark}>mark</span>
                </span>
              </div>
              <div className={styles.topActions}>
                <Link className={styles.topActionLink} href="/settings">
                  设置
                </Link>
              </div>
            </header>

            <div className={styles.backgroundTray}>
              <label className={styles.backgroundAddButton} htmlFor={BACKGROUND_INPUT_ID}>
                <span className={styles.backgroundAddIcon}>+</span>
                <span className={styles.backgroundAddText}>添加图片</span>
              </label>

              {backgroundImages.length > 0
                ? backgroundImages.map((image, index) => (
                    <div
                      key={image.id}
                      className={styles.backgroundChip}
                      data-active={String(index === selectedIndex)}
                    >
                      <button
                        className={styles.backgroundChipButton}
                        type="button"
                        onClick={() => setSelectedIndex(index)}
                      >
                        <span className={styles.backgroundChipThumb}>
                          <img alt={image.name} className={styles.containImage} src={image.url} />
                        </span>
                        <span className={styles.backgroundChipName}>{image.name}</span>
                      </button>
                      <button
                        aria-label={`移除 ${image.name}`}
                        className={styles.backgroundChipRemove}
                        type="button"
                        onClick={() => removeBackgroundImage(image.id)}
                      >
                        ×
                      </button>
                    </div>
                  ))
                : (
                  <span className={styles.backgroundTrayHint}>添加后的图片会显示在这里</span>
                )}
            </div>

            <div className={styles.heroStage}>
              <span className={styles.heroStageLabel}>MARK 预览</span>
              <div className={styles.markStageInner}>
                {markPreviewAssets?.pngUrl ? (
                  <img alt="生成后的 mark" className={styles.containImage} src={markPreviewAssets.pngUrl} />
                ) : isProcessingMark ? (
                  <span className={styles.stageHint}>正在生成 mark...</span>
                ) : (
                  <label className={styles.markAddButton} htmlFor={MARK_INPUT_ID}>
                    <span className={styles.emptyButtonIcon}>+</span>
                    <span className={styles.emptyUploaderTitle}>添加 mark</span>
                  </label>
                )}
              </div>
            </div>

            <footer className={styles.bottomBar}>
              <span className={styles.statusLine}>{statusText}</span>
              <div className={styles.actions}>
                <label
                  className={styles.secondaryButton}
                  data-disabled={String(!markSource && !markGeometry)}
                  htmlFor={MARK_INPUT_ID}
                  onClick={(event) => {
                    if (!markSource && !markGeometry) {
                      event.preventDefault();
                      return;
                    }

                    setErrorText("");
                    setStatusText("请选择新的 mark，当前图片会保留。");
                  }}
                >
                  重新选择
                </label>
                <button
                  className={styles.primaryButton}
                  disabled={!markAssets || backgroundImages.length === 0}
                  type="button"
                  onClick={goToApplyPage}
                >
                  继续
                </button>
              </div>
            </footer>
          </section>
        ) : (
          <section className={styles.page}>
            <header className={styles.applyHeader}>
              <button
                className={styles.ghostButton}
                type="button"
                onClick={() => setPage("mark")}
              >
                返回
              </button>
              <span className={styles.applyTitle}>应用</span>
              <span className={styles.previewCount}>
                {backgroundImages.length > 0
                  ? `${selectedIndex + 1} / ${backgroundImages.length}`
                  : "0 / 0"}
              </span>
            </header>

            <div className={styles.previewStage}>
              {selectedBackground ? (
                <div className={styles.slide}>
                  <div ref={stageRef} className={styles.slideSurface}>
                    <img
                      alt={selectedBackground.name}
                      className={styles.containImage}
                      src={selectedBackground.url}
                      onLoad={(event) => {
                        updateBackgroundSize(
                          selectedBackground.id,
                          event.currentTarget.naturalWidth,
                          event.currentTarget.naturalHeight,
                        );
                      }}
                    />
                    {previewLayout ? (
                      <button
                        className={styles.markOverlay}
                        style={{
                          height: `${previewLayout.height}px`,
                          left: `${previewLayout.left}px`,
                          top: `${previewLayout.top}px`,
                          width: `${previewLayout.width}px`,
                        }}
                        type="button"
                        onPointerCancel={handleOverlayPointerEnd}
                        onPointerDown={handleOverlayPointerDown}
                        onPointerMove={handleOverlayPointerMove}
                        onPointerUp={handleOverlayPointerEnd}
                      >
                        <div
                          className={styles.overlayTile}
                          data-placement={previewLayout.textPlacement}
                        >
                          {currentTextStyle.enabled && currentTextStyle.placement === "left" ? (
                            <span
                              className={styles.overlayText}
                              style={{
                                color: rgbToHex(currentTextStyle.color),
                                fontFamily: getPreviewTextFontFamily(currentTextStyle.fontFamily),
                                fontSize: `${previewLayout.textSize}px`,
                                fontWeight: currentTextStyle.bold ? 700 : 500,
                                opacity: currentTextStyle.opacity,
                              }}
                            >
                              {currentTextStyle.content}
                            </span>
                          ) : null}

                          <img
                            alt="叠加 mark"
                            className={styles.overlayGraphic}
                            src={markAssets?.pngUrl ?? ""}
                            style={{
                              height: `${previewLayout.graphicHeight}px`,
                              width: `${previewLayout.graphicWidth}px`,
                            }}
                          />

                          {currentTextStyle.enabled && currentTextStyle.placement === "right" ? (
                            <span
                              className={styles.overlayText}
                              style={{
                                color: rgbToHex(currentTextStyle.color),
                                fontFamily: getPreviewTextFontFamily(currentTextStyle.fontFamily),
                                fontSize: `${previewLayout.textSize}px`,
                                fontWeight: currentTextStyle.bold ? 700 : 500,
                                opacity: currentTextStyle.opacity,
                              }}
                            >
                              {currentTextStyle.content}
                            </span>
                          ) : null}

                          {currentTextStyle.enabled && currentTextStyle.placement === "overlay" ? (
                            <span
                              className={styles.overlayTextOverlay}
                              style={{
                                color: rgbToHex(currentTextStyle.color),
                                fontFamily: getPreviewTextFontFamily(currentTextStyle.fontFamily),
                                fontSize: `${previewLayout.textSize}px`,
                                fontWeight: currentTextStyle.bold ? 700 : 500,
                                opacity: currentTextStyle.opacity,
                              }}
                            >
                              {currentTextStyle.content}
                            </span>
                          ) : null}
                        </div>
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className={styles.slide}>
                  <div className={styles.slideSurface}>
                    <span className={styles.stageHint}>先导入图片</span>
                  </div>
                </div>
              )}
            </div>

            {backgroundImages.length > 1 ? (
              <div className={styles.previewNav}>
                <button
                  aria-label="上一张图片"
                  className={styles.previewNavButton}
                  disabled={selectedIndex === 0}
                  type="button"
                  onClick={goToPreviousBackground}
                >
                  ←
                </button>
                <span className={styles.previewNavStatus}>
                  {selectedIndex + 1} / {backgroundImages.length}
                </span>
                <button
                  aria-label="下一张图片"
                  className={styles.previewNavButton}
                  disabled={selectedIndex === backgroundImages.length - 1}
                  type="button"
                  onClick={goToNextBackground}
                >
                  →
                </button>
              </div>
            ) : null}

            <section className={styles.controlStrip}>
              <div className={styles.panelCard}>
                <div className={styles.panelCardHead}>
                  <span className={styles.sectionHeading}>叠加大小</span>
                </div>
                <div className={styles.panelCardBody}>
                  <label className={styles.controlRow}>
                    <span>大小</span>
                    <input
                      max={180}
                      min={30}
                      step={1}
                      type="range"
                      value={Math.round(overlay.scale * 100)}
                      onChange={(event) =>
                        setOverlay((current) => ({
                          ...current,
                          scale: Number(event.target.value) / 100,
                        }))
                      }
                    />
                    <strong>{`${Math.round(overlay.scale * 100)}%`}</strong>
                  </label>
                </div>
              </div>

              <div className={styles.panelCard}>
                <div className={styles.panelCardHead}>
                  <span className={styles.sectionHeading}>颜色与形态</span>
                </div>
                <div className={styles.panelCardBody}>
                  <div className={styles.segmented}>
                    <button
                      className={
                        manualStyle.shapeMode === "stroke" ? styles.segmentActive : styles.segment
                      }
                      type="button"
                      onClick={() =>
                        setManualStyle((current) => ({
                          ...current,
                          outlineEnabled: true,
                          shapeMode: "stroke",
                          strokeWidth: Math.max(current.strokeWidth, 1),
                          useGradient: false,
                        }))
                      }
                    >
                      空心
                    </button>
                    <button
                      className={
                        manualStyle.shapeMode === "fill" && !manualStyle.useGradient
                          ? styles.segmentActive
                          : styles.segment
                      }
                      type="button"
                      onClick={() =>
                        setManualStyle((current) => ({
                          ...current,
                          shapeMode: "fill",
                          useGradient: false,
                        }))
                      }
                    >
                      填充
                    </button>
                    <button
                      className={
                        manualStyle.shapeMode === "fill" && manualStyle.useGradient
                          ? styles.segmentActive
                          : styles.segment
                      }
                      type="button"
                      onClick={() =>
                        setManualStyle((current) => ({
                          ...current,
                          secondaryColor: current.useGradient
                            ? current.secondaryColor
                            : selectSecondaryGradientColor(
                                recommendedColors,
                                current.primaryColor,
                                current.secondaryColor,
                              ),
                          shapeMode: "fill",
                          useGradient: true,
                        }))
                      }
                    >
                      渐变
                    </button>
                  </div>

                  <div className={styles.sectionHeading}>推荐色</div>
                  <div className={styles.swatchRow}>
                    {recommendedColors.length > 0 ? (
                      recommendedColors.map((color, index) => (
                        <button
                          key={`${color.r}-${color.g}-${color.b}-${index}`}
                          className={styles.swatch}
                          style={{ backgroundColor: rgbToHex(color) }}
                          type="button"
                          onClick={() => updateActiveColor(color)}
                        />
                      ))
                    ) : (
                      <span className={styles.emptyHint}>选中图片后会出现推荐色</span>
                    )}
                  </div>

                  <div className={styles.segmented}>
                    <button
                      className={activeColorTarget === "outline" ? styles.segmentActive : styles.segment}
                      type="button"
                      onClick={() => setActiveColorTarget("outline")}
                    >
                      边框
                    </button>
                    <button
                      className={activeColorTarget === "fill" ? styles.segmentActive : styles.segment}
                      type="button"
                      onClick={() => setActiveColorTarget("fill")}
                    >
                      内容
                    </button>
                    <button
                      className={activeColorTarget === "text" ? styles.segmentActive : styles.segment}
                      type="button"
                      onClick={() => setActiveColorTarget("text")}
                    >
                      文字
                    </button>
                  </div>

                  <label className={styles.colorRow}>
                    <span className={styles.colorRowLabel}>
                      {activeColorTarget === "fill" && manualStyle.useGradient ? "主色" : "颜色"}
                    </span>
                    <input
                      className={styles.colorPicker}
                      type="color"
                      value={activeColorValue}
                      onChange={(event) => updateActiveColor(hexToRgb(event.target.value))}
                    />
                  </label>

                  {activeColorTarget === "outline" ? (
                    <>
                      <label className={styles.controlRow}>
                        <span>透明</span>
                        <input
                          max={100}
                          min={0}
                          step={1}
                          type="range"
                          value={Math.round(
                            (manualStyle.shapeMode === "stroke"
                              ? manualStyle.strokeOpacity
                              : manualStyle.outlineOpacity) * 100,
                          )}
                          onChange={(event) => {
                            const next = Number(event.target.value) / 100;
                            setManualStyle((current) => ({
                              ...current,
                              outlineOpacity: next,
                              strokeOpacity: next,
                            }));
                          }}
                        />
                        <strong>{`${Math.round(
                          (manualStyle.shapeMode === "stroke"
                            ? manualStyle.strokeOpacity
                            : manualStyle.outlineOpacity) * 100,
                        )}%`}</strong>
                      </label>

                      <label className={styles.controlRow}>
                        <span>粗细</span>
                        <input
                          max={30}
                          min={0}
                          step={0.1}
                          type="range"
                          value={manualStyle.strokeWidth}
                          onChange={(event) =>
                            setManualStyle((current) => ({
                              ...current,
                              outlineEnabled: Number(event.target.value) > 0,
                              strokeWidth: Number(event.target.value),
                            }))
                          }
                        />
                        <strong>{`${manualStyle.strokeWidth.toFixed(1)}px`}</strong>
                      </label>
                    </>
                  ) : null}

                  {activeColorTarget === "fill" ? (
                    <>
                      {manualStyle.useGradient ? (
                        <label className={styles.colorRow}>
                          <span className={styles.colorRowLabel}>副色</span>
                          <input
                            className={styles.colorPicker}
                            type="color"
                            value={rgbToHex(manualStyle.secondaryColor)}
                            onChange={(event) =>
                              setManualStyle((current) => ({
                                ...current,
                                secondaryColor: hexToRgb(event.target.value),
                              }))
                            }
                          />
                        </label>
                      ) : null}

                      <label className={styles.controlRow}>
                        <span>透明</span>
                        <input
                          max={100}
                          min={0}
                          step={1}
                          type="range"
                          value={Math.round(manualStyle.fillOpacity * 100)}
                          onChange={(event) =>
                            setManualStyle((current) => ({
                              ...current,
                              fillOpacity: Number(event.target.value) / 100,
                            }))
                          }
                        />
                        <strong>{`${Math.round(manualStyle.fillOpacity * 100)}%`}</strong>
                      </label>
                    </>
                  ) : null}

                  {activeColorTarget === "text" ? (
                    <>
                      <div className={styles.textInputs}>
                        <input
                          className={styles.miniInput}
                          placeholder="时间"
                          value={currentStamp.time}
                          onChange={(event) => updateCurrentStamp({ time: event.target.value })}
                        />
                        <input
                          className={styles.miniInput}
                          placeholder="地点"
                          value={currentStamp.location}
                          onChange={(event) => updateCurrentStamp({ location: event.target.value })}
                        />
                      </div>

                      <label className={styles.controlRow}>
                        <span>透明</span>
                        <input
                          max={100}
                          min={0}
                          step={1}
                          type="range"
                          value={Math.round(textOptions.opacity * 100)}
                          onChange={(event) =>
                            setTextOptions((current) => ({
                              ...current,
                              opacity: Number(event.target.value) / 100,
                            }))
                          }
                        />
                        <strong>{`${Math.round(textOptions.opacity * 100)}%`}</strong>
                      </label>

                      <label className={styles.controlRow}>
                        <span>字号</span>
                        <input
                          max={72}
                          min={18}
                          step={1}
                          type="range"
                          value={textOptions.size}
                          onChange={(event) =>
                            setTextOptions((current) => ({
                              ...current,
                              size: Number(event.target.value),
                            }))
                          }
                        />
                        <strong>{`${textOptions.size}px`}</strong>
                      </label>

                      <div className={styles.segmented}>
                        <button
                          className={textOptions.placement === "left" ? styles.segmentActive : styles.segment}
                          type="button"
                          onClick={() =>
                            setTextOptions((current) => ({
                              ...current,
                              placement: "left",
                            }))
                          }
                        >
                          左侧
                        </button>
                        <button
                          className={textOptions.placement === "overlay" ? styles.segmentActive : styles.segment}
                          type="button"
                          onClick={() =>
                            setTextOptions((current) => ({
                              ...current,
                              placement: "overlay",
                            }))
                          }
                        >
                          覆盖
                        </button>
                        <button
                          className={textOptions.placement === "right" ? styles.segmentActive : styles.segment}
                          type="button"
                          onClick={() =>
                            setTextOptions((current) => ({
                              ...current,
                              placement: "right",
                            }))
                          }
                        >
                          右侧
                        </button>
                      </div>

                      <div className={styles.textStyleGrid}>
                        <div className={`${styles.segmented} ${styles.segmentedTwo}`}>
                          <button
                            className={!textOptions.bold ? styles.segmentActive : styles.segment}
                            type="button"
                            onClick={() =>
                              setTextOptions((current) => ({
                                ...current,
                                bold: false,
                              }))
                            }
                          >
                            常规
                          </button>
                          <button
                            className={textOptions.bold ? styles.segmentActive : styles.segment}
                            type="button"
                            onClick={() =>
                              setTextOptions((current) => ({
                                ...current,
                                bold: true,
                              }))
                            }
                          >
                            加粗
                          </button>
                        </div>

                        <div className={styles.textStyleRow}>
                          <span className={styles.textStyleLabel}>字体</span>
                          <div className={styles.fontButtonRow}>
                            {TEXT_FONT_OPTIONS.map((option) => (
                              <button
                                key={option.value}
                                aria-label={option.label}
                                className={
                                  textOptions.fontFamily === option.value
                                    ? styles.fontButtonActive
                                    : styles.fontButton
                                }
                                title={option.label}
                                type="button"
                                onClick={() =>
                                  setTextOptions((current) => ({
                                    ...current,
                                    fontFamily: option.value,
                                  }))
                                }
                              >
                                <span
                                  className={styles.fontButtonGlyph}
                                  style={{ fontFamily: getPreviewTextFontFamily(option.value) }}
                                >
                                  {option.sample}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    </>
                  ) : null}
                </div>
              </div>
            </section>

            <footer className={styles.bottomBar}>
              <span className={styles.statusLine}>{isExporting ? exportProgress : statusText}</span>
              <div className={`${styles.actions} ${styles.actionsSingle}`}>
                <button
                  className={styles.primaryButton}
                  disabled={!markAssets || !selectedBackground || isExporting}
                  type="button"
                  onClick={() => {
                    handleExport().catch(() => {});
                  }}
                >
                  保存当前
                </button>
              </div>
            </footer>
          </section>
        )}
      </div>
    </main>
  );
}
