import { useEffect, useState } from "react";
import { getUiSettings, type UiSettingsDto } from "@/lib/api";

/**
 * Fallbacks used until (or if) the API settings load. They match the API defaults;
 * the API always enforces its own configured limits, so these only drive the UI.
 */
export const DEFAULT_UI_SETTINGS: UiSettingsDto = {
  comments: { maxLength: 2000, pageSize: 10 },
};

// Loaded once per page load and shared by all components.
let settingsPromise: Promise<UiSettingsDto> | null = null;

function loadSettings(): Promise<UiSettingsDto> {
  if (!settingsPromise) {
    settingsPromise = getUiSettings().catch(() => {
      settingsPromise = null; // try again next time
      return DEFAULT_UI_SETTINGS;
    });
  }
  return settingsPromise;
}

export function useUiSettings(): UiSettingsDto {
  const [settings, setSettings] = useState<UiSettingsDto>(DEFAULT_UI_SETTINGS);

  useEffect(() => {
    let active = true;
    loadSettings().then((s) => {
      if (active) setSettings(s);
    });
    return () => {
      active = false;
    };
  }, []);

  return settings;
}

/** Test helper: forget the cached settings. */
export function resetUiSettingsCache() {
  settingsPromise = null;
}
