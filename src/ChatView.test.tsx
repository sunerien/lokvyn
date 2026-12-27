import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
const requests: Request[] = [];
let resolve: (answer: string) => void;
let reject: (error: string) => void;
let models: string[];
beforeEach(() => {
  models = ["alpha:latest", "beta:latest", "embed:latest"];
  localStorage.clear();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "ollama_connection") return "1";
    if (command === "ollama_models") return models.map((name) => ({ name }));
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
