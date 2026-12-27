import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { History, MessageSquare, Search, Trash2, X } from "lucide-react";
import type { ChatSummary } from "./chatStore";
import type { useChatHistory } from "./useChatHistory";
import { TextInput } from "./FormControls";
import { translate, type Locale } from "./i18n";

type HistoryState = ReturnType<typeof useChatHistory>;

export default function ChatHistory({
  history,
  currentId,
  busy,
  locale,
  onClose,
  onOpen,
  onDeleted,
}: {
  history: HistoryState;
  currentId?: string;
  busy: boolean;
  locale: Locale;
  onClose: () => void;
  onOpen: (chat: ChatSummary) => void;
  onDeleted: (id: string | null) => void;
}) {
  const t = (key: string) => translate(locale, key);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<ChatSummary | "all">();
  const [deleting, setDeleting] = useState(false);
  const [failed, setFailed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const { entries, state, opening, saving, readError } = history;
  const locked = busy || opening || saving || deleting || state === "loading";
  const search = query.trim().toLowerCase();
  // A streamed token changes the thread, not the history timestamps.
  const matches = useMemo(() => {
    const today = new Date().toDateString();
    const time = new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
    });
    const date = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
    });
    return entries
      .filter(
        (chat) =>
          chat.title.toLowerCase().includes(search) ||
          chat.model.toLowerCase().includes(search),
      )
      .map((chat) => {
        const timestamp = new Date(chat.updatedAt);
        const formatter = timestamp.toDateString() === today ? time : date;
        return {
          chat,
          iso: timestamp.toISOString(),
          full: timestamp.toLocaleString(locale),
          short: formatter.format(timestamp),
        };
      });
  }, [entries, locale, search]);

  useEffect(() => {
    const node = dialog.current;
    if (!node || !target) return;
    node.showModal();
    return () => node.close();
  }, [target]);

  function closeDialog() {
    setFailed(false);
    setTarget(undefined);
  }
  async function confirm() {
    if (!target || locked) return;
    setDeleting(true);
    const id = target === "all" ? null : target.id;
    try {
      await history.remove(id);
      onDeleted(id);
      closeDialog();
      if (id === null) setQuery("");
    } catch {
      setFailed(true);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <aside className="chat-history" aria-label={t("Chat history")}>
      <header>
        <History size={16} />
        <h2>{t("Chat history")}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t("Close chat history")}
          title={t("Close chat history")}
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </header>
      <label className="search-field">
        <Search size={15} />
        <TextInput
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={t("Search chats")}
          placeholder={t("Search by title or model")}
        />
      </label>
      {state === "error" && (
        <div className="history-error" role="alert">
          {t("Could not load chat history.")}{" "}
          <button className="text-button" onClick={history.retry}>
            {t("Retry")}
          </button>
        </div>
      )}
      {readError && (
        <div role="alert">{t("Could not open this chat. Try again.")}</div>
      )}
      <div className="history-scroll">
        {state === "loading" ? (
          <p role="status">{t("Loading…")}</p>
        ) : matches.length === 0 && state === "ready" ? (
          <div className="history-empty">
            <MessageSquare size={24} strokeWidth={1.5} />
            <span>{t(search ? "No matching chats" : "No chats yet")}</span>
          </div>
        ) : (
          <ul>
            {matches.map(({ chat, iso, full, short }) => (
              <li
                key={chat.id}
                className={chat.id === currentId ? "selected" : ""}
              >
                <button
                  type="button"
                  className="text-button history-entry"
                  disabled={locked}
                  aria-current={chat.id === currentId ? "true" : undefined}
                  aria-label={t("Open chat") + " " + chat.title}
                  title={chat.title}
                  onClick={() => onOpen(chat)}
                >
                  <strong>{chat.title}</strong>
                  <small>
                    <span>{chat.model}</span>
                    <time dateTime={iso} title={full}>
                      {chat.unsaved ? t("Unsaved") : short}
                    </time>
                  </small>
                </button>
                <button
                  type="button"
                  className="icon-button"
                  title={t("Delete chat")}
                  aria-label={t("Delete chat") + " " + chat.title}
                  disabled={locked}
                  onClick={() => setTarget(chat)}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {entries.length > 0 && state === "ready" && (
        <footer>
          <button
            className="text-button"
            disabled={locked}
            onClick={() => setTarget("all")}
          >
            <Trash2 size={14} />
            {t("Clear history")}
          </button>
        </footer>
      )}
      {target &&
        createPortal(
          <dialog
            ref={dialog}
            className="manage-dialog"
            aria-labelledby="delete-chat-title"
            aria-describedby="delete-chat-description"
            onCancel={(event) => {
              event.preventDefault();
              if (!deleting) closeDialog();
            }}
          >
            <h2 id="delete-chat-title">
              {t(target === "all" ? "Clear history" : "Delete chat")}
            </h2>
            {target !== "all" && <strong>{target.title}</strong>}
            <p id="delete-chat-description">
              {t(
                target === "all"
                  ? "Delete all chats for every model on this computer? This cannot be undone."
                  : "Delete this chat from this computer? This cannot be undone.",
              )}
            </p>
            {failed && (
              <p className="unavailable" role="alert">
                {t("Could not delete the chat history. Try again.")}
              </p>
            )}
            <footer>
              <button
                type="button"
                className="version-cancel"
                disabled={deleting}
                onClick={closeDialog}
              >
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="primary danger"
                disabled={locked}
                onClick={() => void confirm()}
              >
                {t(deleting ? "Working…" : "Delete")}
              </button>
            </footer>
          </dialog>,
          document.body,
        )}
    </aside>
  );
}
