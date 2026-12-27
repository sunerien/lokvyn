import { useEffect, useState } from "react";
import {
  listChats,
  readChat,
  saveChat,
  deleteChats,
  type ChatSummary,
  type Turn,
} from "./chatStore";

type Entry = ChatSummary & { unsaved?: Turn[]; memoryOnly?: boolean };

export function useChatHistory(visible: boolean) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [saving, setSaving] = useState(0);
  const [opening, setOpening] = useState(false);
  const [readError, setReadError] = useState(false);

  useEffect(() => {
    if (!visible || state !== "loading") return;
    let current = true;
    void listChats().then(
      (rows) => {
        if (!current) return;
        setEntries((previous) => {
          const ids = new Set(previous.map((item) => item.id));
          return [...previous, ...rows.filter((row) => !ids.has(row.id))];
        });
        setState("ready");
      },
      () => {
        if (current) setState("error");
      },
    );
    return () => {
      current = false;
    };
  }, [state, visible]);

  async function record(chat: ChatSummary, turns: Turn[]) {
    setSaving((n) => n + 1);
    try {
      await saveChat(chat, turns);
      setEntries((old) => [chat, ...old.filter((item) => item.id !== chat.id)]);
    } catch {
      // Keep failed writes available for this session without claiming they were saved.
      setEntries((old) => {
        const previous = old.find((item) => item.id === chat.id);
        const memoryOnly = !previous || previous.memoryOnly;
        return [
          { ...chat, unsaved: turns, memoryOnly },
          ...old.filter((item) => item.id !== chat.id),
        ];
      });
    } finally {
      setSaving((n) => n - 1);
    }
  }

  async function open(chat: Entry) {
    setOpening(true);
    setReadError(false);
    try {
      return chat.unsaved ?? (await readChat(chat.id));
    } catch {
      setReadError(true);
    } finally {
      setOpening(false);
    }
  }

  async function remove(id: string | null) {
    const targets = entries.filter((item) => id === null || item.id === id);
    if (targets.some((item) => !item.memoryOnly)) await deleteChats(id);
    setEntries((old) => old.filter((item) => id !== null && item.id !== id));
    setReadError(false);
  }

  return {
    entries,
    state,
    saving: saving > 0,
    opening,
    readError,
    record,
    open,
    remove,
    retry: () => setState("loading"),
    unsaved: entries.some((item) => !!item.unsaved),
  };
}
