import { Channel, invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Activity,
  Box,
  ChevronRight,
  Compass,
  Download,
  KeyRound,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RefreshCw,
  Search,
  Settings,
  Square,
  X,
} from "lucide-react";
import ApiAccess from "./ApiAccess";
import WorkspaceViews, {
  type CatalogModel,
  type DownloadTask,
  type View,
} from "./WorkspaceViews";
import {
  readCatalogPages,
  readModelDetails,
  writeCatalogPage,
  writeModelDetails,
} from "./catalogCache";
import ModelManagement from "./ModelManagement";
import { InstalledFilters } from "./InstalledModels";
import {
  initialFilters,
  filterInstalled,
  type InstalledModel,
} from "./installedInventory";
import { TextInput } from "./FormControls";
import SoftwareUpdate from "./SoftwareUpdate";
import { useSoftwareUpdate } from "./useSoftwareUpdate";
import SettingsView from "./SettingsView";
import RuntimeSetup from "./RuntimeSetup";
import {
  installRuntime,
  setupError,
  serviceInfo,
  type ServiceInfo,
  type Setup,
} from "./runtime";
import { usePreferences } from "./preferences";
import { translate, type Locale } from "./i18n";

const ChatView = lazy(() => import("./ChatView"));

export type Connection =
  | { state: "connecting"; setup?: Setup }
  | ({ state: "connected"; probeMs?: number } & ServiceInfo)
  | {
      state: "unavailable";
      reason?: string;
      owner?: number;
      source?: "system" | "managed";
    };

function unavailable(
  error: unknown,
): Extract<Connection, { state: "unavailable" }> {
  if (
    error &&
    typeof error === "object" &&
    "owner" in error &&
    "source" in error &&
    typeof error.owner === "number" &&
    Number.isSafeInteger(error.owner) &&
    error.owner > 0 &&
    (error.source === "managed" || error.source === "system")
  ) {
    return {
      state: "unavailable",
      owner: error.owner,
      source: error.source,
      reason:
        "Ollama is running but not responding. You can stop or restart it in Settings.",
    };
  }
  return { state: "unavailable", reason: setupError(error) };
}

export type Models =
  | { state: "loading" }
  | { state: "loaded"; models: InstalledModel[]; stale?: boolean }
  | { state: "error" };
type RunningModel = {
  name: string;
  size: number | null;
  sizeVram: number | null;
  contextLength: number | null;
  expiresAt: string | null;
};
type RunningModels =
  | { state: "loading" }
  | { state: "loaded"; models: RunningModel[] }
  | { state: "error" };
type Catalog = {
  state: "idle" | "loading" | "loaded" | "error";
  models: CatalogModel[];
  page: number;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreError: boolean;
};
type CatalogModelDetails = Pick<CatalogModel, "variants" | "downloadSize">;
type CatalogModelDetailState =
  | { state: "loading" }
  | { state: "loaded"; value: CatalogModelDetails; stale?: boolean }
  | { state: "error" };
type CachedCatalog = { value: Catalog; savedAt: number };
type CachedCatalogDetails = { value: CatalogModelDetails; savedAt: number };

function deduplicateCatalogModels(models: CatalogModel[]) {
  const seenNames = new Set<string>();
  return models.filter((model) => {
    if (seenNames.has(model.name)) return false;
    seenNames.add(model.name);
    return true;
  });
}

type ModelDetails = {
  format: string | null;
  family: string | null;
  parameter_size: string | null;
  quantization_level: string | null;
  parameters: string | null;
  template: string | null;
  system: string | null;
  model_info: Record<string, string>;
};
type Details =
  | { state: "loading" }
  | { state: "loaded"; value: ModelDetails }
  | { state: "error" };

function formatSize(size: number | null, locale: Locale) {
  if (size === null || !Number.isFinite(size) || size < 0) return null;
  if (size < 1024) return `${size} ${translate(locale, "bytes")}`;
  const units = ["KiB", "MiB", "GiB", "TiB", "PiB"];
  let value = size;
  let unit = -1;
  do {
    value /= 1024;
    unit += 1;
  } while (value >= 1024 && unit < units.length - 1);
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)} ${units[unit]}`;
}

function formatModifiedAt(value: string | null, locale: Locale) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function hasModelConfiguration(details: ModelDetails) {
  return Boolean(
    details.parameters ||
    details.template ||
    details.system ||
    Object.keys(details.model_info ?? {}).length > 0,
  );
}

export default function App() {
  const { preferences, update, unsaved } = usePreferences();
  const { locale, density, runtimeRefresh, autoStart } = preferences;
  const updater = useSoftwareUpdate(preferences.appChecks);
  const [appVersion, setAppVersion] = useState("");
  const t = (source: string) => translate(locale, source);
  const [view, setCurrentView] = useState<View>(preferences.startPage);
  const [catalogSelection, setCatalogSelection] = useState<CatalogModel | null>(
    null,
  );
  const [installedSearch, setInstalledSearch] = useState("");
  const [runningSearch, setRunningSearch] = useState("");
  const [filters, setFilters] = useState(initialFilters);
  const [notice, setNotice] = useState<{
    text: string;
    success: boolean;
  } | null>(null);
  const installed = view === "Installed models";
  const search = installed ? installedSearch : runningSearch;
  const setSearch = installed ? setInstalledSearch : setRunningSearch;
  function clearFilters() {
    setSearch("");
    setFilters((current) => ({ ...current, runtime: "all" }));
  }
  const [collapsed, setCollapsed] = useState(false);
  // Load chat on first visit, then keep it mounted for drafts and active replies.
  const [chatVisited, setChatVisited] = useState(view === "Chat");
  const [chatModel, setChatModel] = useState("");
  const [connection, setConnection] = useState<Connection>({
    state: "connecting",
  });
  // Changing a preference alone must not restart or stop a running service.
  const [controlling, setControlling] = useState(false);
  const [upgrading, setUpgrading] = useState<Setup>();
  const [updated, setUpdated] = useState(false);
  const [serviceError, setServiceError] = useState<string>();
  async function upgrade(version: string) {
    if (
      controlling ||
      connection.state !== "connected" ||
      connection.source !== "managed" ||
      !connection.owner
    )
      return;
    setControlling(true);
    setUpdated(false);
    setServiceError(undefined);
    setUpgrading({ phase: "prepare" });
    const progress = new Channel<Setup>();
    let active = true;
    progress.onmessage = (step) => {
      if (active) setUpgrading(step);
    };
    try {
      const next = await invoke<ServiceInfo>("runtime_upgrade", {
        owner: connection.owner,
        version,
        progress,
      });
      setConnection({ state: "connected", ...next });
      setUpdated(true);
    } catch (error) {
      const reason =
        error === "runtimeCancelled"
          ? "Update cancelled. The existing engine is unchanged."
          : (setupError(error) ?? "Update failed.");
      setServiceError(reason);
      try {
        const next = serviceInfo(await invoke<ServiceInfo>("ollama_probe"));
        setConnection({ state: "connected", ...next });
      } catch (probeError) {
        const next = unavailable(probeError);
        setConnection(next.owner ? next : { ...next, reason });
      }
    } finally {
      active = false;
      setControlling(false);
      setUpgrading(undefined);
    }
  }
  async function control(restart: boolean) {
    if (controlling || connection.state === "connecting" || !connection.owner)
      return;
    setControlling(true);
    setUpdated(false);
    setServiceError(undefined);
    try {
      const next = await invoke<ServiceInfo | null>("runtime_control", {
        owner: connection.owner,
        restart,
      });
      setConnection(
        next
          ? { state: "connected", ...next }
          : { state: "unavailable", reason: "Ollama was stopped." },
      );
    } catch (error) {
      if (
        error === "runtimeInUse" ||
        error === "runtimeBusy" ||
        error === "runtimeStop"
      ) {
        setServiceError(setupError(error));
      } else {
        setConnection({ state: "unavailable", reason: setupError(error) });
      }
    } finally {
      setControlling(false);
    }
  }
  const [attempt, setAttempt] = useState({ allowStart: autoStart });
  function connect(allowStart: boolean) {
    setUpdated(false);
    setServiceError(undefined);
    setConnection({ state: "connecting" });
    setAttempt({ allowStart });
  }
  const [models, setModels] = useState<Models>({ state: "loading" });
  const [refresh, setRefresh] = useState(0);
  const [runningModels, setRunningModels] = useState<RunningModels>({
    state: "loading",
  });
  const runningRequest = useRef(0);
  const [modelAction, setModelAction] = useState<{
    name: string;
    action: "loading" | "unloading";
  } | null>(null);
  const [actionError, setActionError] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [details, setDetails] = useState<Details>({ state: "loading" });
  const [detailsAttempt, setDetailsAttempt] = useState(0);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogSort, setCatalogSort] = useState("popular");
  const [capabilityFilter, setCatalogCapability] = useState("");
  // A local or cloud filter must also include mixed families.
  const catalogCapability = ["local", "cloud"].includes(capabilityFilter)
    ? ""
    : capabilityFilter;
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [catalog, setCatalog] = useState<Catalog>({
    state: "idle",
    models: [],
    page: 0,
    hasMore: false,
    loadingMore: false,
    loadMoreError: false,
  });
  const [catalogUpdatedAt, setCatalogUpdatedAt] = useState<number | null>(null);
  const [catalogRefreshError, setCatalogRefreshError] = useState<string | null>(
    null,
  );
  const [catalogModelDetails, setCatalogModelDetails] = useState<
    Record<string, CatalogModelDetailState>
  >({});
  const [downloads, setDownloads] = useState<DownloadTask[]>([]);
  const catalogRequestId = useRef(0);
  const forceCatalogRefresh = useRef(false);
  const catalogCache = useRef(new Map<string, CachedCatalog>());
  const catalogDetailsCache = useRef(new Map<string, CachedCatalogDetails>());
  const catalogDetailRequests = useRef(new Map<string, Promise<void>>());
  const downloadActions = useRef(new Map<string, "pause" | "cancel">());

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    let active = true;
    getVersion().then(
      (version) => {
        if (active) setAppVersion(version);
      },
      () => {
        if (active) setAppVersion("");
      },
    );
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const started = performance.now();
    async function run() {
      if (!attempt.allowStart)
        return invoke<ServiceInfo | string>("ollama_probe");
      try {
        return await invoke<ServiceInfo | string>("ollama_connection");
      } catch (error) {
        if (!active || error !== "runtimeMissing") throw error;
        await installRuntime((setup) => {
          if (active) setConnection({ state: "connecting", setup });
        });
        return invoke<ServiceInfo | string>("ollama_connection");
      }
    }
    run().then(
      (version) => {
        if (active)
          setConnection({
            state: "connected",
            ...serviceInfo(version),
            probeMs: attempt.allowStart
              ? undefined
              : Math.round(performance.now() - started),
          });
      },
      (error: unknown) => {
        if (active) setConnection(unavailable(error));
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  // A manual connection attempt takes precedence over an older background probe.
  const watchConnection =
    !controlling &&
    connection.state !== "connecting" &&
    (view === "Settings" || !!connection.owner);
  useEffect(() => {
    if (!watchConnection) return;
    let active = true;
    let pending = false;
    async function probe() {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const next = serviceInfo(
          await invoke<ServiceInfo | string>("ollama_probe"),
        );
        if (!active || document.hidden) return;
        // Keep the same object on success to avoid refreshing both inventories.
        setConnection((current) =>
          current.state === "connected" &&
          current.version === next.version &&
          current.owner === next.owner &&
          current.source === next.source
            ? current
            : { state: "connected", ...next },
        );
      } catch (error) {
        if (!active || document.hidden) return;
        const next = unavailable(error);
        // Preserve actionable setup errors while offline, but drop exited children.
        setConnection((current) =>
          current.state === "unavailable" && current.owner === next.owner
            ? current
            : next,
        );
      } finally {
        pending = false;
      }
    }
    const timer = window.setInterval(probe, 5000);
    window.addEventListener("focus", probe);
    document.addEventListener("visibilitychange", probe);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", probe);
      document.removeEventListener("visibilitychange", probe);
    };
  }, [watchConnection]);

  const inventoryRequest = useRef(0);
  const refreshInstalled = useCallback((signal?: AbortSignal) => {
    const id = ++inventoryRequest.current;
    const current = () => !signal?.aborted && id === inventoryRequest.current;
    return invoke<InstalledModel[]>("ollama_models").then(
      (inventory) => {
        if (current()) setModels({ state: "loaded", models: inventory });
      },
      () => {
        if (!current()) return;
        // A failed update check must not turn installed tags into fresh downloads.
        setModels((previous) =>
          previous.state === "loaded"
            ? { ...previous, stale: true }
            : { state: "error" },
        );
      },
    );
  }, []);
  useEffect(() => {
    if (connection.state !== "connected") return;
    const controller = new AbortController();
    void refreshInstalled(controller.signal);
    return () => controller.abort();
  }, [connection, refresh, refreshInstalled]);

  const queryRunning = useCallback((signal?: AbortSignal) => {
    const request = ++runningRequest.current;
    const current = () =>
      !signal?.aborted && request === runningRequest.current;
    return invoke<RunningModel[]>("ollama_running_models").then(
      (models) => {
        if (!current()) return;
        setRunningModels({ state: "loaded", models });
        return models;
      },
      () => {
        if (current()) setRunningModels({ state: "error" });
      },
    );
  }, []);

  function setView(next: View) {
    if (next === "Chat") setChatVisited(true);
    setCatalogSelection(null);
    if (
      next === "Running models" &&
      connection.state === "connected" &&
      !modelAction
    )
      void queryRunning();
    setCurrentView(next);
  }

  const watchingRuntime = view === "Running models";
  useEffect(() => {
    if (connection.state !== "connected") return;
    const controller = new AbortController();
    void queryRunning(controller.signal);
    return () => controller.abort();
  }, [connection, queryRunning]);

  useEffect(() => {
    if (
      !watchingRuntime ||
      connection.state !== "connected" ||
      modelAction ||
      runtimeRefresh === "0"
    )
      return;
    const poll = () => {
      if (!document.hidden) void queryRunning();
    };
    const timer = window.setInterval(poll, Number(runtimeRefresh) * 1000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [
    watchingRuntime,
    connection.state,
    modelAction,
    queryRunning,
    runtimeRefresh,
  ]);

  const selectedDigest =
    models.state === "loaded"
      ? models.models.find((m) => m.name === selectedModel)?.digest
      : null;
  useEffect(() => {
    if (!selectedModel || models.state === "loading") return;
    let active = true;
    invoke<ModelDetails>("ollama_model_details", {
      modelName: selectedModel,
    }).then(
      (value) => {
        if (active) setDetails({ state: "loaded", value });
      },
      () => {
        if (active) setDetails({ state: "error" });
      },
    );
    return () => {
      active = false;
    };
  }, [selectedModel, detailsAttempt, selectedDigest, models.state]);

  useEffect(() => {
    if (view !== "Discover") return;
    let active = true;
    const requestId = ++catalogRequestId.current;
    const key = JSON.stringify([
      catalogQuery.trim(),
      catalogSort,
      catalogCapability,
    ]);
    const forceRefresh = forceCatalogRefresh.current;
    forceCatalogRefresh.current = false;
    const cached = catalogCache.current.get(key);
    if (cached) {
      setCatalogUpdatedAt(cached.savedAt);
      setCatalog({
        ...cached.value,
        state: "loaded",
        loadingMore:
          forceRefresh || Date.now() - cached.savedAt >= 5 * 60 * 1000,
        loadMoreError: false,
      });
    } else {
      setCatalogUpdatedAt(null);
      setCatalog({
        state: "loading",
        models: [],
        page: 0,
        hasMore: false,
        loadingMore: false,
        loadMoreError: false,
      });
    }
    if (
      cached &&
      Date.now() - cached.savedAt < 5 * 60 * 1000 &&
      !forceRefresh
    ) {
      return () => {
        active = false;
      };
    }
    const timer = window.setTimeout(
      () => {
        void (async () => {
          let restored = cached;
          if (!restored) {
            try {
              const pages = await readCatalogPages(key);
              if (!active || catalogRequestId.current !== requestId) return;
              if (pages[0]?.page === 1) {
                const contiguousPages: typeof pages = [];
                for (const page of pages) {
                  if (page.page !== contiguousPages.length + 1) break;
                  contiguousPages.push(page);
                  if (!page.hasMore) break;
                }
                const models = deduplicateCatalogModels(
                  contiguousPages.flatMap((page) => page.models),
                );
                const latest = contiguousPages[contiguousPages.length - 1];
                if (!latest) return;
                const value: Catalog = {
                  state: "loaded",
                  models,
                  page: latest.page,
                  hasMore: latest.hasMore,
                  loadingMore:
                    forceRefresh ||
                    Date.now() - contiguousPages[0].savedAt >= 5 * 60 * 1000,
                  loadMoreError: false,
                };
                restored = {
                  value,
                  savedAt: contiguousPages[0].savedAt,
                };
                catalogCache.current.set(key, restored);
                if (catalogCache.current.size > 12) {
                  const oldestKey = catalogCache.current.keys().next().value;
                  if (oldestKey) catalogCache.current.delete(oldestKey);
                }
                setCatalogUpdatedAt(restored.savedAt);
                setCatalog(value);
              }
            } catch {
              // IndexedDB is optional; continue with the live catalog request.
            }
          }
          if (
            restored &&
            Date.now() - restored.savedAt < 5 * 60 * 1000 &&
            !forceRefresh
          )
            return;
          try {
            const result = await invoke<{
              models: CatalogModel[];
              page: number;
              hasMore: boolean;
            }>("ollama_catalog", {
              query: catalogQuery,
              page: 1,
              sort: catalogSort,
              capability: catalogCapability,
            });
            if (!active || catalogRequestId.current !== requestId) return;
            const next: Catalog = {
              state: "loaded",
              models: result.models,
              page: result.page,
              hasMore: result.hasMore,
              loadingMore: false,
              loadMoreError: false,
            };
            const savedAt = Date.now();
            catalogCache.current.set(key, { value: next, savedAt });
            setCatalogUpdatedAt(savedAt);
            if (catalogCache.current.size > 12) {
              const oldestKey = catalogCache.current.keys().next().value;
              if (oldestKey) catalogCache.current.delete(oldestKey);
            }
            setCatalog(next);
            setCatalogRefreshError(null);
            void writeCatalogPage(key, {
              page: result.page,
              models: result.models,
              hasMore: result.hasMore,
              savedAt,
            });
          } catch {
            if (active && catalogRequestId.current === requestId) {
              setCatalog((current) =>
                restored
                  ? { ...current, state: "loaded", loadingMore: false }
                  : { ...current, state: "error" },
              );
              setCatalogRefreshError(restored ? key : null);
            }
          }
        })();
      },
      catalogQuery.trim() ? 250 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [view, catalogQuery, catalogSort, catalogCapability, catalogAttempt]);

  async function loadCatalogModelDetails(modelName: string, retry = false) {
    let cached = catalogDetailsCache.current.get(modelName);
    if (!retry && cached && Date.now() - cached.savedAt < 30 * 60 * 1000) {
      const value = cached.value;
      setCatalogModelDetails((current) => ({
        ...current,
        [modelName]: { state: "loaded", value },
      }));
      return;
    }
    const pending = catalogDetailRequests.current.get(modelName);
    if (pending) return pending;
    setCatalogModelDetails((current) => ({
      ...current,
      [modelName]: cached
        ? { state: "loaded", value: cached.value, stale: true }
        : { state: "loading" },
    }));
    const request = (async () => {
      if (!cached && !retry) {
        try {
          const persisted = await readModelDetails(modelName);
          if (persisted) {
            cached = persisted;
            catalogDetailsCache.current.set(modelName, persisted);
            setCatalogModelDetails((current) => ({
              ...current,
              [modelName]: {
                state: "loaded",
                value: persisted.value,
                stale: Date.now() - persisted.savedAt >= 30 * 60 * 1000,
              },
            }));
            if (Date.now() - persisted.savedAt < 30 * 60 * 1000) return;
          }
        } catch {
          // IndexedDB is optional; continue with the live tags request.
        }
      }
      if (cached && Date.now() - cached.savedAt < 30 * 60 * 1000 && !retry)
        return;
      try {
        const value = await invoke<CatalogModelDetails>(
          "ollama_catalog_model",
          {
            modelName,
          },
        );
        const savedAt = Date.now();
        catalogDetailsCache.current.set(modelName, { value, savedAt });
        void writeModelDetails(modelName, value);
        if (catalogDetailsCache.current.size > 100) {
          const oldestModel = catalogDetailsCache.current.keys().next().value;
          if (oldestModel) catalogDetailsCache.current.delete(oldestModel);
        }
        setCatalogModelDetails((current) => ({
          ...current,
          [modelName]: { state: "loaded", value },
        }));
      } catch {
        if (cached)
          catalogDetailsCache.current.set(modelName, {
            value: cached.value,
            savedAt: 0,
          });
        setCatalogModelDetails((current) => ({
          ...current,
          [modelName]: cached
            ? { state: "loaded", value: cached.value, stale: true }
            : { state: "error" },
        }));
      }
    })().finally(() => catalogDetailRequests.current.delete(modelName));
    catalogDetailRequests.current.set(modelName, request);
    return request;
  }

  function retryCatalog() {
    setCatalogRefreshError(null);
    forceCatalogRefresh.current = true;
    setCatalogAttempt((attempt) => attempt + 1);
  }

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen<{
      model: string;
      status: "downloading" | "complete";
      message: string;
      completed: number | null;
      total: number | null;
    }>("ollama-pull-progress", (event) => {
      const progress = event.payload;
      setDownloads((current) =>
        current.map((task) =>
          task.model === progress.model &&
          (task.state === "queued" || task.state === "downloading")
            ? {
                ...task,
                state: "downloading",
                message: progress.message,
                completed:
                  progress.status === "complete"
                    ? task.completed
                    : progress.completed,
                total:
                  progress.status === "complete" ? task.total : progress.total,
              }
            : task,
        ),
      );
    }).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  function refreshModelList() {
    setModels({ state: "loading" });
    setRefresh((n) => n + 1);
  }

  function refreshRunningModels() {
    setRunningModels({ state: "loading" });
    setActionError(false);
    void queryRunning();
  }

  function refreshModels() {
    refreshModelList();
    refreshRunningModels();
  }

  async function loadMoreCatalog() {
    if (catalog.state !== "loaded" || !catalog.hasMore || catalog.loadingMore)
      return;
    const nextPage = catalog.page + 1;
    const requestId = catalogRequestId.current;
    setCatalog((current) => ({
      ...current,
      loadingMore: true,
      loadMoreError: false,
    }));
    try {
      const result = await invoke<{
        models: CatalogModel[];
        page: number;
        hasMore: boolean;
      }>("ollama_catalog", {
        query: catalogQuery,
        page: nextPage,
        sort: catalogSort,
        capability: catalogCapability,
      });
      if (requestId !== catalogRequestId.current) return;
      setCatalog((current) => {
        const next: Catalog = {
          ...current,
          models: deduplicateCatalogModels([
            ...current.models,
            ...result.models,
          ]),
          page: result.page,
          hasMore: result.hasMore,
          loadingMore: false,
        };
        const savedAt =
          catalogCache.current.get(
            JSON.stringify([
              catalogQuery.trim(),
              catalogSort,
              catalogCapability,
            ]),
          )?.savedAt ?? Date.now();
        catalogCache.current.set(
          JSON.stringify([catalogQuery.trim(), catalogSort, catalogCapability]),
          { value: next, savedAt },
        );
        setCatalogUpdatedAt(savedAt);
        if (catalogCache.current.size > 12) {
          const oldestKey = catalogCache.current.keys().next().value;
          if (oldestKey) catalogCache.current.delete(oldestKey);
        }
        void writeCatalogPage(
          JSON.stringify([catalogQuery.trim(), catalogSort, catalogCapability]),
          {
            page: result.page,
            models: result.models,
            hasMore: result.hasMore,
            savedAt,
          },
        );
        return next;
      });
    } catch {
      if (requestId !== catalogRequestId.current) return;
      setCatalog((current) => ({
        ...current,
        loadingMore: false,
        loadMoreError: true,
      }));
    }
  }

  async function downloadModel(model: string) {
    if (
      downloads.some(
        (task) =>
          task.model === model &&
          (task.state === "queued" || task.state === "downloading"),
      )
    )
      return;
    const queued = downloads.some(
      (task) => task.state === "queued" || task.state === "downloading",
    );
    setDownloads((current) => [
      {
        model,
        state: queued ? "queued" : "downloading",
        message: queued ? "Download queued" : "Starting download",
        completed: null,
        total: null,
      },
      ...current.filter((task) => task.model !== model),
    ]);
    try {
      await invoke("ollama_pull_model", { modelName: model });
      setDownloads((current) =>
        current.map((task) =>
          task.model === model
            ? { ...task, state: "completed", message: "Download complete" }
            : task,
        ),
      );
      refreshModelList();
    } catch (error) {
      const action =
        error === "Download cancelled"
          ? downloadActions.current.get(model)
          : undefined;
      if (action === "cancel") {
        setDownloads((current) =>
          current.filter((task) => task.model !== model),
        );
        return;
      }
      const detail =
        typeof error === "string"
          ? error
          : error instanceof Error
            ? error.message
            : "";
      setDownloads((current) =>
        current.map((task) =>
          task.model === model
            ? {
                ...task,
                state: action === "pause" ? "paused" : "error",
                message:
                  action === "pause"
                    ? "Download paused"
                    : detail
                      ? `${t("Download failed")}: ${detail.slice(0, 512)}`
                      : t("Download failed"),
              }
            : task,
        ),
      );
    } finally {
      downloadActions.current.delete(model);
    }
  }

  async function stopDownload(model: string, action: "pause" | "cancel") {
    const task = downloads.find((item) => item.model === model);
    if (!task || downloadActions.current.has(model)) return;
    if (task.state === "paused" || task.state === "error") {
      if (action === "cancel")
        setDownloads((current) =>
          current.filter((item) => item.model !== model),
        );
      return;
    }
    if (task.state === "completed") return;
    downloadActions.current.set(model, action);
    try {
      // Only the pull promise decides the outcome. A late cancel response
      // must never remove a new attempt or a successfully finished pull.
      await invoke("ollama_cancel_pull", { modelName: model });
    } catch {
      downloadActions.current.delete(model);
    }
  }

  async function changeModelState(name: string, loaded: boolean) {
    runningRequest.current++;
    setModelAction({ name, action: loaded ? "loading" : "unloading" });
    setActionError(false);
    try {
      await invoke(loaded ? "ollama_load_model" : "ollama_unload_model", {
        modelName: name,
      });
    } catch {
      // The request outcome can be uncertain; the runtime query decides the state.
    }
    const currentModels = await queryRunning();
    setActionError(
      currentModels?.some((model) => model.name === name) !== loaded,
    );
    setModelAction(null);
  }

  function openModel(name: string) {
    setDetails({ state: "loading" });
    setSelectedModel(name);
    setDetailsAttempt((attempt) => attempt + 1);
  }

  function retryDetails() {
    setDetails({ state: "loading" });
    setDetailsAttempt((attempt) => attempt + 1);
  }

  const isModelView = view === "Installed models" || view === "Running models";
  const sourceModels: InstalledModel[] =
    view === "Running models"
      ? runningModels.state === "loaded"
        ? runningModels.models.map((model) => ({
            name: model.name,
            size: model.size,
            modifiedAt: null,
          }))
        : []
      : models.state === "loaded"
        ? models.models
        : [];
  const loadedNames =
    runningModels.state === "loaded"
      ? new Set(runningModels.models.map((m) => m.name))
      : null;
  const visibleModels = installed
    ? filterInstalled(sourceModels, loadedNames, search, filters)
    : sourceModels.filter((model) =>
        model.name.toLowerCase().includes(search.trim().toLowerCase()),
      );
  const inspected = isModelView
    ? visibleModels.find((m) => m.name === selectedModel)
    : undefined;
  const selectedRuntime =
    watchingRuntime && runningModels.state === "loaded"
      ? runningModels.models.find((item) => item.name === selectedModel)
      : undefined;
  const activeDownloads = downloads.filter(
    (task) => task.state === "queued" || task.state === "downloading",
  ).length;
  const connected = connection.state === "connected";
  const navCounts: Partial<Record<View, number>> = {
    "Installed models":
      connected && models.state === "loaded" && !models.stale
        ? models.models.length
        : undefined,
    "Running models":
      connected && runningModels.state === "loaded"
        ? runningModels.models.length
        : undefined,
    Downloads: activeDownloads || undefined,
  };
  const softwareUpdate = (
    <SoftwareUpdate
      updater={updater}
      version={appVersion}
      locale={locale}
      inSettings={view === "Settings"}
      automatic={preferences.appChecks}
      setAutomatic={(appChecks) => update({ appChecks })}
      review={() => setView("Settings")}
    />
  );
  const navGroups = [
    {
      label: "MODELS",
      items: [
        { name: "Discover", icon: Compass },
        { name: "Installed models", icon: Box },
        { name: "Running models", icon: Activity },
        { name: "Downloads", icon: Download },
      ],
    },
    {
      label: "WORKSPACE",
      items: [
        { name: "Chat", icon: MessageSquare },
        { name: "API access", icon: KeyRound },
      ],
    },
    { label: "APPLICATION", items: [{ name: "Settings", icon: Settings }] },
  ] as const;

  return (
    <div
      className={`app-shell ${collapsed ? "sidebar-collapsed" : ""}`}
      data-density={density}
    >
      <header className="topbar">
        <div className="topbar-context">
          <button
            className="icon-button"
            aria-label={t(collapsed ? "Expand sidebar" : "Collapse sidebar")}
            title={t(collapsed ? "Expand sidebar" : "Collapse sidebar")}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? (
              <PanelLeftOpen size={18} />
            ) : (
              <PanelLeftClose size={18} />
            )}
          </button>
          <span className="breadcrumb">
            {t("Workspace")} <ChevronRight size={14} />
            <span>{t(view)}</span>
          </span>
        </div>
        <button
          className="icon-button"
          aria-label={t("Open settings")}
          title={t("Settings")}
          onClick={() => setView("Settings")}
        >
          <Settings size={18} />
        </button>
      </header>
      <aside className="sidebar">
        <nav aria-label={t("Main navigation")}>
          {navGroups.map((group) => (
            <div
              className="nav-group"
              key={group.label}
              role="group"
              aria-label={t(group.label)}
            >
              {group.items.map(({ name, icon: Icon }) => {
                const count = navCounts[name];
                const countId =
                  count === undefined
                    ? undefined
                    : `nav-count-${name.replaceAll(" ", "-")}`;
                return (
                  <button
                    key={name}
                    aria-label={t("Navigate to {view}").replace(
                      "{view}",
                      t(name),
                    )}
                    aria-current={view === name ? "page" : undefined}
                    aria-describedby={countId}
                    title={t(name)}
                    className={`nav-item ${view === name ? "active" : ""}`}
                    onClick={() => {
                      setView(name);
                      setSearch("");
                    }}
                  >
                    <Icon size={18} />
                    <span>{t(name)}</span>
                    {count !== undefined && <small id={countId}>{count}</small>}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
      </aside>
      <main className="main-workspace">
        <div className="workspace-heading">
          <h1 id="title">{t(catalogSelection ? "Model details" : view)}</h1>
          {isModelView && (
            <button className="primary" onClick={() => setView("Discover")}>
              <Compass size={16} />
              {t("Browse models")}
            </button>
          )}
        </div>
        <div className={`workspace-body ${inspected ? "with-inspector" : ""}`}>
          <section className="workspace-content" aria-labelledby="title">
            {upgrading && (
              <RuntimeSetup step={upgrading} locale={locale} upgrade />
            )}
            {connection.state === "connecting" && connection.setup && (
              <RuntimeSetup step={connection.setup} locale={locale} />
            )}
            {view === "Settings" ? (
              <SettingsView
                softwareUpdate={softwareUpdate}
                preferences={preferences}
                update={update}
                unsaved={unsaved}
                connection={connection}
                connect={connect}
                control={control}
                upgrade={upgrade}
                updated={updated}
                controlling={controlling}
                serviceError={serviceError}
              />
            ) : (
              <>
                {softwareUpdate}
                <div
                  className="connection connection-banner"
                  role="status"
                  aria-live="polite"
                >
                  {connection.state === "connecting" && !connection.setup && (
                    <p>{t("Connecting to Ollama...")}</p>
                  )}
                  {connection.state === "unavailable" && (
                    <>
                      <p className="unavailable">
                        {t("Ollama is unavailable")}
                      </p>
                      <p>
                        {t(
                          connection.reason ??
                            "Check that Ollama is running on this computer.",
                        )}
                      </p>
                    </>
                  )}
                </div>
                {connection.state === "unavailable" && (
                  <button type="button" onClick={() => connect(autoStart)}>
                    {t("Retry connection")}
                  </button>
                )}
              </>
            )}
            {isModelView && connection.state === "connected" && (
              <div
                className={
                  installed
                    ? "models installed-models"
                    : "models running-models"
                }
                aria-labelledby="models-title"
              >
                <div className="models-heading">
                  <label className="search-field">
                    <Search size={16} />
                    <TextInput
                      type="search"
                      aria-label={t(`Search ${view.toLowerCase()}`)}
                      placeholder={t(
                        installed
                          ? "Search name, parameters or precision…"
                          : "Search models...",
                      )}
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                  </label>
                  {installed && (
                    <InstalledFilters
                      locale={locale}
                      filters={filters}
                      onChange={setFilters}
                      hasStatus={loadedNames !== null}
                    />
                  )}
                  <div className="model-actions">
                    <button
                      className="icon-button"
                      aria-label={t("Refresh models")}
                      title={t("Refresh models and running status")}
                      type="button"
                      disabled={
                        models.state === "loading" ||
                        runningModels.state === "loading" ||
                        modelAction !== null
                      }
                      onClick={refreshModels}
                    >
                      <RefreshCw size={17} />
                    </button>
                  </div>
                </div>
                <div className="table-caption">
                  <h2 id="models-title">
                    {view === "Running models"
                      ? t("In memory")
                      : t("On this computer")}
                  </h2>
                  <span>
                    {visibleModels.length !== sourceModels.length &&
                      `${visibleModels.length} / `}
                    {sourceModels.length}{" "}
                    {t(sourceModels.length === 1 ? "model" : "models")}
                  </span>
                  {watchingRuntime && (
                    <span className="runtime-poll">
                      {runtimeRefresh === "0"
                        ? t("Manual refresh")
                        : t("Updates every {seconds} seconds").replace(
                            "{seconds}",
                            runtimeRefresh,
                          )}
                    </span>
                  )}
                </div>
                {installed && notice && (
                  <div
                    className={
                      notice.success
                        ? "inventory-notice"
                        : "inventory-notice failed"
                    }
                    role={notice.success ? "status" : "alert"}
                  >
                    {t(notice.text)}
                    <button
                      className="icon-button"
                      aria-label={t("Close")}
                      onClick={() => setNotice(null)}
                    >
                      <X size={15} />
                    </button>
                  </div>
                )}
                <div
                  className="runtime-status"
                  role="status"
                  aria-live="polite"
                >
                  {runningModels.state === "loading" && (
                    <p>{t("Checking loaded models...")}</p>
                  )}
                  {runningModels.state === "error" && (
                    <p className="unavailable">
                      {t("Could not check loaded models")}
                    </p>
                  )}
                  {actionError && (
                    <p className="unavailable">
                      {t(
                        "Model state could not be confirmed. Refresh status before retrying.",
                      )}
                    </p>
                  )}
                </div>
                <div role="status" aria-live="polite">
                  {view === "Installed models" &&
                    models.state === "loading" && (
                      <p>{t("Loading models...")}</p>
                    )}
                  {view === "Installed models" && models.state === "error" && (
                    <p>{t("Could not load models")}</p>
                  )}
                  {view === "Installed models" &&
                    models.state === "loaded" &&
                    models.models.length === 0 && (
                      <div className="empty-state">
                        <Box size={40} strokeWidth={1.4} />
                        <h3>{t("No models installed")}</h3>
                        <p>{t("Your downloaded models will appear here.")}</p>
                        <button onClick={() => setView("Discover")}>
                          <Compass size={16} />
                          {t("Explore models")}
                        </button>
                      </div>
                    )}
                  {view === "Running models" &&
                    runningModels.state === "loaded" &&
                    sourceModels.length === 0 && (
                      <div className="empty-state">
                        <Activity size={40} strokeWidth={1.4} />
                        <h3>{t("No models running")}</h3>
                        <p>{t("Load a model from Installed models.")}</p>
                      </div>
                    )}
                  {sourceModels.length > 0 && visibleModels.length === 0 && (
                    <div className="empty-state">
                      <Search size={30} />
                      <h3>{t("No matching models")}</h3>
                      <button type="button" onClick={clearFilters}>
                        {t("Clear filters")}
                      </button>
                    </div>
                  )}
                </div>
                {view === "Installed models" && models.state === "error" && (
                  <button type="button" onClick={refreshModelList}>
                    {t("Retry models")}
                  </button>
                )}
                {visibleModels.length > 0 && (
                  <>
                    <div className="table-header" aria-hidden="true">
                      <span>{t("Model name")}</span>
                      {installed ? (
                        <>
                          <span>{t("Size")}</span>
                          <span className="inventory-date">{t("Updated")}</span>
                        </>
                      ) : (
                        <>
                          <span>{t("Memory")}</span>
                          <span className="runtime-vram">
                            {t("GPU memory")}
                          </span>
                          <span className="runtime-context">
                            {t("Context window")}
                          </span>
                          <span className="runtime-expiry">
                            {t("Auto-unload")}
                          </span>
                        </>
                      )}
                      {installed && <span>{t("Runtime")}</span>}
                      <span>{t("Action")}</span>
                    </div>
                    <ul className="model-list">
                      {visibleModels.map((model) => {
                        const size = formatSize(model.size, locale);
                        const modifiedAt = formatModifiedAt(
                          model.modifiedAt,
                          locale,
                        );
                        const running =
                          runningModels.state === "loaded"
                            ? runningModels.models.find(
                                (runningModel) =>
                                  runningModel.name === model.name,
                              )
                            : undefined;
                        const busy = modelAction?.name === model.name;
                        const actionDisabled =
                          runningModels.state !== "loaded" ||
                          modelAction !== null;
                        return (
                          <li
                            key={model.name}
                            className={
                              selectedModel === model.name ? "selected" : ""
                            }
                          >
                            <div className="model-row">
                              <button
                                className="model-select"
                                type="button"
                                aria-label={model.name}
                                aria-pressed={selectedModel === model.name}
                                onClick={() => openModel(model.name)}
                              >
                                <span className="model-name">
                                  <Box size={18} />
                                  <span className="inventory-identity">
                                    {model.name}
                                    {installed &&
                                      (model.parameters ||
                                        model.quantization) && (
                                        <small>
                                          {model.parameters && (
                                            <span>{model.parameters}</span>
                                          )}
                                          {model.quantization && (
                                            <span>{model.quantization}</span>
                                          )}
                                        </small>
                                      )}
                                  </span>
                                </span>
                                {installed ? (
                                  <span className="model-metadata">
                                    <span className="inventory-size">
                                      {size ?? "—"}
                                    </span>
                                    <span className="inventory-date">
                                      {modifiedAt ?? "—"}
                                    </span>
                                    <span className="inventory-status">
                                      <span
                                        className={
                                          running ? "loaded-label" : ""
                                        }
                                      >
                                        {t(
                                          !loadedNames
                                            ? "Unknown"
                                            : running
                                              ? "Loaded"
                                              : "Not loaded",
                                        )}
                                      </span>
                                      {running?.sizeVram != null && (
                                        <small>
                                          {formatSize(running.sizeVram, locale)}{" "}
                                          VRAM
                                        </small>
                                      )}
                                    </span>
                                  </span>
                                ) : (
                                  <span className="model-metadata">
                                    <span>{size ?? "—"}</span>
                                    <span className="runtime-vram">
                                      {formatSize(
                                        running?.sizeVram ?? null,
                                        locale,
                                      ) ?? "—"}
                                    </span>
                                    <span className="runtime-context">
                                      {running?.contextLength
                                        ? running.contextLength.toLocaleString(
                                            locale,
                                          )
                                        : "—"}
                                    </span>
                                    <span className="runtime-expiry">
                                      {formatModifiedAt(
                                        running?.expiresAt ?? null,
                                        locale,
                                      ) ?? "—"}
                                    </span>
                                  </span>
                                )}
                              </button>
                              <button
                                className="runtime-button local-runtime"
                                type="button"
                                disabled={actionDisabled}
                                aria-label={
                                  busy
                                    ? `${t(modelAction.action === "loading" ? "Loading" : "Unloading")} ${model.name}`
                                    : `${t(running ? "Unload" : "Load")} ${model.name}`
                                }
                                onClick={() =>
                                  changeModelState(model.name, !running)
                                }
                              >
                                {running ? (
                                  <Square size={13} />
                                ) : (
                                  <Play size={13} />
                                )}
                                {busy
                                  ? modelAction.action === "loading"
                                    ? t("Loading...")
                                    : t("Unloading...")
                                  : running
                                    ? t("Unload")
                                    : t("Load")}
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>
            )}
            {chatVisited && (
              <Suspense
                fallback={
                  view === "Chat" ? <p role="status">{t("Loading…")}</p> : null
                }
              >
                <ChatView
                  visible={view === "Chat"}
                  connected={connection.state === "connected"}
                  inventory={models}
                  selected={chatModel}
                  select={setChatModel}
                  locale={locale}
                  browse={() => setView("Discover")}
                  refresh={refreshInstalled}
                  refreshRunning={queryRunning}
                />
              </Suspense>
            )}
            {view === "API access" && (
              <ApiAccess
                connected={connection.state === "connected"}
                inventory={models}
                locale={locale}
                browse={() => setView("Discover")}
                refresh={refreshInstalled}
                refreshRunning={queryRunning}
              />
            )}
            {(view === "Discover" || view === "Downloads") && (
              <WorkspaceViews
                catalogSelection={catalogSelection}
                setCatalogSelection={setCatalogSelection}
                view={view}
                installedModels={models.state === "loaded" ? models.models : []}
                inventoryStale={models.state === "loaded" && !!models.stale}
                refreshInstalled={refreshInstalled}
                connected={connection.state === "connected"}
                locale={locale}
                catalog={catalog}
                catalogUpdatedAt={catalogUpdatedAt}
                catalogRefreshError={
                  catalogRefreshError ===
                  JSON.stringify([
                    catalogQuery.trim(),
                    catalogSort,
                    catalogCapability,
                  ])
                }
                catalogModelDetails={catalogModelDetails}
                loadCatalogModelDetails={loadCatalogModelDetails}
                catalogQuery={catalogQuery}
                setCatalogQuery={setCatalogQuery}
                catalogSort={catalogSort}
                setCatalogSort={setCatalogSort}
                catalogCapability={capabilityFilter}
                setCatalogCapability={setCatalogCapability}
                retryCatalog={retryCatalog}
                loadMoreCatalog={loadMoreCatalog}
                downloads={downloads}
                startDownload={downloadModel}
                pauseDownload={(model) => void stopDownload(model, "pause")}
                cancelDownload={(model) => void stopDownload(model, "cancel")}
                clearCompleted={() =>
                  setDownloads((current) =>
                    current.filter((task) => task.state !== "completed"),
                  )
                }
              />
            )}
          </section>
          {selectedModel && inspected && (
            <aside className="inspector" aria-label={t("Model inspector")}>
              <div className="inspector-caption">
                <span>{t("MODEL INSPECTOR")}</span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("Back to models")}
                  title={t("Back to models")}
                  onClick={() => setSelectedModel(null)}
                >
                  <X size={16} />
                </button>
              </div>
              <div className="model-details" aria-labelledby="details-title">
                <div className="models-heading">
                  <h2 id="details-title">{selectedModel}</h2>
                </div>
                {selectedRuntime && (
                  <dl className="detail-list">
                    <div>
                      <dt>{t("Memory")}</dt>
                      <dd>{formatSize(selectedRuntime.size, locale) ?? "—"}</dd>
                    </div>
                    <div>
                      <dt>{t("GPU memory")}</dt>
                      <dd>
                        {formatSize(selectedRuntime.sizeVram, locale) ?? "—"}
                      </dd>
                    </div>
                    <div>
                      <dt>{t("Context window")}</dt>
                      <dd>
                        {selectedRuntime.contextLength?.toLocaleString(
                          locale,
                        ) ?? "—"}
                      </dd>
                    </div>
                    <div>
                      <dt>{t("Auto-unload")}</dt>
                      <dd>
                        {formatModifiedAt(selectedRuntime.expiresAt, locale) ??
                          "—"}
                      </dd>
                    </div>
                  </dl>
                )}
                {installed && inspected.digest && (
                  <code className="local-model-id" title={inspected.digest}>
                    ID · {inspected.digest.slice(0, 12)}
                  </code>
                )}
                <button
                  className="chat-model-button"
                  onClick={() => {
                    setChatModel(selectedModel);
                    setView("Chat");
                  }}
                >
                  <MessageSquare size={16} />
                  {t("Open in Chat")}
                  <ChevronRight size={14} />
                </button>
                <div role="status" aria-live="polite">
                  {details.state === "loading" && (
                    <p>{t("Loading model details...")}</p>
                  )}
                  {details.state === "error" && (
                    <p>{t("Could not load model details")}</p>
                  )}
                  {details.state === "loaded" &&
                    ![
                      details.value.format,
                      details.value.family,
                      details.value.parameter_size,
                      details.value.quantization_level,
                      details.value.parameters,
                      details.value.template,
                      details.value.system,
                      Object.keys(details.value.model_info ?? {}).length > 0,
                    ].some(Boolean) && <p>{t("Model details unavailable")}</p>}
                </div>
                {details.state === "error" && (
                  <button type="button" onClick={retryDetails}>
                    {t("Retry details")}
                  </button>
                )}
                {details.state === "loaded" &&
                  [
                    details.value.format,
                    details.value.family,
                    details.value.parameter_size,
                    details.value.quantization_level,
                  ].some(Boolean) && (
                    <dl className="detail-list">
                      {[
                        [t("Format"), details.value.format],
                        [t("Family"), details.value.family],
                        [t("Parameters"), details.value.parameter_size],
                        [t("Quantization"), details.value.quantization_level],
                      ].map(
                        ([label, value]) =>
                          value && (
                            <div key={label}>
                              <dt>{label}</dt>
                              <dd>{value}</dd>
                            </div>
                          ),
                      )}
                    </dl>
                  )}
                {details.state === "loaded" &&
                  hasModelConfiguration(details.value) && (
                    <div className="configuration-list">
                      {[
                        [t("Model parameters"), details.value.parameters],
                        [t("Prompt template"), details.value.template],
                        [t("System prompt"), details.value.system],
                      ].map(
                        ([label, value]) =>
                          value && (
                            <details key={label}>
                              <summary>{label}</summary>
                              <pre>{value}</pre>
                            </details>
                          ),
                      )}
                      {Object.keys(details.value.model_info ?? {}).length >
                        0 && (
                        <details>
                          <summary>{t("Model information")}</summary>
                          <dl className="model-info-list">
                            {Object.entries(details.value.model_info ?? {}).map(
                              ([key, value]) => (
                                <div key={key}>
                                  <dt>{key}</dt>
                                  <dd>{value}</dd>
                                </div>
                              ),
                            )}
                          </dl>
                        </details>
                      )}
                    </div>
                  )}
                {installed && (
                  <ModelManagement
                    key={selectedModel + ":" + inspected.digest}
                    locale={locale}
                    source={selectedModel}
                    digest={inspected.digest}
                    names={sourceModels.map((m) => m.name)}
                    loaded={loadedNames?.has(selectedModel) ?? false}
                    busy={!loadedNames || modelAction !== null}
                    onResult={(text, change) => {
                      setNotice({ text, success: !!change });
                      if (change) {
                        if (change.action !== "duplicate") {
                          setChatModel((current) =>
                            current === selectedModel
                              ? (change.target ?? "")
                              : current,
                          );
                          setDownloads((items) =>
                            items.filter(
                              (task) =>
                                task.model !== selectedModel ||
                                task.state !== "completed",
                            ),
                          );
                        }
                        if (change.target) {
                          clearFilters();
                          openModel(change.target);
                        } else setSelectedModel(null);
                      }
                      void refreshInstalled();
                      refreshRunningModels();
                    }}
                  />
                )}
              </div>
            </aside>
          )}
        </div>
      </main>
      <footer className="statusbar">
        <span className="footer-brand">
          Lokvyn <span>{appVersion || t("Version unavailable")}</span>
        </span>
        <span className="connection" role="status">
          <i
            className={`status-dot ${connection.state === "connected" ? "online" : ""}`}
          />
          {connection.state === "connected" ? (
            <>
              <span>{t("Connected")}</span>
              <span className="version">
                {t("Version")} {connection.version}
              </span>
            </>
          ) : connection.state === "connecting" ? (
            t("Connecting")
          ) : (
            t("Disconnected")
          )}
        </span>
      </footer>
    </div>
  );
}
