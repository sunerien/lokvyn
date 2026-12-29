import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { translate, type Locale } from "./i18n";
import { setupError } from "./runtime";

type Offer = { version: string; size: number };
type Props = {
  owner: number;
  locale: Locale;
  automatic: boolean;
  busy: boolean;
  setAutomatic: (value: boolean) => void;
  upgrade: (version: string) => Promise<void>;
};

export default function EngineUpdates({
  owner,
  locale,
  automatic,
  busy,
  setAutomatic,
  upgrade,
}: Props) {
  const t = (s: string) => translate(locale, s);
  const [checking, setChecking] = useState(false);
  const [offer, setOffer] = useState<Offer>();
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState(false);
  const started = useRef(false);
  const check = useCallback(async () => {
    setChecking(true);
    setConfirm(false);
    setOffer(undefined);
    setNotice("");
    try {
      const found = await invoke<Offer | null>("runtime_check", { owner });
      if (found) setOffer(found);
      else setNotice("The managed engine is up to date.");
    } catch (error) {
      setNotice(
        error === "runtimeNetwork"
          ? "Unable to check for updates. Check your connection and retry."
          : (setupError(error) ?? "Update check failed."),
      );
    } finally {
      setChecking(false);
    }
  }, [owner]);
  useEffect(() => {
    if (!automatic || started.current || busy) return;
    started.current = true;
    void check();
  }, [automatic, check, busy]);
  return (
    <>
      <div className="preference-row">
        <span>{t("Check for engine updates when opening Settings")}</span>
        <button
          type="button"
          role="switch"
          className="text-button settings-toggle"
          aria-label={t("Check for engine updates when opening Settings")}
          aria-checked={automatic}
          onClick={() => setAutomatic(!automatic)}
        />
      </div>
      <div className="settings-actions">
        <button
          className="text-button"
          disabled={checking || busy}
          onClick={() => void check()}
        >
          {t(checking ? "Checking for updates…" : "Check for engine updates")}
        </button>
        {notice && <span role="status">{t(notice)}</span>}
        {offer && !busy && (
          <>
            <span>
              Ollama {offer.version} · {(offer.size / 1048576).toFixed(1)} MiB
            </span>
            <button
              className="text-button"
              onClick={() =>
                void invoke("runtime_release_notes", {
                  version: offer.version,
                }).catch(() => setNotice("Could not open release notes."))
              }
            >
              {t("Release notes")}
            </button>
            {!confirm && (
              <button className="text-button" onClick={() => setConfirm(true)}>
                {t("Update engine")}
              </button>
            )}
          </>
        )}
      </div>
      {offer && confirm && !busy && (
        <div className="settings-reset">
          <span>
            {t(
              "Restart the managed engine after active requests finish? Models and chats will be kept.",
            )}
          </span>
          <div>
            <button className="text-button" onClick={() => setConfirm(false)}>
              {t("Cancel")}
            </button>
            <button
              className="primary"
              onClick={() => {
                setConfirm(false);
                setOffer(undefined);
                void upgrade(offer.version);
              }}
            >
              {t("Update and restart")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
