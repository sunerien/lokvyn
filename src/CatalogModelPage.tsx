import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  ArrowDownToLine,
  BookOpen,
  CalendarDays,
  Layers,
} from "lucide-react";
import { Select } from "./FormControls";
import {
  formatDownloads,
  isCloud,
  recommend,
  tagPrecision,
} from "./catalogVersions";
import { useHardware } from "./fitEstimate";
import HardwareFit from "./HardwareFit";
import { translate, type Locale } from "./i18n";
import type { CatalogModel } from "./WorkspaceViews";
import type { ModelVersion } from "./ModelVersionDialog";

type Overview = {
  architecture: string | null;
  parameters: string | null;
  quantization: string | null;
  license: string | null;
  updated: string | null;
  readme: { kind: "paragraph" | "heading" | "item" | "code"; text: string }[];
};

function ModelOverview({
  modelName,
  version,
  locale,
  children,
}: {
  modelName: string;
  version?: ModelVersion;
  locale: Locale;
  children: ReactNode;
}) {
  const t = (source: string) => translate(locale, source);
  const tag = version?.tag ?? null;
  const [overview, setOverview] = useState<Overview | null>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void invoke<Overview>("ollama_catalog_overview", { modelName, tag })
        .then((data) => {
          if (active) setOverview(data);
        })
        .catch(() => {
          if (active) setOverview(null);
        });
    }, 0);
    return () => {
      window.clearTimeout(timer);
      active = false;
    };
  }, [modelName, tag, attempt]);

  const input = version?.input
    ?.split(",")
    .map((value) => {
      const name = value.trim();
      return ["Text", "Image", "Audio", "Video"].includes(name)
        ? t(name)
        : name;
    })
    .join(locale === "zh-CN" ? "、" : ", ");
  const updated = overview?.updated;
  const timestamp = updated ? Date.parse(updated) : NaN;
  const specs: [string, string | null | undefined][] = [
    ["Version tag", tag],
    ["Size", version?.downloadSize],
    ["Parameters", overview?.parameters],
    [
      "Precision",
      overview?.quantization ?? (tag ? tagPrecision(tag) : undefined),
    ],
    ["Context window", version?.context],
    ["Input types", input],
    ["Architecture", overview?.architecture],
    ["License", overview?.license],
  ];
  return (
    <div className="catalog-overview">
      <article className="catalog-readme">
        <h3>
          <BookOpen size={16} aria-hidden="true" />
          {t("Model overview")}
        </h3>
        {overview === undefined ? (
          <p role="status">{t("Loading model details...")}</p>
        ) : overview === null ? (
          <p role="status">
            {t("Could not load model details")}{" "}
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setOverview(undefined);
                setAttempt((n) => n + 1);
              }}
            >
              {t("Retry details")}
            </button>
          </p>
        ) : overview.readme.length ? (
          overview.readme.map(({ kind, text }, index) => {
            if (kind === "heading") return <h4 key={index}>{text}</h4>;
            if (kind === "code")
              return (
                <pre key={index}>
                  <code>{text}</code>
                </pre>
              );
            return (
              <p
                key={index}
                className={kind === "item" ? "readme-item" : undefined}
              >
                {text}
              </p>
            );
          })
        ) : (
          <p>{t("Model details unavailable")}</p>
        )}
      </article>
      <aside className="catalog-specs">
        <h3>
          <Layers size={16} aria-hidden="true" />
          {t("Model information")}
        </h3>
        <dl>
          {specs.map(
            ([label, value]) =>
              value && (
                <div key={label}>
                  <dt>{t(label)}</dt>
                  <dd>
                    {value}
                    {label === "Version tag" && tag === "latest" && (
                      <span className="version-default">{t("Default")}</span>
                    )}
                  </dd>
                </div>
              ),
          )}
        </dl>
        {children}
        <div className="catalog-source">
          {updated && (
            <span>
              <CalendarDays size={14} aria-hidden="true" />
              {t("Updated")}{" "}
              {Number.isFinite(timestamp)
                ? new Intl.DateTimeFormat(locale, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }).format(timestamp)
                : updated}
            </span>
          )}
          <span>{t("Library page")}</span>
          <code>https://ollama.com/library/{modelName}</code>
        </div>
      </aside>
    </div>
  );
}

export default function CatalogModelPage({
  model,
  locale,
  versions,
  cloudVersions,
  preferredTag,
  states,
  inventoryStale,
  onCheck,
  installed,
  capabilities,
  action,
  progress,
  versionsPending,
  versionsFailed,
  retryVersions,
  onBack,
}: {
  model: CatalogModel;
  locale: Locale;
  versions: ModelVersion[];
  cloudVersions: ModelVersion[];
  preferredTag?: string;
  states: Map<string, "current" | "update" | "unknown">;
  inventoryStale: boolean;
  onCheck: () => Promise<void>;
  installed: string[];
  capabilities: ReactNode;
  action: (requestedTag?: string) => ReactNode;
  progress: ReactNode;
  versionsPending: boolean;
  versionsFailed: boolean;
  retryVersions: () => void;
  onBack: () => void;
}) {
  const t = (source: string) => translate(locale, source);
  const hardware = useHardware(!model.cloud);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const workspace = back.current?.closest(".workspace-content");
    if (workspace) workspace.scrollTop = 0;
    back.current?.focus({ preventScroll: true });
  }, []);
  const [selectedTag, setSelectedTag] = useState<string>();
  const [checking, setChecking] = useState(false);
  const options = [...versions, ...cloudVersions];
  const version =
    options.find((v) => v.tag === (selectedTag ?? preferredTag)) ??
    versions.find((v) => v.tag === "latest") ??
    versions[0] ??
    cloudVersions[0];
  const remote = version ? isCloud(version) : model.cloud;
  const status = states.get(version?.tag);
  const showStatus =
    !checking && !inventoryStale && !remote && installed.includes(version?.tag);
  const recommended = recommend(versions, hardware, installed);
  function label(v: ModelVersion) {
    return [
      v.tag,
      isCloud(v) && t("cloud"),
      v.tag === "latest" && t("Default"),
      v.tag === recommended?.tag && t("Recommended"),
      installed.includes(v.tag) &&
        t(states.get(v.tag) === "update" ? "Update available" : "Installed"),
      v.downloadSize,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  return (
    <section className="catalog-page" aria-labelledby="catalog-title">
      <button
        ref={back}
        type="button"
        className="text-button catalog-back"
        onClick={onBack}
      >
        <ArrowLeft size={15} aria-hidden="true" />
        {t("Back to models")}
      </button>
      <header className="catalog-hero">
        <div>
          <h2 id="catalog-title">{model.name}</h2>
          <p>{model.description}</p>
          <div className="catalog-meta">
            {capabilities}
            {model.downloads && (
              <span>
                <ArrowDownToLine size={14} aria-hidden="true" />
                {formatDownloads(model.downloads, locale)}
              </span>
            )}
          </div>
          {progress}
        </div>
        <div className="catalog-page-action">
          {checking ? (
            <span className="catalog-last-updated" role="status">
              {t("Checking versions…")}
            </span>
          ) : remote && !model.cloud ? (
            <span className="cloud-only-label">{t("Cloud version")}</span>
          ) : (
            action(version?.tag)
          )}
        </div>
      </header>
      {!versionsPending && (options.length > 1 || installed.length > 0) && (
        <div className="detail-version">
          {options.length > 1 && (
            <Select
              label={t("Model version")}
              options={options.map((v) => ({ value: v.tag, label: label(v) }))}
              value={version.tag}
              onChange={setSelectedTag}
            />
          )}
          {!remote && recommended && recommended.tag !== version?.tag && (
            <button
              className="text-button"
              type="button"
              onClick={() => setSelectedTag(recommended.tag)}
            >
              {t("Recommended")} · {recommended.tag}
            </button>
          )}
          {inventoryStale && installed.length > 0 && !checking && (
            <span className="unavailable" role="alert">
              {t("Could not refresh installed models. Update status unknown.")}
            </span>
          )}
          {showStatus && (
            <span
              className={
                status === "update" ? "update-label" : "catalog-last-updated"
              }
            >
              {t(
                status === "current"
                  ? "Up to date"
                  : status === "update"
                    ? "Update available"
                    : "Update status unknown",
              )}
            </span>
          )}
          {installed.length > 0 && (
            <button
              type="button"
              className="text-button check-updates"
              disabled={checking}
              onClick={async () => {
                setChecking(true);
                try {
                  await onCheck();
                } finally {
                  setChecking(false);
                }
              }}
            >
              {t(
                checking
                  ? "Checking versions…"
                  : inventoryStale
                    ? "Retry check"
                    : "Check for updates",
              )}
            </button>
          )}
        </div>
      )}
      {!remote && !versionsPending && !versionsFailed && (
        <HardwareFit
          hardware={hardware}
          locale={locale}
          version={
            version ?? { tag: "", downloadSize: model.downloadSize ?? null }
          }
          installed={
            installed.includes(version?.tag ?? "latest") && status !== "update"
          }
        />
      )}
      {versionsPending ? (
        <p role="status">{t("Loading model details...")}</p>
      ) : (
        <ModelOverview
          key={version?.tag ?? ""}
          locale={locale}
          modelName={model.name}
          version={version}
        >
          {versionsFailed && (
            <button
              type="button"
              className="text-button"
              onClick={retryVersions}
            >
              {t("Retry details")} {model.name}
            </button>
          )}
          {options.length > 0 && (
            <details className="catalog-versions" open={options.length <= 5}>
              <summary>
                {t("Available versions")} ({options.length})
              </summary>
              <ul>
                {options.map(({ tag, downloadSize }) => (
                  <li key={tag}>
                    <button
                      type="button"
                      className="text-button"
                      aria-pressed={version.tag === tag}
                      onClick={() => setSelectedTag(tag)}
                    >
                      <code>{tag}</code>
                    </button>
                    {installed.includes(tag) && (
                      <span className="installed-label">
                        {t(
                          states.get(tag) === "update"
                            ? "Update available"
                            : "Installed",
                        )}
                      </span>
                    )}
                    <span>
                      {cloudVersions.some((v) => v.tag === tag)
                        ? t("cloud")
                        : (downloadSize ?? t("Size unavailable"))}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </ModelOverview>
      )}
    </section>
  );
}
