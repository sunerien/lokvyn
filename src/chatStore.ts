export type Turn = {
  prompt: string;
  answer: string;
  status: "pending" | "complete" | "failed" | "stopped";
  error?: string;
};

export type ChatSummary = {
  id: string;
  model: string;
  digest: string | null;
  title: string;
  updatedAt: number;
};

// Listing the sidebar should not load or parse every reply. Both stores share a
// transaction so a title cannot outlive the conversation it points to.
function openHistory(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("lokvyn-chat-history", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("chats", { keyPath: "id" });
      request.result.createObjectStore("turns");
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("History unavailable"));
    request.onsuccess = () => resolve(request.result);
  });
}

async function transaction<T>(
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => IDBRequest<T>,
): Promise<T> {
  const db = await openHistory();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(["chats", "turns"], mode);
      tx.onabort = () => reject(tx.error);
      try {
        const request = run(tx);
        tx.oncomplete = () => resolve(request.result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

export async function listChats(): Promise<ChatSummary[]> {
  const rows = await transaction("readonly", (tx) =>
    tx.objectStore("chats").getAll(),
  );
  return rows
    .filter(
      (row) =>
        typeof row?.id === "string" &&
        typeof row.model === "string" &&
        typeof row.title === "string" &&
        (row.digest === null || typeof row.digest === "string") &&
        Number.isFinite(row.updatedAt) &&
        Number.isFinite(new Date(row.updatedAt).getTime()),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function readChat(id: string): Promise<Turn[]> {
  const turns = await transaction("readonly", (tx) =>
    tx.objectStore("turns").get(id),
  );
  if (
    !Array.isArray(turns) ||
    !turns.length ||
    !turns.every(
      (turn) =>
        typeof turn?.prompt === "string" &&
        typeof turn.answer === "string" &&
        ["complete", "failed", "stopped"].includes(turn.status) &&
        (turn.error === undefined || typeof turn.error === "string"),
    )
  )
    throw new Error("Unreadable chat");
  return turns;
}

export function saveChat(summary: ChatSummary, turns: Turn[]) {
  return transaction("readwrite", (tx) => {
    tx.objectStore("chats").put(summary);
    return tx.objectStore("turns").put(turns, summary.id);
  });
}

export function deleteChats(id: string | null) {
  return transaction("readwrite", (tx) => {
    const chats = tx.objectStore("chats");
    const turns = tx.objectStore("turns");
    if (id === null) {
      chats.clear();
      return turns.clear();
    }
    chats.delete(id);
    return turns.delete(id);
  });
}
