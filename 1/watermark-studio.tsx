"use client";
/* eslint-disable @next/next/no-img-element */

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
import { extractDominantColorsFromImage } from "@/lib/image-analysis";
import {
  processMarkSource,
  refineMarkCutoutBlob,
  requestApiCutout,
} from "@/lib/mark-processing";
import { extractPhotoStampInfo } from "@/lib/photo-metadata";
import {
  composeWatermarkOnBackground,
  downloadBlob,
  getDefaultPatternOptions,
  renderWatermarkVariant,
} from "@/lib/watermark-render";
import { readTinymarkSettings } from "@/lib/tinymark-settings";
import type {
  CompositeOptions,
  ManualWatermarkStyle,
  RgbColor,
  WatermarkAssets,
  WatermarkGeometry,
  WatermarkTextStyle,
} from "@/lib/watermark-types";
import { createWatermarkGeometry } from "@/lib/watermark-geometry";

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
  top: number;
  width: number;
};

const DEFAULT_OVERLAY: OverlayState = {
  scale: 1,
  x: 100,
  y: 100,
};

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
  shapeMode: "fill",
  strokeOpacity: 0.75,
  strokeWidth: 2.4,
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

const EXPORT_OPTIONS_BASE: Omit<CompositeOptions, "customX" | "customY" | "opacity" | "scale"> = {
  blendMode: "normal",
  format: "png",
  margin: 0,
  pattern: getDefaultPatternOptions(),
  position: "custom",
  rotation: 0,
};

const PREVIEW_TEXT_FONT_FAMILY =
  "Cormorant Garamond, Georgia, Times New Roman, serif";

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
  if (url) {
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

function sleep(duration: number) {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, duration);
  });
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

async function createUploadedImage(file: File) {
  const url = URL.createObjectURL(file);

  try {
    const size = await readImageDimensions(url);

    return {
      file,
      height: size.height,
      id: createId(file),
      name: file.name,
      size: file.size,
      url,
      width: size.width,
    } satisfies UploadedImage;
  } catch (error) {
    revokeUrl(url);
    throw error;
  }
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

function getTextFont(size: number, bold: boolean) {
  return `${bold ? 700 : 500} ${size}px ${PREVIEW_TEXT_FONT_FAMILY}`;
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

  context.font = getTextFont(textStyle.size, textStyle.bold);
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
  const shortEdge = Math.min(imageRect.width, imageRect.height);
  const targetGraphicWidth = shortEdge * clamp(0.22 * overlay.scale, 0.1, 0.44);
  let graphicScale = targetGraphicWidth / Math.max(markAssets.width, 1);
  let graphicWidth = Math.max(1, markAssets.width * graphicScale);
  let graphicHeight = Math.max(1, markAssets.height * graphicScale);
  let scaledTextStyle = {
    ...textStyle,
    size: Math.max(12, Math.round(textStyle.size * graphicScale)),
  };
  let tile = measurePreviewTextTile(graphicWidth, graphicHeight, scaledTextStyle);
  const fitRatio = Math.min(
    1,
    (imageRect.width * 0.56) / Math.max(tile.width, 1),
    (imageRect.height * 0.48) / Math.max(tile.height, 1),
  );

  graphicScale *= fitRatio;
  graphicWidth = Math.max(1, markAssets.width * graphicScale);
  graphicHeight = Math.max(1, markAssets.height * graphicScale);
  scaledTextStyle = {
    ...textStyle,
    size: Math.max(12, Math.round(textStyle.size * graphicScale)),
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

async function buildPhotoStamp(file: File): Promise<PhotoStamp> {
  try {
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
    content: parts.join(" · "),
    enabled: parts.length > 0,
  };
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
  const markInputRef = useRef<HTMLInputElement>(null);
  const backgroundInputRef = useRef<HTMLInputElement>(null);
  const carouselRef = useRef<HTMLDivElement>(null);
  const gestureStateRef = useRef<GestureState | null>(null);
  const styleSeededRef = useRef(false);
  const [stageRef, stageSize] = useElementSize<HTMLDivElement>();
  const [page, setPage] = useState<ToolPage>("mark");
  const [markSource, setMarkSource] = useState<UploadedImage | null>(null);
  const [backgroundImages, setBackgroundImages] = useState<UploadedImage[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [markGeometry, setMarkGeometry] = useState<WatermarkGeometry | null>(null);
  const [markAssets, setMarkAssets] = useState<WatermarkAssets | null>(null);
  const [isProcessingMark, setIsProcessingMark] = useState(false);
  const [overlay, setOverlay] = useState<OverlayState>(DEFAULT_OVERLAY);
  const [statusText, setStatusText] = useState("导入 mark 和底图后开始。");
  const [errorText, setErrorText] = useState("");
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState("未导出");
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
    return () => {
      revokeUrl(markSource?.url);
    };
  }, [markSource?.url]);

  useEffect(() => {
    return () => {
      revokeUrl(markAssets?.pngUrl);
    };
  }, [markAssets?.pngUrl]);

  useEffect(() => {
    if (!markSource) {
      setMarkGeometry(null);
      setMarkAssets((current) => {
        revokeUrl(current?.pngUrl);
        return null;
      });
      return;
    }

    let cancelled = false;
    const currentMarkSource = markSource;
    setIsProcessingMark(true);
    setErrorText("");
    setStatusText(settings.advancedMode ? "正在生成高级 mark" : "正在生成 mark");

    async function run() {
      try {
        const transparentBlob = settings.advancedMode
          ? await refineMarkCutoutBlob(
              await requestApiCutout(currentMarkSource.file, settings.removeBgApiKey),
              { feather: 3, strength: 58, threshold: 26 },
            )
          : await processMarkSource(currentMarkSource.file, "local", {
              feather: 3,
              strength: 58,
              threshold: 26,
            });
        const nextGeometry = await createWatermarkGeometry(transparentBlob);

        if (cancelled) {
          return;
        }

        setMarkGeometry(nextGeometry);
        setStatusText("mark 已生成");
      } catch (error) {
        if (cancelled) {
          return;
        }

        const message = error instanceof Error ? error.message : "mark 生成失败，请更换图片重试。";
        setErrorText(message);
        setStatusText("mark 生成失败");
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

    renderWatermarkVariant(markGeometry, visualStyle)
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
    if (!carouselRef.current) {
      return;
    }

    const nextLeft = selectedIndex * carouselRef.current.clientWidth;
    carouselRef.current.scrollTo({
      behavior: "smooth",
      left: nextLeft,
    });
  }, [selectedIndex]);

  useEffect(() => {
    if (!selectedBackground) {
      setRecommendedColors([]);
      return;
    }

    let cancelled = false;

    Promise.all([
      extractDominantColorsFromImage(selectedBackground.url).catch(() => []),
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

    const nextMark = await createUploadedImage(file);
    styleSeededRef.current = false;
    setManualStyle(DEFAULT_MARK_STYLE);
    setTextOptions(DEFAULT_TEXT_OPTIONS);
    setOverlay(DEFAULT_OVERLAY);
    setMarkSource((current) => {
      revokeUrl(current?.url);
      return nextMark;
    });
    setPage("mark");
  }

  async function handleBackgroundSelect(list: FileList | null) {
    if (!list || list.length === 0) {
      return;
    }

    const files = Array.from(list);
    const items = await Promise.all(files.map((file) => createUploadedImage(file)));
    const stamps = await Promise.all(items.map((item) => buildPhotoStamp(item.file)));

    setBackgroundImages((current) => [...current, ...items]);
    setStampMap((current) => {
      const next = { ...current };

      items.forEach((item, index) => {
        next[item.id] = stamps[index];
      });

      return next;
    });
    setSelectedIndex(0);
    setStatusText(`已导入 ${formatCount(backgroundImages.length + items.length)} 张底图`);
  }

  function handleCarouselScroll(event: React.UIEvent<HTMLDivElement>) {
    const viewportWidth = event.currentTarget.clientWidth;

    if (viewportWidth <= 0) {
      return;
    }

    const nextIndex = Math.round(event.currentTarget.scrollLeft / viewportWidth);

    if (nextIndex !== selectedIndex) {
      setSelectedIndex(clamp(nextIndex, 0, Math.max(0, backgroundImages.length - 1)));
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
      nextScale = clamp(current.startScale * (distance / current.startDistance), 0.6, 2.2);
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
    if (!markAssets || backgroundImages.length === 0) {
      setErrorText("请先准备好 mark 和底图。");
      return;
    }

    setPage("apply");
  }

  function applyToAll() {
    setStatusText(`当前设置已应用到全部 ${backgroundImages.length} 张底图`);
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
        secondaryColor: current.useGradient ? cloneColor(color) : current.secondaryColor,
      }));
      return;
    }

    setTextOptions((current) => ({
      ...current,
      color: cloneColor(color),
    }));
  }

  async function handleExport() {
    if (!markAssets || backgroundImages.length === 0 || isExporting) {
      return;
    }

    setIsExporting(true);
    setErrorText("");

    try {
      for (const [index, image] of backgroundImages.entries()) {
        setExportProgress(`导出 ${index + 1}/${backgroundImages.length}`);

        const result = await composeWatermarkOnBackground(
          image.url,
          markAssets,
          buildTextStyle(stampMap[image.id] ?? DEFAULT_STAMP, textOptions),
          {
            ...EXPORT_OPTIONS_BASE,
            customX: overlay.x,
            customY: overlay.y,
            opacity: 1,
            scale: overlay.scale,
          },
        );

        downloadBlob(buildExportName(image.name, index), result.blob);
        revokeUrl(result.url);
        await sleep(120);
      }

      setExportProgress(`导出完成，共 ${backgroundImages.length} 张`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "导出失败，请稍后再试。";
      setErrorText(message);
      setExportProgress("导出失败");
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
            <header className={styles.topRow}>
              <div className={styles.markThumb}>
                {markAssets?.pngUrl ? (
                  <img alt="mark 预览" className={styles.containImage} src={markAssets.pngUrl} />
                ) : (
                  <span className={styles.markThumbLabel}>mark</span>
                )}
              </div>
              <div className={styles.topTitle}>
                <span className={styles.topTitleText}>Tinymark</span>
              </div>
              <button
                className={styles.countChip}
                type="button"
                onClick={() => backgroundInputRef.current?.click()}
              >
                {backgroundImages.length > 0
                  ? `底图 ${formatCount(backgroundImages.length)}`
                  : "导入底图"}
              </button>
            </header>

            <div className={styles.heroStage}>
              <span className={styles.heroStageLabel}>Mark Preview</span>
              {markAssets?.pngUrl ? (
                <div className={styles.markStageInner}>
                  <img alt="生成后的 mark" className={styles.containImage} src={markAssets.pngUrl} />
                </div>
              ) : isProcessingMark ? (
                <span className={styles.stageHint}>正在生成 mark...</span>
              ) : (
                <button
                  className={styles.emptyButton}
                  type="button"
                  onClick={() => markInputRef.current?.click()}
                >
                  <span className={styles.emptyButtonIcon}>+</span>
                  选择 mark
                </button>
              )}
            </div>

            <footer className={styles.bottomBar}>
              <span className={styles.statusLine}>{statusText}</span>
              <div className={styles.actions}>
                <button
                  className={styles.secondaryButton}
                  type="button"
                  onClick={() => markInputRef.current?.click()}
                >
                  更换 mark
                </button>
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
                ← 返回
              </button>
              <span className={styles.applyTitle}>Apply</span>
              <span className={styles.previewCount}>
                {backgroundImages.length > 0
                  ? `${selectedIndex + 1} / ${backgroundImages.length}`
                  : "0 / 0"}
              </span>
            </header>

            <div ref={stageRef} className={styles.previewStage}>
              <div
                ref={carouselRef}
                className={styles.carousel}
                onScroll={handleCarouselScroll}
              >
                {backgroundImages.length > 0 ? (
                  backgroundImages.map((image, index) => (
                    <div key={image.id} className={styles.slide}>
                      <div className={styles.slideSurface}>
                        <img alt={image.name} className={styles.containImage} src={image.url} />
                        {previewLayout && index === selectedIndex ? (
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
                              {currentTextStyle.enabled &&
                              currentTextStyle.placement === "left" ? (
                                <span
                                  className={styles.overlayText}
                                  style={{
                                    color: rgbToHex(currentTextStyle.color),
                                    fontSize: `${Math.max(
                                      12,
                                      Math.round(currentTextStyle.size * (previewLayout.graphicWidth / Math.max(markAssets?.width ?? 1, 1))),
                                    )}px`,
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

                              {currentTextStyle.enabled &&
                              currentTextStyle.placement === "right" ? (
                                <span
                                  className={styles.overlayText}
                                  style={{
                                    color: rgbToHex(currentTextStyle.color),
                                    fontSize: `${Math.max(
                                      12,
                                      Math.round(currentTextStyle.size * (previewLayout.graphicWidth / Math.max(markAssets?.width ?? 1, 1))),
                                    )}px`,
                                    fontWeight: currentTextStyle.bold ? 700 : 500,
                                    opacity: currentTextStyle.opacity,
                                  }}
                                >
                                  {currentTextStyle.content}
                                </span>
                              ) : null}

                              {currentTextStyle.enabled &&
                              currentTextStyle.placement === "overlay" ? (
                                <span
                                  className={styles.overlayTextOverlay}
                                  style={{
                                    color: rgbToHex(currentTextStyle.color),
                                    fontSize: `${Math.max(
                                      12,
                                      Math.round(currentTextStyle.size * (previewLayout.graphicWidth / Math.max(markAssets?.width ?? 1, 1))),
                                    )}px`,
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
                  ))
                ) : (
                  <div className={styles.slide}>
                    <div className={styles.slideSurface}>
                      <span className={styles.stageHint}>先导入底图</span>
                    </div>
                  </div>
                )}
              </div>
            </div>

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
                      min={60}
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
                  <span className={styles.sectionHeading}>颜色 · 形态</span>
                </div>
                <div className={styles.panelCardBody}>
                <div className={styles.segmented}>
                  <button
                    className={manualStyle.shapeMode === "fill" ? styles.segmentActive : styles.segment}
                    type="button"
                    onClick={() =>
                      setManualStyle((current) => ({
                        ...current,
                        shapeMode: "fill",
                      }))
                    }
                  >
                    填充
                  </button>
                  <button
                    className={manualStyle.shapeMode === "stroke" ? styles.segmentActive : styles.segment}
                    type="button"
                    onClick={() =>
                      setManualStyle((current) => ({
                        ...current,
                        outlineEnabled: true,
                        shapeMode: "stroke",
                        strokeWidth: Math.max(current.strokeWidth, 1),
                      }))
                    }
                  >
                    空心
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
                    <span className={styles.emptyHint}>选中底图后会出现推荐色</span>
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
                  <span className={styles.colorRowLabel}>颜色</span>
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
                        max={10}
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
                        max={58}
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

                    <div className={styles.segmented}>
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
                  </>
                ) : null}
                </div>
              </div>
            </section>

            <footer className={styles.bottomBar}>
              <span className={styles.statusLine}>{isExporting ? exportProgress : statusText}</span>
              <div className={styles.actions}>
                <button className={styles.secondaryButton} type="button" onClick={applyToAll}>
                  应用到全部
                </button>
                <button
                  className={styles.primaryButton}
                  disabled={!markAssets || backgroundImages.length === 0 || isExporting}
                  type="button"
                  onClick={() => {
                    handleExport().catch(() => {});
                  }}
                >
                  导出
                </button>
              </div>
            </footer>
          </section>
        )}

        <input
          ref={markInputRef}
          accept="image/png,image/jpeg,image/webp"
          hidden
          type="file"
          onChange={(event) => {
            handleMarkSelect(event.target.files?.[0] ?? null).catch(() => {});
            event.currentTarget.value = "";
          }}
        />

        <input
          ref={backgroundInputRef}
          accept="image/png,image/jpeg,image/webp"
          hidden
          multiple
          type="file"
          onChange={(event) => {
            handleBackgroundSelect(event.target.files).catch(() => {});
            event.currentTarget.value = "";
          }}
        />
      </div>
    </main>
  );
}
