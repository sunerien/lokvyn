import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowDownToLine, X } from "lucide-react";
import { useHardware, assessFit } from "./fitEstimate";
import { recommend, tagPrecision } from "./catalogVersions";
import HardwareFit from "./HardwareFit";
import { translate, type Locale } from "./i18n";

export type ModelVersion = {
  tag: string;
  cloud?: boolean;
  digest?: string | null;
  downloadSize: string | null;
  context?: string | null;
  input?: string | null;
};

export default function ModelVersionDialog({
  modelName,
  versions,
  installed,
  updates,
  preferredTag,
  connected,
  locale,
  onCancel,
  onDownload,
}: {
  modelName: string;
  versions: ModelVersion[];
  installed: string[];
  updates: string[];
  preferredTag?: string;
  connected: boolean;
  locale: Locale;
  onCancel: () => void;
  onDownload: (tag: string) => void;
}) {
  const t = (source: string) => translate(locale, source);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const hardware = useHardware();
  const single = versions.length === 1;
  const available = versions.filter(
    ({ tag }) => !installed.includes(tag || "latest") || updates.includes(tag),
  );
  const recommended = recommend(versions, hardware, installed)?.tag;
  const [picked, setPicked] = useState<string>();
  const selected =
    picked ??
    available.find((v) => v.tag === preferredTag)?.tag ??
    available.find((v) => updates.includes(v.tag))?.tag ??
    recommended ??
    available.find((v) => v.tag === "latest" || single)?.tag;
  const choice = available.find((v) => v.tag === selected);
  const updating = !!choice && updates.includes(choice.tag);
  const [precisions, setPrecisions] = useState(
    new Map<string, string | null>(),
  );
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    (
      dialog.querySelector<HTMLInputElement>("input:checked") ??
      dialog.querySelector<HTMLInputElement>("input:enabled")
    )?.focus();
    return () => dialog.close();
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || picked !== undefined || !dialog.querySelector("input:focus"))
      return;
    dialog.querySelector<HTMLInputElement>("input:checked")?.focus();
  }, [selected, picked]);

  useEffect(() => {
    if (single) return;
    // Only unqualified tags need a detail page. Stop scheduling work on close.
    const missing = versions.filter(({ tag }) => tag && !tagPrecision(tag));
    let active = true;
    async function resolveNext() {
      while (active) {
        const version = missing.shift();
        if (!version) return;
        const { tag } = version;
        const result = await invoke<string | null>(
          "ollama_catalog_quantization",
          { modelName, tag },
        ).catch(() => null);
        if (active) {
          setPrecisions((current) =>
            new Map(current).set(
              tag,
              typeof result === "string" ? result : null,
            ),
          );
        }
      }
    }
    for (let i = 0; i < 3; i++) void resolveNext();
    return () => {
      active = false;
    };
  }, [modelName, single, versions]);

  return (
    <dialog
      ref={dialogRef}
      className="version-dialog"
      aria-labelledby="version-title"
      onCancel={onCancel}
    >
      <div className="version-heading">
        <h2 id="version-title">
          {t(single ? "Download model" : "Choose a version")}{" "}
          <span>{modelName}</span>
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("Close")}
          onClick={onCancel}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      {!single && (
        <div
          className="version-list"
          role="radiogroup"
          aria-labelledby="version-title"
        >
          <div className="version-columns" aria-hidden="true">
            <span>{t("Version tag")}</span>
            <span>{t("Precision")}</span>
            <span>{t("Size")}</span>
            <span>{t("Hardware fit")}</span>
          </div>
          {versions.map(({ tag, downloadSize }) => {
            const precision = tagPrecision(tag) ?? precisions.get(tag);
            const local = installed.includes(tag);
            const update = updates.includes(tag);
            const fit = assessFit(downloadSize, hardware, local && !update);
            const precisionLabel =
              precision === undefined
                ? t("Loading...")
                : (precision ?? t("Not provided"));
            const sizeLabel = downloadSize ?? t("Size unavailable");
            return (
              <label key={tag} className="version-row">
                <input
                  type="radio"
                  name="model-version"
                  value={tag}
                  aria-label={[
                    tag,
                    tag === "latest" && t("Default"),
                    update ? t("Update available") : local && t("Installed"),
                    tag === recommended && t("Recommended"),
                    precisionLabel,
                    sizeLabel,
                    t(fit.verdict),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  checked={selected === tag}
                  disabled={local && !update}
                  onChange={() => setPicked(tag)}
                />
                <span className="version-tag">
                  <strong>{tag}</strong>
                  {tag === "latest" && (
                    <span className="version-default">{t("Default")}</span>
                  )}
                  {tag === recommended && (
                    <span className="fit-recommended">{t("Recommended")}</span>
                  )}
                  {update && (
                    <span className="update-label">
                      {t("Update available")}
                    </span>
                  )}
                  {local && !update && (
                    <span className="installed-label">{t("Installed")}</span>
                  )}
                </span>
                <span>{precisionLabel}</span>
                <span>{sizeLabel}</span>
                <span className={"fit-status " + fit.tone}>
                  {t(fit.verdict)}
                </span>
              </label>
            );
          })}
        </div>
      )}
      {choice && (
        <HardwareFit version={choice} hardware={hardware} locale={locale} />
      )}
      {updating && (
        <p className="update-warning">
          {t("The library version differs. Updating replaces this local tag.")}
        </p>
      )}
      <div className="version-actions">
        <button className="version-cancel" type="button" onClick={onCancel}>
          {t("Cancel")}
        </button>
        <button
          type="button"
          className="primary"
          disabled={!choice || !connected || hardware === undefined}
          onClick={() => choice && onDownload(choice.tag)}
        >
          <ArrowDownToLine size={16} aria-hidden="true" />
          {t(updating ? "Confirm update" : "Confirm download")}
          {choice?.downloadSize && ` · ${choice.downloadSize}`}
        </button>
      </div>
    </dialog>
  );
}
