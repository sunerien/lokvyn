import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {
    onmessage: (content: string) => void;
    constructor(callback: (content: string) => void) {
      this.onmessage = callback;
    }
  },
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.1.0" }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

type Request = {
  requestId: string;
  modelName: string;
  messages: { role: string; content: string }[];
  onChunk: { onmessage: (content: string) => void };
};
HTMLDialogElement.prototype.showModal ??= function () {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function () {
  this.open = false;
};
const requests: Request[] = [];
let resolve: (answer: string) => void;
let reject: (error: string) => void;
let models: string[];
let digest: string | null;
beforeEach(() => {
  models = ["alpha:latest", "beta:latest", "embed:latest"];
  digest = null;
  localStorage.clear();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "ollama_connection") return "1";
    if (command === "ollama_models")
      return models.map((name) => ({ name, digest }));
    if (
      command === "ollama_chat_check" &&
      (args as Request).modelName === "embed:latest"
    )
      throw "unsupported";
    if (command === "ollama_chat") {
      requests.push(args as Request);
      return new Promise<string>((ok, fail) => {
        resolve = ok;
        reject = fail;
      });
    }
    if (command === "ollama_cancel_chat") reject("stopped");
    return [];
  });
});
afterEach(() => {
  cleanup();
  requests.length = 0;
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function button(name: string) {
  return screen.getByRole("button", { name });
}
async function open() {
  render(<App />);
  await screen.findByRole("button", { name: "alpha:latest" });
  fireEvent.click(button("Navigate to Chat"));
  await waitFor(() =>
    expect(screen.getByLabelText("Message").hasAttribute("disabled")).toBe(
      false,
    ),
  );
}
function type(content: string) {
  const input = screen.getByLabelText("Message");
  fireEvent.change(input, { target: { value: content } });
  return input;
}
function choose(name: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "Select model" }));
  fireEvent.click(screen.getByRole("option", { name }));
}
it("streams text, respects IME and newlines, and keeps separate model context across navigation", async () => {
  await open();
  const input = type("hello");
  expect(screen.queryByText(/Enter to send/)).toBeNull();
  expect(input.getAttribute("title")).toContain("Shift + Enter");
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(requests).toHaveLength(0);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(requests[0].modelName).toBe("alpha:latest");
  act(() => requests[0].onChunk.onmessage("one"));
  expect(screen.getByText("one")).toBeTruthy();
  fireEvent.click(button("Navigate to Installed models"));
  await act(async () => resolve("one two"));
  fireEvent.click(button("Navigate to Chat"));
  expect(screen.getByText("one two")).toBeTruthy();
  choose("beta:latest");
  expect(screen.queryByText("one two")).toBeNull();
  choose("alpha:latest");
  type("next");
  await waitFor(() =>
    expect(button("Send message").hasAttribute("disabled")).toBe(false),
  );
  fireEvent.click(button("Send message"));
  expect(requests[1].messages).toEqual([
    { role: "user", content: "hello" },
    { role: "assistant", content: "one two" },
    { role: "user", content: "next" },
  ]);
  await act(async () => resolve("done"));
  fireEvent.click(button("New chat"));
  expect(screen.queryByText("hello")).toBeNull();
  expect(JSON.stringify(localStorage)).not.toContain("hello");
});
it("stops a request, ignores late chunks and retries without resending partial replies", async () => {
  await open();
  type("first");
  fireEvent.click(button("Send message"));
  act(() => requests[0].onChunk.onmessage("partial"));
  fireEvent.click(button("Stop generating"));
  const retry = await screen.findByRole("button", { name: "Retry message" });
  expect(invoke).toHaveBeenCalledWith("ollama_cancel_chat", {
    requestId: requests[0].requestId,
  });
  expect(screen.getByText("partial")).toBeTruthy();
  fireEvent.click(retry);
  act(() => requests[0].onChunk.onmessage("late"));
  expect(requests[1].messages).toEqual([{ role: "user", content: "first" }]);
  expect(screen.queryByText(/late/, { selector: "p" })).toBeNull();
  await act(async () => reject("private server details"));
  expect(screen.queryByText(/private server/)).toBeNull();
  expect(button("Retry message")).toBeTruthy();
});
it("blocks unsupported models before sending", async () => {
  await open();
  choose("embed:latest");
  expect(
    await screen.findByText("This model does not support text chat."),
  ).toBeTruthy();
  expect(screen.getByLabelText("Message").hasAttribute("disabled")).toBe(true);
});
it("links to model discovery when the inventory is empty", async () => {
  models = [];
  render(<App />);
  fireEvent.click(button("Navigate to Chat"));
  fireEvent.click(await screen.findByRole("button", { name: "Browse models" }));
  expect(screen.getByRole("heading", { name: "Discover" })).toBeTruthy();
});
it("keeps the inspector selection and never falls back to a different model after refresh", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "beta:latest" }));
  fireEvent.click(button("Open in Chat"));
  await waitFor(() =>
    expect(screen.getByLabelText("Message").hasAttribute("disabled")).toBe(
      false,
    ),
  );
  type("draft for beta");
  models = ["alpha:latest"];
  fireEvent.click(button("Refresh models"));
  await screen.findByText("Select an installed model");
  expect(screen.getByLabelText("Message").hasAttribute("disabled")).toBe(true);
  choose("alpha:latest");
  expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe(
    "",
  );
  expect(requests).toHaveLength(0);
});

it("formats streamed Markdown and keeps the source for copying and follow-ups", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await open();
  type("**原始提问**");
  fireEvent.click(button("Send message"));
  expect(screen.getByText("**原始提问**")).toBeTruthy();

  const list = "1. **语言生成与翻译**：介绍文本。\n2. **文本摘要**：提取要点。";
  act(() => requests[0].onChunk.onmessage("1. **语言生成"));
  act(() => requests[0].onChunk.onmessage(list.slice("1. **语言生成".length)));
  const log = screen.getByRole("log");
  expect(log.querySelectorAll("ol > li")).toHaveLength(2);
  expect(log.querySelector("li strong")?.textContent).toBe("语言生成与翻译");
  const answer =
    list +
    "\n\n## 示例\n\n> 使用 `hello`\n\n```js\nconst x = 1;\n```\n\n| 名称 | 数量 |\n| --- | --- |\n| 测试 | 2 |";
  act(() => requests[0].onChunk.onmessage(answer.slice(list.length)));
  const table = screen.getByRole("table");
  const finalReply = answer + "\n\n完成";
  await act(async () => resolve(finalReply));
  expect(screen.getByRole("table")).toBe(table);
  expect(screen.getByRole("heading", { name: "示例" })).toBeTruthy();
  expect(log.querySelector("blockquote code")?.textContent).toBe("hello");
  expect(log.querySelector("pre code")?.textContent?.trim()).toBe(
    "const x = 1;",
  );
  expect(screen.getByRole("cell", { name: "测试" })).toBeTruthy();
  fireEvent.click(button("Copy reply"));
  await screen.findByRole("button", { name: "Copied" });
  expect(writeText).toHaveBeenCalledWith(finalReply);
  type("继续");
  fireEvent.click(button("Send message"));
  expect(requests[1].messages[1]).toEqual({
    role: "assistant",
    content: finalReply,
  });
  await act(async () => resolve("完成"));
});

it("keeps model HTML, image requests and navigation out of the webview", async () => {
  await open();
  type("test");
  fireEvent.click(button("Send message"));
  await act(async () =>
    resolve(
      [
        '<img src="https://example.org/pixel" onerror="alert(1)">',
        "![图示](https://example.org/track)",
        "[文档](https://example.org) [脚本](javascript:alert(1))",
        '<iframe src="file:///etc/example"></iframe>',
        "<script>alert(1)</script>",
      ].join("\n\n"),
    ),
  );
  const log = screen.getByRole("log");
  expect(log.querySelector("img,script,iframe,a[href]")).toBeNull();
  expect(log.textContent).toContain("图示");
  expect(log.textContent).toContain("文档");
  expect(log.textContent).not.toContain("javascript:");
});

async function exchange(prompt: string, response: string) {
  type(prompt);
  fireEvent.click(button("Send message"));
  await act(async () => resolve(response));
}
async function historyEntry(title: string) {
  return screen.findByRole("button", { name: "Open chat " + title });
}

it("restores separate chats after restart, searches and continues only the chosen thread", async () => {
  await open();
  await exchange("Plan a trip", "**Paris**");
  fireEvent.click(button("New chat"));
  await exchange("Another topic", "Berlin");
  expect(requests[1].messages).toEqual([
    { role: "user", content: "Another topic" },
  ]);
  type("unsent draft");
  cleanup();
  await open();
  fireEvent.click(button("Chat history"));
  await historyEntry("Another topic");
  fireEvent.change(screen.getByLabelText("Search chats"), {
    target: { value: "trip" },
  });
  expect(
    screen.queryByRole("button", { name: "Open chat Another topic" }),
  ).toBeNull();
  fireEvent.click(await historyEntry("Plan a trip"));
  expect((await screen.findByText("Paris")).tagName).toBe("STRONG");
  expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe(
    "",
  );
  await exchange("When?", "Spring");
  expect(requests[2].messages).toEqual([
    { role: "user", content: "Plan a trip" },
    { role: "assistant", content: "**Paris**" },
    { role: "user", content: "When?" },
  ]);
});
it("confirms deletion, clears the active context and keeps other chats across restart", async () => {
  await open();
  await exchange("Keep me", "first reply");
  fireEvent.click(button("New chat"));
  await exchange("Remove me", "second reply");
  fireEvent.click(button("Chat history"));
  await historyEntry("Remove me");
  fireEvent.click(button("Delete chat Remove me"));
  fireEvent.click(button("Cancel"));
  fireEvent.click(button("Delete chat Remove me"));
  fireEvent.click(button("Delete"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByText("second reply")).toBeNull();
  fireEvent.click(button("Close chat history"));
  await exchange("New topic", "fresh reply");
  expect(requests[2].messages).toHaveLength(1);
  cleanup();
  await open();
  fireEvent.click(button("Chat history"));
  await historyEntry("Keep me");
  expect(
    screen.queryByRole("button", { name: "Open chat Remove me" }),
  ).toBeNull();
  fireEvent.click(button("Clear history"));
  fireEvent.click(button("Delete"));
  expect(await screen.findByText("No chats yet")).toBeTruthy();
  cleanup();
  await open();
  fireEvent.click(button("Chat history"));
  expect(await screen.findByText("No chats yet")).toBeTruthy();
});
it("keeps history readable after the original model is removed and prevents cross-model sends", async () => {
  await open();
  choose("beta:latest");
  await waitFor(() =>
    expect(screen.getByLabelText("Message").hasAttribute("disabled")).toBe(
      false,
    ),
  );
  await exchange("For beta", "Archived answer");
  cleanup();
  models = ["alpha:latest"];
  await open();
  fireEvent.click(button("Chat history"));
  fireEvent.click(await historyEntry("For beta"));
  await screen.findByText("Archived answer");
  expect(screen.getByLabelText("Message").hasAttribute("disabled")).toBe(true);
  choose("alpha:latest");
  await waitFor(() =>
    expect(screen.getByLabelText("Message").hasAttribute("disabled")).toBe(
      false,
    ),
  );
  await exchange("For alpha", "New answer");
  expect(requests[1].messages).toEqual([
    { role: "user", content: "For alpha" },
  ]);
});
it("keeps chats in memory when local storage is unavailable and warns before exit", async () => {
  vi.stubGlobal("indexedDB", undefined);
  await open();
  await exchange("Offline storage", "Still works");
  await screen.findByText(
    "Some chats are only in memory. They will be lost when you close Lokvyn.",
  );
  fireEvent.click(button("New chat"));
  fireEvent.click(button("Chat history"));
  fireEvent.click(await historyEntry("Offline storage"));
  expect(await screen.findByText("Still works")).toBeTruthy();
});

it("does not send an old conversation to a replacement model with the same name", async () => {
  digest = "a".repeat(64);
  await open();
  await exchange("Original model", "Old model reply");
  cleanup();
  digest = "b".repeat(64);
  await open();
  fireEvent.click(button("Chat history"));
  fireEvent.click(await historyEntry("Original model"));
  await screen.findByText(
    "The original model is unavailable. This chat is read-only.",
  );
  expect(screen.getByLabelText("Message").hasAttribute("disabled")).toBe(true);
  fireEvent.click(button("New chat"));
  await exchange("New model", "Different reply");
  expect(requests[1].messages).toEqual([
    { role: "user", content: "New model" },
  ]);
});

it("rolls back the title and keeps the conversation if deleting its messages fails", async () => {
  await open();
  await exchange("Keep on failure", "Preserved");
  fireEvent.click(button("Chat history"));
  await historyEntry("Keep on failure");
  const remove = IDBObjectStore.prototype.delete;
  vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(function (
    this: IDBObjectStore,
    key,
  ) {
    if (this.name === "turns") throw new Error("failed");
    return remove.call(this, key);
  });
  fireEvent.click(button("Delete chat Keep on failure"));
  fireEvent.click(button("Delete"));
  await screen.findByText("Could not delete the chat history. Try again.");
  fireEvent.click(button("Cancel"));
  cleanup();
  await open();
  fireEvent.click(button("Chat history"));
  fireEvent.click(await historyEntry("Keep on failure"));
  await screen.findByText("Preserved");
});

it("keeps an unsent new draft when clearing saved history", async () => {
  await open();
  await exchange("First", "hello");
  fireEvent.click(button("New chat"));
  type("draft");
  fireEvent.click(button("Chat history"));
  await historyEntry("First");
  fireEvent.click(button("Clear history"));
  fireEvent.click(button("Delete"));
  await screen.findByText("No chats yet");
  fireEvent.click(button("Close chat history"));
  expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe(
    "draft",
  );
});
