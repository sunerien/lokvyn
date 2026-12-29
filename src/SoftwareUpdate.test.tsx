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
    onmessage = () => {};
  },
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.2.0" }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const offer = { version: "0.2.1", notes: "Better settings", size: 10485760 };
const button = (name: string) => screen.getByRole("button", { name });
const settings = () => fireEvent.click(button("Open settings"));
const checks = () =>
  vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "app_update_check")
    .length;
beforeEach(() => {
  localStorage.clear();
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (cmd) => {
      if (cmd === "ollama_connection" || cmd === "ollama_probe")
        throw "offline";
      if (cmd === "app_update_check") return offer;
      return [];
    });
});
afterEach(() => cleanup());
it("keeps Software Update directly between Workspace and Local Ollama", async () => {
  render(<App />);
  await screen.findByText("Disconnected");
  settings();
  const sections = screen.getAllByRole("heading", { level: 2 });
  expect(sections.slice(0, 3).map((h) => h.textContent)).toEqual([
    "Workspace",
    "Software Update",
    "Local Ollama",
  ]);
});
it("checks without Ollama and defers the offer without installing", async () => {
  render(<App />);
  await screen.findByText("Disconnected");
  settings();
  expect(checks()).toBe(0);
  fireEvent.click(button("Check for app updates"));
  await screen.findByText("Better settings");
  expect(screen.getByText(/0.2.1.*10.0 MiB/)).toBeTruthy();
  fireEvent.click(button("Remind me later"));
  expect(screen.queryByText("Better settings")).toBeNull();
  expect(
    vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "app_update_install"),
  ).toBe(false);
});
it("only checks at launch after opting in and never installs automatically", async () => {
  const { unmount } = render(<App />);
  settings();
  const toggle = () =>
    screen.getByRole("switch", { name: "Check for app updates at startup" });
  fireEvent.click(toggle());
  unmount();
  const second = render(<App />);
  await screen.findByRole("button", { name: "Review app update" });
  expect(checks()).toBe(1);
  fireEvent.click(button("Review app update"));
  expect(screen.getByText("Better settings")).toBeTruthy();
  fireEvent.click(toggle());
  second.unmount();
  render(<App />);
  await screen.findByText("Disconnected");
  expect(checks()).toBe(1);
  expect(
    vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "app_update_install"),
  ).toBe(false);
});
it("confirms the offered version, reports progress and can cancel while waiting", async () => {
  let abort!: (e: string) => void;
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === "app_update_check") return offer;
    if (cmd === "app_update_install") {
      const { progress } = args as {
        progress: { onmessage: (v: unknown) => void };
      };
      progress.onmessage({ phase: "download", received: 512, total: 1024 });
      return new Promise((_, reject) => {
        abort = reject;
      });
    }
    if (cmd === "app_update_cancel") abort("appCancelled");
    if (cmd === "ollama_connection") throw "offline";
    return [];
  });
  render(<App />);
  settings();
  fireEvent.click(button("Check for app updates"));
  fireEvent.click(await screen.findByRole("button", { name: "Update now" }));
  expect(invoke).toHaveBeenCalledWith(
    "app_update_install",
    expect.objectContaining({ version: "0.2.1" }),
  );
  expect(screen.getByRole("progressbar").getAttribute("value")).toBe("512");
  const call = vi
    .mocked(invoke)
    .mock.calls.find(([c]) => c === "app_update_install");
  act(() =>
    (
      call?.[1] as { progress: { onmessage: (v: unknown) => void } }
    ).progress.onmessage({ phase: "waiting" }),
  );
  await screen.findByText(/Waiting for active/);
  fireEvent.click(button("Cancel app update"));
  await screen.findByText("App update cancelled.");
  expect(button("Check for app updates")).toBeTruthy();
});
it("keeps offline checks distinct from a successful up-to-date result and provides recovery", async () => {
  render(<App />);
  await screen.findByText("Disconnected");
  settings();
  vi.mocked(invoke).mockRejectedValueOnce("appNetwork");
  fireEvent.click(button("Check for app updates"));
  await screen.findByText(/Could not reach the update service/);
  fireEvent.click(button("Download DMG"));
  expect(invoke).toHaveBeenCalledWith("app_update_recovery");
  vi.mocked(invoke).mockResolvedValueOnce(null);
  fireEvent.click(button("Check for app updates"));
  await waitFor(() =>
    expect(screen.getByText("Lokvyn is up to date.")).toBeTruthy(),
  );
});

it("shows a localized release and keeps progress available outside Settings", async () => {
  localStorage.setItem("lokvyn.locale", "zh-CN");
  let finish!: (e: string) => void;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "app_update_check") return offer;
    if (cmd === "app_update_install")
      return new Promise((_, reject) => {
        finish = reject;
      });
    if (cmd === "ollama_connection") throw "offline";
    return [];
  });
  render(<App />);
  fireEvent.click(button("打开设置"));
  fireEvent.click(button("检查软件更新"));
  await screen.findByText("Better settings");
  fireEvent.click(button("立即更新"));
  fireEvent.click(button("导航到已安装模型"));
  expect(button("取消软件更新")).toBeTruthy();
  fireEvent.click(button("打开设置"));
  await act(async () => finish("appSignature"));
  expect(screen.getByRole("alert").textContent).toContain("签名");
});
