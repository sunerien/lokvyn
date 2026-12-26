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
    ["Precision", overview?.quantization],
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
  installed: string[];
  capabilities: ReactNode;
  action: ReactNode;
  progress: ReactNode;
  versionsPending: boolean;
  versionsFailed: boolean;
  retryVersions: () => void;
  onBack: () => void;
}) {
  const t = (source: string) => translate(locale, source);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const workspace = back.current?.closest(".workspace-content");
    if (workspace) workspace.scrollTop = 0;
    back.current?.focus({ preventScroll: true });
  }, []);
  const version = model.cloud
    ? undefined
    : (model.variants?.find(({ tag }) => tag === "latest") ??
      model.variants?.[0]);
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
                {model.downloads}
              </span>
            )}
          </div>
          {progress}
        </div>
        <div className="catalog-page-action">{action}</div>
      </header>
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
          {!model.cloud && versions.length > 0 && (
            <details className="catalog-versions" open={versions.length <= 5}>
              <summary>
                {t("Available versions")} ({versions.length})
              </summary>
              <ul>
                {versions.map(({ tag, downloadSize }) => (
                  <li key={tag}>
                    <code>{tag}</code>
                    {installed.includes(tag) && (
                      <span className="installed-label">{t("Installed")}</span>
                    )}
                    <span>{downloadSize ?? t("Size unavailable")}</span>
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
