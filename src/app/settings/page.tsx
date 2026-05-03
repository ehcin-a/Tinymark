"use client";

import Link from "next/link";
import { useState } from "react";
import styles from "./settings.module.css";
import {
  DEFAULT_TINYMARK_SETTINGS,
  readTinymarkSettings,
  writeTinymarkSettings,
} from "@/lib/tinymark-settings";

export default function SettingsPage() {
  const [settings, setSettings] = useState(readTinymarkSettings);
  const [savedText, setSavedText] = useState("");

  function updateSettings(
    patch: Partial<typeof DEFAULT_TINYMARK_SETTINGS>,
    nextSavedText = "已保存。",
  ) {
    const next = {
      ...settings,
      ...patch,
    };

    setSettings(next);
    writeTinymarkSettings(next);
    setSavedText(nextSavedText);
  }

  return (
    <main className={styles.page}>
      <div className={styles.shell}>
        <header className={styles.topRow}>
          <Link className={styles.backButton} href="/">
            返回
          </Link>
          <div className={styles.topTitle}>
            <span className={styles.topTitleText}>
              <span>tiny</span>
              <span className={styles.topTitleMark}>mark</span>
            </span>
          </div>
          <span className={styles.topMeta}>设置</span>
        </header>

        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <span className={styles.sectionHeading}>精确抠图模式</span>
            <button
              className={styles.modeButton}
              data-on={String(settings.advancedMode)}
              type="button"
              onClick={() =>
                updateSettings(
                  { advancedMode: !settings.advancedMode },
                  settings.advancedMode ? "已切换到本地模式。" : "已开启精确抠图模式。",
                )
              }
            >
              {settings.advancedMode ? "已开启" : "已关闭"}
            </button>
          </div>

          <label className={styles.field}>
            <span className={styles.fieldLabel}>remove.bg API Key</span>
            <input
              placeholder="在这里填写你的 API Key"
              type="password"
              value={settings.removeBgApiKey}
              onBlur={() =>
                updateSettings(
                  { removeBgApiKey: settings.removeBgApiKey },
                  settings.removeBgApiKey.trim() ? "API Key 已保存。" : "API Key 已清空。",
                )
              }
              onChange={(event) =>
                setSettings((current) => ({
                  ...current,
                  removeBgApiKey: event.target.value,
                }))
              }
            />
          </label>

          <p className={styles.note}>
            默认使用本地轻量抠图。开启精确抠图模式后，生成 mark 时会优先调用 remove.bg。
          </p>
          <p className={styles.saved}>{savedText}</p>
        </section>
      </div>
    </main>
  );
}
