const {
  DEFAULT_TINYMARK_SETTINGS,
  readTinymarkSettings,
  writeTinymarkSettings,
} = require("../../utils/settings");
const { getNavigationMetrics } = require("../../utils/nav");

Page({
  data: {
    advancedMode: DEFAULT_TINYMARK_SETTINGS.advancedMode,
    navBarHeight: 44,
    navSideWidth: 88,
    removeBgApiKey: DEFAULT_TINYMARK_SETTINGS.removeBgApiKey,
    savedText: "",
    statusBarHeight: 24,
    u2netpServiceUrl: DEFAULT_TINYMARK_SETTINGS.u2netpServiceUrl,
  },

  onLoad() {
    this.setData(getNavigationMetrics());
  },

  onShow() {
    const settings = readTinymarkSettings();
    this.setData({
      advancedMode: settings.advancedMode,
      removeBgApiKey: settings.removeBgApiKey,
      u2netpServiceUrl: settings.u2netpServiceUrl,
    });
  },

  onHide() {
    this.persistCurrentSettings();
  },

  onUnload() {
    this.persistCurrentSettings();
  },

  persistCurrentSettings(savedText) {
    writeTinymarkSettings({
      advancedMode: this.data.advancedMode,
      removeBgApiKey: this.data.removeBgApiKey,
      u2netpServiceUrl: this.data.u2netpServiceUrl,
    });

    if (savedText) {
      this.setData({ savedText });
    }
  },

  goBack() {
    wx.navigateBack({
      fail: () => {
        wx.reLaunch({
          url: "/pages/index/index",
        });
      },
    });
  },

  toggleAdvancedMode() {
    const next = {
      advancedMode: !this.data.advancedMode,
      removeBgApiKey: this.data.removeBgApiKey,
      u2netpServiceUrl: this.data.u2netpServiceUrl,
    };

    writeTinymarkSettings(next);
    this.setData({
      advancedMode: next.advancedMode,
      savedText: next.advancedMode ? "已开启 U2NetP 精准抠图。" : "已切回轻量模式。",
    });
  },

  handleApiKeyInput(event) {
    this.setData({
      removeBgApiKey: event.detail.value,
    });
  },

  handleServiceUrlInput(event) {
    this.setData({
      u2netpServiceUrl: event.detail.value,
    });
  },

  saveServiceUrl() {
    this.persistCurrentSettings(
      this.data.u2netpServiceUrl.trim()
        ? "U2NetP 服务地址已保存。"
        : "U2NetP 服务地址已清空。",
    );
  },

  saveApiKey() {
    this.persistCurrentSettings(
      this.data.removeBgApiKey.trim()
        ? "remove.bg API Key 已保存。"
        : "remove.bg API Key 已清空。",
    );
  },
});
