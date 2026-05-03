const SETTINGS_KEY = "tinymark.settings.v1";

const DEFAULT_TINYMARK_SETTINGS = {
  advancedMode: false,
  removeBgApiKey: "",
  u2netpServiceUrl: "",
};

function readTinymarkSettings() {
  try {
    const stored = wx.getStorageSync(SETTINGS_KEY);

    if (!stored || typeof stored !== "object") {
      return { ...DEFAULT_TINYMARK_SETTINGS };
    }

    return {
      advancedMode: Boolean(stored.advancedMode),
      removeBgApiKey:
        typeof stored.removeBgApiKey === "string" ? stored.removeBgApiKey : "",
      u2netpServiceUrl:
        typeof stored.u2netpServiceUrl === "string" ? stored.u2netpServiceUrl : "",
    };
  } catch {
    return { ...DEFAULT_TINYMARK_SETTINGS };
  }
}

function writeTinymarkSettings(settings) {
  wx.setStorageSync(SETTINGS_KEY, {
    advancedMode: Boolean(settings.advancedMode),
    removeBgApiKey:
      typeof settings.removeBgApiKey === "string" ? settings.removeBgApiKey : "",
    u2netpServiceUrl:
      typeof settings.u2netpServiceUrl === "string" ? settings.u2netpServiceUrl : "",
  });
}

module.exports = {
  DEFAULT_TINYMARK_SETTINGS,
  readTinymarkSettings,
  writeTinymarkSettings,
};
