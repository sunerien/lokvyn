import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowUp,
  Box,
  Check,
  CircleDashed,
  Download,
  KeyRound,
  MessageSquare,
  Pause,
  Play,
  Search,
  RefreshCw,
  Rows2,
  Rows3,
  Server,
  X,
} from "lucide-react";
import { translate, type Locale } from "./i18n";
import VersionFilters from "./VersionFilters";
import {
  defaultFilters,
  filterVersions,
  formatDownloads,
  isCloud,
  recommend,
  updateState,
} from "./catalogVersions";
import { parseCatalogSizeValues, useHardware } from "./fitEstimate";
import CatalogModelPage from "./CatalogModelPage";
import ModelVersionDialog, { type ModelVersion } from "./ModelVersionDialog";
import { Select, TextArea, TextInput } from "./FormControls";

export type Density = "standard" | "compact";

const densities = [
  { value: "standard", label: "Standard", icon: Rows2 },
  { value: "compact", label: "Compact", icon: Rows3 },
] as const;

export type View =
  | "Discover"
  | "Installed models"
  | "Running models"
  | "Downloads"
  | "Chat"
  | "API access"
  | "Settings";

export type CatalogModel = {
  name: string;
  description: string;
  capabilities: string[];
  cloud?: boolean;
  downloads: string | null;
  sizes: string[];
  downloadSize?: string | null;
  variants?: ModelVersion[];
};

type Catalog = {
  state: "idle" | "loading" | "loaded" | "error";
  models: CatalogModel[];
  page: number;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreError: boolean;
};
type CatalogModelDetailState =
  | { state: "loading" }
  | {
      state: "loaded";
      value: Pick<CatalogModel, "variants" | "downloadSize">;
      stale?: boolean;
    }
  | { state: "error" };

export type DownloadTask = {
  model: string;
  state: "queued" | "downloading" | "paused" | "completed" | "error";
  message: string;
  completed: number | null;
  total: number | null;
};

function progressPercent(task: DownloadTask) {
  if (
    !task.total ||
    task.total <= 0 ||
    task.completed === null ||
    task.completed < 0
  )
    return undefined;
  return Math.min(100, Math.round((task.completed / task.total) * 100));
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit += 1;
  } while (value >= 1024 && unit < units.length - 1);
  return `${value.toFixed(1)} ${units[unit]}`;
}

function modelCatalogSize(model: CatalogModel) {
  const variants = model.variants ?? [];
  const parameterVariants = variants.filter((variant) =>
    model.sizes.includes(variant.tag),
  );
  const summaryVariants =
    parameterVariants.length > 0 ? parameterVariants : variants;
  const sizes = summaryVariants.flatMap((variant) =>
    parseCatalogSizeValues(variant.downloadSize),
  );
  if (sizes.length === 0) return model.downloadSize ?? "-";

  const smallest = sizes.reduce((current, size) =>
    size.bytes < current.bytes ? size : current,
  );
  const largest = sizes.reduce((current, size) =>
    size.bytes > current.bytes ? size : current,
  );
  return smallest.bytes === largest.bytes
    ? smallest.label
    : `${smallest.label} - ${largest.label}`;
}

function installedTags(modelName: string, models: string[]) {
  return models
    .filter((name) => name === modelName || name.startsWith(modelName + ":"))
    .map((name) => name.split(":")[1] ?? "latest");
}

function downloadVersions(model: CatalogModel): ModelVersion[] {
  const versions = model.variants ?? [];
  // A partial tags page can omit parameter choices advertised by the catalog.
  const missing = model.sizes.filter(
    (size) =>
      !versions.some(({ tag }) => tag === size || tag.startsWith(`${size}-`)),
  );
  if (!missing.length) return versions;
  return [...versions, ...missing.map((tag) => ({ tag, downloadSize: null }))];
}

function ModelSelector({
  models,
  model,
  setModel,
  locale,
}: {
  models: string[];
  model: string;
  setModel: (model: string) => void;
  locale: Locale;
}) {
  const t = (source: string) => translate(locale, source);
  return (
    <Select
      label={t("Select model")}
      value={model}
      onChange={setModel}
      options={[
        { value: "", label: t("Select an installed model") },
        ...models.map((name) => ({ value: name, label: name })),
      ]}
    />
  );
}

export default function WorkspaceViews({
  view,
  catalogSelection,
  setCatalogSelection,
  installedModels,
  inventoryStale,
  refreshInstalled,
  chatModel,
  setChatModel,
  connected,
  locale,
  setLocale,
  density,
  onDensityChange,
  appVersion,
  catalog,
  catalogUpdatedAt,
  catalogRefreshError,
  catalogModelDetails,
  loadCatalogModelDetails,
  catalogQuery,
  setCatalogQuery,
  catalogSort,
  setCatalogSort,
  catalogCapability,
  setCatalogCapability,
  retryCatalog,
  loadMoreCatalog,
  downloads,
  startDownload,
  pauseDownload,
  cancelDownload,
  clearCompleted,
}: {
  view: View;
  catalogSelection: CatalogModel | null;
  setCatalogSelection: (model: CatalogModel | null) => void;
  installedModels: { name: string; digest?: string | null }[];
  inventoryStale: boolean;
  refreshInstalled: () => Promise<void>;
  chatModel: string;
  setChatModel: (model: string) => void;
  connected: boolean;
  locale: Locale;
  setLocale: (locale: Locale) => void;
  density: Density;
  onDensityChange: (density: Density) => void;
  appVersion: string;
  catalog: Catalog;
  catalogUpdatedAt: number | null;
  catalogRefreshError: boolean;
  catalogModelDetails: Record<string, CatalogModelDetailState>;
  loadCatalogModelDetails: (
    modelName: string,
    retry?: boolean,
  ) => Promise<void>;
  catalogQuery: string;
  setCatalogQuery: (query: string) => void;
  catalogSort: string;
  setCatalogSort: (sort: string) => void;
  catalogCapability: string;
  setCatalogCapability: (capability: string) => void;
  retryCatalog: () => void;
  loadMoreCatalog: () => void;
  downloads: DownloadTask[];
  startDownload: (model: string) => void;
  pauseDownload: (model: string) => void;
  cancelDownload: (model: string) => void;
  clearCompleted: () => void;
}) {
  const t = (source: string) => translate(locale, source);
  const models = installedModels.map((v) => v.name);
  const digests = new Map(
    installedModels.map((m) => [
      m.name.includes(":") ? m.name : m.name + ":latest",
      m.digest,
    ]),
  );
  const [filters, setFilters] = useState(defaultFilters);
  const hardware = useHardware(view === "Discover" && filters.fit);
  const localFilter =
    catalogCapability === "local" || catalogCapability === "cloud";
  const filtering = localFilter || Object.values(filters).some(Boolean);
  const [apiModel, setApiModel] = useState("");
  const [picker, setPicker] = useState<{
    modelName: string;
    versions: ModelVersion[];
    updates: string[];
    preferredTag?: string;
  } | null>(null);
  const returnPosition = useRef<{ name: string; top: number } | null>(null);
  const catalogEndRef = useRef<HTMLDivElement>(null);
  const catalogRowsRef = useRef<HTMLTableSectionElement>(null);
  const loadCatalogModelDetailsRef = useRef(loadCatalogModelDetails);
  const loadMoreCatalogRef = useRef(loadMoreCatalog);
  const autoLoadPending = useRef(false);
  const selectedChat = models.includes(chatModel) ? chatModel : "";
  const selectedApi = models.includes(apiModel) ? apiModel : "";

  useEffect(() => {
    loadMoreCatalogRef.current = loadMoreCatalog;
  }, [loadMoreCatalog]);

  useEffect(() => {
    loadCatalogModelDetailsRef.current = loadCatalogModelDetails;
  }, [loadCatalogModelDetails]);

  useLayoutEffect(() => {
    if (catalogSelection || !returnPosition.current) return;
    const { name, top } = returnPosition.current;
    returnPosition.current = null;
    if (view !== "Discover") return;
    const rows = catalogRowsRef.current;
    const workspace = rows?.closest(".workspace-content");
    const row = Array.from(rows?.rows ?? []).find(
      (row) => row.dataset.catalogModel === name,
    );
    row
      ?.querySelector<HTMLButtonElement>(".catalog-name")
      ?.focus({ preventScroll: true });
    if (workspace) workspace.scrollTop = top;
  }, [catalogSelection, view]);

  useEffect(() => {
    if (!catalog.loadingMore) autoLoadPending.current = false;
    if (
      view !== "Discover" ||
      catalogSelection ||
      filtering ||
      catalog.state !== "loaded" ||
      !catalog.hasMore ||
      catalog.loadMoreError ||
      catalog.loadingMore ||
      !catalogEndRef.current ||
      typeof IntersectionObserver === "undefined"
    )
      return;

    const observer = new IntersectionObserver((entries) => {
      if (
        entries.some((entry) => entry.isIntersecting) &&
        !autoLoadPending.current
      ) {
        autoLoadPending.current = true;
        loadMoreCatalogRef.current();
      }
    });
    observer.observe(catalogEndRef.current);
    return () => observer.disconnect();
  }, [
    catalogSelection,
    filtering,
    catalog.hasMore,
    catalog.loadMoreError,
    catalog.loadingMore,
    catalog.state,
    view,
  ]);

  useEffect(() => {
    if (
      view !== "Discover" ||
      catalogSelection ||
      filtering ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const modelsByName = new Map(
      catalog.models.map((model) => [model.name, model]),
    );
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const modelName = (entry.target as HTMLElement).dataset.catalogModel;
          const model = modelName ? modelsByName.get(modelName) : undefined;
          if (modelName && model && !model.variants?.length) {
            loadCatalogModelDetailsRef.current(modelName);
          }
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "240px 0px" },
    );
    catalogRowsRef.current
      ?.querySelectorAll<HTMLElement>("[data-catalog-model]")
      .forEach((row) => observer.observe(row));
    return () => {
      observer.disconnect();
    };
  }, [catalog.models, catalogSelection, filtering, view]);

  // Rows hidden by client-side filters cannot trigger the viewport observer.
  // Scan only pages the user has requested and bound concurrent lookups.
  useEffect(() => {
    if (
      view !== "Discover" ||
      !filtering ||
      catalogSelection ||
      catalog.state !== "loaded"
    )
      return;
    const pending = catalog.models.filter((model) => !model.variants?.length);
    let active = true;
    async function next() {
      while (active) {
        const model = pending.shift();
        if (!model) break;
        await loadCatalogModelDetailsRef.current(model.name);
      }
    }
    for (let i = 0; i < 4; i++) void next();
    return () => {
      active = false;
    };
  }, [catalog.models, catalogSelection, catalog.state, filtering, view]);

  function renderCatalogModel(model: CatalogModel, expanded = false) {
    const detailState = catalogModelDetails[model.name];
    const variants =
      detailState?.state === "loaded"
        ? detailState.value.variants
        : model.variants;
    const needsDetails = !variants?.length && detailState?.state !== "loaded";
    const cloudVersions = variants?.filter(isCloud) ?? [];
    const hasCloud = !!model.cloud || cloudVersions.length > 0;
    const cloudOnly = hasCloud && !variants?.some((v) => !isCloud(v));
    const detailedModel = {
      ...model,
      cloud: cloudOnly,
      // A cloud tag can already cover an advertised parameter size.
      variants,
      downloadSize:
        detailState?.state === "loaded"
          ? detailState.value.downloadSize
          : model.downloadSize,
    };
    const versions = cloudOnly
      ? []
      : downloadVersions(detailedModel).filter((v) => !isCloud(v));
    const localTags = installedTags(model.name, models);
    const matched = filtering
      ? filterVersions(versions, filters, hardware, localTags)
      : versions;
    const hasVersionFilter = Object.values(filters).some(Boolean);
    if (!expanded && filtering) {
      if (catalogCapability === "cloud" && !hasCloud) return null;
      if (
        (catalogCapability === "local" || hasVersionFilter) &&
        (needsDetails || !matched.length)
      )
        return null;
    }
    const stale =
      inventoryStale || (detailState?.state === "loaded" && detailState.stale);
    const states = new Map(
      versions.map(
        (v) =>
          [
            v.tag,
            stale
              ? "unknown"
              : updateState(v, digests.get(model.name + ":" + v.tag)),
          ] as const,
      ),
    );
    const choices = expanded ? versions : matched;
    const updates = choices
      .filter((v) => states.get(v.tag) === "update")
      .map((v) => v.tag);
    const allInstalled = choices.length
      ? choices.every(({ tag }) => localTags.includes(tag))
      : localTags.includes("latest");
    const task = downloads.find(
      (item) => !cloudOnly && item.model.split(":")[0] === model.name,
    );
    const catalogSize = modelCatalogSize({
      ...detailedModel,
      variants: matched,
      sizes: hasVersionFilter ? [] : model.sizes,
      downloadSize: filtering ? null : detailedModel.downloadSize,
    });
    const preferred = hasVersionFilter
      ? (
          matched.find((v) => updates.includes(v.tag)) ??
          recommend(matched, hardware, localTags) ??
          matched.find((v) => !localTags.includes(v.tag)) ??
          matched[0]
        )?.tag
      : undefined;
    const percent = task && progressPercent(task);
    const progress = (
      <>
        {(task?.state === "queued" ||
          task?.state === "downloading" ||
          task?.state === "paused") && (
          <div className={`download-model-progress ${task.state}`}>
            <span className="download-model-state" role="status">
              <CircleDashed
                className={
                  task.state === "downloading"
                    ? "download-model-spinner"
                    : undefined
                }
                size={13}
                aria-hidden="true"
              />
              {t(
                task.state === "queued"
                  ? "Queued"
                  : task.state === "paused"
                    ? "Download paused"
                    : "Downloading",
              )}
            </span>
            {task.state === "downloading" && (
              <div
                className="download-model-progress-track"
                role="progressbar"
                aria-label={`${t("Downloading")} ${model.name}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              >
                <span
                  className={percent === undefined ? "indeterminate" : ""}
                  style={{
                    width: percent === undefined ? undefined : `${percent}%`,
                  }}
                />
              </div>
            )}
          </div>
        )}
        {task?.state === "error" && (
          <span
            className="download-model-state failed"
            role="status"
            title={task.message}
          >
            {t("Download failed")}
          </span>
        )}
      </>
    );
    const capabilities = (
      <div className="capability-list">
        {hasCloud && (
          <span className="capability capability-cloud">
            {t(cloudOnly ? "cloud" : "Local + cloud")}
          </span>
        )}
        {model.capabilities.map((value) => (
          <span className="capability" key={value}>
            {t(value)}
          </span>
        ))}
      </div>
    );
    function action(requestedTag?: string) {
      const updating =
        !!updates.length && (!requestedTag || updates.includes(requestedTag));
      if (cloudOnly && (needsDetails || !cloudVersions.length))
        return (
          <span className="catalog-last-updated">
            {needsDetails && detailState?.state !== "error"
              ? t("Checking versions…")
              : t("Unknown")}
          </span>
        );
      const selectedInstalled =
        !!requestedTag && localTags.includes(requestedTag) && !updating;
      return cloudOnly ? (
        <span
          className="cloud-only-label"
          title={t(
            "Cloud-only models run remotely and cannot be downloaded locally.",
          )}
        >
          {t("Cloud only")}
        </span>
      ) : selectedInstalled ||
        (allInstalled && !updates.length && !needsDetails) ? (
        <span className="installed-label">{t("Installed")}</span>
      ) : task?.state === "downloading" ? (
        <div className="directory-download-actions">
          <button
            className="icon-button"
            type="button"
            aria-label={`${t("Pause")} ${model.name}`}
            title={t("Pause")}
            onClick={() => pauseDownload(task.model)}
          >
            <Pause size={15} aria-hidden="true" />
          </button>
          <button
            className="icon-button destructive"
            type="button"
            aria-label={`${t("Cancel download")} ${model.name}`}
            title={t("Cancel download")}
            onClick={() => cancelDownload(task.model)}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      ) : task?.state === "paused" ? (
        <div className="directory-download-actions">
          <button
            className="icon-button"
            type="button"
            aria-label={`${t("Resume")} ${model.name}`}
            title={t("Resume")}
            disabled={!connected}
            onClick={() => startDownload(task.model)}
          >
            <Play size={15} aria-hidden="true" />
          </button>
          <button
            className="icon-button destructive"
            type="button"
            aria-label={`${t("Cancel download")} ${model.name}`}
            title={t("Cancel download")}
            onClick={() => cancelDownload(task.model)}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      ) : task?.state === "queued" ? (
        <div className="directory-download-actions">
          <button
            className="icon-button destructive"
            type="button"
            aria-label={`${t("Cancel download")} ${model.name}`}
            title={t("Cancel download")}
            onClick={() => cancelDownload(task.model)}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <>
          {localTags.length > 0 && !updating && (
            <span className="installed-label">{t("Installed")}</span>
          )}
          <button
            type="button"
            aria-haspopup="dialog"
            className={expanded ? "primary" : "icon-button"}
            aria-label={`${t(updating ? "Update" : "Download")} ${model.name}`}
            title={t(
              updating
                ? "Update available"
                : task?.state === "error"
                  ? "Retry download"
                  : "Download model",
            )}
            disabled={!connected || needsDetails}
            onClick={() => {
              setPicker({
                modelName: model.name,
                updates,
                preferredTag: requestedTag ?? preferred,
                versions: choices.length
                  ? choices
                  : [
                      {
                        tag: "",
                        downloadSize: detailedModel.downloadSize ?? null,
                      },
                    ],
              });
            }}
          >
            {updating ? <RefreshCw size={16} /> : <ArrowDownToLine size={17} />}
            {expanded && t(updating ? "Update" : "Download")}
          </button>
        </>
      );
    }
    if (expanded)
      return (
        <CatalogModelPage
          model={detailedModel}
          locale={locale}
          versions={versions}
          cloudVersions={cloudVersions}
          preferredTag={preferred}
          states={states}
          inventoryStale={inventoryStale}
          onCheck={async () => {
            await Promise.all([
              refreshInstalled(),
              loadCatalogModelDetails(model.name, true),
            ]);
          }}
          installed={localTags}
          capabilities={capabilities}
          action={action}
          progress={progress}
          versionsPending={needsDetails && detailState?.state !== "error"}
          versionsFailed={needsDetails && detailState?.state === "error"}
          retryVersions={() => loadCatalogModelDetails(model.name, true)}
          onBack={() => setCatalogSelection(null)}
        />
      );
    return (
      <tr key={model.name} data-catalog-model={model.name}>
        <th scope="row">
          <div className="directory-model">
            <div>
              <button
                type="button"
                className="text-button catalog-name"
                onClick={(event) => {
                  returnPosition.current = {
                    name: model.name,
                    top:
                      event.currentTarget.closest(".workspace-content")
                        ?.scrollTop ?? 0,
                  };
                  setCatalogSelection(model);
                  if (needsDetails) loadCatalogModelDetails(model.name);
                }}
              >
                {model.name}
              </button>
              <p>{model.description}</p>
              {updates.length > 0 && (
                <span className="update-label">
                  {t("Update available")} · {updates.join(", ")}
                </span>
              )}
              {hasVersionFilter && preferred ? (
                <span className="model-size-hints">
                  {t("Matching version")} · {preferred}
                </span>
              ) : (
                model.sizes.length > 0 && (
                  <span className="model-size-hints">
                    {model.sizes.join(" · ")}
                  </span>
                )
              )}
              {progress}
            </div>
          </div>
        </th>
        <td className="directory-capability">{capabilities}</td>
        <td className="directory-size">
          {needsDetails && detailState?.state === "error" ? (
            <span className="catalog-detail-error">
              {t("Could not load model details")}{" "}
              <button
                type="button"
                aria-label={`${t("Retry details")} ${model.name}`}
                onClick={() => loadCatalogModelDetails(model.name, true)}
              >
                {t("Retry details")}
              </button>
            </span>
          ) : needsDetails && detailState?.state === "loading" ? (
            <span>{t("Loading...")}</span>
          ) : (
            catalogSize
          )}
        </td>
        <td className="directory-downloads">
          {formatDownloads(model.downloads, locale) ?? "-"}
        </td>
        <td className="directory-action">{action()}</td>
      </tr>
    );
  }

  if (view === "Discover") {
    const versionDialog = picker && (
      <ModelVersionDialog
        modelName={picker.modelName}
        versions={picker.versions}
        updates={picker.updates}
        preferredTag={picker.preferredTag}
        installed={installedTags(picker.modelName, models)}
        locale={locale}
        connected={connected}
        onCancel={() => setPicker(null)}
        onDownload={(tag) => {
          setPicker(null);
          startDownload(tag ? `${picker.modelName}:${tag}` : picker.modelName);
        }}
      />
    );
    if (catalogSelection)
      return (
        <>
          {renderCatalogModel(catalogSelection, true)}
          {versionDialog}
        </>
      );

    const rows =
      catalog.state === "loaded"
        ? catalog.models
            .map((model) => renderCatalogModel(model))
            .filter(Boolean)
        : [];
    const scanning =
      (filters.fit && hardware === undefined) ||
      (filtering &&
        catalog.models.some(
          (m) =>
            !m.variants?.length &&
            (!catalogModelDetails[m.name] ||
              catalogModelDetails[m.name].state === "loading"),
        ));
    const failed = filtering
      ? catalog.models.filter(
          (m) => catalogModelDetails[m.name]?.state === "error",
        )
      : [];
    return (
      <section className="discover-view">
        <div className="directory-heading">
          <h2>{t("Ollama library")}</h2>
          {catalogUpdatedAt !== null && (
            <span className="catalog-last-updated">
              {t("Updated")}{" "}
              {new Intl.DateTimeFormat(locale, {
                dateStyle: "short",
                timeStyle: "short",
              }).format(catalogUpdatedAt)}
            </span>
          )}
          <button
            className="icon-button catalog-refresh"
            type="button"
            aria-label={t("Refresh catalog")}
            title={t("Refresh catalog")}
            disabled={catalog.state === "loading"}
            onClick={retryCatalog}
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        </div>
        <div className="filter-bar">
          <label className="search-field">
            <Search size={16} />
            <TextInput
              type="search"
              aria-label={t("Search models")}
              placeholder={t("Search Ollama models...")}
              value={catalogQuery}
              onChange={(event) => setCatalogQuery(event.target.value)}
            />
          </label>
          <Select
            label={t("Capability")}
            value={catalogCapability}
            onChange={setCatalogCapability}
            options={[
              { value: "", label: t("All capabilities") },
              ...[
                "vision",
                "tools",
                "thinking",
                "embedding",
                "decision",
                "audio",
                "local",
                "cloud",
              ].map((value) => ({ value, label: t(value) })),
            ]}
          />
          <Select
            label={t("Sort by")}
            value={catalogSort}
            onChange={setCatalogSort}
            options={["popular", "newest", "name", "price", "context"].map(
              (value) => ({ value, label: t(value) }),
            )}
          />
        </div>
        <VersionFilters value={filters} onChange={setFilters} locale={locale} />
        {filters.fit && hardware !== undefined && !hardware?.memoryBytes && (
          <p role="status">{t("Hardware unavailable")}</p>
        )}
        {scanning && (
          <p className="filter-feedback" role="status">
            {t("Checking versions…")}
          </p>
        )}
        {!!failed.length && (
          <p className="filter-feedback" role="status">
            {t("Some versions could not be checked.")}{" "}
            <button
              type="button"
              className="text-button"
              onClick={() =>
                failed.forEach((m) => loadCatalogModelDetails(m.name, true))
              }
            >
              {t("Retry details")}
            </button>
          </p>
        )}
        {catalogRefreshError && (
          <p className="quiet-note" role="status">
            {t(
              "Could not refresh. Showing cached models. Try Refresh catalog again.",
            )}
          </p>
        )}
        <table className="model-directory" aria-label={t("Model directory")}>
          <thead>
            <tr>
              <th scope="col">{t("Model family")}</th>
              <th scope="col" className="directory-capability">
                {t("Capability")}
              </th>
              <th scope="col" className="directory-size">
                {t("Size")}
              </th>
              <th scope="col" className="directory-downloads">
                {t("Download count")}
              </th>
              <th scope="col" className="directory-action">
                {t("Download")}
              </th>
            </tr>
          </thead>
          <tbody ref={catalogRowsRef}>{rows}</tbody>
        </table>
        {versionDialog}
        {catalog.state === "loading" && (
          <div className="empty-state">
            <CircleDashed size={26} />
            <p>{t("Loading Ollama models...")}</p>
          </div>
        )}
        {catalog.state === "error" && (
          <div className="empty-state">
            <Server size={26} />
            <h3>{t("Could not load the Ollama catalog")}</h3>
            <p>{t("Check your internet connection and retry.")}</p>
            <button type="button" onClick={retryCatalog}>
              {t("Retry catalog")}
            </button>
          </div>
        )}
        {catalog.state === "loaded" && !scanning && rows.length === 0 && (
          <div className="empty-state">
            <Search size={30} />
            <h3>{t("No matching models")}</h3>
            <p>{t("Try another model name or filter.")}</p>
          </div>
        )}
        {catalog.state === "loaded" && catalog.hasMore && (
          <div
            className="catalog-pagination"
            ref={catalogEndRef}
            data-testid="catalog-end"
          >
            {filtering && !catalog.loadingMore && !catalog.loadMoreError && (
              <button
                type="button"
                disabled={scanning}
                onClick={loadMoreCatalog}
              >
                {t("Load more models")}
              </button>
            )}
            {catalog.loadingMore && (
              <span className="catalog-loading" role="status">
                {t("Loading...")}
              </span>
            )}
            {catalog.loadMoreError && (
              <>
                <span role="status">{t("Could not load more models")}</span>
                <button type="button" onClick={loadMoreCatalog}>
                  {t("Retry loading more")}
                </button>
              </>
            )}
          </div>
        )}
      </section>
    );
  }
  if (view === "Downloads")
    return (
      <section className="full-view">
        <div className="section-toolbar download-toolbar">
          <h2>{t("Download queue")}</h2>
          <span>
            {downloads.length} {t("tasks")}
          </span>
          {downloads.some((task) => task.state === "completed") && (
            <button
              type="button"
              className="text-button"
              onClick={clearCompleted}
            >
              {t("Clear completed")}
            </button>
          )}
        </div>
        {downloads.length === 0 ? (
          <div className="empty-state">
            <Download size={40} strokeWidth={1.4} />
            <h2>{t("No download tasks")}</h2>
            <p>
              {t("Download a model from Discover to see its progress here.")}
            </p>
          </div>
        ) : (
          <ul className="download-list">
            {downloads.map((task) => {
              const paused = task.state === "paused";
              const failed = task.state === "error";
              const finished = task.state === "completed";
              const percent = progressPercent(task);
              return (
                <li className="download-item" key={task.model}>
                  <div className="download-info">
                    <div className="download-item-heading">
                      <strong>{task.model}</strong>
                      <span className={`download-state ${task.state}`}>
                        {t(task.state)}
                      </span>
                    </div>
                    {(task.state === "downloading" ||
                      (paused && percent !== undefined)) && (
                      <div
                        className="download-progress"
                        role="progressbar"
                        aria-label={t("Download progress")}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={percent}
                      >
                        <span
                          className={
                            percent === undefined ? "indeterminate" : ""
                          }
                          style={{
                            width:
                              percent === undefined ? undefined : `${percent}%`,
                          }}
                        />
                      </div>
                    )}
                    <div className="download-item-detail">
                      <span>
                        {task.message.startsWith("pulling ") &&
                        task.message !== "pulling manifest"
                          ? t("Downloading layer")
                          : t(task.message)}
                      </span>
                      {!finished &&
                        percent !== undefined &&
                        task.completed !== null &&
                        task.total !== null && (
                          <span className="download-bytes">
                            <span>
                              {formatBytes(task.completed)} /{" "}
                              {formatBytes(task.total)}
                            </span>
                            <strong>{percent}%</strong>
                          </span>
                        )}
                    </div>
                  </div>
                  <div className="download-item-actions">
                    {failed ? (
                      <button
                        type="button"
                        disabled={!connected}
                        onClick={() => startDownload(task.model)}
                      >
                        <RefreshCw size={14} />
                        {t("Retry download")}
                      </button>
                    ) : (
                      !finished && (
                        <button
                          type="button"
                          disabled={paused && !connected}
                          aria-label={`${t(paused ? "Resume" : "Pause")} ${task.model}`}
                          onClick={() =>
                            paused
                              ? startDownload(task.model)
                              : pauseDownload(task.model)
                          }
                        >
                          {paused ? <Play size={14} /> : <Pause size={14} />}
                          {t(paused ? "Resume" : "Pause")}
                        </button>
                      )
                    )}
                    {!finished && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`${t(failed ? "Remove task" : "Cancel download")} ${task.model}`}
                        title={t(failed ? "Remove task" : "Cancel download")}
                        onClick={() => cancelDownload(task.model)}
                      >
                        <X size={16} />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <div className="view-footnote">
          {t("Downloads are stored and managed by Ollama.")}
        </div>
      </section>
    );
  if (view === "Chat")
    return (
      <section className="chat-view">
        <div className="section-toolbar">
          <div className="inline">
            <MessageSquare size={16} />
            <ModelSelector
              models={models}
              model={selectedChat}
              setModel={setChatModel}
              locale={locale}
            />
          </div>
          <span className="preview-label">{t("Not connected")}</span>
        </div>
        <div className="empty-state">
          <MessageSquare size={42} strokeWidth={1.3} />
          <h2>{selectedChat || t("A conversation, locally.")}</h2>
          <p>{t("Chat generation is not connected yet.")}</p>
        </div>
        <div className="composer">
          <TextArea
            aria-label={t("Message")}
            placeholder={t("Message your local model...")}
            disabled
            rows={3}
          />
          <div>
            <span>{t("Local model · Chat pending")}</span>
            <button
              className="icon-button primary"
              aria-label={t("Send message")}
              title={t("Chat not connected")}
              disabled
            >
              <ArrowUp size={18} />
            </button>
          </div>
        </div>
      </section>
    );
  if (view === "API access")
    return (
      <section className="api-view">
        <div className="view-heading">
          <div>
            <h2>{t("Model access")}</h2>
            <p>{t("Manage how applications will connect to your models.")}</p>
          </div>
          <span className="preview-label">{t("Gateway not configured")}</span>
        </div>
        <div className="settings-section">
          <h3>
            <Server size={17} />
            {t("Ollama endpoint")}
          </h3>
          <dl className="setting-list">
            <div>
              <dt>{t("Local endpoint")}</dt>
              <dd>
                <code>http://127.0.0.1:11434</code>
              </dd>
            </div>
            <div>
              <dt>{t("Authentication")}</dt>
              <dd>{t("No Lokvyn key protection")}</dd>
            </div>
            <div>
              <dt>{t("Model")}</dt>
              <dd>
                <ModelSelector
                  models={models}
                  model={selectedApi}
                  setModel={setApiModel}
                  locale={locale}
                />
              </dd>
            </div>
          </dl>
        </div>
        <div className="settings-section">
          <div className="section-heading">
            <h3>
              <KeyRound size={17} />
              {t("API keys")}
            </h3>
            <button disabled>
              <KeyRound size={16} />
              {t("Create API key")}
            </button>
          </div>
          <div className="empty-state compact">
            <KeyRound size={30} />
            <h3>{t("No API keys")}</h3>
            <p>
              {t(
                "Key management requires a Lokvyn gateway. No gateway is running.",
              )}
            </p>
          </div>
        </div>
      </section>
    );
  return (
    <section className="settings-view">
      <div>
        <div className="view-heading">
          <h2>{t("Local workspace")}</h2>
        </div>
        <div className="preference-row">
          <span id="page-style-label">{t("Page style")}</span>
          <div
            className="density-switch"
            role="radiogroup"
            aria-labelledby="page-style-label"
          >
            {densities.map(({ value, label, icon: Icon }) => (
              <label key={value}>
                <input
                  type="radio"
                  name="density"
                  value={value}
                  checked={density === value}
                  onChange={() => onDensityChange(value)}
                />
                <Icon size={16} aria-hidden="true" />
                {t(label)}
              </label>
            ))}
          </div>
        </div>
        <div className="preference-row">
          <span>{t("Language")}</span>
          <Select
            label={t("Language")}
            value={locale}
            onChange={(value) => setLocale(value as Locale)}
            options={[
              { value: "en", label: "English" },
              { value: "zh-CN", label: "简体中文" },
            ]}
          />
        </div>
      </div>
      <div className="settings-section">
        <h3>
          <Server size={17} />
          {t("Connection")}
        </h3>
        <dl className="setting-list">
          <div>
            <dt>{t("Service")}</dt>
            <dd>Ollama</dd>
          </div>
          <div>
            <dt>{t("Address")}</dt>
            <dd>
              <code>127.0.0.1:11434</code>
            </dd>
          </div>
          <div>
            <dt>{t("Status")}</dt>
            <dd className="inline">
              {connected ? <Check size={16} /> : <CircleDashed size={16} />}
              {t(connected ? "Available" : "Unavailable")}
            </dd>
          </div>
          <div>
            <dt>{t("Endpoint configuration")}</dt>
            <dd>{t("Read only")}</dd>
          </div>
        </dl>
      </div>
      <div className="settings-section">
        <h3>
          <Box size={17} />
          {t("Application")}
        </h3>
        <dl className="setting-list">
          <div>
            <dt>{t("Application version")}</dt>
            <dd>{appVersion || t("Version unavailable")}</dd>
          </div>
          <div>
            <dt>{t("Model service")}</dt>
            <dd>{t("Local Ollama")}</dd>
          </div>
          <div>
            <dt>{t("Storage")}</dt>
            <dd>{t("No saved conversations or keys")}</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
