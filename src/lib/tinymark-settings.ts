export type TinymarkSettings = {
  advancedMode: boolean;
  removeBgApiKey: string;
};

export const TINYMARK_SETTINGS_KEY = "tinymark.settings.v1";

export const DEFAULT_TINYMARK_SETTINGS: TinymarkSettings = {
  advancedMode: false,
  removeBgApiKey: "",
};

export function readTinymarkSettings(): TinymarkSettings {
  if (typeof window === "undefined") {
    return DEFAULT_TINYMARK_SETTINGS;
  }

  try {
    const raw = window.localStorage.getItem(TINYMARK_SETTINGS_KEY);

    if (!raw) {
      return DEFAULT_TINYMARK_SETTINGS;
    }

    const parsed = JSON.parse(raw) as Partial<TinymarkSettings>;

    return {
      advancedMode: Boolean(parsed.advancedMode),
      removeBgApiKey:
        typeof parsed.removeBgApiKey === "string" ? parsed.removeBgApiKey : "",
    };
  } catch {
    return DEFAULT_TINYMARK_SETTINGS;
  }
}

export function writeTinymarkSettings(settings: TinymarkSettings) {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.setItem(TINYMARK_SETTINGS_KEY, JSON.stringify(settings));
}
