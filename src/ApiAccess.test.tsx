import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import ApiAccess from "./ApiAccess";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});
const model = {
  name: "tiny:latest",
  digest: "a".repeat(64),
  size: null,
  modifiedAt: null,
};
const props = {
  connected: true,
  inventory: { state: "loaded" as const, models: [model] },
  locale: "en" as const,
  refresh: vi.fn().mockResolvedValue(undefined),
  refreshRunning: vi.fn(),
  browse: vi.fn(),
};
const send = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Send request" });
function choose(name: string, label: string) {
  fireEvent.click(screen.getByRole("combobox", { name }));
  fireEvent.click(screen.getByRole("option", { name: label }));
}

it("tests only on demand and copies a shell-safe example for the selected API", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.mocked(invoke)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ reply: "<b>OK</b>" });
  render(<ApiAccess {...props} />);
  await waitFor(() => expect(send().disabled).toBe(false));
  expect(invoke).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "OpenAI compatible" }));
  expect(screen.getByText("http://127.0.0.1:11434/v1")).toBeTruthy();
  const input = "it's $HOME\n你好";
  fireEvent.change(screen.getByRole("textbox"), { target: { value: input } });
  fireEvent.click(screen.getByRole("button", { name: "Copy example" }));
  expect(writeText).toHaveBeenCalledWith(
    expect.stringContaining("http://127.0.0.1:11434/v1/chat/completions"),
  );
  expect(writeText.mock.calls[0][0]).toContain("it'\"'\"'s $HOME");
  fireEvent.click(send());
  expect(await screen.findByText("<b>OK</b>")).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith("ollama_api_test", {
    path: "/v1/chat/completions",
    modelName: model.name,
    digest: model.digest,
    input,
  });
  expect(props.refreshRunning).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "  " } });
  expect(screen.queryByText("<b>OK</b>")).toBeNull();
  expect(send().disabled).toBe(true);
});

it("can list models with an empty inventory and retry without passing any prompt", async () => {
  vi.mocked(invoke)
    .mockRejectedValueOnce("private details")
    .mockResolvedValueOnce({ models: ["new:latest"] });
  render(<ApiAccess {...props} inventory={{ state: "loaded", models: [] }} />);
  fireEvent.click(send());
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("private details")).toBeNull();
  fireEvent.click(send());
  expect(await screen.findByText("new:latest")).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith("ollama_api_test", {
    path: "/api/tags",
  });
});

it("blocks unsupported and remote models, then rechecks the new selection", async () => {
  vi.mocked(invoke)
    .mockRejectedValueOnce("unsupported")
    .mockRejectedValueOnce("remote")
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ dimensions: 2, preview: [1, 2] });
  render(
    <ApiAccess
      {...props}
      inventory={{
        state: "loaded",
        models: [model, { ...model, name: "other:latest" }],
      }}
    />,
  );
  expect(
    await screen.findByText("This model does not support text chat."),
  ).toBeTruthy();
  expect(send().disabled).toBe(true);
  choose("Select model", "other:latest");
  expect(
    await screen.findByText(
      "Choose a local model. Remote requests are disabled.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Copy example" })).toBeNull();
  choose("Endpoint", "Embeddings");
  await waitFor(() => expect(send().disabled).toBe(false));
  fireEvent.click(send());
  expect(await screen.findByText(/2 dimensions/)).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith(
    "ollama_api_test",
    expect.objectContaining({ path: "/api/embed", modelName: "other:latest" }),
  );
});

it("does not silently substitute a different model when the selection disappears", async () => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  const { rerender } = render(
    <ApiAccess
      {...props}
      inventory={{
        state: "loaded",
        models: [model, { ...model, name: "other:latest" }],
      }}
    />,
  );
  choose("Select model", "other:latest");
  await waitFor(() => expect(send().disabled).toBe(false));
  rerender(<ApiAccess {...props} />);
  expect(await screen.findByText("Select an installed model")).toBeTruthy();
  expect(send().disabled).toBe(true);
  choose("Select model", model.name);
  await waitFor(() => expect(send().disabled).toBe(false));
});

it("recovers from a stale inventory and ignores an old capability result", async () => {
  let fail!: (reason: string) => void;
  vi.mocked(invoke)
    .mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    )
    .mockResolvedValueOnce(undefined);
  const { rerender } = render(
    <ApiAccess {...props} inventory={{ ...props.inventory, stale: true }} />,
  );
  expect(send().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Refresh models" }));
  expect(props.refresh).toHaveBeenCalledOnce();
  rerender(<ApiAccess {...props} />);
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Refresh models" })
        .disabled,
    ).toBe(false),
  );
  choose("Endpoint", "Embeddings");
  await waitFor(() => expect(send().disabled).toBe(false));
  fail("remote");
  await waitFor(() => expect(send().disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Python" }));
  expect(document.querySelector("pre")?.textContent).toContain(
    'conn.request("POST", "/api/embed"',
  );
});
