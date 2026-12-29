import { invoke } from "@tauri-apps/api/core";
import type { Setup } from "./runtime";
import { useState } from "react";
import { translate, type Locale } from "./i18n";

export default function RuntimeSetup({
  step,
  locale,
  upgrade = false,
}: {
  step: Setup;
  upgrade?: boolean;
  locale: Locale;
}) {
  const t = (key: string) => translate(locale, key);
  const [cancelling, setCancelling] = useState(false);
  const mib = (value: number) => (value / 1048576).toFixed(1) + " MiB";
  return (
    <div className="runtime-setup">
      <div role="status">
        <strong>
          {t(
            step.phase === "activate"
              ? "Checking the new engine…"
              : step.phase === "waiting"
                ? "Waiting for active requests to finish…"
                : step.phase === "verify"
                  ? "Verifying Ollama…"
                  : step.phase === "starting"
                    ? "Setup complete. Starting Ollama…"
                    : upgrade
                      ? "Updating Ollama…"
                      : "Preparing local Ollama…",
          )}
        </strong>
        <p>
          {t(
            upgrade
              ? "The previous version is kept until the new engine is healthy."
              : "Lokvyn downloads the runtime for you. Choose models separately.",
          )}
        </p>
      </div>
      {step.phase === "download" && (
        <>
          <progress
            aria-label={t("Runtime download")}
            max={step.total}
            value={step.received}
          />
          <span>
            {mib(step.received)} / {mib(step.total)}
          </span>
        </>
      )}
      {step.phase !== "starting" && step.phase !== "activate" && (
        <button
          className="text-button"
          disabled={cancelling}
          onClick={() => {
            setCancelling(true);
            void invoke("runtime_cancel").catch(() => setCancelling(false));
          }}
        >
          {t(
            cancelling
              ? "Cancelling…"
              : upgrade
                ? "Cancel update"
                : "Cancel setup",
          )}
        </button>
      )}
    </div>
  );
}
