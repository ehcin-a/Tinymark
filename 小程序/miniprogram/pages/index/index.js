const {
  buildStampText,
  canvasToTempFile,
  chooseImages,
  clamp,
  createMarkFromAlpha,
  drawCanvas,
  extractRecommendedColors,
  getContainedRect,
  getExportSize,
  getFileName,
  getCanvasImageData,
  normalizeHexColor,
  processMarkImage,
  readImageInfo,
  sampleBottomRightColor,
  selectContrastingColor,
  selectFillColor,
  selectSecondaryGradientColor,
  setDataAsync,
} = require("../../utils/tinymark");
const { removeBackgroundWithCloud } = require("../../utils/cloud-cutout");
const { getNavigationMetrics } = require("../../utils/nav");
const { readTinymarkSettings } = require("../../utils/settings");

const DEFAULT_TIME = "9:28 AM";
const DEFAULT_LOCATION = "DALIAN";
const DEFAULT_OUTLINE_COLOR = "#1f2937";
const DEFAULT_FILL_COLOR = "#465e88";
const DEFAULT_SECONDARY_COLOR = "#8fa1bc";
const PREVIEW_RENDER_DEBOUNCE = 28;
const PORTRAIT_MARK_WIDTH_RATIO = 2 / 5;
const LANDSCAPE_MARK_WIDTH_RATIO = 3 / 7;
const DEFAULT_TEXT_SHARE = 2 / 3;
const MARK_MARGIN_RATIO = 0.045;
const MAX_MARK_TILE_WIDTH_RATIO = 0.92;
const MAX_MARK_TILE_HEIGHT_RATIO = 0.62;
const PREVIEW_MAX_CONTOUR_POINTS = 360;

function fontFamilyForMiniProgram(value) {
  switch (value) {
    case "mono":
      return "monospace";
    case "sans":
      return "sans-serif";
    case "serif":
    default:
      return "serif";
  }
}

function estimateTextWidth(text, fontSize) {
  if (!text) {
    return 0;
  }

  let width = 0;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];

    if (character === " ") {
      width += fontSize * 0.28;
      continue;
    }

    if (/[A-Z0-9]/.test(character)) {
      width += fontSize * 0.66;
      continue;
    }

    if (/[a-z]/.test(character)) {
      width += fontSize * 0.58;
      continue;
    }

    if (/[\u4e00-\u9fa5]/.test(character)) {
      width += fontSize * 1;
      continue;
    }

    width += fontSize * 0.42;
  }

  return Math.max(1, width);
}

function smoothstepValue(edge0, edge1, value) {
  const normalized = clamp((value - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return normalized * normalized * (3 - 2 * normalized);
}

function pointDistance(left, right) {
  return Math.hypot(left.x - right.x, left.y - right.y);
}

Page({
  data: {
    activeColorTarget: "outline",
    activeColorValue: DEFAULT_OUTLINE_COLOR,
    analysisCanvasHeight: 1,
    analysisCanvasWidth: 1,
    backgroundImages: [],
    composeCanvasHeight: 1,
    composeCanvasWidth: 1,
    currentPage: "mark",
    fillColor: DEFAULT_FILL_COLOR,
    fillOpacity: 86,
    handDrawCanvasHeight: 360,
    handDrawCanvasWidth: 320,
    handDrawHasSource: false,
    handDrawImageHeight: 1,
    handDrawImageLeft: 0,
    handDrawImageTop: 0,
    handDrawImageWidth: 1,
    handDrawSourcePath: "",
    handDrawStrokeCount: 0,
    handDrawTip: "松手后会自动判断是否闭合",
    handMaskCanvasHeight: 1,
    handMaskCanvasWidth: 1,
    isHandDrawOpen: false,
    fontOptions: [
      { label: "优雅衬线", sample: "A", value: "serif" },
      { label: "现代无衬线", sample: "A", value: "sans" },
      { label: "等宽", sample: "M", value: "mono" },
    ],
    isExportingWatermark: false,
    isProcessingMark: false,
    isSaving: false,
    markCanvasHeight: 1,
    markCanvasWidth: 1,
    markGeometry: null,
    markPreviewPath: "",
    markSourceName: "",
    markSourcePath: "",
    markSupportsFill: true,
    markSize: 100,
    navBarHeight: 44,
    navSideWidth: 88,
    outlineColor: DEFAULT_OUTLINE_COLOR,
    outlineOpacity: 75,
    overlayX: 86,
    overlayY: 88,
    pageStyle: "overflow: auto;",
    previewBackgroundPath: "",
    previewCanvasHeight: 480,
    previewCanvasWidth: 360,
    previewImageHeight: 1,
    previewImageLeft: 0,
    previewImageTop: 0,
    previewImageWidth: 1,
    previewReady: false,
    recommendedColors: [],
    secondaryColor: DEFAULT_SECONDARY_COLOR,
    selectedIndex: 0,
    shapeMode: "stroke",
    statusText: "先添加 mark 和图片。",
    statusBarHeight: 24,
    stickerCanvasHeight: 1,
    stickerCanvasWidth: 1,
    stickerAreaX: 0,
    stickerAreaY: 0,
    stickerLeft: 0,
    stickerTop: 0,
    stickerVisible: false,
    strokeWidth: 20,
    textBold: false,
    textColor: DEFAULT_OUTLINE_COLOR,
    textFont: "serif",
    textLocation: DEFAULT_LOCATION,
    textOpacity: 75,
    textPlacement: "right",
    textSize: 118,
    textTime: DEFAULT_TIME,
  },

  onLoad() {
    const systemInfo = wx.getSystemInfoSync();
    const navMetrics = getNavigationMetrics();
    const shellWidth = Math.min(systemInfo.windowWidth, 430);
    const width = Math.max(292, Math.min(406, shellWidth - 24));
    const height = Math.round(width * 1.08);

    this.setData({
      ...navMetrics,
      previewCanvasHeight: height,
      previewCanvasWidth: width,
    });
    this._styleSeeded = false;
    this._pageReady = false;
    this._previewLayout = null;
    this._previewFastGeometry = null;
    this._previewFastGeometrySignature = "";
    this._previewRenderQueued = false;
    this._previewRenderTimer = null;
    this._previewRendering = false;
    this._renderToken = 0;
    this._stickerRenderKey = "";
    this._colorRefreshToken = "";
    this._handDrawCurrent = [];
    this._handDrawInfo = null;
    this._handDrawLastPoint = null;
    this._handDrawRect = null;
    this._handDrawRenderTimer = null;
    this._handDrawStrokes = [];
  },

  onReady() {
    this._pageReady = true;
    this.queuePreviewRender(0);
  },

  onUnload() {
    this.cancelPreviewRender();
  },

  async continueToApply() {
    if (!this.data.markGeometry) {
      wx.showToast({
        icon: "none",
        title: "请先选择 mark",
      });
      return;
    }

    await setDataAsync(this, {
      currentPage: "apply",
      previewBackgroundPath: "",
      previewReady: false,
      stickerAreaX: 0,
      stickerAreaY: 0,
      stickerVisible: false,
      statusText: this.data.backgroundImages.length
        ? "调整效果后保存当前图片，或单独导出水印 PNG。"
        : "调整水印后可直接导出透明 PNG。",
    });
    this._stickerRenderKey = "";
    await new Promise((resolve) => {
      if (typeof wx.nextTick === "function") {
        wx.nextTick(resolve);
      } else {
        setTimeout(resolve, 16);
      }
    });
    this.cancelPreviewRender();
    this.queuePreviewRender(0);
  },

  backToMark() {
    this.cancelPreviewRender();
    this._previewLayout = null;
    this._stickerRenderKey = "";
    this.setData({
      currentPage: "mark",
      previewBackgroundPath: "",
      previewReady: false,
      stickerAreaX: 0,
      stickerAreaY: 0,
      stickerVisible: false,
      statusText: this.data.markGeometry ? "确认 mark 后继续。" : "先选择 mark。",
    });
    this.syncPageScrollLock(false);
  },

  async openHandDrawEntry() {
    if (this.data.isProcessingMark) {
      return;
    }

    if (this.data.markSourcePath) {
      await this.openHandDrawMark();
      return;
    }

    await this.startBlankHandDraw();
  },

  getSelectedImage() {
    return this.data.backgroundImages[this.data.selectedIndex] || null;
  },

  syncPageScrollLock(handDrawOpen = this.data.isHandDrawOpen) {
    const pageStyle = handDrawOpen ? "overflow: hidden; height: 100vh;" : "overflow: auto;";

    if (this.data.pageStyle === pageStyle) {
      return;
    }

    this.setData({
      pageStyle,
    });
  },

  stopTouchMove() {},

  lockApplyScroll() {
    if (this.data.currentPage !== "apply") {
      return;
    }

    this.syncPageScrollLock(true);
  },

  unlockApplyScroll() {
    if (this.data.currentPage !== "apply") {
      return;
    }

    this.syncPageScrollLock(false);
  },

  cancelPreviewRender() {
    if (this._previewRenderTimer) {
      clearTimeout(this._previewRenderTimer);
      this._previewRenderTimer = null;
    }

    this._previewRenderQueued = false;
    this._renderToken = (this._renderToken || 0) + 1;
  },

  queuePreviewRender(delay = PREVIEW_RENDER_DEBOUNCE) {
    if (!this._pageReady || this.data.currentPage !== "apply") {
      return;
    }

    this._previewRenderQueued = true;

    if (this._previewRenderTimer) {
      clearTimeout(this._previewRenderTimer);
    }

    this._previewRenderTimer = setTimeout(() => {
      this._previewRenderTimer = null;
      this.flushPreviewRenderQueue();
    }, Math.max(0, delay));
  },

  async flushPreviewRenderQueue() {
    if (!this._previewRenderQueued || this._previewRendering) {
      return;
    }

    this._previewRenderQueued = false;
    this._previewRendering = true;

    try {
      await this.renderPreview();
    } finally {
      this._previewRendering = false;
      if (this._previewRenderQueued) {
        this.queuePreviewRender(16);
      }
    }
  },

  getStickerRects() {
    return new Promise((resolve) => {
      wx.createSelectorQuery()
        .in(this)
        .select("#previewStickerArea")
        .boundingClientRect()
        .select("#previewStickerMovable")
        .boundingClientRect()
        .exec((rects) => {
          const [areaRect, stickerRect] = rects || [];
          resolve(areaRect && stickerRect ? { areaRect, stickerRect } : null);
        });
    });
  },

  async handleStickerTouchEnd() {
    this.unlockApplyScroll();
    const layout = this._previewLayout;

    if (!layout) {
      return;
    }

    await new Promise((resolve) => {
      if (typeof wx.nextTick === "function") {
        wx.nextTick(resolve);
      } else {
        setTimeout(resolve, 16);
      }
    });

    const rects = await this.getStickerRects();
    const rawX = rects ? rects.stickerRect.left - rects.areaRect.left : this.data.stickerAreaX;
    const rawY = rects ? rects.stickerRect.top - rects.areaRect.top : this.data.stickerAreaY;
    const x = clamp(Number(rawX) || 0, 0, layout.maxX);
    const y = clamp(Number(rawY) || 0, 0, layout.maxY);
    const overlayX = layout.maxX > 0 ? Number(((x / layout.maxX) * 100).toFixed(2)) : 0;
    const overlayY = layout.maxY > 0 ? Number(((y / layout.maxY) * 100).toFixed(2)) : 0;
    const nextLayout = {
      ...layout,
      left: layout.imageRect.left + x,
      top: layout.imageRect.top + y,
    };

    this._previewLayout = nextLayout;
    this.setData({
      overlayX,
      overlayY,
      stickerAreaX: x,
      stickerAreaY: y,
      stickerLeft: nextLayout.left,
      stickerTop: nextLayout.top,
    });
  },

  getActiveColorByTarget(target) {
    if (target === "fill") {
      return this.data.fillColor;
    }

    if (target === "text") {
      return this.data.textColor;
    }

    return this.data.outlineColor;
  },

  syncActiveColorValue(target) {
    const colorTarget = target || this.data.activeColorTarget;
    this.setData({
      activeColorTarget: colorTarget,
      activeColorValue: this.getActiveColorByTarget(colorTarget),
    });
  },

  setColorByTarget(target, colorHex) {
    const normalized = normalizeHexColor(colorHex, this.getActiveColorByTarget(target));

    if (target === "fill") {
      this.setData({
        activeColorValue: normalized,
        fillColor: normalized,
      });
      return;
    }

    if (target === "text") {
      this.setData({
        activeColorValue: normalized,
        textColor: normalized,
      });
      return;
    }

    this.setData({
      activeColorValue: normalized,
      outlineColor: normalized,
    });
  },

  async chooseMark() {
    try {
      const files = await chooseImages(1);

      if (!files.length) {
        return;
      }

      const sourcePath = files[0].tempFilePath;

      this._styleSeeded = false;
      this._previewFastGeometry = null;
      this._previewFastGeometrySignature = "";
      this._stickerRenderKey = "";
      await setDataAsync(this, {
        currentPage: "mark",
        isHandDrawOpen: false,
        isProcessingMark: true,
        markGeometry: null,
        markPreviewPath: "",
        markSourceName: getFileName(sourcePath),
        markSourcePath: sourcePath,
        markSupportsFill: true,
        outlineColor: DEFAULT_OUTLINE_COLOR,
        outlineOpacity: 75,
        shapeMode: "stroke",
        statusText: "正在生成 mark...",
        strokeWidth: 20,
        textColor: DEFAULT_OUTLINE_COLOR,
      });
      this.syncActiveColorValue("outline");

      const settings = readTinymarkSettings();
      const hasCloudCutoutConfig = Boolean(
        settings.advancedMode &&
          (settings.u2netpServiceUrl.trim() || settings.removeBgApiKey.trim()),
      );
      let cutoutPath = sourcePath;
      let providerText = "本地";

      if (settings.advancedMode) {
        if (hasCloudCutoutConfig) {
          this.setData({
            statusText: settings.u2netpServiceUrl.trim()
              ? "正在精确抠图..."
              : "正在调用 remove.bg 抠图...",
          });
          try {
            cutoutPath = await removeBackgroundWithCloud(sourcePath, settings);
            providerText = settings.u2netpServiceUrl.trim() ? "精确" : "remove.bg";
          } catch (cloudError) {
            console.warn("精确抠图失败，已回退本地生成。", cloudError);
            this.setData({
              statusText: "精确抠图失败，正在用本地快速生成...",
            });
            cutoutPath = sourcePath;
            providerText = "本地";
          }
        } else {
          this.setData({
            statusText: "精确抠图未配置，正在用本地快速生成...",
          });
        }
      }

      const markMeta = await processMarkImage(this, cutoutPath, {
        precise: settings.advancedMode && cutoutPath !== sourcePath,
      });

      this.setData({
        isProcessingMark: false,
        markGeometry: markMeta.geometry,
        markPreviewPath: markMeta.tempFilePath,
        markSourceName: markMeta.name,
        markSourcePath: sourcePath,
        markSupportsFill: markMeta.geometry.supportsFill !== false,
        statusText: `${providerText} mark 已生成，确认后继续。`,
      });
    } catch (error) {
      const message = (error && error.message) || "mark 图片读取失败";
      this.setData({
        isProcessingMark: false,
        statusText: message,
      });
      wx.showToast({
        icon: "none",
        title: message,
      });
    }
  },

  async startBlankHandDraw() {
    this._styleSeeded = false;
    await setDataAsync(this, {
      isProcessingMark: false,
      markGeometry: null,
      markPreviewPath: "",
      markSourceName: "",
      markSourcePath: "",
      markSupportsFill: true,
      outlineColor: DEFAULT_OUTLINE_COLOR,
      outlineOpacity: 75,
      shapeMode: "stroke",
      statusText: "直接手绘，闭合会生成形状，开放路径会保留线条。",
      strokeWidth: 20,
      textColor: DEFAULT_OUTLINE_COLOR,
    });
    this.syncActiveColorValue("outline");
    await this.openHandDrawMark();
  },

  async openHandDrawMark() {
    const sourcePath = this.data.markSourcePath || "";
    const systemInfo = wx.getSystemInfoSync();
    const shellWidth = Math.min(systemInfo.windowWidth, 430);
    const width = Math.max(200, shellWidth - 56);
    const height = Math.round(width * 1.02);
    let sourceInfo = null;
    let imageRect = { height, left: 0, top: 0, width };

    if (sourcePath) {
      sourceInfo = await readImageInfo(sourcePath);
      imageRect = getContainedRect(width, height, sourceInfo.width, sourceInfo.height);
    }

    this._handDrawCurrent = [];
    this._handDrawInfo = {
      canvasHeight: height,
      canvasWidth: width,
      imageRect,
      sourceHeight: sourceInfo ? sourceInfo.height : 0,
      sourcePath,
      sourceWidth: sourceInfo ? sourceInfo.width : 0,
    };
    this._handDrawLastPoint = null;
    if (this._handDrawRenderTimer) {
      clearTimeout(this._handDrawRenderTimer);
      this._handDrawRenderTimer = null;
    }
    this._handDrawStrokes = [];

    await setDataAsync(this, {
      handDrawCanvasHeight: height,
      handDrawCanvasWidth: width,
      handDrawHasSource: Boolean(sourcePath),
      handDrawImageHeight: imageRect.height,
      handDrawImageLeft: imageRect.left,
      handDrawImageTop: imageRect.top,
      handDrawImageWidth: imageRect.width,
      handDrawSourcePath: sourcePath,
      handDrawStrokeCount: 0,
      handDrawTip: sourcePath
        ? "一笔圈出要保留的区域，闭合后只在圈内抠图"
        : "直接一笔画出形状，收口就会按闭合处理",
      isHandDrawOpen: true,
    });
    this.syncPageScrollLock(true);

    wx.nextTick(() => {
      this.refreshHandDrawRect();
      this.renderHandDrawCanvas();
    });
  },

  refreshHandDrawRect() {
    wx.createSelectorQuery()
      .in(this)
      .select("#handDrawCanvas")
      .boundingClientRect((rect) => {
        this._handDrawRect = rect || null;
      })
      .exec();
  },

  closeHandDrawMark() {
    this._handDrawCurrent = [];
    this._handDrawInfo = null;
    this._handDrawLastPoint = null;
    this._handDrawStrokes = [];
    if (this._handDrawRenderTimer) {
      clearTimeout(this._handDrawRenderTimer);
      this._handDrawRenderTimer = null;
    }
    this.setData({
      handDrawSourcePath: "",
      handDrawStrokeCount: 0,
      isHandDrawOpen: false,
    });
    this.syncPageScrollLock(false);
  },

  getHandDrawPoint(event) {
    const touch = (event.touches && event.touches[0]) || (event.changedTouches && event.changedTouches[0]);
    const rect = this._handDrawRect;
    const width = this.data.handDrawCanvasWidth;
    const height = this.data.handDrawCanvasHeight;

    if (!touch) {
      return null;
    }

    let x = Number.isFinite(touch.x) ? touch.x : NaN;
    let y = Number.isFinite(touch.y) ? touch.y : NaN;
    const hasCanvasLocalPoint = Number.isFinite(x) && Number.isFinite(y);

    if (hasCanvasLocalPoint && x >= 0 && y >= 0 && x <= width && y <= height) {
      return {
        x: clamp(x, 0, width),
        y: clamp(y, 0, height),
      };
    }

    x = Number.isFinite(touch.clientX) ? touch.clientX : touch.pageX;
    y = Number.isFinite(touch.clientY) ? touch.clientY : touch.pageY;

    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return null;
    }

    if (
      !rect ||
      !Number.isFinite(rect.left) ||
      !Number.isFinite(rect.top) ||
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      this.refreshHandDrawRect();
      return null;
    }

    x = ((x - rect.left) / rect.width) * width;
    y = ((y - rect.top) / rect.height) * height;

    return {
      x: clamp(x, 0, width),
      y: clamp(y, 0, height),
    };
  },

  smoothHandDrawInput(point) {
    const last = this._handDrawLastPoint;

    if (!last) {
      this._handDrawLastPoint = point;
      return point;
    }

    const smoothed = {
      x: last.x * 0.28 + point.x * 0.72,
      y: last.y * 0.28 + point.y * 0.72,
    };

    this._handDrawLastPoint = smoothed;
    return smoothed;
  },

  scheduleHandDrawRender(immediate = false) {
    if (immediate) {
      if (this._handDrawRenderTimer) {
        clearTimeout(this._handDrawRenderTimer);
        this._handDrawRenderTimer = null;
      }
      this.renderHandDrawCanvas();
      return;
    }

    if (this._handDrawRenderTimer) {
      return;
    }

    this._handDrawRenderTimer = setTimeout(() => {
      this._handDrawRenderTimer = null;
      this.renderHandDrawCanvas();
    }, 16);
  },

  handleHandDrawStart(event) {
    const point = this.getHandDrawPoint(event);

    if (!point) {
      return;
    }

    this._handDrawStrokes = [];
    this._handDrawLastPoint = point;
    this._handDrawCurrent = [point];
    this.setData({
      handDrawStrokeCount: 1,
    });
    this.scheduleHandDrawRender(true);
  },

  handleHandDrawMove(event) {
    const rawPoint = this.getHandDrawPoint(event);
    const current = this._handDrawCurrent;

    if (!rawPoint || !current.length) {
      return;
    }

    const point = this.smoothHandDrawInput(rawPoint);

    if (pointDistance(point, current[current.length - 1]) < 2.2) {
      return;
    }

    current.push(point);
    this.scheduleHandDrawRender();
  },

  handleHandDrawEnd() {
    if (this._handDrawCurrent.length >= 2) {
      this._handDrawStrokes = [this._handDrawCurrent.slice()];
    }

    this._handDrawCurrent = [];
    this._handDrawLastPoint = null;
    this.setData({
      handDrawStrokeCount: this._handDrawStrokes.length ? 1 : 0,
    });
    this.scheduleHandDrawRender(true);
  },

  undoHandDraw() {
    if (!this._handDrawStrokes.length && !this._handDrawCurrent.length) {
      this.closeHandDrawMark();
      return;
    }

    this._handDrawCurrent = [];
    this._handDrawLastPoint = null;
    this._handDrawStrokes = [];

    this.setData({
      handDrawStrokeCount: 0,
    });
    this.scheduleHandDrawRender(true);
  },

  getHandDrawPoints() {
    if (this._handDrawCurrent.length) {
      return this._handDrawCurrent.slice();
    }

    if (this._handDrawStrokes.length) {
      return this._handDrawStrokes[0].slice();
    }

    return [];
  },

  getHandDrawBounds(points) {
    if (!points.length) {
      return null;
    }

    let left = points[0].x;
    let right = points[0].x;
    let top = points[0].y;
    let bottom = points[0].y;

    points.forEach((point) => {
      left = Math.min(left, point.x);
      right = Math.max(right, point.x);
      top = Math.min(top, point.y);
      bottom = Math.max(bottom, point.y);
    });

    return {
      bottom,
      height: Math.max(1, bottom - top),
      left,
      right,
      top,
      width: Math.max(1, right - left),
    };
  },

  getHandDrawPathLength(points) {
    let total = 0;

    for (let index = 1; index < points.length; index += 1) {
      total += pointDistance(points[index - 1], points[index]);
    }

    return total;
  },

  isHandDrawClosed(points) {
    if (points.length < 4) {
      return false;
    }

    const bounds = this.getHandDrawBounds(points);

    if (!bounds) {
      return false;
    }

    const threshold = clamp(Math.max(bounds.width, bounds.height) * 0.08, 12, 28);
    return (
      this.getHandDrawPathLength(points) >= threshold * 2 &&
      pointDistance(points[0], points[points.length - 1]) <= threshold
    );
  },

  simplifyHandDrawPoints(points, closed) {
    if (!points.length) {
      return [];
    }

    const bounds = this.getHandDrawBounds(points);
    const minGap = clamp((Math.max(bounds.width, bounds.height) || 1) / 90, 1.4, 6);
    const simplified = [points[0]];

    for (let index = 1; index < points.length; index += 1) {
      const point = points[index];

      if (pointDistance(point, simplified[simplified.length - 1]) < minGap) {
        continue;
      }

      simplified.push(point);
    }

    if (closed && simplified.length) {
      const first = simplified[0];
      const last = simplified[simplified.length - 1];

      if (pointDistance(first, last) <= minGap) {
        simplified[simplified.length - 1] = {
          x: first.x,
          y: first.y,
        };
      } else {
        simplified.push({
          x: first.x,
          y: first.y,
        });
      }
    }

    return simplified;
  },

  smoothHandDrawPathPoints(points, closed, iterations = 1) {
    const usable = closed ? points.slice(0, -1) : points.slice();

    if (usable.length < 3) {
      return points.slice();
    }

    let working = usable;

    for (let iteration = 0; iteration < iterations; iteration += 1) {
      const next = [];
      const limit = closed ? working.length : working.length - 1;

      if (!closed) {
        next.push(working[0]);
      }

      for (let index = 0; index < limit; index += 1) {
        const current = working[index];
        const following = working[(index + 1) % working.length];

        next.push({
          x: current.x * 0.72 + following.x * 0.28,
          y: current.y * 0.72 + following.y * 0.28,
        });
        next.push({
          x: current.x * 0.28 + following.x * 0.72,
          y: current.y * 0.28 + following.y * 0.72,
        });
      }

      if (!closed) {
        next.push(working[working.length - 1]);
      }

      working = next;
    }

    return closed ? working.concat(working[0]) : working;
  },

  getHandDrawPolygonArea(points) {
    let area = 0;

    for (let index = 0; index < points.length - 1; index += 1) {
      area += points[index].x * points[index + 1].y;
      area -= points[index + 1].x * points[index].y;
    }

    return Math.abs(area / 2);
  },

  buildHandDrawSignature(points, closed) {
    let hash = closed ? 2166136261 : 1315423911;

    points.forEach((point, index) => {
      hash ^= Math.round(point.x * 10) + index;
      hash = Math.imul(hash, 16777619);
      hash ^= Math.round(point.y * 10) + index * 17;
      hash = Math.imul(hash, 16777619);
    });

    return `hand-${closed ? "closed" : "open"}-${(hash >>> 0).toString(36)}`;
  },

  buildHandDrawGeometry(points, closed) {
    const simplified = this.simplifyHandDrawPoints(points, closed);
    const smoothed = this.smoothHandDrawPathPoints(simplified, closed, 1);
    const rawPoints = closed ? smoothed.slice(0, -1) : smoothed;

    if (rawPoints.length < (closed ? 3 : 2)) {
      throw new Error(closed ? "闭合区域太短，请再画完整一些。" : "线条太短，请再画长一点。");
    }

    const bounds = this.getHandDrawBounds(rawPoints);
    const span = Math.max(bounds.width, bounds.height);
    const padding = Math.max(16, Math.round(span * 0.08));
    const normalizedPoints = rawPoints.map((point) => ({
      x: Number((point.x - bounds.left + padding).toFixed(1)),
      y: Number((point.y - bounds.top + padding).toFixed(1)),
    }));
    const pathPoints = closed
      ? normalizedPoints.concat([
          {
            x: normalizedPoints[0].x,
            y: normalizedPoints[0].y,
          },
        ])
      : normalizedPoints;

    return {
      height: Math.max(1, Math.round(bounds.height + padding * 2)),
      paths: [
        {
          closed,
          points: pathPoints,
        },
      ],
      signature: this.buildHandDrawSignature(pathPoints, closed),
      strokeWidth: clamp(Math.round((span / 180) * 10) / 10, 2.2, 6.4),
      subjectArea: closed ? this.getHandDrawPolygonArea(pathPoints) : 0,
      supportsFill: closed,
      width: Math.max(1, Math.round(bounds.width + padding * 2)),
    };
  },

  async createMarkPreviewFromGeometry(geometry, options = {}) {
    const padding = 16;
    const canvasWidth = geometry.width + padding * 2;
    const canvasHeight = geometry.height + padding * 2;

    await setDataAsync(this, {
      markCanvasHeight: canvasHeight,
      markCanvasWidth: canvasWidth,
    });
    await new Promise((resolve) => {
      if (typeof wx.nextTick === "function") {
        wx.nextTick(resolve);
      } else {
        setTimeout(resolve, 16);
      }
    });

    await drawCanvas(this, "markCanvas", (ctx) => {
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
        this.drawContourPath(ctx, path);
        ctx.setStrokeStyle(DEFAULT_OUTLINE_COLOR);
        ctx.stroke();
      });
    });

    const tempFilePath = await canvasToTempFile(
      this,
      "markCanvas",
      canvasWidth,
      canvasHeight,
      canvasWidth,
      canvasHeight,
    );

    return {
      geometry,
      height: geometry.height,
      name: options.name || "hand-mark",
      sourcePath: options.sourcePath || "",
      tempFilePath,
      width: geometry.width,
    };
  },

  drawHandPath(ctx, points, closePath) {
    if (!points.length) {
      return;
    }

    ctx.beginPath();

    if (points.length < 3 || typeof ctx.quadraticCurveTo !== "function") {
      ctx.moveTo(points[0].x, points[0].y);

      for (let index = 1; index < points.length; index += 1) {
        ctx.lineTo(points[index].x, points[index].y);
      }

      if (closePath) {
        ctx.closePath();
      }
      return;
    }

    const drawPoints = closePath ? points.slice(0, -1) : points;
    ctx.moveTo(drawPoints[0].x, drawPoints[0].y);

    for (let index = 1; index < drawPoints.length - 1; index += 1) {
      const current = drawPoints[index];
      const next = drawPoints[index + 1];
      ctx.quadraticCurveTo(
        current.x,
        current.y,
        (current.x + next.x) / 2,
        (current.y + next.y) / 2,
      );
    }

    if (closePath) {
      const last = drawPoints[drawPoints.length - 1];
      const first = drawPoints[0];
      ctx.quadraticCurveTo(last.x, last.y, first.x, first.y);
      ctx.closePath();
    } else {
      const last = drawPoints[drawPoints.length - 1];
      ctx.lineTo(last.x, last.y);
    }
  },

  renderHandDrawCanvas() {
    const info = this._handDrawInfo;

    if (!info) {
      return;
    }

    drawCanvas(this, "handDrawCanvas", (ctx) => {
      ctx.clearRect(0, 0, info.canvasWidth, info.canvasHeight);

      if (!info.sourcePath) {
        ctx.setFillStyle("#ffffff");
        ctx.fillRect(0, 0, info.canvasWidth, info.canvasHeight);
        ctx.setFillStyle("#9aa3b1");
        ctx.setFontSize(16);
        ctx.fillText("在这里直接画出形状", 24, 42);
      }

      const allPoints = this.smoothHandDrawPathPoints(this.getHandDrawPoints(), false, 1);
      if (allPoints.length) {
        const isClosedSelection = info.sourcePath && this.isHandDrawClosed(allPoints);

        if (isClosedSelection) {
          ctx.save();
          ctx.setFillStyle("rgba(17, 24, 39, 0.18)");
          this.drawHandPath(ctx, allPoints, true);
          ctx.fill();
          ctx.restore();
        }

        ctx.save();
        if (typeof ctx.setLineCap === "function") {
          ctx.setLineCap("round");
        }
        if (typeof ctx.setLineJoin === "function") {
          ctx.setLineJoin("round");
        }
        ctx.setLineWidth(4);
        ctx.setStrokeStyle(isClosedSelection ? "#f8fafc" : "#111827");
        this.drawHandPath(ctx, allPoints, isClosedSelection);
        ctx.stroke();
        ctx.restore();
      }
    });
  },

  mapHandPointsToProcess(points, processWidth, processHeight) {
    const info = this._handDrawInfo;

    if (!info || !info.sourcePath) {
      const scaleX = processWidth / Math.max(1, info ? info.canvasWidth : this.data.handDrawCanvasWidth);
      const scaleY = processHeight / Math.max(1, info ? info.canvasHeight : this.data.handDrawCanvasHeight);
      return points.map((point) => ({
        x: clamp(point.x * scaleX, 0, processWidth),
        y: clamp(point.y * scaleY, 0, processHeight),
      }));
    }

    return points.map((point) => ({
      x: clamp(
        ((point.x - info.imageRect.left) / Math.max(1, info.imageRect.width)) * processWidth,
        0,
        processWidth,
      ),
      y: clamp(
        ((point.y - info.imageRect.top) / Math.max(1, info.imageRect.height)) * processHeight,
        0,
        processHeight,
      ),
    }));
  },

  mapHandPointToSource(point, info) {
    return {
      x: clamp(
        ((point.x - info.imageRect.left) / Math.max(1, info.imageRect.width)) * info.sourceWidth,
        0,
        info.sourceWidth,
      ),
      y: clamp(
        ((point.y - info.imageRect.top) / Math.max(1, info.imageRect.height)) * info.sourceHeight,
        0,
        info.sourceHeight,
      ),
    };
  },

  getClosedSourceSelectionPoints(points) {
    const info = this._handDrawInfo;

    if (!info || !info.sourcePath) {
      return [];
    }

    return this.smoothHandDrawPathPoints(this.simplifyHandDrawPoints(points, true), true, 1).map((point) =>
      this.mapHandPointToSource(point, info),
    );
  },

  async createMaskedSourceCrop(points) {
    const info = this._handDrawInfo;

    if (!info || !info.sourcePath) {
      throw new Error("没有可裁剪的原图。");
    }

    const sourcePoints = this.getClosedSourceSelectionPoints(points);
    const sourceBounds = this.getHandDrawBounds(sourcePoints);

    if (!sourceBounds || sourceBounds.width < 2 || sourceBounds.height < 2) {
      throw new Error("圈选范围太小，请重新圈大一点。");
    }

    const padding = Math.max(8, Math.round(Math.max(sourceBounds.width, sourceBounds.height) * 0.08));
    const cropLeft = clamp(Math.floor(sourceBounds.left - padding), 0, Math.max(0, info.sourceWidth - 1));
    const cropTop = clamp(Math.floor(sourceBounds.top - padding), 0, Math.max(0, info.sourceHeight - 1));
    const cropRight = clamp(Math.ceil(sourceBounds.left + sourceBounds.width + padding), cropLeft + 1, info.sourceWidth);
    const cropBottom = clamp(
      Math.ceil(sourceBounds.top + sourceBounds.height + padding),
      cropTop + 1,
      info.sourceHeight,
    );
    const cropWidth = Math.max(1, cropRight - cropLeft);
    const cropHeight = Math.max(1, cropBottom - cropTop);
    const maxEdge = 720;
    const scale = Math.min(1, maxEdge / Math.max(cropWidth, cropHeight));
    const canvasWidth = Math.max(1, Math.round(cropWidth * scale));
    const canvasHeight = Math.max(1, Math.round(cropHeight * scale));
    const localPoints = sourcePoints.map((point) => ({
      x: (point.x - cropLeft) * scale,
      y: (point.y - cropTop) * scale,
    }));

    await setDataAsync(this, {
      analysisCanvasHeight: canvasHeight,
      analysisCanvasWidth: canvasWidth,
    });
    await new Promise((resolve) => {
      if (typeof wx.nextTick === "function") {
        wx.nextTick(resolve);
      } else {
        setTimeout(resolve, 16);
      }
    });

    await drawCanvas(this, "analysisCanvas", (ctx) => {
      ctx.clearRect(0, 0, canvasWidth, canvasHeight);
      ctx.setFillStyle("#ffffff");
      ctx.fillRect(0, 0, canvasWidth, canvasHeight);
      ctx.save();
      this.drawHandPath(ctx, localPoints, true);
      if (typeof ctx.clip === "function") {
        ctx.clip();
      }
      ctx.drawImage(
        info.sourcePath,
        cropLeft,
        cropTop,
        cropWidth,
        cropHeight,
        0,
        0,
        canvasWidth,
        canvasHeight,
      );
      ctx.restore();
    });

    return canvasToTempFile(
      this,
      "analysisCanvas",
      canvasWidth,
      canvasHeight,
      canvasWidth,
      canvasHeight,
    );
  },

  async renderHandMask(points, width, height) {
    await setDataAsync(this, {
      handMaskCanvasHeight: height,
      handMaskCanvasWidth: width,
    });
    await new Promise((resolve) => {
      if (typeof wx.nextTick === "function") {
        wx.nextTick(resolve);
      } else {
        setTimeout(resolve, 16);
      }
    });

    await drawCanvas(this, "handMaskCanvas", (ctx) => {
      ctx.clearRect(0, 0, width, height);
      ctx.setFillStyle("#ffffff");
      this.drawHandPath(ctx, points, true);
      ctx.fill();
    });

    return getCanvasImageData(this, "handMaskCanvas", width, height);
  },

  async buildHandDrawAlpha(points) {
    const info = this._handDrawInfo;

    if (!info) {
      throw new Error("手绘画布还没有准备好。");
    }

    const maxEdge = 720;
    const scale = info.sourcePath
      ? Math.min(1, maxEdge / Math.max(info.sourceWidth, info.sourceHeight))
      : Math.min(2, maxEdge / Math.max(info.canvasWidth, info.canvasHeight));
    const width = info.sourcePath
      ? Math.max(1, Math.round(info.sourceWidth * scale))
      : Math.max(1, Math.round(info.canvasWidth * scale));
    const height = info.sourcePath
      ? Math.max(1, Math.round(info.sourceHeight * scale))
      : Math.max(1, Math.round(info.canvasHeight * scale));
    const smoothedPoints = this.smoothHandDrawPathPoints(
      this.simplifyHandDrawPoints(points, true),
      true,
      1,
    );
    const mappedPoints = this.mapHandPointsToProcess(smoothedPoints, width, height);
    const mask = await this.renderHandMask(mappedPoints, width, height);
    const alpha = new Uint8ClampedArray(width * height);

    if (!info.sourcePath) {
      for (let index = 0; index < alpha.length; index += 1) {
        const offset = index * 4;
        alpha[index] = Math.max(mask.data[offset], mask.data[offset + 3]);
      }

      return { alpha, height, width };
    }

    await setDataAsync(this, {
      analysisCanvasHeight: height,
      analysisCanvasWidth: width,
    });
    await new Promise((resolve) => {
      if (typeof wx.nextTick === "function") {
        wx.nextTick(resolve);
      } else {
        setTimeout(resolve, 16);
      }
    });
    await drawCanvas(this, "analysisCanvas", (ctx) => {
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(info.sourcePath, 0, 0, width, height);
    });

    const image = await getCanvasImageData(this, "analysisCanvas", width, height);
    let visiblePixels = 0;

    for (let index = 0; index < alpha.length; index += 1) {
      const offset = index * 4;
      const maskAlpha = Math.max(mask.data[offset], mask.data[offset + 3]) / 255;

      if (maskAlpha <= 0) {
        continue;
      }

      const red = image.data[offset];
      const green = image.data[offset + 1];
      const blue = image.data[offset + 2];
      const sourceAlpha = image.data[offset + 3] / 255;
      const gray = red * 0.299 + green * 0.587 + blue * 0.114;
      const colorSpread = Math.max(red, green, blue) - Math.min(red, green, blue);
      const darkInk = 1 - smoothstepValue(178, 245, gray);
      const colorInk = colorSpread > 36 && gray < 238 ? 0.62 : 0;
      const ink = clamp(Math.max(darkInk, colorInk), 0, 1);
      const value = Math.round(maskAlpha * sourceAlpha * ink * 255);
      alpha[index] = value;

      if (value > 24) {
        visiblePixels += 1;
      }
    }

    if (visiblePixels < Math.max(24, alpha.length * 0.0003)) {
      for (let index = 0; index < alpha.length; index += 1) {
        const offset = index * 4;
        alpha[index] = Math.max(mask.data[offset], mask.data[offset + 3]);
      }
    }

    return { alpha, height, width };
  },

  async finishHandDrawMark() {
    const points = this.getHandDrawPoints();
    const totalLength = this.getHandDrawPathLength(points);
    const info = this._handDrawInfo;

    if (points.length < 2 || totalLength < 18) {
      wx.showToast({
        icon: "none",
        title: "请至少画出一条完整线条",
      });
      return;
    }

    const isClosed = this.isHandDrawClosed(points);

    if (info && info.sourcePath && !isClosed) {
      wx.showToast({
        icon: "none",
        title: "请一笔圈出闭合区域",
      });
      this.setData({
        statusText: "有图片时需要一笔圈出闭合区域。",
      });
      return;
    }

    try {
      this.setData({
        isProcessingMark: true,
        statusText: info && info.sourcePath ? "正在裁剪圈选区域..." : "正在生成手绘 mark...",
      });

      let markMeta;

      if (isClosed) {
        if (info && info.sourcePath) {
          const croppedSourcePath = await this.createMaskedSourceCrop(points);
          this.setData({
            statusText: "正在圈选区域内抠图...",
          });
          markMeta = await processMarkImage(this, croppedSourcePath, {
            precise: false,
          });
        } else {
          const result = await this.buildHandDrawAlpha(points);
          markMeta = await createMarkFromAlpha(this, result.alpha, result.width, result.height, {
            name: this.data.markSourceName || "hand-mark",
            sourcePath: this.data.markSourcePath,
          });
        }
      } else {
        const maxEdge = 720;
        const scale = info.sourcePath
          ? Math.min(1, maxEdge / Math.max(info.sourceWidth, info.sourceHeight))
          : Math.min(2, maxEdge / Math.max(info.canvasWidth, info.canvasHeight));
        const width = info.sourcePath
          ? Math.max(1, Math.round(info.sourceWidth * scale))
          : Math.max(1, Math.round(info.canvasWidth * scale));
        const height = info.sourcePath
          ? Math.max(1, Math.round(info.sourceHeight * scale))
          : Math.max(1, Math.round(info.canvasHeight * scale));
        const mappedPoints = this.mapHandPointsToProcess(points, width, height);
        const geometry = this.buildHandDrawGeometry(mappedPoints, false);
        markMeta = await this.createMarkPreviewFromGeometry(geometry, {
          name: this.data.markSourceName || "hand-mark",
          sourcePath: this.data.markSourcePath,
        });
      }

      this._styleSeeded = false;
      this._previewFastGeometry = null;
      this._previewFastGeometrySignature = "";
      this._stickerRenderKey = "";
      this._handDrawCurrent = [];
      this._handDrawInfo = null;
      this._handDrawRect = null;
      this._handDrawStrokes = [];
      this.setData({
        handDrawStrokeCount: 0,
        isHandDrawOpen: false,
        isProcessingMark: false,
        markGeometry: markMeta.geometry,
        markPreviewPath: markMeta.tempFilePath,
        markSourceName: this.data.markSourceName || "hand-mark.png",
        markSupportsFill: markMeta.geometry.supportsFill !== false,
        outlineColor: DEFAULT_OUTLINE_COLOR,
        outlineOpacity: 75,
        shapeMode: "stroke",
        statusText:
          markMeta.geometry.supportsFill === false
            ? "开放线条 mark 已生成，仅支持描边。"
            : "手绘 mark 已生成。",
        strokeWidth: 20,
        textColor: DEFAULT_OUTLINE_COLOR,
      });
      this.syncActiveColorValue("outline");
      this.queuePreviewRender(0);
    } catch (error) {
      this.setData({
        isProcessingMark: false,
        statusText: "手绘 mark 生成失败，请重新试试。",
      });
      wx.showToast({
        icon: "none",
        title: (error && error.message) || "手绘 mark 生成失败",
      });
    }
  },

  async chooseBackgrounds() {
    try {
      const files = await chooseImages(9);

      if (!files.length) {
        return;
      }

      const mapped = await Promise.all(
        files.map(async (file, index) => {
          const info = await readImageInfo(file.tempFilePath);
          return {
            height: info.height,
            id: `${Date.now()}-${index}-${Math.random().toString(36).slice(2, 8)}`,
            name: getFileName(file.tempFilePath),
            path: file.tempFilePath,
            width: info.width,
          };
        }),
      );

      const nextImages = this.data.backgroundImages.concat(mapped);
      const selectedIndex = this.data.backgroundImages.length ? this.data.selectedIndex : 0;

      this.setData({
        backgroundImages: nextImages,
        selectedIndex,
        statusText: `已导入 ${nextImages.length} 张图片。`,
      });
      this.queuePreviewRender(0);
      this.refreshRecommendedColors();
    } catch (error) {
      wx.showToast({
        icon: "none",
        title: (error && error.message) || "导入图片失败",
      });
    }
  },

  async refreshRecommendedColors() {
    const selectedImage = this.getSelectedImage();

    if (!selectedImage) {
      this._colorRefreshToken = "";
      this.setData({
        recommendedColors: [],
      });
      return;
    }

    const refreshToken = selectedImage.id;
    this._colorRefreshToken = refreshToken;

    try {
      const [colors, cornerColor] = await Promise.all([
        extractRecommendedColors(this, selectedImage.path),
        sampleBottomRightColor(this, selectedImage.path).catch(() => null),
      ]);

      const latestSelectedImage = this.getSelectedImage();

      if (
        this._colorRefreshToken !== refreshToken ||
        !latestSelectedImage ||
        latestSelectedImage.id !== refreshToken
      ) {
        return;
      }

      this.setData({
        recommendedColors: colors,
      });

      if (!this._styleSeeded && colors.length) {
        const outlineColor = selectContrastingColor(
          colors,
          cornerColor,
          DEFAULT_OUTLINE_COLOR,
        );
        const fillColor = selectFillColor(colors, outlineColor, DEFAULT_FILL_COLOR);
        const secondaryColor = selectSecondaryGradientColor(
          colors,
          fillColor,
          DEFAULT_SECONDARY_COLOR,
        );

        this._styleSeeded = true;
        this.setData({
          fillColor,
          outlineColor,
          secondaryColor,
          textColor: outlineColor,
        });
        this.syncActiveColorValue();
        this.queuePreviewRender(0);
      }
    } catch {
      if (this._colorRefreshToken !== refreshToken) {
        return;
      }

      this.setData({
        recommendedColors: [],
      });
    }
  },

  async selectImage(event) {
    const index = Number(event.currentTarget.dataset.index);

    if (!Number.isFinite(index)) {
      return;
    }

    await setDataAsync(this, {
      selectedIndex: index,
      statusText: `当前第 ${index + 1} 张图片。`,
    });
    this.queuePreviewRender(0);
    this.refreshRecommendedColors();
  },

  async removeImage(event) {
    const id = event.currentTarget.dataset.id;
    const currentIndex = this.data.backgroundImages.findIndex((item) => item.id === id);

    if (currentIndex < 0) {
      return;
    }

    const nextImages = this.data.backgroundImages.filter((item) => item.id !== id);
    const nextIndex = nextImages.length
      ? clamp(
          this.data.selectedIndex > currentIndex
            ? this.data.selectedIndex - 1
            : this.data.selectedIndex,
          0,
          nextImages.length - 1,
        )
      : 0;

    await setDataAsync(this, {
      backgroundImages: nextImages,
      selectedIndex: nextIndex,
      statusText: nextImages.length ? `还剩 ${nextImages.length} 张图片。` : "图片已清空。",
    });
    this.queuePreviewRender(0);
    this.refreshRecommendedColors();
  },

  async prevImage() {
    if (this.data.selectedIndex <= 0) {
      return;
    }

    await setDataAsync(this, {
      selectedIndex: this.data.selectedIndex - 1,
      statusText: `当前第 ${this.data.selectedIndex} 张图片。`,
    });
    this.queuePreviewRender(0);
    this.refreshRecommendedColors();
  },

  async nextImage() {
    if (this.data.selectedIndex >= this.data.backgroundImages.length - 1) {
      return;
    }

    await setDataAsync(this, {
      selectedIndex: this.data.selectedIndex + 1,
      statusText: `当前第 ${this.data.selectedIndex + 2} 张图片。`,
    });
    this.queuePreviewRender(0);
    this.refreshRecommendedColors();
  },

  handleSliderChange(event) {
    const key = event.currentTarget.dataset.key;
    const value = Number(event.detail.value);

    if (!key || Number.isNaN(value)) {
      return;
    }

    this.setData(
      {
        [key]: value,
      },
      () => {
        this.queuePreviewRender();
      },
    );
  },

  handleInputChange(event) {
    const key = event.currentTarget.dataset.key;
    const value = event.detail.value;

    if (!key) {
      return;
    }

    this.setData(
      {
        [key]: value,
      },
      () => {
        this.queuePreviewRender();
      },
    );
  },

  handleActiveColorInput(event) {
    this.setData({
      activeColorValue: event.detail.value,
    });
  },

  commitActiveColorInput() {
    this.setColorByTarget(this.data.activeColorTarget, this.data.activeColorValue);
    this.queuePreviewRender(0);
  },

  handleSecondaryColorInput(event) {
    this.setData({
      secondaryColor: event.detail.value,
    });
  },

  commitSecondaryColorInput() {
    this.setData(
      {
        secondaryColor: normalizeHexColor(this.data.secondaryColor, DEFAULT_SECONDARY_COLOR),
      },
      () => {
        this.queuePreviewRender(0);
      },
    );
  },

  setActiveColorTarget(event) {
    const target = event.currentTarget.dataset.target;

    if (!target) {
      return;
    }

    if (!this.data.markSupportsFill && target === "fill") {
      this.syncActiveColorValue("outline");
      return;
    }

    this.syncActiveColorValue(target);
  },

  applyRecommendedColor(event) {
    const color = event.currentTarget.dataset.color;

    if (!color) {
      return;
    }

    this.setColorByTarget(this.data.activeColorTarget, color);
    this.queuePreviewRender(0);
  },

  setShapeMode(event) {
    const value = event.currentTarget.dataset.value;

    if (!value) {
      return;
    }

    if (!this.data.markSupportsFill && value !== "stroke") {
      return;
    }

    const patch = {
      shapeMode: value,
    };

    if (value === "gradient" && !this.data.secondaryColor) {
      patch.secondaryColor = DEFAULT_SECONDARY_COLOR;
    }

    this.setData(patch, () => {
      this.queuePreviewRender(0);
    });
  },

  setTextPlacement(event) {
    const value = event.currentTarget.dataset.value;

    if (!value) {
      return;
    }

    this.setData(
      {
        textPlacement: value,
      },
      () => {
        this.queuePreviewRender(0);
      },
    );
  },

  setTextBold(event) {
    const value = event.currentTarget.dataset.value === "true";

    this.setData(
      {
        textBold: value,
      },
      () => {
        this.queuePreviewRender(0);
      },
    );
  },

  setTextFont(event) {
    const value = event.currentTarget.dataset.value;

    if (!value) {
      return;
    }

    this.setData(
      {
        textFont: value,
      },
      () => {
        this.queuePreviewRender(0);
      },
    );
  },

  buildVisualStyle() {
    const shapeMode = this.data.markSupportsFill ? this.data.shapeMode : "stroke";

    return {
      fillColor: normalizeHexColor(this.data.fillColor, DEFAULT_FILL_COLOR),
      fillOpacity: clamp(this.data.fillOpacity / 100, 0, 1),
      outlineColor: normalizeHexColor(this.data.outlineColor, DEFAULT_OUTLINE_COLOR),
      outlineOpacity: clamp(this.data.outlineOpacity / 100, 0, 1),
      secondaryColor: normalizeHexColor(this.data.secondaryColor, DEFAULT_SECONDARY_COLOR),
      shapeMode,
      strokeWidth: this.data.strokeWidth,
    };
  },

  buildTextConfig() {
    return {
      bold: this.data.textBold,
      color: normalizeHexColor(this.data.textColor, DEFAULT_OUTLINE_COLOR),
      content: buildStampText(this.data.textTime, this.data.textLocation),
      fontFamily: this.data.textFont,
      opacity: clamp(this.data.textOpacity / 100, 0, 1),
      placement: this.data.textPlacement,
      sizeScale: clamp(this.data.textSize / 100, 0.3, 1.8),
    };
  },

  applyCanvasFont(ctx, fontSize, textConfig) {
    if (typeof ctx.setFontSize === "function") {
      ctx.setFontSize(fontSize);
    }

    try {
      ctx.font = `${textConfig.bold ? 700 : 500} ${fontSize}px ${fontFamilyForMiniProgram(
        textConfig.fontFamily,
      )}`;
    } catch {}

    if (typeof ctx.setTextBaseline === "function") {
      ctx.setTextBaseline("alphabetic");
    }
  },

  measureTextWidth(text, fontSize) {
    return estimateTextWidth(text, fontSize);
  },

  buildPreviewLayout(imageRect, geometry, textConfig) {
    const overlayScale = clamp(this.data.markSize / 100, 0.3, 1.8);
    const stampText = textConfig.content;
    const hasSideText = stampText && textConfig.placement !== "overlay";
    const isPortrait = imageRect.height >= imageRect.width;
    const baseTileRatio = isPortrait ? PORTRAIT_MARK_WIDTH_RATIO : LANDSCAPE_MARK_WIDTH_RATIO;
    const maxTileWidth = imageRect.width * MAX_MARK_TILE_WIDTH_RATIO;
    const maxTileHeight = imageRect.height * MAX_MARK_TILE_HEIGHT_RATIO;
    const desiredTileWidth = clamp(
      imageRect.width * baseTileRatio * overlayScale,
      imageRect.width * 0.18,
      maxTileWidth,
    );
    let resolvedTextSize = 0;
    let textWidth = 0;
    let textHeight = 0;
    let gap = 0;
    const refreshTextMetrics = () => {
      if (!stampText || resolvedTextSize <= 0) {
        textWidth = 0;
        textHeight = 0;
        gap = 0;
        return;
      }

      textWidth = this.measureTextWidth(stampText, resolvedTextSize);
      textHeight = resolvedTextSize * 1.02;
      gap = Math.max(4, Math.round(resolvedTextSize * 0.26));
    };
    const fitTextInto = (availableWidth, availableHeight, minSize) => {
      if (!stampText || resolvedTextSize <= 0) {
        return;
      }

      const widthRatio = availableWidth / Math.max(textWidth, 1);
      const heightRatio = availableHeight / Math.max(textHeight, 1);
      const fitRatio = Math.min(1, widthRatio, heightRatio);

      if (fitRatio >= 1) {
        return;
      }

      const nextSize = Math.max(minSize, Math.floor(resolvedTextSize * fitRatio));
      if (nextSize === resolvedTextSize) {
        return;
      }

      resolvedTextSize = nextSize;
      refreshTextMetrics();
    };

    let graphicWidth = Math.max(1, desiredTileWidth);
    let graphicHeight = Math.max(1, (graphicWidth / Math.max(geometry.width, 1)) * geometry.height);

    if (stampText) {
      if (hasSideText) {
        const desiredTextWidth = desiredTileWidth * DEFAULT_TEXT_SHARE;
        const desiredGraphicWidth = desiredTileWidth * (1 - DEFAULT_TEXT_SHARE);
        const baseTextWidth = this.measureTextWidth(stampText, 100);
        const scaledTextSize = (desiredTextWidth / Math.max(1, baseTextWidth)) * 100;
        const minTextSize = Math.max(6, Math.round(Math.min(imageRect.width, imageRect.height) * 0.018));
        const maxTextSize = Math.max(minTextSize, Math.round(Math.min(imageRect.width, imageRect.height) * 0.12));

        resolvedTextSize = clamp(
          Math.round(scaledTextSize * textConfig.sizeScale),
          minTextSize,
          maxTextSize,
        );
        refreshTextMetrics();
        graphicWidth = Math.max(1, desiredTileWidth - textWidth - gap);
        const minGraphicWidth = Math.max(10, desiredGraphicWidth * 0.52);

        if (graphicWidth < minGraphicWidth) {
          graphicWidth = minGraphicWidth;
          fitTextInto(Math.max(24, desiredTileWidth - graphicWidth - gap), maxTileHeight, minTextSize);
        }

        graphicHeight = Math.max(1, (graphicWidth / Math.max(geometry.width, 1)) * geometry.height);
      } else {
        const baseTextSize = Math.max(
          1,
          Math.round(Math.min(imageRect.width, imageRect.height) * 0.06 * overlayScale),
        );
        const minTextSize = Math.max(1, Math.round(baseTextSize * 0.3));
        resolvedTextSize = Math.max(minTextSize, Math.round(baseTextSize * textConfig.sizeScale));
        refreshTextMetrics();
        fitTextInto(maxTileWidth, maxTileHeight, 12);
      }
    }

    let tileWidth = hasSideText
      ? graphicWidth + gap + textWidth
      : stampText
        ? Math.max(graphicWidth, textWidth)
        : graphicWidth;
    let tileHeight = stampText ? Math.max(graphicHeight, textHeight) : graphicHeight;

    const fitRatio = Math.min(
      1,
      maxTileWidth / Math.max(tileWidth, 1),
      maxTileHeight / Math.max(tileHeight, 1),
    );

    if (fitRatio < 1) {
      graphicWidth = Math.max(1, graphicWidth * fitRatio);
      graphicHeight = Math.max(1, graphicHeight * fitRatio);

      if (stampText) {
        resolvedTextSize = Math.max(4, Math.round(resolvedTextSize * fitRatio));
        refreshTextMetrics();
      }

      tileWidth = hasSideText
        ? graphicWidth + gap + textWidth
        : stampText
          ? Math.max(graphicWidth, textWidth)
          : graphicWidth;
      tileHeight = stampText ? Math.max(graphicHeight, textHeight) : graphicHeight;
    }

    const maxX = Math.max(0, imageRect.width - tileWidth);
    const maxY = Math.max(0, imageRect.height - tileHeight);
    const margin = Math.max(0, Math.min(imageRect.width, imageRect.height) * MARK_MARGIN_RATIO);
    const useDefaultAnchor = this.data.overlayX === 86 && this.data.overlayY === 88;
    const left = useDefaultAnchor
      ? imageRect.left + Math.max(0, imageRect.width - tileWidth - margin)
      : imageRect.left + (maxX * this.data.overlayX) / 100;
    const top = useDefaultAnchor
      ? imageRect.top + Math.max(0, imageRect.height - tileHeight - margin)
      : imageRect.top + (maxY * this.data.overlayY) / 100;

    return {
      gap,
      graphicHeight,
      graphicWidth,
      imageRect,
      left,
      maxX,
      maxY,
      textHeight,
      textSize: resolvedTextSize,
      textWidth,
      tileHeight,
      tileWidth,
      top,
    };
  },

  compactPreviewPath(path) {
    const source = path.closed ? path.points.slice(0, -1) : path.points.slice();

    if (source.length <= PREVIEW_MAX_CONTOUR_POINTS) {
      return path;
    }

    const step = source.length / PREVIEW_MAX_CONTOUR_POINTS;
    const points = [];

    for (let index = 0; index < PREVIEW_MAX_CONTOUR_POINTS; index += 1) {
      points.push(source[Math.min(source.length - 1, Math.floor(index * step))]);
    }

    return {
      ...path,
      points: path.closed ? points.concat(points[0]) : points,
    };
  },

  getPreviewGeometry(geometry) {
    if (!geometry) {
      return null;
    }

    if (this._previewFastGeometrySignature === geometry.signature && this._previewFastGeometry) {
      return this._previewFastGeometry;
    }

    const previewGeometry = {
      ...geometry,
      paths: geometry.paths.map((path) => this.compactPreviewPath(path)),
    };

    this._previewFastGeometry = previewGeometry;
    this._previewFastGeometrySignature = geometry.signature;
    return previewGeometry;
  },

  buildStickerRenderKey(layout, geometry, visualStyle, textConfig) {
    const numeric = (value) => Math.round((Number(value) || 0) * 10) / 10;

    return [
      geometry.signature,
      numeric(layout.tileWidth),
      numeric(layout.tileHeight),
      numeric(layout.graphicWidth),
      numeric(layout.graphicHeight),
      numeric(layout.textSize),
      numeric(layout.textWidth),
      visualStyle.shapeMode,
      visualStyle.fillColor,
      numeric(visualStyle.fillOpacity),
      visualStyle.outlineColor,
      numeric(visualStyle.outlineOpacity),
      visualStyle.secondaryColor,
      numeric(visualStyle.strokeWidth),
      textConfig.content,
      textConfig.placement,
      textConfig.color,
      numeric(textConfig.opacity),
      textConfig.fontFamily,
      textConfig.bold ? 1 : 0,
      numeric(textConfig.sizeScale),
    ].join("|");
  },

  drawContourPath(ctx, path) {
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

    if (!path.closed && points.length > 3 && typeof ctx.quadraticCurveTo === "function") {
      ctx.moveTo(points[0].x, points[0].y);

      for (let index = 1; index < points.length - 1; index += 1) {
        const current = points[index];
        const next = points[index + 1];
        ctx.quadraticCurveTo(
          current.x,
          current.y,
          (current.x + next.x) / 2,
          (current.y + next.y) / 2,
        );
      }

      const last = points[points.length - 1];
      ctx.lineTo(last.x, last.y);
      return;
    }

    ctx.moveTo(points[0].x, points[0].y);

    for (let index = 1; index < points.length; index += 1) {
      ctx.lineTo(points[index].x, points[index].y);
    }

    if (path.closed) {
      ctx.closePath();
    }
  },

  drawMarkGraphic(ctx, geometry, left, top, width, height, style) {
    if (!geometry || !geometry.paths || !geometry.paths.length) {
      return;
    }

    const scaleX = width / Math.max(geometry.width, 1);
    const scaleY = height / Math.max(geometry.height, 1);
    const fillEnabled = style.shapeMode !== "stroke";
    const useGradient = style.shapeMode === "gradient";

    ctx.save();
    ctx.translate(left, top);
    ctx.scale(scaleX, scaleY);
    if (typeof ctx.setLineCap === "function") {
      ctx.setLineCap("round");
    }
    if (typeof ctx.setLineJoin === "function") {
      ctx.setLineJoin("round");
    }
    if (typeof ctx.setLineWidth === "function") {
      ctx.setLineWidth(style.strokeWidth);
    }

    geometry.paths.forEach((path) => {
      this.drawContourPath(ctx, path);

      if (fillEnabled && path.closed && style.fillOpacity > 0) {
        ctx.save();
        ctx.setGlobalAlpha(style.fillOpacity);
        if (useGradient) {
          const gradient = ctx.createLinearGradient(0, 0, geometry.width, 0);
          gradient.addColorStop(0, style.fillColor);
          gradient.addColorStop(1, style.secondaryColor);
          ctx.setFillStyle(gradient);
        } else {
          ctx.setFillStyle(style.fillColor);
        }
        ctx.fill();
        ctx.restore();
      }

      if (style.shapeMode === "stroke") {
        if (style.strokeWidth <= 0) {
          return;
        }

        ctx.save();
        ctx.setGlobalAlpha(style.outlineOpacity);
        ctx.setStrokeStyle(style.outlineColor);
        ctx.stroke();
        ctx.restore();
        return;
      }

      if (style.strokeWidth > 0 && style.outlineOpacity > 0) {
        ctx.save();
        ctx.setGlobalAlpha(style.outlineOpacity);
        ctx.setStrokeStyle(style.outlineColor);
        ctx.stroke();
        ctx.restore();
      }
    });

    ctx.restore();
  },

  drawStickerTile(ctx, geometry, layout, visualStyle, textConfig) {
    const stampText = textConfig.content;
    const markTop = (layout.tileHeight - layout.graphicHeight) / 2;

    if (stampText && textConfig.placement === "left") {
      ctx.save();
      this.applyCanvasFont(ctx, layout.textSize, textConfig);
      ctx.setGlobalAlpha(textConfig.opacity);
      ctx.setFillStyle(textConfig.color);
      ctx.fillText(stampText, 0, layout.tileHeight / 2 + layout.textSize * 0.32);
      ctx.restore();
    }

    const graphicLeft =
      stampText && textConfig.placement === "left"
        ? layout.textWidth + layout.gap
        : stampText && textConfig.placement === "overlay"
          ? (layout.tileWidth - layout.graphicWidth) / 2
          : 0;

    this.drawMarkGraphic(
      ctx,
      geometry,
      graphicLeft,
      markTop,
      layout.graphicWidth,
      layout.graphicHeight,
      visualStyle,
    );

    if (stampText && textConfig.placement === "right") {
      ctx.save();
      this.applyCanvasFont(ctx, layout.textSize, textConfig);
      ctx.setGlobalAlpha(textConfig.opacity);
      ctx.setFillStyle(textConfig.color);
      ctx.fillText(
        stampText,
        graphicLeft + layout.graphicWidth + layout.gap,
        layout.tileHeight / 2 + layout.textSize * 0.32,
      );
      ctx.restore();
    }

    if (stampText && textConfig.placement === "overlay") {
      ctx.save();
      this.applyCanvasFont(ctx, layout.textSize, textConfig);
      ctx.setGlobalAlpha(textConfig.opacity);
      ctx.setFillStyle(textConfig.color);
      ctx.fillText(
        stampText,
        (layout.tileWidth - layout.textWidth) / 2,
        layout.tileHeight / 2 + layout.textSize * 0.32,
      );
      ctx.restore();
    }
  },

  async renderStickerCanvas(layout, geometry, visualStyle, textConfig) {
    const stickerCanvasWidth = Math.max(1, Math.ceil(layout.tileWidth));
    const stickerCanvasHeight = Math.max(1, Math.ceil(layout.tileHeight));
    const stickerAreaX = Math.max(0, layout.left - layout.imageRect.left);
    const stickerAreaY = Math.max(0, layout.top - layout.imageRect.top);
    const renderKey = this.buildStickerRenderKey(layout, geometry, visualStyle, textConfig);
    const shouldSyncStickerLayout =
      !this.data.stickerVisible ||
      this.data.stickerCanvasHeight !== stickerCanvasHeight ||
      this.data.stickerCanvasWidth !== stickerCanvasWidth ||
      Math.abs(this.data.stickerAreaX - stickerAreaX) > 0.5 ||
      Math.abs(this.data.stickerAreaY - stickerAreaY) > 0.5;

    if (shouldSyncStickerLayout) {
      await setDataAsync(this, {
        stickerAreaX,
        stickerAreaY,
        stickerCanvasHeight,
        stickerCanvasWidth,
        stickerLeft: layout.left,
        stickerTop: layout.top,
        stickerVisible: true,
      });
      await new Promise((resolve) => {
        if (typeof wx.nextTick === "function") {
          wx.nextTick(resolve);
        } else {
          setTimeout(resolve, 16);
        }
      });
    }

    if (this._stickerRenderKey === renderKey) {
      return;
    }

    const previewGeometry = this.getPreviewGeometry(geometry);

    await drawCanvas(this, "stickerCanvas", (ctx) => {
      ctx.clearRect(0, 0, stickerCanvasWidth, stickerCanvasHeight);
      this.drawStickerTile(ctx, previewGeometry, layout, visualStyle, textConfig);
    });
    this._stickerRenderKey = renderKey;
  },

  async syncPreviewBackground(selectedImage, imageRect) {
    const shouldSyncBackground =
      this.data.previewBackgroundPath !== selectedImage.path ||
      Math.abs(this.data.previewImageHeight - imageRect.height) > 0.5 ||
      Math.abs(this.data.previewImageLeft - imageRect.left) > 0.5 ||
      Math.abs(this.data.previewImageTop - imageRect.top) > 0.5 ||
      Math.abs(this.data.previewImageWidth - imageRect.width) > 0.5;

    if (!shouldSyncBackground) {
      return;
    }

    await setDataAsync(this, {
      previewBackgroundPath: selectedImage.path,
      previewImageHeight: imageRect.height,
      previewImageLeft: imageRect.left,
      previewImageTop: imageRect.top,
      previewImageWidth: imageRect.width,
    });
  },

  drawComposite(canvasId, canvasWidth, canvasHeight, background, exportMode) {
    const geometry = this.data.markGeometry;
    const imageRect = exportMode
      ? { left: 0, top: 0, width: canvasWidth, height: canvasHeight }
      : getContainedRect(canvasWidth, canvasHeight, background.width, background.height);
    const visualStyle = this.buildVisualStyle();
    const textConfig = this.buildTextConfig();

    return drawCanvas(this, canvasId, (ctx) => {
      ctx.clearRect(0, 0, canvasWidth, canvasHeight);
      ctx.setFillStyle("#eeecea");
      ctx.fillRect(0, 0, canvasWidth, canvasHeight);
      ctx.drawImage(
        background.path,
        imageRect.left,
        imageRect.top,
        imageRect.width,
        imageRect.height,
      );

      if (!geometry) {
        if (!exportMode) {
          this._previewLayout = null;
        }
        return;
      }

      const layout = this.buildPreviewLayout(imageRect, geometry, textConfig);
      if (!exportMode) {
        this._previewLayout = layout;
      }
      const stampText = textConfig.content;
      const markTop = layout.top + (layout.tileHeight - layout.graphicHeight) / 2;

      if (stampText && textConfig.placement === "left") {
        ctx.save();
        this.applyCanvasFont(ctx, layout.textSize, textConfig);
        ctx.setGlobalAlpha(textConfig.opacity);
        ctx.setFillStyle(textConfig.color);
        ctx.fillText(
          stampText,
          layout.left,
          layout.top + layout.tileHeight / 2 + layout.textSize * 0.32,
        );
        ctx.restore();
      }

      const graphicLeft =
        stampText && textConfig.placement === "left"
          ? layout.left + layout.textWidth + layout.gap
          : stampText && textConfig.placement === "overlay"
            ? layout.left + (layout.tileWidth - layout.graphicWidth) / 2
            : layout.left;

      this.drawMarkGraphic(
        ctx,
        geometry,
        graphicLeft,
        markTop,
        layout.graphicWidth,
        layout.graphicHeight,
        visualStyle,
      );

      if (stampText && textConfig.placement === "right") {
        ctx.save();
        this.applyCanvasFont(ctx, layout.textSize, textConfig);
        ctx.setGlobalAlpha(textConfig.opacity);
        ctx.setFillStyle(textConfig.color);
        ctx.fillText(
          stampText,
          graphicLeft + layout.graphicWidth + layout.gap,
          layout.top + layout.tileHeight / 2 + layout.textSize * 0.32,
        );
        ctx.restore();
      }

      if (stampText && textConfig.placement === "overlay") {
        ctx.save();
        this.applyCanvasFont(ctx, layout.textSize, textConfig);
        ctx.setGlobalAlpha(textConfig.opacity);
        ctx.setFillStyle(textConfig.color);
        ctx.fillText(
          stampText,
          layout.left + (layout.tileWidth - layout.textWidth) / 2,
          layout.top + layout.tileHeight / 2 + layout.textSize * 0.32,
        );
        ctx.restore();
      }
    });
  },

  async renderPreview() {
    if (!this._pageReady || this.data.currentPage !== "apply") {
      return;
    }

    const selectedImage = this.getSelectedImage();
    const previewWidth = this.data.previewCanvasWidth;
    const previewHeight = this.data.previewCanvasHeight;
    const token = (this._renderToken || 0) + 1;
    this._renderToken = token;
    const geometry = this.data.markGeometry;

    if (!selectedImage) {
      const imageRect = {
        height: previewHeight,
        left: 0,
        top: 0,
        width: previewWidth,
      };

      await setDataAsync(this, {
        previewBackgroundPath: "",
        previewImageHeight: imageRect.height,
        previewImageLeft: 0,
        previewImageTop: 0,
        previewImageWidth: imageRect.width,
        previewReady: false,
        stickerVisible: false,
      });

      if (!geometry) {
        this._previewLayout = null;
        this._stickerRenderKey = "";
        return;
      }

      const visualStyle = this.buildVisualStyle();
      const textConfig = this.buildTextConfig();
      const layout = this.buildPreviewLayout(imageRect, geometry, textConfig);
      this._previewLayout = layout;

      await this.renderStickerCanvas(layout, geometry, visualStyle, textConfig);

      if (token !== this._renderToken) {
        return;
      }

      this.setData({
        previewReady: true,
      });
      return;
    }

    const imageRect = getContainedRect(
      previewWidth,
      previewHeight,
      selectedImage.width,
      selectedImage.height,
    );
    await this.syncPreviewBackground(selectedImage, imageRect);

    if (!this.data.previewReady) {
      this.setData({
        previewReady: true,
      });
    }

    if (!geometry) {
      this._previewLayout = null;
      this._stickerRenderKey = "";
      this.setData({
        previewReady: true,
        stickerVisible: false,
      });
      return;
    }

    const visualStyle = this.buildVisualStyle();
    const textConfig = this.buildTextConfig();
    const layout = this.buildPreviewLayout(imageRect, geometry, textConfig);
    this._previewLayout = layout;

    await this.renderStickerCanvas(layout, geometry, visualStyle, textConfig);

    if (token !== this._renderToken) {
      return;
    }

    this.setData({
      previewReady: true,
    });
  },

  handleSaveTap() {
    if (
      this.data.isSaving ||
      this.data.isExportingWatermark ||
      !this.data.backgroundImages.length ||
      !this.data.markGeometry
    ) {
      return;
    }

    this.saveCurrentImage();
  },

  handleExportWatermarkTap() {
    if (this.data.isExportingWatermark || this.data.isSaving || !this.data.markGeometry) {
      return;
    }

    this.exportWatermarkPng();
  },

  async exportWatermarkPng() {
    const selectedImage = this.getSelectedImage();
    const geometry = this.data.markGeometry;

    if (!geometry) {
      wx.showToast({
        icon: "none",
        title: "请先准备好 mark。",
      });
      return;
    }

    try {
      this.setData({
        isExportingWatermark: true,
        statusText: "正在导出透明水印 PNG...",
      });

      const baseSize = selectedImage
        ? getExportSize(selectedImage.width, selectedImage.height)
        : { height: 1600, width: 1200 };
      const exportImageRect = {
        height: baseSize.height,
        left: 0,
        top: 0,
        width: baseSize.width,
      };
      const visualStyle = this.buildVisualStyle();
      const textConfig = this.buildTextConfig();
      const layout = this.buildPreviewLayout(exportImageRect, geometry, textConfig);
      const watermarkWidth = Math.max(1, Math.ceil(layout.tileWidth));
      const watermarkHeight = Math.max(1, Math.ceil(layout.tileHeight));

      await setDataAsync(this, {
        composeCanvasHeight: watermarkHeight,
        composeCanvasWidth: watermarkWidth,
      });
      await new Promise((resolve) => {
        if (typeof wx.nextTick === "function") {
          wx.nextTick(resolve);
        } else {
          setTimeout(resolve, 16);
        }
      });

      await drawCanvas(this, "composeCanvas", (ctx) => {
        ctx.clearRect(0, 0, watermarkWidth, watermarkHeight);
        this.drawStickerTile(ctx, geometry, layout, visualStyle, textConfig);
      });

      const tempFilePath = await canvasToTempFile(
        this,
        "composeCanvas",
        watermarkWidth,
        watermarkHeight,
        watermarkWidth,
        watermarkHeight,
      );

      await new Promise((resolve, reject) => {
        wx.saveImageToPhotosAlbum({
          filePath: tempFilePath,
          success: resolve,
          fail: reject,
        });
      });

      this.setData({
        isExportingWatermark: false,
        statusText: "透明水印 PNG 已保存到相册。",
      });
      wx.showToast({
        icon: "success",
        title: "已导出",
      });
    } catch (error) {
      this.setData({
        isExportingWatermark: false,
        statusText: "水印 PNG 导出失败，请检查相册权限。",
      });

      if (error && error.errMsg && error.errMsg.includes("auth deny")) {
        wx.showModal({
          cancelText: "稍后",
          confirmText: "去设置",
          content: "需要相册权限才能保存透明水印 PNG。",
          title: "无法保存",
          success: (result) => {
            if (result.confirm) {
              wx.openSetting();
            }
          },
        });
        return;
      }

      wx.showToast({
        icon: "none",
        title: "导出失败",
      });
    }
  },

  async saveCurrentImage() {
    const selectedImage = this.getSelectedImage();

    if (!selectedImage || !this.data.markGeometry) {
      wx.showToast({
        icon: "none",
        title: "请先准备好 mark 和图片。",
      });
      return;
    }

    try {
      this.setData({
        isSaving: true,
        statusText: "正在保存当前图片...",
      });

      const exportSize = getExportSize(selectedImage.width, selectedImage.height);
      await setDataAsync(this, {
        composeCanvasHeight: exportSize.height,
        composeCanvasWidth: exportSize.width,
      });
      await this.drawComposite(
        "composeCanvas",
        exportSize.width,
        exportSize.height,
        selectedImage,
        true,
      );

      const tempFilePath = await canvasToTempFile(
        this,
        "composeCanvas",
        exportSize.width,
        exportSize.height,
        exportSize.width,
        exportSize.height,
      );

      await new Promise((resolve, reject) => {
        wx.saveImageToPhotosAlbum({
          filePath: tempFilePath,
          success: resolve,
          fail: reject,
        });
      });

      this.setData({
        isSaving: false,
        statusText: "当前图片已保存到相册。",
      });
      wx.showToast({
        icon: "success",
        title: "已保存",
      });
    } catch (error) {
      this.setData({
        isSaving: false,
        statusText: "保存失败，请检查相册权限。",
      });

      if (error && error.errMsg && error.errMsg.includes("auth deny")) {
        wx.showModal({
          cancelText: "稍后",
          confirmText: "去设置",
          content: "需要相册权限才能保存图片。",
          title: "无法保存",
          success: (result) => {
            if (result.confirm) {
              wx.openSetting();
            }
          },
        });
        return;
      }

      wx.showToast({
        icon: "none",
        title: "保存失败",
      });
    }
  },
});
