import { invoke } from "@tauri-apps/api/core";
import { Copy, Pencil, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { TextInput } from "./FormControls";
import { translate, type Locale } from "./i18n";

const actions = {
  rename: {
    title: "Rename model",
    label: "Rename",
    icon: Pencil,
    explanation:
      "The old name will be removed only after the new copy is verified.",
  },
  duplicate: {
    title: "Duplicate model",
    label: "Duplicate",
    icon: Copy,
    explanation:
      "The new name shares the original weights. Both names remain available.",
  },
  delete: {
    title: "Delete model",
    label: "Delete",
    icon: Trash2,
    explanation:
      "Remove this model from local Ollama? This cannot be undone. Files shared with other models will be kept.",
  },
};
type Action = keyof typeof actions;
const messages: Record<string, string> = {
  invalid: "Enter a valid model name and optional tag.",
  exists: "That name is already installed. Choose another name.",
  changed: "The original model changed. Check the refreshed list.",
  running: "Unload the model before renaming or deleting it.",
  busy: "Wait for the current model operation to finish.",
  partial: "Both names may exist. Check the list before removing either one.",
  unverified:
    "Could not verify the result. Check the model list before retrying.",
};

function canonical(name: string) {
  const value = name
    .toLowerCase()
    .replace(/^registry\.ollama\.ai\//, "")
    .replace(/^library\//, "");
  return value.split("/").at(-1)?.includes(":") ? value : value + ":latest";
}

export default function ModelManagement({
  locale,
  source,
  digest,
  names,
  loaded,
  busy,
  onResult,
}: {
  locale: Locale;
  source: string;
  digest?: string | null;
  names: string[];
  loaded: boolean;
  busy: boolean;
  onResult: (
    message: string,
    change?: { action: Action; target: string | null },
  ) => void;
}) {
  const t = (text: string) => translate(locale, text);
  const [action, setAction] = useState<Action | null>(null);
  const [input, setInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !action) return;
    dialog.showModal();
    return () => dialog.close();
  }, [action]);

  const name = input.trim();
  const destination =
    action === "delete" ? null : name.includes(":") ? name : name + ":latest";
  const invalid =
    destination &&
    name &&
    (destination.length > 255 ||
    !/^(?:[a-z0-9][a-z0-9._-]{0,127}\/)?[a-z0-9][a-z0-9._-]{0,127}:[a-z0-9][a-z0-9._-]{0,127}$/i.test(
      destination,
    )
      ? messages.invalid
      : names.some((existing) => canonical(existing) === canonical(destination))
        ? messages.exists
        : "");
  const locked = busy || !digest || submitting;
  const blocked =
    locked ||
    !action ||
    (action !== "duplicate" && loaded) ||
    (destination !== null && (!name || Boolean(invalid)));

  async function submit() {
    if (!action || blocked) return;
    setSubmitting(true);
    try {
      await invoke("ollama_manage_model", {
        action,
        modelName: source,
        expectedDigest: digest,
        destination,
      });
      const success = {
        rename: "Model renamed",
        duplicate: "Model duplicated",
        delete: "Model deleted",
      };
      onResult(success[action], { action, target: destination });
    } catch (error) {
      const key =
        typeof error === "string" && Object.hasOwn(messages, error)
          ? error
          : "unverified";
      onResult(messages[key]);
    } finally {
      setSubmitting(false);
      setAction(null);
    }
  }
  return (
    <div className="model-management">
      <div className="section-heading">
        <h3>{t("Manage model")}</h3>
      </div>
      {(Object.keys(actions) as Action[]).map((key) => {
        const { title, label, icon: Icon } = actions[key];
        return (
          <button
            key={key}
            type="button"
            className={key === "delete" ? "danger" : ""}
            disabled={locked || (loaded && key !== "duplicate")}
            aria-label={t(title)}
            onClick={() => {
              setInput("");
              setAction(key);
            }}
          >
            <Icon size={15} aria-hidden="true" />
            {t(key === "delete" ? title : label)}
          </button>
        );
      })}
      {(!digest || loaded) && (
        <span className="quiet-note">
          {t(
            !digest
              ? "Model ID unavailable. Refresh the list before managing this model."
              : messages.running,
          )}
        </span>
      )}
      {action && (
        <dialog
          ref={ref}
          className="manage-dialog"
          aria-labelledby="manage-title"
          aria-describedby="manage-description"
          onCancel={(event) => {
            event.preventDefault();
            if (!submitting) setAction(null);
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <h2 id="manage-title">{t(actions[action].title)}</h2>
            <strong>{source}</strong>
            <p id="manage-description">{t(actions[action].explanation)}</p>
            {destination !== null && (
              <>
                <label>
                  {t("New model name")}
                  <TextInput
                    value={input}
                    placeholder="my-model:latest"
                    autoComplete="off"
                    maxLength={255}
                    aria-invalid={Boolean(invalid)}
                    aria-describedby="name-hint"
                    disabled={submitting}
                    onChange={(e) => setInput(e.target.value)}
                  />
                </label>
                <p id="name-hint" className={invalid ? "unavailable" : ""}>
                  {invalid
                    ? t(invalid)
                    : name
                      ? destination
                      : t("Omit the tag to use :latest.")}
                </p>
              </>
            )}
            <footer>
              <button
                type="button"
                className="version-cancel"
                disabled={submitting}
                onClick={() => setAction(null)}
              >
                {t("Cancel")}
              </button>
              <button
                type="submit"
                className={action === "delete" ? "primary danger" : "primary"}
                disabled={blocked}
              >
                {submitting ? t("Working…") : t(actions[action].label)}
              </button>
            </footer>
          </form>
        </dialog>
      )}
    </div>
  );
}
