import { Channel, invoke } from "@tauri-apps/api/core";
import {
  ArrowUp,
  Box,
  Check,
  Copy,
  History,
  MessageSquare,
  RefreshCw,
  Square,
  SquarePen,
} from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Models } from "./App";
import { Select, TextArea } from "./FormControls";
import { translate, type Locale } from "./i18n";
import ChatHistory from "./ChatHistory";
import { useChatHistory } from "./useChatHistory";
import type { ChatSummary, Turn } from "./chatStore";

type Conversation = { id: string; digest: string | null; turns: Turn[] };
const noTurns: Turn[] = [];
function wideWindow() {
  return window.matchMedia?.("(min-width: 1050px)").matches ?? false;
}

function errorText(reason: unknown) {
  switch (reason) {
    case "unsupported":
      return "This model does not support text chat.";
    case "remote":
      return "Choose a local model. Cloud models are unavailable in Chat.";
    case "changed":
      return "This model has changed. Refresh the model list before chatting.";
    case "missing":
      return "This model is no longer installed. Refresh the model list.";
    case "too_long":
      return "This chat is too long. Start a new chat or shorten your message.";
    case "unavailable":
      return "Could not reach the model. Check Ollama and try again.";
    default:
      return "Could not complete the reply. Check Ollama and try again.";
  }
}

// Stable component types preserve horizontal scroll while the reply grows.
const replyComponents: Components = {
  // Model output must not load resources or navigate the desktop webview.
  img: ({ alt }) => alt,
  a: ({ href, children }) => (
    <>
      {children}
      {href && /^https?:\/\//i.test(href) && href !== children && (
        <span className="chat-url"> ({href})</span>
      )}
    </>
  ),
  table: ({ children }) => (
    <div className="chat-table">
      <table>{children}</table>
    </div>
  ),
};

// Only the current reply changes as tokens arrive. Keep previous turns parsed.
const MarkdownReply = memo(function MarkdownReply({ text }: { text: string }) {
  return (
    <div className="chat-answer">
      <Markdown remarkPlugins={[remarkGfm]} components={replyComponents}>
        {text}
      </Markdown>
    </div>
  );
});

function CopyReply({ text, locale }: { text: string; locale: Locale }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (status === "idle") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [status]);
  const label = translate(
    locale,
    status === "copied"
      ? "Copied"
      : status === "failed"
        ? "Copy failed"
        : "Copy reply",
  );
  return (
    <button
      type="button"
      className="text-button"
      title={label}
      aria-label={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setStatus("copied");
        } catch {
          setStatus("failed");
        }
      }}
    >
      {status === "copied" ? (
        <Check size={14} />
      ) : status === "failed" ? (
        label
      ) : (
        <Copy size={14} />
      )}
    </button>
  );
}

export default function ChatView({
  visible,
  connected,
  inventory,
  selected,
  select,
  locale,
  browse,
  refresh,
  refreshRunning,
}: {
  visible: boolean;
  connected: boolean;
  inventory: Models;
  selected: string;
  select: (name: string) => void;
  locale: Locale;
  browse: () => void;
  refresh: () => Promise<void>;
  refreshRunning: () => void;
}) {
  const t = (text: string) => translate(locale, text);
  const models = inventory.state === "loaded" ? inventory.models : [];
  const picked = selected ? models.find((m) => m.name === selected) : models[0];
  const history = useChatHistory(visible);
  const [showHistory, setShowHistory] = useState(wideWindow);
  const [sessions, setSessions] = useState(new Map<string, Conversation>());
  const [drafts, setDrafts] = useState(new Map<string, string>());
  const [active, setActive] = useState<{
    id: string;
    name: string;
    digest: string | null;
  } | null>(null);
  const [stopFailed, setStopFailed] = useState(false);
  const [check, setCheck] = useState<{ key: string; error?: string }>();
  const [attempt, recheck] = useState(0);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const model = active?.name ?? (selected || picked?.name || "");
  const session = sessions.get(model);
  const name = active?.name ?? picked?.name ?? (session ? model : "");
  const digest = active ? active.digest : (picked?.digest ?? null);
  const key = JSON.stringify([name, digest]);
  const draftKey = session?.id ?? key;
  const draft = drafts.get(draftKey) ?? "";
  const turns = session?.turns ?? noTurns;
  const readOnly = !!session && (!picked || session.digest !== digest);
  const checking = check?.key !== key;
  const stale = inventory.state === "loaded" && inventory.stale;
  const ready =
    connected &&
    !!name &&
    !checking &&
    !check?.error &&
    !stale &&
    !readOnly &&
    !history.opening;
  const failedInventory = inventory.state === "error" || stale;

  useEffect(() => {
    if (!visible || !connected || !name || stale || readOnly) return;
    let current = true;
    void invoke("ollama_chat_check", { modelName: name, digest }).then(
      () => {
        if (current) setCheck({ key });
      },
      (reason) => {
        if (current) setCheck({ key, error: errorText(reason) });
      },
    );
    return () => {
      current = false;
    };
  }, [visible, connected, name, key, digest, attempt, stale, readOnly]);

  useLayoutEffect(() => {
    follow.current = true;
  }, [draftKey, visible, showHistory]);
  useLayoutEffect(() => {
    const node = log.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [turns, visible, draftKey, showHistory]);

  if (!visible) return null;

  function setDraft(text: string) {
    setDrafts((old) => {
      const next = new Map(old);
      if (text) next.set(draftKey, text);
      else next.delete(draftKey);
      return next;
    });
  }

  function newChat() {
    setSessions((old) => {
      const next = new Map(old);
      next.delete(model);
      return next;
    });
    if (!session) setDraft("");
    if (!picked) select("");
  }

  async function openChat(chat: ChatSummary) {
    if (active || history.opening) return;
    if (chat.id !== session?.id) {
      const saved = await history.open(chat);
      if (!saved) return;
      setSessions((old) =>
        new Map(old).set(chat.model, {
          id: chat.id,
          digest: chat.digest,
          turns: saved,
        }),
      );
      select(chat.model);
    }
    if (!wideWindow()) setShowHistory(false);
  }

  function forgetChat(id: string | null) {
    setSessions(
      (old) =>
        new Map([...old].filter(([, chat]) => id !== null && chat.id !== id)),
    );
    setDrafts((old) => {
      const next = new Map(old);
      for (const chat of history.entries) {
        if (id === null || id === chat.id) next.delete(chat.id);
      }
      return next;
    });
    if (!picked && (id === null || session?.id === id)) select("");
  }

  async function send(retry = false) {
    const prompt = retry ? (turns.at(-1)?.prompt ?? "") : draft.trim();
    if (active || !ready || !prompt) return;
    const prior = retry ? turns.slice(0, -1) : turns;
    const messages = prior
      .filter((turn) => turn.status === "complete")
      .flatMap((turn) => [
        { role: "user", content: turn.prompt },
        { role: "assistant", content: turn.answer },
      ]);
    messages.push({ role: "user", content: prompt });
    const id = crypto.randomUUID();
    const chatId = session?.id ?? crypto.randomUUID();
    select(name);
    setActive({ id, digest, name });
    setStopFailed(false);
    follow.current = true;
    let answer = "";
    function show(status: Turn["status"], error?: string) {
      const turns = [...prior, { prompt, answer, status, error }];
      setSessions((old) =>
        new Map(old).set(name, { id: chatId, digest, turns }),
      );
      if (status !== "pending") {
        const title = turns[0].prompt.replace(/\s+/g, " ").trim().slice(0, 100);
        void history.record(
          { id: chatId, model: name, digest, title, updatedAt: Date.now() },
          turns,
        );
      }
    }
    if (!retry) setDraft("");
    show("pending");
    const onChunk = new Channel<string>((text) => {
      answer += text;
      show("pending");
    });
    try {
      answer = await invoke<string>("ollama_chat", {
        requestId: id,
        modelName: name,
        digest,
        messages,
        onChunk,
      });
      show("complete");
    } catch (reason) {
      if (reason === "stopped") show("stopped");
      else show("failed", errorText(reason));
    } finally {
      onChunk.onmessage = () => {};
      setActive(null);
      refreshRunning();
    }
  }

  async function stop() {
    if (!active) return;
    try {
      await invoke("ollama_cancel_chat", { requestId: active.id });
    } catch {
      setStopFailed(true);
    }
  }

  async function reload() {
    setCheck(undefined);
    await refresh();
    recheck((value) => value + 1);
  }

  const hint = !connected
    ? "Chat history is available offline."
    : readOnly
      ? "The original model is unavailable. This chat is read-only."
      : failedInventory
        ? "Could not load models"
        : inventory.state === "loading"
          ? "Loading models..."
          : !name
            ? models.length
              ? "Select an installed model"
              : "No models installed"
            : checking
              ? "Checking model…"
              : check?.error;
  const action = active ? "Stop generating" : "Send message";
  return (
    <section className="chat-view">
      <div className="chat-thread">
        <div className="section-toolbar">
          <div className="inline">
            <Select
              label={t("Select model")}
              value={name}
              onChange={select}
              disabled={!!active || history.opening || !models.length}
              options={(!picked && name ? [{ name }, ...models] : models).map(
                (model) => ({
                  value: model.name,
                  label: model.name,
                }),
              )}
            />
            <button
              className="icon-button"
              aria-label={t("Refresh models")}
              title={t("Refresh models")}
              disabled={!!active || history.opening || !connected}
              onClick={reload}
            >
              <RefreshCw size={15} />
            </button>
          </div>
          {!showHistory && (
            <button
              className="text-button history-toggle"
              disabled={!!active}
              aria-label={t("Chat history")}
              title={t("Chat history")}
              onClick={() => setShowHistory(true)}
            >
              <History size={16} />
              <span>{t("Chat history")}</span>
            </button>
          )}
          <button
            className="text-button"
            disabled={!!active || history.opening || (!turns.length && !draft)}
            onClick={newChat}
          >
            <SquarePen size={15} />
            {t("New chat")}
          </button>
        </div>
        {history.unsaved && (
          <div role="alert">
            {t(
              "Some chats are only in memory. They will be lost when you close Lokvyn.",
            )}
          </div>
        )}
        <div
          className="chat-log"
          role="log"
          aria-label={t("Conversation")}
          ref={log}
          onScroll={(event) => {
            const node = event.currentTarget;
            follow.current =
              node.scrollHeight - node.clientHeight - node.scrollTop < 48;
          }}
        >
          {!turns.length && (
            <div className="empty-state">
              <MessageSquare size={36} strokeWidth={1.5} />
              <h2>{t(hint ?? "Start a conversation")}</h2>
              <p>
                {t(
                  history.state === "error" || history.unsaved
                    ? "Chat history is unavailable. Messages may not be saved."
                    : ready || !connected
                      ? "Chats are saved on this computer."
                      : "Choose an installed model that supports text chat.",
                )}
              </p>
              {(!models.length || check?.error) &&
                inventory.state === "loaded" &&
                !stale && (
                  <button onClick={browse}>{t("Browse models")}</button>
                )}
              {failedInventory && (
                <button onClick={reload}>{t("Retry models")}</button>
              )}
            </div>
          )}
          {turns.map(({ prompt, answer, status, error }, index) => (
            <article key={draftKey + ":" + index} className="chat-turn">
              <p className="chat-prompt" aria-label={t("You")}>
                {prompt}
              </p>
              <div className="chat-author">
                <Box size={16} />
                <strong>{name}</strong>
                {answer && status !== "pending" && (
                  <CopyReply text={answer} locale={locale} />
                )}
              </div>
              {answer && <MarkdownReply text={answer} />}
              {status === "pending" && !answer && (
                <span role="status">{t("Generating…")}</span>
              )}
              {(status === "failed" || status === "stopped") && (
                <div className="chat-notice">
                  <span role="status">{t(error ?? "Generation stopped")}</span>
                  {index === turns.length - 1 && (
                    <button
                      className="text-button"
                      disabled={!ready}
                      onClick={() => void send(true)}
                    >
                      {t("Retry message")}
                    </button>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
        {turns.length > 0 && hint && !active && (
          <div role="status">{t(hint)}</div>
        )}
        {active && stopFailed && (
          <div role="alert">{t("Could not stop generation. Try again.")}</div>
        )}
        <div className="composer">
          <TextArea
            aria-label={t("Message")}
            placeholder={t("Message your local model...")}
            value={draft}
            rows={3}
            disabled={!ready}
            onChange={(event) => {
              if (!selected) select(name);
              setDraft(event.target.value);
            }}
            onKeyDown={(event) => {
              if (
                event.key !== "Enter" ||
                event.shiftKey ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229
              )
                return;
              event.preventDefault();
              if (!event.repeat) void send();
            }}
          />
          <div>
            <span>
              {t(
                active
                  ? "Generating…"
                  : "Enter to send · Shift + Enter for a new line",
              )}
            </span>
            <button
              className="icon-button primary"
              aria-label={t(action)}
              title={t(action)}
              disabled={!active && (!ready || !draft.trim())}
              onClick={() => (active ? void stop() : void send())}
            >
              {active ? (
                <Square size={14} fill="currentColor" />
              ) : (
                <ArrowUp size={18} />
              )}
            </button>
          </div>
        </div>
      </div>
      {showHistory && (
        <ChatHistory
          history={history}
          currentId={session?.id}
          busy={!!active}
          locale={locale}
          onClose={() => setShowHistory(false)}
          onOpen={openChat}
          onDeleted={forgetChat}
        />
      )}
    </section>
  );
}
