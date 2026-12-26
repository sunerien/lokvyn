import {
  CircleCheck,
  CircleAlert,
  Info,
  HardDrive,
  MemoryStick,
} from "lucide-react";
import { translate, type Locale } from "./i18n";
import { assessFit, type Hardware } from "./fitEstimate";
import type { ModelVersion } from "./ModelVersionDialog";

function formatCapacity(bytes: number, disk: boolean) {
  if (disk) {
    if (bytes > 0 && bytes < 1e9)
      return Number((bytes / 1e6).toPrecision(3)) + " MB";
    return Number((bytes / 1e9).toFixed(2)) + " GB";
  }
  const gib = bytes / 1024 ** 3;
  return (gib > 0 && gib < 0.1 ? "<0.1" : Number(gib.toFixed(1))) + " GiB";
}

function Capacity({
  label,
  need,
  capacity,
  disk = false,
  locale,
}: {
  label: string;
  need?: number;
  capacity?: number | null;
  disk?: boolean;
  locale: Locale;
}) {
  const Icon = disk ? HardDrive : MemoryStick;
  const over = need != null && capacity != null && need > capacity;
  return (
    <div className={over ? "fit-capacity over" : "fit-capacity"}>
      <div>
        <Icon size={14} aria-hidden="true" />
        {label}
        <span>
          <strong>{need ? formatCapacity(need, disk) : "—"}</strong> /{" "}
          {capacity != null
            ? formatCapacity(capacity, disk)
            : translate(locale, "Unknown")}
        </span>
      </div>
      <div className="fit-meter" aria-hidden="true">
        {need && capacity != null && (
          <span
            style={{
              width: Math.min(100, (need / Math.max(1, capacity)) * 100) + "%",
            }}
          />
        )}
      </div>
    </div>
  );
}

export default function HardwareFit({
  hardware,
  version,
  installed = false,
  locale,
}: {
  hardware: Hardware | null | undefined;
  version: Pick<ModelVersion, "tag" | "downloadSize">;
  installed?: boolean;
  locale: Locale;
}) {
  const t = (s: string) => translate(locale, s);
  const fit = assessFit(version.downloadSize, hardware, installed);
  const Icon =
    fit.tone === "good"
      ? CircleCheck
      : fit.tone === "unknown"
        ? Info
        : CircleAlert;
  return (
    <section className="hardware-fit" aria-label={t("Hardware fit")}>
      <div className="fit-heading" aria-live="polite">
        <strong className={"fit-status " + fit.tone}>
          <Icon size={16} aria-hidden="true" />
          {t(fit.verdict)}
        </strong>
        {version.tag && <code>{version.tag}</code>}
        <span>{hardware?.chip}</span>
      </div>
      {hardware !== undefined && (
        <>
          <div className="fit-capacities">
            <Capacity
              label={t("RAM needed / total")}
              need={fit.memoryBytes}
              capacity={hardware?.memoryBytes}
              locale={locale}
            />
            {!installed && (
              <Capacity
                label={t("Disk needed / free")}
                need={fit.sizeBytes}
                capacity={hardware?.diskBytes}
                disk
                locale={locale}
              />
            )}
          </div>
          <div className="fit-note">
            {fit.ranged && t("Upper estimate") + " · "}
            {t(fit.advice)}
            <details>
              <summary>{t("How it’s estimated")}</summary>
              <p>
                {t(
                  "For a short context, allow 20% above the model size (at least 1 GiB extra). Less than 3 GiB left for the system is tight. Actual use depends on context, backend and other apps.",
                )}
              </p>
              {!installed && (
                <p>
                  {t(
                    "Storage assumes a full download to the model drive detected by Lokvyn. Shared files or a different Ollama directory can change the result.",
                  )}
                </p>
              )}
            </details>
          </div>
        </>
      )}
    </section>
  );
}
