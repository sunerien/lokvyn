import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowDownToLine, X } from "lucide-react";
import { translate, type Locale } from "./i18n";

export type ModelVersion = {
  tag: string;
  downloadSize: string | null;
  context?: string | null;
  input?: string | null;
};

function tagPrecision(tag: string) {
  return tag
    .match(
      /(?:^|-)((?:i?q[0-9]+|tq[0-9]+)(?:_[a-z0-9]+)*|(?:nv|mx)?fp[0-9]+|bf16|f16|f32|int[48])(?:-|$)/i,
    )?.[1]
    .toUpperCase();
}

export default function ModelVersionDialog({
  modelName,
  versions,
  installed,
  connected,
  locale,
  onCancel,
  onDownload,
}: {
  modelName: string;
  versions: ModelVersion[];
  installed: string[];
  connected: boolean;
  locale: Locale;
  onCancel: () => void;
  onDownload: (tag: string) => void;
}) {
  const t = (source: string) => translate(locale, source);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(
    versions.some(({ tag }) => tag === "latest") &&
      !installed.includes("latest")
      ? "latest"
      : "",
  );
  const [precisions, setPrecisions] = useState(
    new Map<string, string | null>(),
  );
  const choice = versions.find(
    ({ tag }) => tag === selected && !installed.includes(tag),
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

  useEffect(() => {
    // Only unqualified tags need a detail page. Stop scheduling work on close.
    const missing = versions.filter(({ tag }) => !tagPrecision(tag));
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
  }, [modelName, versions]);

  return (
    <dialog
      ref={dialogRef}
      className="version-dialog"
      aria-labelledby="version-title"
      onCancel={onCancel}
    >
      <div className="version-heading">
        <h2 id="version-title">
          {t("Choose a version")} <span>{modelName}</span>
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
      <div
        className="version-list"
        role="radiogroup"
        aria-labelledby="version-title"
      >
        <div className="version-columns" aria-hidden="true">
          <span>{t("Version tag")}</span>
          <span>{t("Precision")}</span>
          <span>{t("Size")}</span>
        </div>
        {versions.map(({ tag, downloadSize }) => {
          const precision = tagPrecision(tag) ?? precisions.get(tag);
          const local = installed.includes(tag);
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
                  local && t("Installed"),
                  precisionLabel,
                  sizeLabel,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                checked={selected === tag}
                disabled={local}
                onChange={() => setSelected(tag)}
              />
              <span className="version-tag">
                <strong>{tag}</strong>
                {tag === "latest" && (
                  <span className="version-default">{t("Default")}</span>
                )}
                {local && (
                  <span className="installed-label">{t("Installed")}</span>
                )}
              </span>
              <span>{precisionLabel}</span>
              <span>{sizeLabel}</span>
            </label>
          );
        })}
      </div>
      <div className="version-actions">
        <button className="version-cancel" type="button" onClick={onCancel}>
          {t("Cancel")}
        </button>
        <button
          type="button"
          className="primary"
          disabled={!choice || !connected}
          onClick={() => choice && onDownload(choice.tag)}
        >
          <ArrowDownToLine size={16} aria-hidden="true" />
          {t("Confirm download")}
          {choice?.downloadSize && ` · ${choice.downloadSize}`}
        </button>
      </div>
    </dialog>
  );
}
