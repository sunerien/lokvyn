import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";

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

// Keep update state alive while the Settings page is unmounted.
export function useSoftwareUpdate(automatic: boolean) {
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
  function defer() {
    setState({ phase: "idle" });
  }
  async function openRecovery() {
    try {
      await invoke("app_update_recovery");
    } catch {
      setState({
        phase: "error",
        message:
          "Visit github.com/sunerien/lokvyn/releases/latest to download the DMG.",
      });
    }
  }
  return { state, check, install, defer, openRecovery };
}
