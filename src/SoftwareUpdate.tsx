import { invoke } from "@tauri-apps/api/core";
import { ArrowDownToLine, RefreshCw } from "lucide-react";
import { translate, type Locale } from "./i18n";
import type { useSoftwareUpdate } from "./useSoftwareUpdate";

const mib = (n: number) => (n / 1048576).toFixed(1) + " MiB";

type Props = {
  updater: ReturnType<typeof useSoftwareUpdate>;
  version: string;
  locale: Locale;
  automatic: boolean;
  setAutomatic: (value: boolean) => void;
  inSettings: boolean;
  review: () => void;
};

export default function SoftwareUpdate({
  updater,
  version,
  locale,
  automatic,
  setAutomatic,
  inSettings,
  review,
}: Props) {
  const t = (key: string) => translate(locale, key);
  const { state, check, install, defer, openRecovery } = updater;
  const phase = state.phase;
  const installing =
    phase === "install" ||
    phase === "verify" ||
    phase === "waiting" ||
    phase === "prepare" ||
    phase === "download";
  if (!inSettings && !installing) {
    if (phase !== "available") return null;
    return (
      <div className="runtime-setup" role="status">
        <strong>
          {t("Lokvyn update available")} · {state.offer.version}
        </strong>
        <button className="text-button" onClick={review}>
          {t("Review app update")}
        </button>
        <button className="text-button" onClick={defer}>
          {t("Remind me later")}
        </button>
      </div>
    );
  }
  return (
    <div
      role="region"
      className="settings-section software-update"
      aria-label={t("Software Update")}
    >
      {inSettings && (
        <>
          <div className="settings-heading">
            <h2>
              <ArrowDownToLine size={16} />
              {t("Software Update")}
            </h2>
            <button
              className="text-button"
              disabled={installing || phase === "checking"}
              onClick={() => void check()}
            >
              <RefreshCw size={14} />
              {t(
                phase === "checking"
                  ? "Checking for updates…"
                  : "Check for app updates",
              )}
            </button>
          </div>
          <div className="preference-row">
            <span>{t("Application version")}</span>
            <div>{version || t("Version unavailable")}</div>
          </div>
          <div className="preference-row">
            <span>{t("Check for app updates at startup")}</span>
            <button
              type="button"
              role="switch"
              className="text-button settings-toggle"
              aria-label={t("Check for app updates at startup")}
              aria-checked={automatic}
              onClick={() => setAutomatic(!automatic)}
            />
          </div>
        </>
      )}
      {phase === "current" && <p role="status">{t("Lokvyn is up to date.")}</p>}
      {phase === "cancelled" && (
        <p role="status">{t("App update cancelled.")}</p>
      )}
      {phase === "error" && (
        <div className="settings-actions">
          <span className="settings-warning" role="alert">
            {t(state.message)}
          </span>
          <button className="text-button" onClick={() => void openRecovery()}>
            {t("Download DMG")}
          </button>
        </div>
      )}
      {phase === "available" && (
        <div className="update-offer">
          <strong>
            Lokvyn {state.offer.version} · {mib(state.offer.size)}
          </strong>
          <div className="update-notes">{state.offer.notes}</div>
          <div className="settings-reset">
            <span>
              {t(
                "Lokvyn will restart after active requests and downloads finish.",
              )}
            </span>
            <div>
              <button className="text-button" onClick={defer}>
                {t("Remind me later")}
              </button>
              <button
                className="primary"
                onClick={() => void install(state.offer)}
              >
                {t("Update now")}
              </button>
            </div>
          </div>
        </div>
      )}
      {installing && (
        <div className="runtime-setup">
          <strong role="status">
            {t(
              phase === "waiting"
                ? "Waiting for active requests and downloads to finish…"
                : phase === "verify"
                  ? "Verifying app update…"
                  : phase === "install"
                    ? "Installing and restarting Lokvyn…"
                    : "Downloading app update…",
            )}
          </strong>
          {phase === "download" && (
            <>
              <progress
                aria-label={t("App update progress")}
                value={state.received}
                max={state.total}
              />
              <span>
                {mib(state.received)} / {mib(state.total)}
              </span>
            </>
          )}
          {phase !== "install" && (
            <button
              className="text-button"
              onClick={() => void invoke("app_update_cancel")}
            >
              {t("Cancel app update")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
