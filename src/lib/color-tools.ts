import type {
  HslColor,
  ManualWatermarkStyle,
  RgbColor,
  WatermarkTextStyle,
  WatermarkVisualStyle,
} from "./watermark-types";

export const OUTLINE_COLOR: RgbColor = { r: 26, g: 24, b: 22 };
export const DEFAULT_MANUAL_PRIMARY: RgbColor = { r: 36, g: 34, b: 32 };
export const DEFAULT_MANUAL_SECONDARY: RgbColor = { r: 162, g: 154, b: 146 };

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function roundChannel(value: number) {
  return Math.round(clamp(value, 0, 255));
}

export function cloneColor(color: RgbColor): RgbColor {
  return {
    b: color.b,
    g: color.g,
    r: color.r,
  };
}

export function normalizeColor(color: RgbColor): RgbColor {
  return {
    b: roundChannel(color.b),
    g: roundChannel(color.g),
    r: roundChannel(color.r),
  };
}

export function rgbToCss(color: RgbColor, alpha = 1) {
  return `rgba(${roundChannel(color.r)}, ${roundChannel(color.g)}, ${roundChannel(
    color.b,
  )}, ${alpha})`;
}

export function rgbToHex(color: RgbColor) {
  return `#${[color.r, color.g, color.b]
    .map((value) => roundChannel(value).toString(16).padStart(2, "0"))
    .join("")}`;
}

export function hexToRgb(hex: string): RgbColor {
  const normalized = hex.replace("#", "");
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

export function rgbToHsl(color: RgbColor): HslColor {
  const r = color.r / 255;
  const g = color.g / 255;
  const b = color.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;

  if (delta === 0) {
    return {
      h: 0,
      l: lightness,
      s: 0,
    };
  }

  const saturation =
    lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);

  let hue = 0;

  switch (max) {
    case r:
      hue = ((g - b) / delta + (g < b ? 6 : 0)) / 6;
      break;
    case g:
      hue = ((b - r) / delta + 2) / 6;
      break;
    default:
      hue = ((r - g) / delta + 4) / 6;
      break;
  }

  return {
    h: hue,
    l: lightness,
    s: saturation,
  };
}

function hueToRgb(p: number, q: number, t: number) {
  let channel = t;

  if (channel < 0) {
    channel += 1;
  }

  if (channel > 1) {
    channel -= 1;
  }

  if (channel < 1 / 6) {
    return p + (q - p) * 6 * channel;
  }

  if (channel < 1 / 2) {
    return q;
  }

  if (channel < 2 / 3) {
    return p + (q - p) * (2 / 3 - channel) * 6;
  }

  return p;
}

export function hslToRgb(color: HslColor): RgbColor {
  if (color.s === 0) {
    const channel = roundChannel(color.l * 255);

    return {
      b: channel,
      g: channel,
      r: channel,
    };
  }

  const q =
    color.l < 0.5
      ? color.l * (1 + color.s)
      : color.l + color.s - color.l * color.s;
  const p = 2 * color.l - q;

  return {
    b: roundChannel(hueToRgb(p, q, color.h - 1 / 3) * 255),
    g: roundChannel(hueToRgb(p, q, color.h) * 255),
    r: roundChannel(hueToRgb(p, q, color.h + 1 / 3) * 255),
  };
}

export function colorDistance(a: RgbColor, b: RgbColor) {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

export function quantizeChannel(channel: number) {
  return clamp(Math.round(channel / 32) * 32, 0, 255);
}

export function getDefaultManualWatermarkStyle(): ManualWatermarkStyle {
  return {
    fillOpacity: 0.75,
    gradientDirection: "horizontal",
    outlineColor: cloneColor(OUTLINE_COLOR),
    outlineEnabled: true,
    outlineOpacity: 0.75,
    primaryColor: cloneColor(DEFAULT_MANUAL_PRIMARY),
    secondaryColor: cloneColor(DEFAULT_MANUAL_SECONDARY),
    secondaryOpacity: 0.75,
    shapeMode: "stroke",
    strokeOpacity: 0.75,
    strokeWidth: 3,
    useGradient: false,
  };
}

export function getDefaultTextStyle(): WatermarkTextStyle {
  return {
    bold: false,
    color: cloneColor(DEFAULT_MANUAL_PRIMARY),
    content: "",
    enabled: true,
    fontFamily: "serif",
    opacity: 0.75,
    placement: "right",
    size: 36,
  };
}

export function resolveManualVisualStyle(style: ManualWatermarkStyle): WatermarkVisualStyle {
  const useGradient = style.useGradient && style.shapeMode === "fill";

  return {
    fillColor: cloneColor(style.primaryColor),
    fillOpacity: style.shapeMode === "fill" ? style.fillOpacity : 0,
    gradientDirection: style.gradientDirection,
    outlineColor: cloneColor(style.outlineColor),
    outlineEnabled: style.shapeMode === "fill" ? style.outlineEnabled : true,
    outlineOpacity: style.outlineOpacity,
    secondaryColor: useGradient ? cloneColor(style.secondaryColor) : null,
    secondaryOpacity: useGradient ? style.secondaryOpacity : 0,
    shapeMode: style.shapeMode,
    strokeOpacity: style.shapeMode === "stroke" ? style.strokeOpacity : 0,
    strokeWidth: style.strokeWidth,
    useGradient,
  };
}
