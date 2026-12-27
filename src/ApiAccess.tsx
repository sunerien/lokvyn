import { invoke } from "@tauri-apps/api/core";
import { Check, Copy, RefreshCw, Send, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Models } from "./App";
import { Select, TextArea } from "./FormControls";
import { translate, type Locale } from "./i18n";
import { endpoints, origin, example, type ApiRequest } from "./apiExample";
import type { InstalledModel } from "./installedInventory";
import "./api-access.css";

type Props = {
  connected: boolean;
  inventory: Models;
  locale: Locale;
  refresh: () => Promise<void>;
  refreshRunning: () => void;
  browse: () => void;
};
type Output =
  | { reply: string }
  | { models: string[] }
  | { dimensions: number; preview: number[] };
type Result =
  { key: string; output: Output; ms: number } | { key: string; error: string };

function errorText(reason: unknown, embedding: boolean) {
  switch (reason) {
    case "remote":
      return "Choose a local model. Remote requests are disabled.";
    case "unsupported":
      return embedding
        ? "This model does not support embeddings."
        : "This model does not support text chat.";
    case "changed":
    case "missing":
      return "The model changed or was removed. Refresh the model list.";
    case "response":
      return "Unexpected API response. Check your Ollama version.";
    default:
      return "Request failed. Check Ollama and try again.";
  }
}

function CopyButton({
  value,
  label,
  locale,
}: {
  value: string;
  label: string;
  locale: Locale;
}) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(""), 1800);
    return () => clearTimeout(timer);
  }, [feedback]);
  const title = translate(locale, feedback || label);
  return (
    <button
      className="icon-button"
      aria-label={title}
      title={title}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setFeedback("Copied");
        } catch {
          setFeedback("Copy failed");
        }
      }}
    >
      {feedback === "Copied" ? (
        <Check size={15} />
      ) : feedback ? (
        <X size={15} />
      ) : (
        <Copy size={15} />
      )}
    </button>
  );
}

function Switch({
  options,
  second,
  change,
  disabled = false,
}: {
  options: [string, string];
  second: boolean;
  change: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="api-switch">
      {options.map((name, i) => (
        <button
          className="text-button"
          key={name}
          aria-pressed={second === (i === 1)}
          disabled={disabled}
          onClick={() => change(i === 1)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

export default function ApiAccess({
  connected,
  inventory,
  locale,
  refresh,
  refreshRunning,
  browse,
}: Props) {
  const t = (text: string) => translate(locale, text);
  const models = inventory.state === "loaded" ? inventory.models : [];
  const stale =
    inventory.state === "error" ||
    (inventory.state === "loaded" && inventory.stale);
  const [openai, setOpenai] = useState(false);
  const [python, setPython] = useState(false);
  const [selection, setSelection] = useState(models[0]?.name ?? "");
  const [operation, setOperation] = useState("");
  const [input, setInput] = useState(() => t("Reply with OK."));
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [checked, setChecked] = useState<{
    model: InstalledModel;
    action: string;
    error?: string;
  }>();
  const endpoint =
    endpoints.find((e) => e.native === operation) ??
    (models.length ? endpoints[0] : endpoints[2]);
  const action = endpoint.native;
  const list = action === "/api/tags";
  const embedding = action === "/api/embed";
  const path = openai ? endpoint.openai : action;
  const base = origin + (openai ? "/v1" : "");
  const model =
    list || !connected || stale
      ? undefined
      : models.find((m) => m.name === (selection || models[0]?.name));
  useEffect(() => {
    if (!model) return;
    let current = true;
    invoke("ollama_api_check", {
      path: action,
      modelName: model.name,
      digest: model.digest ?? null,
    }).then(
      () => {
        if (current) setChecked({ model, action });
      },
      (reason) => {
        if (current)
          setChecked({
            model,
            action,
            error: errorText(reason, action === "/api/embed"),
          });
      },
    );
    return () => {
      current = false;
    };
  }, [model, action]);
  const check =
    checked?.model === model && checked?.action === action
      ? checked
      : undefined;
  function validationMessage() {
    if (!connected) return t("Ollama is unavailable");
    if (list) return "";
    if (stale) return t("Could not load models");
    if (inventory.state === "loading") return t("Loading models...");
    if (!model)
      return t(
        models.length ? "Select an installed model" : "No models installed",
      );
    if (!check) return t("Checking model…");
    return check.error ? t(check.error) : "";
  }
  const problem = validationMessage();
  const request: ApiRequest = list
    ? { path }
    : { path, modelName: model?.name, digest: model?.digest ?? null, input };
  const key = JSON.stringify(request);
  const valid = list || !!input.trim();
  const code = example(request, python);
  const output = result?.key === key ? result : null;
  const locked = busy || refreshing;
  function copy(value: string, label: string) {
    return (
      <CopyButton key={value} value={value} label={label} locale={locale} />
    );
  }
  async function send() {
    setResult(null);
    setBusy(true);
    const start = performance.now();
    try {
      const response = await invoke<Output>("ollama_api_test", { ...request });
      setResult({
        key,
        output: response,
        ms: Math.round(performance.now() - start),
      });
    } catch (reason) {
      setResult({ key, error: errorText(reason, embedding) });
    } finally {
      setBusy(false);
      if (!list) refreshRunning();
    }
  }
  function format(value: Output) {
    if ("reply" in value) return value.reply;
    if ("models" in value)
      return value.models.join("\n") || t("No models installed");
    return (
      value.dimensions +
      " " +
      t("dimensions") +
      "\n[" +
      value.preview.join(", ") +
      (value.dimensions > value.preview.length ? ", …" : "") +
      "]"
    );
  }
  return (
    <section className="api-view">
      <div className="api-line">
        <Switch
          options={["Ollama", t("OpenAI compatible")]}
          second={openai}
          change={setOpenai}
          disabled={locked}
        />
        <span className="api-note">
          {t(
            openai
              ? "If a client requires an API key, enter ollama as a placeholder."
              : "Local Ollama does not require an API key.",
          )}
        </span>
      </div>
      <div className="api-address">
        <span>{t("Base URL")}</span>
        <code>{base}</code>
        {copy(base, "Copy base URL")}
      </div>
      <div className="api-grid">
        <div className="api-form">
          <h2>{t("Test request")}</h2>
          <div className="api-field">
            <span>{t("Endpoint")}</span>
            <Select
              label={t("Endpoint")}
              value={action}
              options={endpoints.map((e) => ({
                label: t(e.label),
                value: e.native,
              }))}
              onChange={setOperation}
              disabled={locked}
            />
          </div>
          {!list && (
            <>
              <div className="api-field">
                <span>{t("Model")}</span>
                <div className="api-model">
                  <Select
                    label={t("Select model")}
                    value={model?.name ?? ""}
                    options={models.map((m) => ({
                      value: m.name,
                      label: m.name,
                    }))}
                    onChange={setSelection}
                    disabled={locked || !connected || !!stale}
                  />
                  {model && copy(model.name, "Copy model name")}
                  <button
                    className="icon-button"
                    title={t("Refresh models")}
                    aria-label={t("Refresh models")}
                    disabled={locked || !connected}
                    onClick={async () => {
                      if (model) setSelection(model.name);
                      setRefreshing(true);
                      setResult(null);
                      try {
                        await refresh();
                      } finally {
                        setRefreshing(false);
                      }
                    }}
                  >
                    <RefreshCw size={16} />
                  </button>
                </div>
              </div>
              <label className="api-field">
                <span>{t("Input text")}</span>
                <TextArea
                  value={input}
                  rows={3}
                  maxLength={2048}
                  disabled={locked}
                  onChange={(e) => setInput(e.target.value)}
                />
              </label>
            </>
          )}
          {problem && (
            <div className="api-note" role="status">
              {problem}
            </div>
          )}
          <div className="api-line">
            <button
              type="button"
              disabled={locked || !!problem || !valid}
              onClick={send}
            >
              <Send size={15} />
              {t(busy ? "Sending…" : "Send request")}
            </button>
            <span className="api-note">
              {t(list ? "No model required." : "Tests are not saved in Chat.")}
            </span>
          </div>
          {connected &&
            inventory.state === "loaded" &&
            !stale &&
            !models.length && (
              <div className="api-note">
                {list && t("No models installed")}{" "}
                <button className="text-button" onClick={browse}>
                  {t("Discover")}
                </button>
              </div>
            )}
          {list && stale && (
            <button
              className="text-button"
              disabled={locked}
              onClick={() => void refresh()}
            >
              {t("Refresh models")}
            </button>
          )}
        </div>
        <div className="api-result" aria-live="polite">
          {busy ? (
            <p role="status">{t("Waiting for Ollama…")}</p>
          ) : (
            output &&
            ("error" in output ? (
              <p role="alert">{t(output.error)}</p>
            ) : (
              <>
                <div className="api-line">
                  <h2>{t("Response")}</h2>
                  <span>
                    <Check size={15} />
                    {t("Success")} · {output.ms} ms
                  </span>
                </div>
                <pre tabIndex={0}>{format(output.output)}</pre>
              </>
            ))
          )}
        </div>
        <div className="api-sample">
          <div className="api-line">
            <h2>{t("Code example")}</h2>
            <Switch
              options={["cURL", "Python"]}
              second={python}
              change={setPython}
            />
          </div>
          <div className="api-code">
            <div className="api-route">
              <strong>{list ? "GET" : "POST"}</strong>
              <code>{path}</code>
              {copy(origin + path, "Copy endpoint URL")}
            </div>
            {!problem &&
              (!valid ? (
                <p role="status">{t("Enter text to generate an example.")}</p>
              ) : (
                <>
                  <pre tabIndex={0}>
                    <code>{code}</code>
                  </pre>
                  <div className="api-copy">{copy(code, "Copy example")}</div>
                </>
              ))}
          </div>
        </div>
      </div>
    </section>
  );
}
