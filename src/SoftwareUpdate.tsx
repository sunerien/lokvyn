import { Channel, invoke } from "@tauri-apps/api/core";
import { ArrowDownToLine, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { translate, type Locale } from "./i18n";

type Offer = { version: string; notes: string; size: number };
type Progress =
  | { phase: "download"; received: number; total: number }
  | { phase: "prepare" | "verify" | "waiting" | "install" };
type State =
  | { phase: "idle" | "checking" | "current" | "cancelled" }
  | { phase: "available"; offer: Offer }
  | { phase: "error"; message: string }
  | Progress;

const errors: Record<string, string> = {
  appNetwork:
    "Could not reach the update service. Check your connection and try again.",
  appDownload: "The download was interrupted. Check for updates to retry.",
  appInvalid:
    "The update information is invalid or incompatible with this Mac.",
  appSignature:
    "The update signature could not be verified. Installation stopped.",
  appChanged: "The available version changed. Check again before updating.",
  appSpace: "Free at least 512 MiB of disk space and retry.",
  appReadOnly: "Move Lokvyn to a writable Applications folder and reopen it.",
  appInstall: "Installation failed. Retry or reinstall Lokvyn from the DMG.",
  appRestart:
    "The update was installed. Reopen Lokvyn manually or reinstall from the DMG.",
  appBusy: "An app update is already in progress.",
  appUnsupported: "App updates require an Apple Silicon Mac.",
  appUnconfigured: "This build does not have an update signing key.",
};
function failure(error: unknown): State {
  if (error === "appCancelled") return { phase: "cancelled" };
  const message =
    typeof error === "string" && Object.hasOwn(errors, error)
      ? errors[error]
      : "App update failed. Please try again.";
  return { phase: "error", message };
}

const mib = (n: number) => (n / 1048576).toFixed(1) + " MiB";

type Props = {
  version: string;
  locale: Locale;
  automatic: boolean;
  setAutomatic: (value: boolean) => void;
  inSettings: boolean;
  review: () => void;
};

// Keep this component mounted while navigating so progress and cancellation persist.
export default function SoftwareUpdate({
  version,
  locale,
  automatic,
  setAutomatic,
  inSettings,
  review,
}: Props) {
  const t = (key: string) => translate(locale, key);
  const [state, setState] = useState<State>({ phase: "idle" });
  const startup = useRef(automatic);
  async function check() {
    setState({ phase: "checking" });
    try {
      const offer = await invoke<Offer | null>("app_update_check");
      setState(offer ? { phase: "available", offer } : { phase: "current" });
    } catch (error) {
      setState(failure(error));
    }
  }
  useEffect(() => {
    if (!startup.current) return;
    startup.current = false;
    void check();
  }, []);

  async function install(offer: Offer) {
    setState({ phase: "prepare" });
    const progress = new Channel<Progress>();
    let active = true;
    progress.onmessage = (step) => {
      if (active) setState(step);
    };
    try {
      await invoke("app_update_install", { version: offer.version, progress });
    } catch (error) {
      setState(failure(error));
    } finally {
      active = false;
    }
  }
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
        <button
          className="text-button"
          onClick={() => setState({ phase: "idle" })}
        >
          {t("Remind me later")}
        </button>
      </div>
    );
  }
  return (
    <section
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
          <button
            className="text-button"
            onClick={() =>
              void invoke("app_update_recovery").catch(() =>
                setState({
                  phase: "error",
                  message:
                    "Visit github.com/sunerien/lokvyn/releases/latest to download the DMG.",
                }),
              )
            }
          >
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
              <button
                className="text-button"
                onClick={() => setState({ phase: "idle" })}
              >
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
    </section>
  );
}
