import { useState } from "react";
import type { Locale } from "./i18n";
import type { View } from "./WorkspaceViews";

export const startupPages = [
  "Installed models",
  "Discover",
  "Running models",
  "Downloads",
  "Chat",
  "API access",
] as const satisfies readonly View[];
export const intervals = ["5", "10", "30", "0"] as const;
export type Preferences = {
  locale: Locale;
  density: "standard" | "compact";
  startPage: (typeof startupPages)[number];
  runtimeRefresh: (typeof intervals)[number];
  autoStart: boolean;
  appChecks: boolean;
  engineChecks: boolean;
};

export const defaults: Preferences = {
  locale: "en",
  density: "standard",
  startPage: "Installed models",
  runtimeRefresh: "5",
  autoStart: true,
  appChecks: false,
  engineChecks: false,
};

function readPreferences(): Preferences {
  try {
    const read = (key: keyof Preferences) =>
      localStorage.getItem("lokvyn." + key);
    const page = read("startPage");
    const refresh = read("runtimeRefresh");
    return {
      locale: read("locale") === "zh-CN" ? "zh-CN" : "en",
      density: read("density") === "compact" ? "compact" : "standard",
      startPage: startupPages.find((p) => p === page) ?? defaults.startPage,
      runtimeRefresh:
        intervals.find((s) => s === refresh) ?? defaults.runtimeRefresh,
      autoStart: read("autoStart") !== "false",
      appChecks: read("appChecks") === "true",
      engineChecks: read("engineChecks") === "true",
    };
  } catch {
    return defaults;
  }
}

export function usePreferences() {
  const [preferences, setPreferences] = useState(readPreferences);
  const [unsaved, setUnsaved] = useState(false);
  function update(changes: Partial<Preferences>) {
    const next = { ...preferences, ...changes };
    setPreferences(next);
    try {
      // Preserve the original language and density keys. Retry any failed writes.
      for (const [key, value] of Object.entries(next)) {
        localStorage.setItem("lokvyn." + key, String(value));
      }
      setUnsaved(false);
    } catch {
      setUnsaved(true);
    }
  }
  return { preferences, unsaved, update };
}
