export type OverlayPosition =
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right"
  | "center"
  | "custom";

export type WatermarkFormat = "png" | "svg";
export type WatermarkBlendMode =
  | "normal"
  | "multiply"
  | "screen"
  | "overlay"
  | "soft-light";
export type ShapeMode = "stroke" | "fill";
export type GradientDirection = "horizontal" | "vertical";
export type TextPlacement = "left" | "right" | "overlay";
export type TextFontFamily = "serif" | "sans" | "mono";

export type RgbColor = {
  b: number;
  g: number;
  r: number;
};

export type HslColor = {
  h: number;
  l: number;
  s: number;
};

export type Point = {
  x: number;
  y: number;
};

export type ContourPath = {
  closed: boolean;
  points: Point[];
};

export type WatermarkGeometry = {
  height: number;
  paths: ContourPath[];
  signature: string;
  strokeWidth: number;
  subjectArea: number;
  width: number;
};

export type ManualWatermarkStyle = {
  fillOpacity: number;
  gradientDirection: GradientDirection;
  outlineColor: RgbColor;
  outlineEnabled: boolean;
  outlineOpacity: number;
  primaryColor: RgbColor;
  secondaryColor: RgbColor;
  secondaryOpacity: number;
  shapeMode: ShapeMode;
  strokeOpacity: number;
  strokeWidth: number;
  useGradient: boolean;
};

export type WatermarkVisualStyle = {
  fillColor: RgbColor;
  fillOpacity: number;
  gradientDirection: GradientDirection;
  outlineColor: RgbColor;
  outlineEnabled: boolean;
  outlineOpacity: number;
  secondaryColor: RgbColor | null;
  secondaryOpacity: number;
  shapeMode: ShapeMode;
  strokeOpacity: number;
  strokeWidth: number;
  useGradient: boolean;
};

export type WatermarkTextStyle = {
  bold: boolean;
  color: RgbColor;
  content: string;
  enabled: boolean;
  fontFamily: TextFontFamily;
  opacity: number;
  placement: TextPlacement;
  size: number;
};

export type PatternOptions = {
  enabled: boolean;
  opacity: number;
};

export type WatermarkAssets = WatermarkGeometry & {
  pngUrl: string;
  style: WatermarkVisualStyle;
  svgMarkup: string;
};

export type WatermarkRenderOptions = {
  opacity: number;
  scale: number;
};

export type CompositeOptions = WatermarkRenderOptions & {
  blendMode: WatermarkBlendMode;
  customX: number;
  customY: number;
  format: WatermarkFormat;
  margin: number;
  pattern: PatternOptions;
  position: OverlayPosition;
  rotation: number;
};

export type CompositeResult = {
  blob: Blob;
  height: number;
  url: string;
  width: number;
};
