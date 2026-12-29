import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { readCatalogPages, readModelDetails } from "./catalogCache";
import App from "./App";
import { IDBFactory } from "fake-indexeddb";
import { readChat, saveChat } from "./chatStore";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {
    onmessage = () => {};
  },
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("./catalogCache", () => ({
  readCatalogPages: vi.fn().mockResolvedValue([]),
  writeCatalogPage: vi.fn().mockResolvedValue(undefined),
  readModelDetails: vi.fn().mockResolvedValue(null),
  writeModelDetails: vi.fn().mockResolvedValue(undefined),
}));
// jsdom does not yet implement the modal dialog methods.
HTMLDialogElement.prototype.showModal ??= function () {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function () {
  this.open = false;
};

const ollamaModel = (name: string) => ({
  name,
  size: null,
  modifiedAt: null,
});
type TestObserver = {
  callback: IntersectionObserverCallback;
  targets: Element[];
};
function stubIntersectionObservers() {
  const observers: TestObserver[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      targets: Element[] = [];
      constructor(callback: IntersectionObserverCallback) {
        observers.push({ callback, targets: this.targets });
      }
      observe(target: Element) {
        this.targets.push(target);
      }
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
    },
  );
  return observers;
}
function waitForObserver(observers: TestObserver[], target: Element) {
  return waitFor(() => {
    const observer = observers.find((item) => item.targets.includes(target));
    if (!observer) throw new Error("Target is not being observed yet");
    return observer;
  });
}
async function intersect(observers: TestObserver[], target: Element) {
  const observer = await waitForObserver(observers, target);
  act(() =>
    observer.callback(
      [
        {
          isIntersecting: true,
          target,
        } as unknown as IntersectionObserverEntry,
      ],
      {} as IntersectionObserver,
    ),
  );
}
async function confirmDownload() {
  const button = await screen.findByRole("button", {
    name: /Confirm download/,
  });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  fireEvent.click(button);
}

beforeEach(() => {
  localStorage.clear();
  vi.mocked(getVersion).mockResolvedValue("0.1.0");
  vi.mocked(listen).mockResolvedValue(() => {});
  vi.mocked(invoke).mockImplementation((command) =>
    Promise.resolve(
      command === "ollama_connection"
        ? "0.1.0"
        : command === "ollama_catalog"
          ? { models: [], page: 1, hasMore: false }
          : [],
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Ollama connection", () => {
  it("prepares only a missing runtime, reports progress and connects after setup", async () => {
    let finish!: () => void;
    let installed = false;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "ollama_connection") {
        if (!installed) throw "runtimeMissing";
        return "0.40.26";
      }
      if (command === "runtime_install") {
        const { progress } = args as {
          progress: { onmessage: (v: unknown) => void };
        };
        progress.onmessage({
          phase: "download",
          received: 1048576,
          total: 2097152,
        });
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        installed = true;
      }
      return [];
    });
    render(<App />);
    expect(await screen.findByText(/1.0 MiB.*2.0 MiB/)).toBeTruthy();
    expect(screen.getByRole("progressbar")).toBeTruthy();
    finish();
    expect(await screen.findByText("Version 0.40.26")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });
  it("allows deferring setup and retrying in Settings without installing on a probe", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") throw "runtimeMissing";
      if (command === "runtime_install")
        return new Promise((_, reject) => {
          cancel = () => reject("runtimeCancelled");
        });
      if (command === "runtime_cancel") cancel();
      throw "unavailable";
    });
    let cancel: () => void;
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel setup" }),
    );
    await screen.findByText(/Setup cancelled/);
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByRole("button", { name: "Start Ollama" });
    expect(
      vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "runtime_install"),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Start Ollama" }));
    await screen.findByRole("button", { name: "Cancel setup" });
    expect(
      vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "runtime_install"),
    ).toHaveLength(2);
  });
  it("does not download when another service occupies the port", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("runtimePort");
    render(<App />);
    expect(await screen.findByText(/11434 is in use/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith(
      "runtime_install",
      expect.anything(),
    );
  });
  it("shows the connection state and success", async () => {
    vi.mocked(invoke).mockResolvedValueOnce("0.1.0");
    render(<App />);
    expect(screen.getByText("Connecting to Ollama...")).toBeTruthy();
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.getByText("Version 0.1.0")).toBeTruthy();
  });

  it("shows failure and retries", async () => {
    vi.mocked(invoke)
      .mockRejectedValueOnce("unavailable")
      .mockResolvedValueOnce("0.2.0");
    render(<App />);
    expect(await screen.findByText("Ollama is unavailable")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry connection" }));
    await waitFor(() => expect(screen.getByText("Connected")).toBeTruthy());
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([name]) => name === "ollama_connection"),
    ).toHaveLength(2);
  });
});

describe("installed models", () => {
  it("uses the total for the noun in installed and running model counts", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_models")
        return [ollamaModel("a"), ollamaModel("b")];
      if (command === "ollama_running_models") return [{ name: "a" }];
      return [];
    });
    render(<App />);
    await screen.findByText("2 models");
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search installed models" }),
      { target: { value: "a" } },
    );
    expect(screen.getByText("1 / 2 models")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Running models" }),
    );
    expect(await screen.findByText("1 model")).toBeTruthy();
  });

  it("shows loading while models are being fetched", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      command === "ollama_connection"
        ? Promise.resolve("0.1.0")
        : new Promise(() => {}),
    );
    render(<App />);
    expect(await screen.findByText("Loading models...")).toBeTruthy();
  });

  it("refreshes installed models and their running status with one button", async () => {
    let running: { name: string }[] = [];
    let models: {
      name: string;
      size: number | null;
      modifiedAt: string | null;
    }[] = [
      {
        name: "alpha:latest",
        size: 4_294_967_296,
        modifiedAt: "2025-01-02T03:04:05Z",
      },
    ];
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_running_models"
            ? running
            : models,
      ),
    );
    render(<App />);
    expect(
      await screen.findByRole("button", { name: "alpha:latest" }),
    ).toBeTruthy();
    expect(screen.getByText("4 GiB")).toBeTruthy();
    expect(
      screen.getByText(
        new Intl.DateTimeFormat("en", {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date("2025-01-02T03:04:05Z")),
      ),
    ).toBeTruthy();
    models = [{ name: "beta:latest", size: null, modifiedAt: null }];
    running = [{ name: "beta:latest" }];
    fireEvent.click(screen.getByRole("button", { name: /^Refresh/ }));
    expect(
      await screen.findByRole("button", { name: "beta:latest" }),
    ).toBeTruthy();
    expect(screen.queryByText("alpha:latest")).toBeNull();
    expect(
      await screen.findByRole("button", { name: "Unload beta:latest" }),
    ).toBeTruthy();
  });

  it("can retry a failed status query from Running models and update both lists", async () => {
    let fail = true;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_models")
        return fail ? [] : [ollamaModel("beta:latest")];
      if (command === "ollama_running_models") {
        if (fail) throw new Error("offline");
        return [{ name: "beta:latest" }];
      }
      return [];
    });
    render(<App />);
    await screen.findByText("Could not check loaded models");
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Running models" }),
    );
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: /^Refresh/ }));
    await screen.findByRole("button", { name: "beta:latest" });
    expect(screen.queryByText("Could not check loaded models")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Installed models" }),
    );
    expect(
      await screen.findByRole("button", { name: "Unload beta:latest" }),
    ).toBeTruthy();
  });

  it("keeps models visible when optional metadata is missing or invalid", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_running_models"
            ? []
            : [{ name: "alpha:latest", size: null, modifiedAt: "invalid" }],
      ),
    );
    render(<App />);
    expect(
      await screen.findByRole("button", { name: "alpha:latest" }),
    ).toBeTruthy();
    expect(screen.queryByText(/GiB|MiB|KiB|bytes/)).toBeNull();
  });

  it("shows an empty list", async () => {
    render(<App />);
    expect(await screen.findByText("No models installed")).toBeTruthy();
  });

  it("shows a list error and retries", async () => {
    let fail = true;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      return fail
        ? Promise.reject("error")
        : Promise.resolve([ollamaModel("model:latest")]);
    });
    render(<App />);
    expect(await screen.findByText("Could not load models")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry models" }));
    expect(await screen.findByText("model:latest")).toBeTruthy();
  });

  it("shows loaded state and unloads a running model", async () => {
    let running = true;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_models")
        return Promise.resolve([ollamaModel("alpha:latest")]);
      if (command === "ollama_running_models")
        return Promise.resolve(
          running
            ? [{ name: "alpha:latest", sizeVram: 1024, expiresAt: null }]
            : [],
        );
      if (command === "ollama_unload_model") {
        running = false;
        return Promise.resolve();
      }
      return Promise.resolve([]);
    });
    render(<App />);
    expect(await screen.findByText("Loaded")).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", { name: "Unload alpha:latest" }),
    );
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ollama_unload_model", {
        modelName: "alpha:latest",
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Load alpha:latest" }),
      ).toBeTruthy(),
    );
    expect(screen.queryByText("Loaded")).toBeNull();
    expect(screen.queryByText(/Model state could not be confirmed/)).toBeNull();
  });

  it("updates runtime metrics on entry and drops expired models while the view is open", async () => {
    let running = false;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_running_models" && running)
        return [
          {
            name: "external:latest",
            size: 2147483648,
            sizeVram: 1073741824,
            contextLength: 8192,
            expiresAt: "2027-03-12T14:03:00Z",
          },
        ];
      return [];
    });
    render(<App />);
    await screen.findByText("No models installed");
    vi.useFakeTimers();
    running = true;
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Navigate to Running models" }),
      );
    });
    expect(screen.getByText("2 GiB")).toBeTruthy();
    expect(screen.getByText("1 GiB")).toBeTruthy();
    expect(screen.getByText("8,192")).toBeTruthy();
    expect(screen.getByText(/2027/)).toBeTruthy();
    running = false;
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByText("No models running")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Downloads" }),
    );
    vi.mocked(invoke).mockClear();
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(invoke).not.toHaveBeenCalledWith("ollama_running_models");
  });

  it("loads a model and disables conflicting actions while pending", async () => {
    let resolveLoad: (() => void) | undefined;
    let running = false;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_models")
        return Promise.resolve([ollamaModel("alpha:latest")]);
      if (command === "ollama_running_models")
        return Promise.resolve(
          running
            ? [{ name: "alpha:latest", sizeVram: null, expiresAt: null }]
            : [],
        );
      if (command === "ollama_load_model")
        return new Promise<void>((resolve) => {
          resolveLoad = () => {
            running = true;
            resolve();
          };
        });
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Load alpha:latest" }),
    );
    const loadingButton = await screen.findByRole("button", {
      name: "Loading alpha:latest",
    });
    expect(loadingButton.hasAttribute("disabled")).toBe(true);
    resolveLoad?.();
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ollama_load_model", {
        modelName: "alpha:latest",
      }),
    );
    expect(await screen.findByText("Loaded")).toBeTruthy();
  });

  it("reconciles status after a failed load and allows retry", async () => {
    let fail = true;
    let running = false;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_models")
        return Promise.resolve([ollamaModel("alpha:latest")]);
      if (command === "ollama_running_models")
        return Promise.resolve(
          running
            ? [{ name: "alpha:latest", sizeVram: null, expiresAt: null }]
            : [],
        );
      if (command === "ollama_load_model") {
        if (fail) return Promise.reject("timeout");
        running = true;
        return Promise.resolve();
      }
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Load alpha:latest" }),
    );
    expect(
      await screen.findByText(/Model state could not be confirmed/),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Load alpha:latest" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Load alpha:latest" }));
    await waitFor(() =>
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([name]) => name === "ollama_running_models"),
      ).toHaveLength(3),
    );
    expect(await screen.findByText("Loaded")).toBeTruthy();
    expect(screen.queryByText(/Model state could not be confirmed/)).toBeNull();
  });

  it("reports when a successful request does not reach the target state", async () => {
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_models")
        return Promise.resolve([ollamaModel("alpha:latest")]);
      if (command === "ollama_running_models") return Promise.resolve([]);
      if (command === "ollama_load_model") return Promise.resolve();
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Load alpha:latest" }),
    );
    expect(
      await screen.findByText(/Model state could not be confirmed/),
    ).toBeTruthy();
  });

  it("uses refreshed state when a timed-out load actually completed", async () => {
    let runningQueries = 0;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_models")
        return Promise.resolve([ollamaModel("alpha:latest")]);
      if (command === "ollama_running_models") {
        runningQueries += 1;
        return Promise.resolve(
          runningQueries === 1
            ? []
            : [{ name: "alpha:latest", sizeVram: null, expiresAt: null }],
        );
      }
      if (command === "ollama_load_model") return Promise.reject("timeout");
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Load alpha:latest" }),
    );
    expect(await screen.findByText("Loaded")).toBeTruthy();
    expect(screen.queryByText(/Model state could not be confirmed/)).toBeNull();
  });
});

describe("installed model tools", () => {
  const digest = "a".repeat(64);
  function inventory(loaded = false, failure = "") {
    let items = [
      {
        ...ollamaModel("alpha:latest"),
        digest,
        size: 1024,
        parameters: "7B",
        quantization: "Q4_K_M",
      },
      { ...ollamaModel("beta:8b"), digest, size: 4096 },
      { ...ollamaModel("other:latest"), digest },
    ];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_models") return items;
      if (command === "ollama_running_models")
        return loaded
          ? [{ name: "alpha:latest", sizeVram: null, expiresAt: null }]
          : [];
      if (command === "ollama_model_details") return { format: "gguf" };
      if (command === "ollama_manage_model") {
        const { action, modelName, destination } = args as {
          action: string;
          modelName: string;
          destination: string | null;
        };
        if (destination) items = [...items, { ...items[0], name: destination }];
        if (failure) throw failure;
        if (action !== "duplicate")
          items = items.filter((m) => m.name !== modelName);
      }
      return [];
    });
    render(<App />);
  }
  async function open(action: string) {
    fireEvent.click(
      await screen.findByRole("button", { name: "alpha:latest" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: action }));
    return within(screen.getByRole("dialog", { name: action }));
  }
  it("sorts local versions, filters by runtime and searches quantization without requesting details", async () => {
    inventory(true);
    await screen.findByText("Q4_K_M");
    expect(screen.queryByLabelText("Model inspector")).toBeNull();
    fireEvent.click(screen.getByRole("combobox", { name: "Sort by" }));
    fireEvent.click(screen.getByRole("option", { name: "Largest first" }));
    expect(
      screen
        .getAllByRole("listitem")
        .map((row) => row.querySelector("button")?.getAttribute("aria-label")),
    ).toEqual(["beta:8b", "alpha:latest", "other:latest"]);
    fireEvent.click(screen.getByRole("combobox", { name: "Runtime status" }));
    fireEvent.click(screen.getByRole("option", { name: "Not loaded" }));
    expect(screen.queryByText("alpha:latest")).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "q4_k_m" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "q4_k_m" },
    });
    expect(screen.getByText("alpha:latest")).toBeTruthy();
    expect(screen.queryByText("beta:8b")).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_model_details",
      expect.anything(),
    );
  });
  it.each(["Rename", "Duplicate"])(
    "validates the destination and refreshes after %s",
    async (label) => {
      inventory();
      const dialog = await open(label + " model");
      const input = dialog.getByRole("textbox");
      const confirm = dialog.getByRole("button", { name: label });
      fireEvent.change(input, { target: { value: "BETA:8b" } });
      expect(confirm.hasAttribute("disabled")).toBe(true);
      fireEvent.change(input, { target: { value: "new-name" } });
      fireEvent.click(confirm);
      expect(
        await screen.findByRole("button", { name: "new-name:latest" }),
      ).toBeTruthy();
      expect(invoke).toHaveBeenCalledWith("ollama_manage_model", {
        action: label.toLowerCase(),
        modelName: "alpha:latest",
        expectedDigest: digest,
        destination: "new-name:latest",
      });
      expect(
        Boolean(screen.queryByRole("button", { name: "alpha:latest" })),
      ).toBe(label === "Duplicate");
    },
  );
  it("requires explicit delete confirmation and removes a stale selection", async () => {
    inventory();
    const dialog = await open("Delete model");
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_manage_model",
      expect.anything(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete model" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "alpha:latest" })).toBeNull(),
    );
    expect(screen.queryByLabelText("Model inspector")).toBeNull();
    expect(invoke).toHaveBeenCalledWith("ollama_manage_model", {
      action: "delete",
      modelName: "alpha:latest",
      expectedDigest: digest,
      destination: null,
    });
  });
  it("protects a loaded model and still permits duplication", async () => {
    inventory(true);
    fireEvent.click(
      await screen.findByRole("button", { name: "alpha:latest" }),
    );
    for (const name of ["Rename model", "Delete model"])
      expect(
        screen.getByRole("button", { name }).hasAttribute("disabled"),
      ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Duplicate model" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
  it("reports a partial rename and refreshes both tags", async () => {
    inventory(false, "partial");
    const dialog = await open("Rename model");
    fireEvent.change(dialog.getByRole("textbox"), {
      target: { value: "second" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Rename" }));
    expect(await screen.findByText(/Both names/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "second:latest" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "alpha:latest" })).toBeTruthy();
  });
});

describe("model details", () => {
  it("opens a model, switches to another, and returns to the list", async () => {
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_running_models") return Promise.resolve([]);
      if (command === "ollama_models")
        return Promise.resolve([
          ollamaModel("alpha:latest"),
          ollamaModel("beta:latest"),
        ]);
      const modelName = (args as { modelName: string }).modelName;
      return Promise.resolve({
        format: "gguf",
        family: modelName.startsWith("alpha") ? "llama" : "qwen",
        parameter_size: "8B",
        quantization_level: "Q4_K_M",
      });
    });
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "alpha:latest" }),
    );
    expect(await screen.findByText("llama")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to models" }));
    fireEvent.click(await screen.findByRole("button", { name: "beta:latest" }));
    expect(await screen.findByText("qwen")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to models" }));
    expect(
      await screen.findByRole("button", { name: "alpha:latest" }),
    ).toBeTruthy();
  });

  it("shows available read-only model configuration", async () => {
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_models")
        return Promise.resolve([ollamaModel("alpha:latest")]);
      if (command === "ollama_running_models") return Promise.resolve([]);
      return Promise.resolve({
        format: "gguf",
        parameters: "temperature 0.7",
        template: "{{ .Prompt }}",
        model_info: { "general.architecture": "llama" },
      });
    });
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "alpha:latest" }),
    );
    expect(await screen.findByText("temperature 0.7")).toBeTruthy();
    expect(screen.getByText("{{ .Prompt }}")).toBeTruthy();
    expect(screen.getByText("llama")).toBeTruthy();
  });

  it("shows unavailable fields when the response omits details", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_running_models"
            ? []
            : command === "ollama_models"
              ? [ollamaModel("alpha:latest")]
              : {},
      ),
    );
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "alpha:latest" }),
    );
    expect(await screen.findByText("Model details unavailable"));
  });

  it("shows a detail error and allows retry", async () => {
    let fail = true;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_running_models") return Promise.resolve([]);
      if (command === "ollama_models")
        return Promise.resolve([ollamaModel("alpha:latest")]);
      return fail
        ? Promise.reject("unavailable")
        : Promise.resolve({ format: "gguf" });
    });
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "alpha:latest" }),
    );
    expect(
      await screen.findByText("Could not load model details"),
    ).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry details" }));
    expect(await screen.findByText("gguf")).toBeTruthy();
  });
});

describe("desktop workspace", () => {
  it("keeps the header free of branding with the sidebar open or collapsed", async () => {
    render(<App />);
    await screen.findByText("Connected");
    const header = within(screen.getByRole("banner"));
    for (const name of ["Collapse sidebar", "Expand sidebar"]) {
      expect(header.queryByRole("img")).toBeNull();
      expect(header.queryByText(/Lokvyn|LOCAL AI/)).toBeNull();
      expect(header.getByText("Installed models")).toBeTruthy();
      fireEvent.click(header.getByRole("button", { name }));
    }
  });

  it("navigates every workspace without pretending deferred services are active", async () => {
    render(<App />);
    await screen.findByText("Connected");
    for (const name of [
      "Discover",
      "Running models",
      "Downloads",
      "Chat",
      "API access",
      "Settings",
      "Installed models",
    ]) {
      fireEvent.click(
        screen.getByRole("button", { name: `Navigate to ${name}` }),
      );
      expect(screen.getByRole("heading", { name, level: 1 })).toBeTruthy();
      expect(screen.queryByText(/^(LOCAL|MODEL) WORKSPACE$/)).toBeNull();
    }
    expect(
      vi
        .mocked(invoke)
        .mock.calls.every(([name]) =>
          [
            "ollama_connection",
            "ollama_models",
            "ollama_running_models",
            "ollama_catalog",
          ].includes(name),
        ),
    ).toBe(true);
  });

  it("searches installed models and keeps the list visible beside the inspector", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_models"
            ? [ollamaModel("alpha:latest"), ollamaModel("beta:latest")]
            : command === "ollama_model_details"
              ? { format: "gguf" }
              : [],
      ),
    );
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "alpha:latest" }),
    );
    expect(await screen.findByText("gguf")).toBeTruthy();
    expect(screen.getByRole("button", { name: "beta:latest" })).toBeTruthy();
    for (const name of ["Rename model", "Duplicate model", "Delete model"]) {
      expect(
        screen.getByRole("button", { name }).hasAttribute("disabled"),
      ).toBe(true);
    }
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search installed models" }),
      { target: { value: "BETA" } },
    );
    expect(screen.queryByRole("button", { name: "alpha:latest" })).toBeNull();
    expect(screen.getByRole("button", { name: "beta:latest" })).toBeTruthy();
  });

  it("loads live catalog results, searches remotely, and shows installed state", async () => {
    const observers = stubIntersectionObservers();
    let failNextPage = true;
    vi.mocked(invoke).mockImplementation((command, args) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_models"
            ? [ollamaModel("qwen3:8b")]
            : command === "ollama_catalog"
              ? (args as { page?: number }).page === 2 && failNextPage
                ? ((failNextPage = false), Promise.reject(new Error("network")))
                : {
                    models: [
                      {
                        name: "qwen3",
                        description: "A reasoning model family.",
                        capabilities: ["thinking", "tools"],
                        downloads: "25.8M",
                        sizes: ["8b", "14b"],
                        downloadSize: "5.2GB",
                        variants: [
                          { tag: "8b", downloadSize: "5.2GB" },
                          { tag: "14b", downloadSize: "9.3GB" },
                          { tag: "latest", downloadSize: "5.2GB" },
                        ],
                      },
                      {
                        name: "gemma4",
                        description: "An open model family.",
                        capabilities: ["vision"],
                        downloads: "2.1M",
                        sizes: [],
                        downloadSize: null,
                      },
                    ],
                    page: (args as { page?: number }).page ?? 1,
                    hasMore: true,
                  }
              : [],
      ),
    );
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    expect(await screen.findByText("qwen3")).toBeTruthy();
    expect(screen.getByText("gemma4")).toBeTruthy();
    expect(screen.queryByText(/models shown$/)).toBeNull();
    expect(screen.queryByText("Live catalog")).toBeNull();
    expect(
      screen.queryByText("Catalog data is provided by the Ollama library."),
    ).toBeNull();
    expect(screen.getByText("Installed")).toBeTruthy();
    expect(screen.getByText("25.8M")).toBeTruthy();
    expect(screen.getByText("5.2GB - 9.3GB")).toBeTruthy();
    expect(
      screen
        .getByRole("row", { name: /qwen3/ })
        .querySelector(".directory-size")?.textContent,
    ).toBe("5.2GB - 9.3GB");
    expect(
      screen
        .getByRole("row", { name: /qwen3/ })
        .querySelector(".model-size-hints")?.textContent,
    ).toBe("8b · 14b");
    expect(
      screen
        .getByRole("row", { name: /gemma4/ })
        .querySelector(".directory-size")?.textContent,
    ).toBe("-");
    expect(screen.getByRole("columnheader", { name: "Size" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Load more models" }),
    ).toBeNull();
    const search = screen.getByRole("searchbox", { name: "Search models" });
    fireEvent.change(search, { target: { value: "qwen" } });
    await waitFor(() => {
      expect(
        vi
          .mocked(invoke)
          .mock.calls.some(
            ([name, args]) =>
              name === "ollama_catalog" &&
              (args as { query?: string }).query === "qwen",
          ),
      ).toBe(true);
    });
    const catalogEnd = await screen.findByTestId("catalog-end");
    await intersect(observers, catalogEnd);
    const retryLoad = await screen.findByRole("button", {
      name: "Retry loading more",
    });
    await waitFor(() =>
      expect(
        vi
          .mocked(invoke)
          .mock.calls.some(
            ([name, args]) =>
              name === "ollama_catalog" &&
              (args as { page?: number }).page === 2,
          ),
      ).toBe(true),
    );
    fireEvent.click(retryLoad);
    await waitFor(() =>
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(
            ([name, args]) =>
              name === "ollama_catalog" &&
              (args as { page?: number }).page === 2,
          ),
      ).toHaveLength(2),
    );
    fireEvent.click(screen.getByRole("button", { name: "Navigate to Chat" }));
    expect(
      (
        await screen.findByRole("button", { name: "Send message" })
      ).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to API access" }),
    );
    expect(screen.getByText("http://127.0.0.1:11434")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send request" })).toBeTruthy();
    expect(screen.queryByText("Create API key")).toBeNull();
    await screen.findByText("Connected");
  });

  it("shows a recoverable catalog error", async () => {
    let fail = true;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return fail
          ? Promise.reject("unavailable")
          : Promise.resolve({
              models: [],
              page: 1,
              hasMore: false,
            });
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    expect(
      await screen.findByText("Could not load the Ollama catalog"),
    ).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry catalog" }));
    await waitFor(() =>
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([command]) => command === "ollama_catalog"),
      ).toHaveLength(2),
    );
    expect(await screen.findByText("No matching models")).toBeTruthy();
  });

  it("shows catalog rows before visible model details finish loading", async () => {
    const observers = stubIntersectionObservers();
    let resolveDetails: ((value: unknown) => void) | undefined;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return Promise.resolve({
          models: ["visible-model", "offscreen-model"].map((name) => ({
            name,
            description: "A model family.",
            capabilities: [],
            downloads: null,
            sizes: ["1b"],
          })),
          page: 1,
          hasMore: false,
        });
      if (command === "ollama_catalog_model")
        return new Promise((resolve) => {
          resolveDetails = resolve;
        });
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    const row = await screen.findByRole("row", { name: /visible-model/ });
    expect(screen.queryByText("Loading Ollama models...")).toBeNull();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([name]) => name === "ollama_catalog_model"),
    ).toHaveLength(0);
    await intersect(observers, row);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ollama_catalog_model", {
        modelName: "visible-model",
      }),
    );
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([name]) => name === "ollama_catalog_model"),
    ).toHaveLength(1);
    expect(screen.getByText("visible-model")).toBeTruthy();
    await act(async () =>
      resolveDetails?.({
        variants: [{ tag: "1b", downloadSize: "700MB" }],
        downloadSize: "700MB",
      }),
    );
    expect(within(row).getByText("700MB")).toBeTruthy();
  });

  it("fetches the catalog when cached pages no longer contain page one", async () => {
    vi.mocked(readCatalogPages).mockResolvedValueOnce([
      { page: 2, models: [], hasMore: false, savedAt: Date.now() },
    ]);
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return Promise.resolve({
          models: [
            {
              name: "live-model",
              description: "Live",
              capabilities: [],
              downloads: null,
              sizes: [],
            },
          ],
          page: 1,
          hasMore: false,
        });
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    expect(await screen.findByText("live-model")).toBeTruthy();
  });

  it("renders persisted catalog rows before the refresh finishes", async () => {
    vi.mocked(readCatalogPages).mockResolvedValueOnce([
      {
        page: 1,
        models: [
          {
            name: "persisted-model",
            description: "Saved catalog entry.",
            capabilities: [],
            downloads: null,
            sizes: ["1b"],
          },
        ],
        hasMore: false,
        savedAt: Date.now() - 10 * 60 * 1000,
      },
    ]);
    let resolveCatalog: ((result: unknown) => void) | undefined;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return new Promise((resolve) => {
          resolveCatalog = resolve;
        });
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    expect(await screen.findByText("persisted-model")).toBeTruthy();
    expect(screen.queryByText("Loading Ollama models...")).toBeNull();
    expect(readCatalogPages).toHaveBeenCalled();
    await act(async () =>
      resolveCatalog?.({ models: [], page: 1, hasMore: false }),
    );
  });

  it("deduplicates overlapping cached catalog pages by model name", async () => {
    const savedAt = Date.now();
    const model = (name: string) => ({
      name,
      description: `${name} description`,
      capabilities: [],
      downloads: null,
      sizes: [],
    });
    vi.mocked(readCatalogPages).mockResolvedValueOnce([
      {
        page: 1,
        models: [model("shared-model"), model("first-page-model")],
        hasMore: true,
        savedAt,
      },
      {
        page: 2,
        models: [model("shared-model"), model("second-page-model")],
        hasMore: false,
        savedAt,
      },
    ]);

    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );

    expect(await screen.findByText("second-page-model")).toBeTruthy();
    expect(screen.getAllByText("shared-model", { exact: true })).toHaveLength(
      1,
    );
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_catalog",
      expect.anything(),
    );
  });

  it("waits for a stale first-page refresh before loading another cached page", async () => {
    const observers = stubIntersectionObservers();
    vi.mocked(readCatalogPages).mockResolvedValueOnce([
      {
        page: 1,
        models: [
          {
            name: "stale-page",
            description: "Cached",
            capabilities: [],
            downloads: null,
            sizes: [],
          },
        ],
        hasMore: true,
        savedAt: Date.now() - 10 * 60 * 1000,
      },
    ]);
    let resolveCatalog: ((result: unknown) => void) | undefined;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return new Promise((resolve) => {
          resolveCatalog = resolve;
        });
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    const row = await screen.findByRole("row", { name: /stale-page/ });
    await waitForObserver(observers, row);
    const catalogEnd = screen.getByTestId("catalog-end");
    expect(observers.some(({ targets }) => targets.includes(catalogEnd))).toBe(
      false,
    );
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([command]) => command === "ollama_catalog"),
    ).toHaveLength(1);
    await act(async () =>
      resolveCatalog?.({ models: [], page: 1, hasMore: false }),
    );
  });

  it("keeps persisted catalog rows when an offline refresh fails", async () => {
    vi.mocked(readCatalogPages).mockResolvedValueOnce([
      {
        page: 1,
        models: [
          {
            name: "offline-cached-model",
            description: "Available from local cache.",
            capabilities: [],
            downloads: null,
            sizes: ["1b"],
          },
        ],
        hasMore: false,
        savedAt: Date.now() - 60 * 60 * 1000,
      },
    ]);
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog") return Promise.reject("offline");
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    expect(await screen.findByText("offline-cached-model")).toBeTruthy();
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ollama_catalog", expect.anything()),
    );
    expect(screen.getByText("offline-cached-model")).toBeTruthy();
    expect(screen.queryByText("Could not load the Ollama catalog")).toBeNull();
  });

  it("shows the cache timestamp and allows an explicit catalog refresh", async () => {
    vi.mocked(readCatalogPages).mockResolvedValueOnce([
      {
        page: 1,
        models: [
          {
            name: "fresh-cached-model",
            description: "Still fresh.",
            capabilities: [],
            downloads: null,
            sizes: ["1b"],
          },
        ],
        hasMore: false,
        savedAt: Date.now(),
      },
    ]);
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return Promise.resolve({ models: [], page: 1, hasMore: false });
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    expect(await screen.findByText("fresh-cached-model")).toBeTruthy();
    expect(screen.getByText(/Updated/)).toBeTruthy();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([command]) => command === "ollama_catalog"),
    ).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Refresh catalog" }));
    await waitFor(() =>
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([command]) => command === "ollama_catalog"),
      ).toHaveLength(1),
    );
  });

  it("keeps cached rows and does not loop after a failed manual refresh", async () => {
    vi.mocked(readCatalogPages).mockResolvedValueOnce([
      {
        page: 1,
        models: [
          {
            name: "refresh-fallback-model",
            description: "Cached while offline.",
            capabilities: [],
            downloads: null,
            sizes: ["1b"],
          },
        ],
        hasMore: false,
        savedAt: Date.now(),
      },
    ]);
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog") return Promise.reject("offline");
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    expect(await screen.findByText("refresh-fallback-model")).toBeTruthy();
    await waitFor(() =>
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([command]) => command === "ollama_catalog"),
      ).toHaveLength(0),
    );

    fireEvent.click(screen.getByRole("button", { name: "Refresh catalog" }));
    await waitFor(() =>
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([command]) => command === "ollama_catalog"),
      ).toHaveLength(1),
    );
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([command]) => command === "ollama_catalog"),
    ).toHaveLength(1);
    expect(screen.getByText("refresh-fallback-model")).toBeTruthy();
  });

  it.each(["live", "cached"])(
    "loads sizes for %s catalog rows with empty variants",
    async (source) => {
      const observers = stubIntersectionObservers();
      const model = {
        name: "qwen3",
        description: "A local model.",
        capabilities: [],
        downloads: null,
        sizes: ["8b"],
        downloadSize: null,
        variants: [],
      };
      const page = { page: 1, models: [model], hasMore: false };
      if (source === "cached") {
        vi.mocked(readCatalogPages).mockResolvedValueOnce([
          { ...page, savedAt: Date.now() },
        ]);
      }
      let resolveDetails: ((value: unknown) => void) | undefined;
      vi.mocked(invoke).mockImplementation((command) => {
        if (command === "ollama_connection") return Promise.resolve("0.1.0");
        if (command === "ollama_catalog" && source === "live")
          return Promise.resolve(page);
        if (command === "ollama_catalog_model")
          return new Promise((resolve) => {
            resolveDetails = resolve;
          });
        return Promise.resolve([]);
      });
      render(<App />);
      fireEvent.click(
        screen.getByRole("button", { name: "Navigate to Discover" }),
      );
      const row = await screen.findByRole("row", { name: /qwen3/ });
      await intersect(observers, row);
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith("ollama_catalog_model", {
          modelName: "qwen3",
        }),
      );
      const download = within(row).getByRole("button", {
        name: "Download qwen3",
      });
      expect(within(row).getByText("Loading...")).toBeTruthy();
      expect(download.hasAttribute("disabled")).toBe(true);
      await act(async () =>
        resolveDetails?.({
          variants: [{ tag: "8b", downloadSize: "5.2GB" }],
          downloadSize: null,
        }),
      );
      expect(within(row).getByText("5.2GB")).toBeTruthy();
      expect(download.hasAttribute("disabled")).toBe(false);
    },
  );

  it("uses persisted model details without waiting for Ollama tags", async () => {
    const observers = stubIntersectionObservers();
    vi.mocked(readModelDetails).mockResolvedValueOnce({
      value: {
        variants: [{ tag: "1b", downloadSize: "700MB" }],
        downloadSize: "700MB",
      },
      savedAt: Date.now(),
    });
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return Promise.resolve({
          models: [
            {
              name: "persisted-details",
              description: "Cached.",
              capabilities: [],
              downloads: null,
              sizes: ["1b"],
            },
          ],
          page: 1,
          hasMore: false,
        });
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    const row = await screen.findByRole("row", { name: /persisted-details/ });
    await intersect(observers, row);
    expect(await screen.findByText("700MB")).toBeTruthy();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.some(([command]) => command === "ollama_catalog_model"),
    ).toBe(false);
  });

  it("reuses catalog and loaded size details when returning to Discover", async () => {
    const observers = stubIntersectionObservers();
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return Promise.resolve({
          models: [
            {
              name: "cached-model",
              description: "Cached family.",
              capabilities: [],
              downloads: null,
              sizes: ["1b"],
            },
          ],
          page: 1,
          hasMore: false,
        });
      if (command === "ollama_catalog_model")
        return Promise.resolve({
          variants: [{ tag: "1b", downloadSize: "700MB" }],
          downloadSize: "700MB",
        });
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    const row = await screen.findByRole("row", { name: /cached-model/ });
    await intersect(observers, row);
    expect(await screen.findByText("700MB")).toBeTruthy();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Navigate to Chat" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.getByText("cached-model")).toBeTruthy();
    expect(screen.getByText("700MB")).toBeTruthy();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([name]) => name === "ollama_catalog"),
    ).toHaveLength(1);
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([name]) => name === "ollama_catalog_model"),
    ).toHaveLength(1);
  });

  it("retries failed model details before starting a download", async () => {
    const observers = stubIntersectionObservers();
    let fail = true;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return Promise.resolve({
          models: [
            {
              name: "retry-model",
              description: "Retry family.",
              capabilities: [],
              downloads: null,
              sizes: ["1b"],
              variants: [],
            },
          ],
          page: 1,
          hasMore: false,
        });
      if (command === "ollama_catalog_model")
        return fail
          ? Promise.reject("unavailable")
          : Promise.resolve({
              variants: [{ tag: "1b", downloadSize: "700MB" }],
              downloadSize: "700MB",
            });
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    const row = await screen.findByRole("row", { name: /retry-model/ });
    await intersect(observers, row);
    const retry = await screen.findByRole("button", {
      name: "Retry details retry-model",
    });
    expect(screen.getByText("retry-model")).toBeTruthy();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.some(([name]) => name === "ollama_pull_model"),
    ).toBe(false);
    fail = false;
    fireEvent.click(retry);
    expect(await screen.findByText("700MB")).toBeTruthy();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.some(([name]) => name === "ollama_pull_model"),
    ).toBe(false);
  });

  it("resolves mixed cloud families and carries the detail selection into the picker", async () => {
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_catalog")
        return {
          models: [
            {
              name: "mixed",
              cloud: true,
              description: "Hybrid",
              capabilities: [],
              sizes: ["4b", "671b"],
              downloads: null,
              variants: [],
            },
          ],
          page: 1,
          hasMore: false,
        };
      if (command === "ollama_catalog_model")
        return {
          variants: [
            { tag: "671b-cloud", cloud: true, downloadSize: null },
            { tag: "latest", downloadSize: "37GB", context: "128K" },
            { tag: "4b-q4_K_M", downloadSize: "3GB", context: "64K" },
          ],
        };
      if (command === "local_hardware")
        return { memoryBytes: 16 * 1024 ** 3, diskBytes: 100 * 1024 ** 3 };
      if (command === "ollama_catalog_overview")
        return {
          parameters:
            (args as { tag?: string }).tag === "4b-q4_K_M" ? "4.2B" : "35B",
          readme: [],
        };
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "mixed" }));
    await screen.findByText("35B");
    fireEvent.click(screen.getByRole("combobox", { name: "Model version" }));
    fireEvent.click(screen.getByRole("option", { name: /4b-q4_K_M/ }));
    expect(await screen.findByText("4.2B")).toBeTruthy();
    expect(screen.getByText("64K")).toBeTruthy();
    expect(screen.queryByText("35B")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Download mixed" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByRole("radio", { name: /671b/ })).toBeNull();
    expect(dialog.getAllByRole("radio")).toHaveLength(2);
    expect(
      (
        (await dialog.findByRole("radio", {
          name: /4b-q4_K_M.*Recommended/,
        })) as HTMLInputElement
      ).checked,
    ).toBe(true);
    await confirmDownload();
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ollama_pull_model", {
        modelName: "mixed:4b-q4_K_M",
      }),
    );
  });

  it("filters asynchronously on viable local versions and restores the unfiltered list", async () => {
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_catalog")
        return {
          models: ["large", "small"].map((name) => ({
            name,
            description: "Model",
            capabilities: [],
            sizes: [],
            downloads: null,
            variants: [],
          })),
          page: 1,
          hasMore: false,
        };
      if (command === "ollama_catalog_model")
        return {
          variants: [
            {
              tag: "4b-q4_K_M",
              downloadSize:
                (args as { modelName: string }).modelName === "small"
                  ? "3GB"
                  : "45GB",
            },
          ],
        };
      if (command === "local_hardware")
        return { memoryBytes: 16 * 1024 ** 3, diskBytes: 100 * 1024 ** 3 };
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    await screen.findByText("large");
    const fit = screen.getByRole("checkbox", { name: "Runs on this Mac" });
    fireEvent.click(fit);
    expect(await screen.findByText("3GB")).toBeTruthy();
    expect(screen.queryByText("large")).toBeNull();
    fireEvent.click(fit);
    expect(screen.getByText("large")).toBeTruthy();
  });

  it("confirms an update for only the changed installed tag", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_models")
        return ["latest", "8b"].map((tag) => ({
          ...ollamaModel("sample:" + tag),
          digest: "a".repeat(64),
        }));
      if (command === "ollama_catalog")
        return {
          models: [
            {
              name: "sample",
              description: "Demo",
              capabilities: [],
              sizes: [],
              downloads: null,
              variants: [
                { tag: "latest", digest: "aaaaaaaaaaaa", downloadSize: "5GB" },
                { tag: "8b", digest: "bbbbbbbbbbbb", downloadSize: "6GB" },
              ],
            },
          ],
          page: 1,
          hasMore: false,
        };
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Update sample" }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    expect(
      dialog.getByRole("radio", { name: /latest/ }).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      (
        dialog.getByRole("radio", {
          name: /8b.*Update available/,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );
    const confirm = dialog.getByRole("button", { name: /Confirm update/ });
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ollama_pull_model", {
        modelName: "sample:8b",
      }),
    );
  });

  it("shows original descriptions and localized counts in the Chinese catalog", async () => {
    localStorage.setItem("lokvyn.locale", "zh-CN");
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_models") return [ollamaModel("local:4b")];
      if (command === "ollama_catalog_overview") return { readme: [] };
      if (command === "ollama_catalog")
        return {
          models: [
            {
              name: "sample",
              description: "Good for coding.",
              downloads: "2,203,314 downloads",
              capabilities: [],
              sizes: [],
              variants: [{ tag: "4b", downloadSize: "3GB" }],
            },
          ],
          page: 1,
          hasMore: false,
        };
      return [];
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "导航到发现模型" }));
    expect(await screen.findByText("220.3 万次")).toBeTruthy();
    expect(screen.getByText("Good for coding.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /翻译/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "sample" }));
    expect(await screen.findByRole("heading", { name: "sample" })).toBeTruthy();
    expect(screen.getByText("Good for coding.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /翻译/ })).toBeNull();
  });

  it("rechecks an installed digest without relying on a cached tag", async () => {
    let attempt = 0;
    let finish: ((value: unknown) => void) | undefined;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_models" && ++attempt === 2)
        return new Promise((resolve) => {
          finish = resolve;
        });
      if (command === "ollama_models")
        return [{ ...ollamaModel("demo:latest"), digest: "a".repeat(64) }];
      if (command === "ollama_catalog")
        return {
          models: [
            {
              name: "demo",
              description: "Demo",
              downloads: null,
              capabilities: [],
              sizes: [],
              variants: [
                { tag: "latest", downloadSize: "3GB", digest: "aaaaaaaaaaaa" },
              ],
            },
          ],
          page: 1,
          hasMore: false,
        };
      if (command === "ollama_catalog_overview") return { readme: [] };
      if (command === "ollama_catalog_model")
        return {
          variants: [
            { tag: "latest", downloadSize: "4GB", digest: "bbbbbbbbbbbb" },
          ],
        };
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    expect(await screen.findByText("Up to date")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    await waitFor(() => expect(finish).toBeDefined());
    await screen.findAllByText("4GB");
    expect(screen.queryByRole("button", { name: "Update demo" })).toBeNull();
    await act(async () =>
      finish?.([{ ...ollamaModel("demo:latest"), digest: "b".repeat(64) }]),
    );
    expect(await screen.findByText("Up to date")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );
  });

  it("keeps installed tags protected when an update check times out and allows retry", async () => {
    let reads = 0;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_models") {
        if (++reads === 2) throw new Error("timeout");
        return [{ ...ollamaModel("demo:latest"), digest: "a".repeat(64) }];
      }
      if (command === "ollama_catalog")
        return {
          models: [
            {
              name: "demo",
              description: "Demo",
              downloads: null,
              capabilities: [],
              sizes: [],
              variants: [
                { tag: "latest", downloadSize: "3GB", digest: "aaaaaaaaaaaa" },
              ],
            },
          ],
          page: 1,
          hasMore: false,
        };
      if (command === "ollama_catalog_overview") return { readme: [] };
      if (command === "ollama_catalog_model")
        return {
          variants: [
            { tag: "latest", downloadSize: "4GB", digest: "bbbbbbbbbbbb" },
          ],
        };
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "demo" }));
    await screen.findByText("Up to date");
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Could not refresh installed models",
    );
    expect(screen.queryByRole("button", { name: "Download demo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Update demo" })).toBeNull();
    expect(screen.getAllByText("Installed").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Retry check" }));
    fireEvent.click(await screen.findByRole("button", { name: "Update demo" }));
    expect(reads).toBe(3);
    expect(screen.queryByRole("alert")).toBeNull();
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/Updating replaces this local tag/)).toBeTruthy();
    expect(dialog.getByRole("button", { name: /Confirm update/ })).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );
  });

  it("limits the update action and version picker to matching tags", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_models")
        return [{ ...ollamaModel("demo:latest"), digest: "a".repeat(64) }];
      if (command === "ollama_catalog")
        return {
          page: 1,
          hasMore: false,
          models: [
            {
              name: "demo",
              description: "Model",
              downloads: null,
              sizes: [],
              capabilities: [],
              variants: [
                { tag: "latest", downloadSize: "20GB", digest: "b".repeat(12) },
                { tag: "4b", downloadSize: "3GB" },
                { tag: "8b", downloadSize: "5GB" },
              ],
            },
          ],
        };
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    await screen.findByRole("button", { name: "Update demo" });
    fireEvent.click(screen.getByRole("button", { name: "Version filters" }));
    fireEvent.click(
      screen.getByRole("combobox", { name: "All download sizes" }),
    );
    fireEvent.click(screen.getByRole("option", { name: "≤ 6 GB" }));
    fireEvent.click(screen.getByRole("button", { name: "Download demo" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getAllByRole("radio")).toHaveLength(2);
    expect(dialog.queryByRole("radio", { name: /latest/ })).toBeNull();
    expect(dialog.queryByRole("button", { name: /Confirm update/ })).toBeNull();
  });
  it("marks cloud catalog models as unavailable for local download", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_catalog"
            ? {
                models: [
                  {
                    name: "deepseek-v4.1-flash",
                    description: "Cloud model.",
                    capabilities: ["vision", "tools", "thinking"],
                    downloads: null,
                    sizes: [],
                    cloud: true,
                    variants: [
                      { tag: "cloud", cloud: true, downloadSize: null },
                    ],
                  },
                ],
                page: 1,
                hasMore: false,
              }
            : [],
      ),
    );
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );

    expect(await screen.findByText("Cloud only")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Download deepseek-v4.1-flash" }),
    ).toBeNull();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.some(([command]) => command === "ollama_pull_model"),
    ).toBe(false);
  });

  it("checks hardware before a single version download and waits for confirmation", async () => {
    let resolveHardware: ((value: unknown) => void) | undefined;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_catalog")
        return {
          page: 1,
          hasMore: false,
          models: [
            {
              name: "sample",
              description: "",
              downloads: null,
              sizes: [],
              capabilities: [],
              variants: [{ tag: "32b", downloadSize: "24GB" }],
            },
          ],
        };
      if (command === "local_hardware")
        return new Promise((resolve) => {
          resolveHardware = resolve;
        });
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Download sample" }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    const confirm = dialog.getByRole("button", { name: /Confirm download/ });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    await act(async () =>
      resolveHardware?.({
        memoryBytes: 16 * 1024 ** 3,
        diskBytes: 90 * 1024 ** 3,
        chip: "Apple M4",
      }),
    );
    expect(await dialog.findByText("24 GB")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_catalog_quantization",
      expect.anything(),
    );
    expect(await dialog.findByText("Likely insufficient memory")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ollama_pull_model", {
        modelName: "sample:32b",
      }),
    );
  });
  it("shows the default estimate in details and updates it with the selected tag", async () => {
    localStorage.setItem("lokvyn.locale", "zh-CN");
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_catalog")
        return {
          page: 1,
          hasMore: false,
          models: [
            {
              name: "sample",
              description: "",
              downloads: null,
              sizes: [],
              capabilities: [],
              variants: [
                { tag: "4b", downloadSize: "3GB" },
                { tag: "latest", downloadSize: "37GB" },
              ],
            },
          ],
        };
      if (command === "ollama_catalog_overview") return { readme: [] };
      if (command === "local_hardware")
        return {
          memoryBytes: 16 * 1024 ** 3,
          diskBytes: 90 * 1024 ** 3,
          chip: "Apple M4",
        };
      return [];
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "导航到发现模型" }));
    fireEvent.click(await screen.findByRole("button", { name: "sample" }));
    expect(await screen.findByText("预计内存不足")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下载 sample" }));
    const dialog = within(await screen.findByRole("dialog"));
    const panel = await dialog.findByRole("region", { name: "本机适配评估" });
    expect(await within(panel).findByText("预计内存不足")).toBeTruthy();
    fireEvent.click(dialog.getByRole("radio", { name: /4b/ }));
    expect(within(panel).getByText("预计可运行")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );
    fireEvent.click(dialog.getByRole("button", { name: /确认下载/ }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ollama_pull_model", {
        modelName: "sample:4b",
      }),
    );
  });

  it("keeps the untagged pull available if hardware detection fails", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_catalog")
        return {
          page: 1,
          hasMore: false,
          models: [
            {
              name: "plain",
              description: "",
              capabilities: [],
              sizes: [],
              downloads: null,
            },
          ],
        };
      if (command === "ollama_catalog_model")
        return { variants: [], downloadSize: "2GB" };
      if (command === "ollama_catalog_overview") return { readme: [] };
      if (command === "local_hardware") throw new Error("not available");
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "plain" }));
    expect(await screen.findByText("Hardware unavailable")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Download plain" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText("Hardware unavailable")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );
    await confirmDownload();
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ollama_pull_model", {
        modelName: "plain",
      }),
    );
  });

  it("pulls a selected catalog model and shows its completed download", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_catalog"
            ? {
                models: [
                  {
                    name: "qwen3",
                    description: "Reasoning model.",
                    capabilities: ["thinking"],
                    downloads: "25.8M",
                    sizes: ["8b"],
                    variants: [{ tag: "8b", downloadSize: null }],
                  },
                ],
                page: 1,
                hasMore: false,
              }
            : [],
      ),
    );
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Download qwen3" }),
    );
    await confirmDownload();
    await waitFor(() =>
      expect(
        vi
          .mocked(invoke)
          .mock.calls.some(
            ([name, args]) =>
              name === "ollama_pull_model" &&
              (args as { modelName?: string }).modelName === "qwen3:8b",
          ),
      ).toBe(true),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Downloads" }),
    );
    expect(await screen.findByText("Download complete")).toBeTruthy();
    expect(screen.getByText("completed")).toBeTruthy();
    expect(screen.getByText("1 task")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear completed" }));
    expect(screen.getByText("0 tasks")).toBeTruthy();
    expect(screen.getByText("No download tasks")).toBeTruthy();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.some(([key]) => key === "ollama_manage_model"),
    ).toBe(false);
  });

  it("opens catalog details on demand, keeps version selection and restores the list", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_catalog")
        return {
          models: [
            {
              name: "sample",
              description: "A local model",
              capabilities: ["tools"],
              downloads: "30K",
              sizes: [],
              variants: [],
            },
          ],
          page: 1,
          hasMore: false,
        };
      if (command === "ollama_catalog_model")
        return {
          variants: [
            { tag: "8b", downloadSize: "5GB" },
            {
              tag: "latest",
              downloadSize: "3GB",
              context: "64K",
              input: "Text, Image",
            },
          ],
        };
      if (command === "ollama_catalog_overview")
        return {
          architecture: "samplearch",
          parameters: "4.2B",
          quantization: "Q4_K_M",
          license: "Apache License Version 2.0",
          readme: [{ kind: "paragraph", text: "Detailed description." }],
        };
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    const name = await screen.findByRole("button", { name: "sample" });
    const workspace = name.closest(".workspace-content")!;
    workspace.scrollTop = 300;
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_catalog_overview",
      expect.anything(),
    );
    fireEvent.click(name);
    expect(await screen.findByText("Detailed description.")).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("ollama_catalog_overview", {
      modelName: "sample",
      tag: "latest",
    });
    expect(screen.getByRole("heading", { name: "sample" })).toBeTruthy();
    expect(workspace.scrollTop).toBe(0);
    for (const value of [
      "samplearch",
      "4.2B",
      "Q4_K_M",
      "64K",
      "Text, Image",
      "Apache License Version 2.0",
    ])
      expect(screen.getByText(value)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Download sample" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getAllByRole("radio")).toHaveLength(2);
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to models" }));
    expect(workspace.scrollTop).toBe(300);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "sample" }),
    );
    expect(screen.getByText("3GB - 5GB")).toBeTruthy();
  });

  it("localizes catalog details without labelling the first tag as default", async () => {
    localStorage.setItem("lokvyn.locale", "zh-CN");
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_catalog")
        return {
          page: 1,
          hasMore: false,
          models: [
            {
              name: "sample",
              description: "Sample",
              downloads: null,
              capabilities: ["vision"],
              sizes: [],
              variants: [
                { tag: "4b", downloadSize: "3GB", input: "Text, Image" },
              ],
            },
          ],
        };
      if (command === "ollama_catalog_overview") return { readme: [] };
      return [];
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "导航到发现模型" }));
    fireEvent.click(await screen.findByRole("button", { name: "sample" }));
    expect(await screen.findByText("暂无模型详情")).toBeTruthy();
    expect(screen.getByText("文本、图像")).toBeTruthy();
    expect(screen.queryByText("默认版本")).toBeNull();
    expect(invoke).toHaveBeenCalledWith("ollama_catalog_overview", {
      modelName: "sample",
      tag: "4b",
    });
    fireEvent.click(screen.getByRole("button", { name: "导航到发现模型" }));
    expect(await screen.findByRole("button", { name: "sample" })).toBeTruthy();
  });

  it("keeps cloud catalog details readable on failure and retries without local downloads", async () => {
    let attempts = 0;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_catalog")
        return {
          models: [
            {
              name: "hosted",
              description: "Remote model",
              capabilities: [],
              cloud: true,
              downloads: null,
              sizes: [],
            },
          ],
          page: 1,
          hasMore: false,
        };
      if (command === "ollama_catalog_model")
        return {
          variants: [{ tag: "cloud", cloud: true, downloadSize: null }],
        };
      if (command === "ollama_catalog_overview") {
        if (!attempts++) throw new Error("offline");
        return { readme: [{ kind: "paragraph", text: "Cloud details." }] };
      }
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "hosted" }));
    const retry = await screen.findByRole("button", { name: "Retry details" });
    expect(screen.getByText("Remote model")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Download hosted" }),
    ).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByText("Cloud details.")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith("local_hardware");
    expect(invoke).toHaveBeenCalledWith("ollama_catalog_overview", {
      modelName: "hosted",
      tag: "cloud",
    });
    expect(invoke).toHaveBeenCalledWith("ollama_catalog_model", {
      modelName: "hosted",
    });
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );
  });

  it("lists every version without parameter hints and downloads only the confirmed tag", async () => {
    const observers = stubIntersectionObservers();
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_catalog")
        return {
          models: [
            {
              name: "qwen4",
              description: "Local model",
              capabilities: [],
              downloads: null,
              sizes: [],
              variants: [],
            },
          ],
          page: 1,
          hasMore: false,
        };
      if (command === "ollama_catalog_model")
        return {
          variants: [
            { tag: "35b-a3b-nvfp4", downloadSize: "36GB" },
            { tag: "latest", downloadSize: "37GB" },
            { tag: "35b-a3b-bf16", downloadSize: "114GB" },
            { tag: "custom", downloadSize: null },
          ],
        };
      if (command === "ollama_catalog_quantization") {
        if ((args as { tag: string }).tag === "latest") return "Q4_K_M";
        throw new Error("unavailable");
      }
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    await intersect(
      observers,
      await screen.findByRole("row", { name: /qwen4/ }),
    );
    await screen.findByText("36GB - 114GB");
    const download = screen.getByRole("button", { name: "Download qwen4" });
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_catalog_quantization",
      expect.anything(),
    );
    fireEvent.click(download);
    const dialog = within(await screen.findByRole("dialog", { name: /qwen4/ }));
    expect(dialog.getAllByRole("radio")).toHaveLength(4);
    expect(
      await dialog.findByRole("radio", {
        name: /latest.*Default.*Q4_K_M.*37GB/,
      }),
    ).toBeTruthy();
    expect(
      dialog.getByRole("radio", { name: /35b-a3b-bf16.*BF16.*114GB/ }),
    ).toBeTruthy();
    expect(
      await dialog.findByRole("radio", {
        name: /custom.*Not provided.*Size unavailable/,
      }),
    ).toBeTruthy();
    fireEvent.click(
      dialog.getByRole("radio", { name: /35b-a3b-nvfp4.*NVFP4.*36GB/ }),
    );
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );

    fireEvent.click(download);
    const reopened = within(screen.getByRole("dialog"));
    fireEvent.click(reopened.getByRole("radio", { name: /35b-a3b-nvfp4/ }));
    await confirmDownload();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([cmd]) => cmd === "ollama_pull_model"),
      ).toEqual([["ollama_pull_model", { modelName: "qwen4:35b-a3b-nvfp4" }]]),
    );
  });

  it("keeps parameter choices when the catalog only resolves the latest tag", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_catalog")
        return {
          models: [
            {
              name: "partial",
              description: "Partial tag metadata",
              capabilities: [],
              downloads: null,
              sizes: ["4b", "8b"],
              variants: [{ tag: "latest", downloadSize: "4GB" }],
            },
          ],
          page: 1,
          hasMore: false,
        };
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Download partial" }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    expect(
      dialog.getByRole("radio", {
        name: /latest.*Default.*4GB/,
        checked: true,
      }),
    ).toBeTruthy();
    expect(
      dialog.getByRole("radio", { name: /4b.*Size unavailable/ }),
    ).toBeTruthy();
    expect(
      dialog.getByRole("radio", { name: /8b.*Size unavailable/ }),
    ).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );
    await confirmDownload();
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ollama_pull_model", {
        modelName: "partial:latest",
      }),
    );
  });

  it("keeps other versions available when the default is installed", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_models") return [ollamaModel("sample:latest")];
      if (command === "ollama_catalog")
        return {
          models: [
            {
              name: "sample",
              description: "Local model",
              capabilities: [],
              downloads: null,
              sizes: ["4b", "8b"],
              variants: [
                { tag: "latest", downloadSize: "2GB" },
                { tag: "4b", downloadSize: "1GB - 2GB" },
                { tag: "8b", downloadSize: "5GB - 6GB" },
              ],
            },
          ],
          page: 1,
          hasMore: false,
        };
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    await screen.findByText("Installed");
    fireEvent.click(screen.getByRole("button", { name: "Download sample" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(
      dialog
        .getByRole("radio", { name: /latest.*Default.*Installed/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(dialog.getByRole("radio", { name: /8b.*5GB - 6GB/ })).toBeTruthy();
    fireEvent.click(dialog.getByRole("radio", { name: /4b.*1GB - 2GB/ }));
    await confirmDownload();
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ollama_pull_model", {
        modelName: "sample:4b",
      }),
    );
  });

  it("shows the smallest-to-largest catalog size across parameters and tags", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_catalog"
            ? {
                models: [
                  {
                    name: "range-model",
                    description: "A model with multiple parameter sizes.",
                    capabilities: ["chat"],
                    downloads: "10K",
                    sizes: ["5b", "6b"],
                    downloadSize: "1GB - 2GB",
                    variants: [
                      { tag: "5b", downloadSize: "1GB - 2GB" },
                      { tag: "5b-q4_K_M", downloadSize: "1.5GB" },
                      { tag: "6b", downloadSize: "5GB - 6GB" },
                      { tag: "6b-q4_K_M", downloadSize: "5.4GB" },
                      { tag: "latest", downloadSize: "1GB - 2GB" },
                    ],
                  },
                ],
                page: 1,
                hasMore: false,
              }
            : [],
      ),
    );
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );

    expect(
      await screen.findByRole("row", { name: /range-model/ }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("row", { name: /range-model/ })
        .querySelector(".directory-size")?.textContent,
    ).toBe("1GB - 6GB");
  });

  it("excludes quantization tag sizes from the parameter-size summary", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_catalog"
            ? {
                models: [
                  {
                    name: "autotrust-jev",
                    description: "Decision model family.",
                    capabilities: ["decision"],
                    downloads: "51K",
                    sizes: ["9b", "35b"],
                    downloadSize: "11GB",
                    variants: [
                      { tag: "9b", downloadSize: "11GB" },
                      { tag: "9b-q2_K", downloadSize: "8GB" },
                      { tag: "9b-q8_0", downloadSize: "17GB" },
                      { tag: "35b", downloadSize: "26GB" },
                      { tag: "35b-q2_K", downloadSize: "20GB" },
                      { tag: "35b-q8_0", downloadSize: "39GB" },
                    ],
                  },
                ],
                page: 1,
                hasMore: false,
              }
            : [],
      ),
    );
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );

    expect(
      await screen.findByRole("row", { name: /autotrust-jev/ }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("row", { name: /autotrust-jev/ })
        .querySelector(".directory-size")?.textContent,
    ).toBe("11GB - 26GB");
    fireEvent.click(
      screen.getByRole("button", { name: "Download autotrust-jev" }),
    );
    expect(
      await screen.findByRole("radio", { name: /9b .*11GB/ }),
    ).toBeTruthy();
    expect(screen.getByRole("radio", { name: /35b .*26GB/ })).toBeTruthy();
  });

  it("offers all parameter sizes and quantizations together and preserves exact tag case", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_catalog"
            ? {
                models: [
                  {
                    name: "tev1",
                    description: "Decision model.",
                    capabilities: ["reasoning"],
                    downloads: "170K",
                    sizes: ["0.8b", "4b"],
                    downloadSize: "4.4GB - 4.6GB",
                    variants: [
                      { tag: "0.8b", downloadSize: "834MB - 1.5GB" },
                      { tag: "0.8b-q8_0", downloadSize: "834MB" },
                      { tag: "4b", downloadSize: "4.4GB - 4.6GB" },
                      { tag: "4b-q4_K_M", downloadSize: "2.8GB" },
                      { tag: "4b-q8_0", downloadSize: "4.6GB" },
                      { tag: "4b-bf16", downloadSize: "8.7GB" },
                    ],
                  },
                ],
                page: 1,
                hasMore: false,
              }
            : [],
      ),
    );
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Download tev1" }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getAllByRole("radio")).toHaveLength(6);
    expect(
      dialog.getByRole("radio", { name: /0.8b-q8_0.*Q8_0.*834MB/ }),
    ).toBeTruthy();
    expect(
      dialog.getByRole("radio", { name: /4b-bf16.*BF16.*8.7GB/ }),
    ).toBeTruthy();
    fireEvent.click(
      dialog.getByRole("radio", { name: /4b-q4_K_M.*Q4_K_M.*2.8GB/ }),
    );
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );
    await confirmDownload();
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("ollama_pull_model", {
        modelName: "tev1:4b-q4_K_M",
      }),
    );
  });

  it("does not invent a default for a single parameter with multiple versions and no latest tag", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_catalog"
            ? {
                models: [
                  {
                    name: "sample-model",
                    description: "A test model.",
                    capabilities: ["chat"],
                    downloads: "10K",
                    sizes: ["4b"],
                    variants: [
                      { tag: "4b-q5_K_M", downloadSize: "3.1GB" },
                      { tag: "4b-q8_0", downloadSize: "4.6GB" },
                    ],
                  },
                ],
                page: 1,
                hasMore: false,
              }
            : [],
      ),
    );
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Download sample-model" }),
    );

    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByText("Default")).toBeNull();
    expect(
      dialog.getByRole("radio", { name: /4b-q5_K_M.*Q5_K_M.*3.1GB/ }),
    ).toBeTruthy();
    expect(
      dialog.getByRole("radio", { name: /4b-q8_0.*Q8_0.*4.6GB/ }),
    ).toBeTruthy();
    expect(
      dialog
        .getByRole("button", { name: /Confirm download/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith(
      "ollama_pull_model",
      expect.anything(),
    );
  });

  it("shows download progress only on the model being pulled", async () => {
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return Promise.resolve({
          models: [
            {
              name: "qwen3",
              description: "Reasoning model.",
              capabilities: ["thinking"],
              downloads: "25.8M",
              sizes: ["8b"],
              variants: [{ tag: "8b", downloadSize: null }],
            },
            {
              name: "llama3.2",
              description: "Everyday chat model.",
              capabilities: ["chat"],
              downloads: "12M",
              sizes: ["3b"],
              variants: [{ tag: "3b", downloadSize: null }],
            },
          ],
          page: 1,
          hasMore: false,
        });
      if (command === "ollama_pull_model") return new Promise(() => {});
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Download qwen3" }),
    );
    await confirmDownload();

    const qwenPause = await screen.findByRole("button", {
      name: "Pause qwen3",
    });
    const qwenCancel = screen.getByRole("button", {
      name: "Cancel download qwen3",
    });
    const llamaDownload = screen.getByRole("button", {
      name: "Download llama3.2",
    });
    expect(qwenPause.hasAttribute("disabled")).toBe(false);
    expect(qwenCancel.hasAttribute("disabled")).toBe(false);
    expect(llamaDownload.hasAttribute("disabled")).toBe(false);
    expect(screen.getByText("Downloading")).toBeTruthy();
    expect(
      screen.getByRole("progressbar", { name: "Downloading qwen3" }),
    ).toBeTruthy();

    fireEvent.click(llamaDownload);
    await confirmDownload();

    expect(
      await screen.findByRole("button", { name: "Cancel download llama3.2" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pause llama3.2" })).toBeNull();
    expect(screen.getByText("Queued")).toBeTruthy();
  });

  it("keeps a failed model download visible in the catalog row", async () => {
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return Promise.resolve({
          models: [
            {
              name: "qwen3",
              description: "Reasoning model.",
              capabilities: ["thinking"],
              downloads: "25.8M",
              sizes: ["8b"],
              variants: [{ tag: "8b", downloadSize: null }],
            },
          ],
          page: 1,
          hasMore: false,
        });
      if (command === "ollama_pull_model") return Promise.reject("unavailable");
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Download qwen3" }),
    );
    await confirmDownload();

    expect(await screen.findByText("Download failed")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Download qwen3" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("shows the Ollama failure reason in the download queue", async () => {
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return Promise.resolve({
          models: [
            {
              name: "qwen3",
              description: "Reasoning model.",
              capabilities: ["thinking"],
              downloads: "25.8M",
              sizes: ["8b"],
              variants: [{ tag: "8b", downloadSize: null }],
            },
          ],
          page: 1,
          hasMore: false,
        });
      if (command === "ollama_pull_model")
        return Promise.reject("model not found: qwen3");
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Download qwen3" }),
    );
    await confirmDownload();

    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Downloads" }),
    );
    expect(await screen.findByText(/model not found: qwen3/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove task qwen3:8b" }),
    );
    expect(screen.getByText("No download tasks")).toBeTruthy();
  });

  it("pauses and resumes a model download", async () => {
    let pullCount = 0;
    let rejectPull: ((reason?: string) => void) | undefined;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return Promise.resolve({
          models: [
            {
              name: "qwen3",
              description: "Reasoning model.",
              capabilities: ["thinking"],
              downloads: "25.8M",
              sizes: ["8b"],
              variants: [{ tag: "8b", downloadSize: null }],
            },
          ],
          page: 1,
          hasMore: false,
        });
      if (command === "ollama_pull_model") {
        pullCount += 1;
        return new Promise((_, reject) => {
          rejectPull = reject;
        });
      }
      if (command === "ollama_cancel_pull") {
        rejectPull?.("Download cancelled");
        return Promise.resolve();
      }
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Download qwen3" }),
    );
    await confirmDownload();

    fireEvent.click(await screen.findByRole("button", { name: "Pause qwen3" }));
    expect(await screen.findByText("Download paused")).toBeTruthy();
    expect(
      vi
        .mocked(invoke)
        .mock.calls.some(([command]) => command === "ollama_cancel_pull"),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Resume qwen3" }));
    await waitFor(() => expect(pullCount).toBe(2));
    expect(screen.getByText("Downloading")).toBeTruthy();
  });

  it("removes a paused task without cancelling the same backend pull twice", async () => {
    let rejectPull: ((error: string) => void) | undefined;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_catalog")
        return {
          models: [
            {
              name: "sample",
              description: "Small",
              capabilities: [],
              sizes: ["1b"],
              variants: [{ tag: "1b", downloadSize: null }],
            },
          ],
          page: 1,
          hasMore: false,
        };
      if (command === "ollama_pull_model")
        return new Promise((_, reject) => {
          rejectPull = reject;
        });
      if (command === "ollama_cancel_pull") {
        if (!rejectPull) throw new Error("No active download for this model");
        rejectPull("Download cancelled");
        rejectPull = undefined;
      }
      return [];
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Download sample" }),
    );
    await confirmDownload();
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Downloads" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Pause sample:1b" }),
    );
    await screen.findByRole("button", { name: "Resume sample:1b" });
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel download sample:1b" }),
    );
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([cmd]) => cmd === "ollama_cancel_pull"),
    ).toHaveLength(1);
    expect(screen.getByText("No download tasks")).toBeTruthy();
  });

  it("cancels and removes a model download task", async () => {
    let rejectPull: ((reason?: string) => void) | undefined;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return Promise.resolve({
          models: [
            {
              name: "qwen3",
              description: "Reasoning model.",
              capabilities: ["thinking"],
              downloads: "25.8M",
              sizes: ["8b"],
              variants: [{ tag: "8b", downloadSize: null }],
            },
          ],
          page: 1,
          hasMore: false,
        });
      if (command === "ollama_pull_model")
        return new Promise((_, reject) => {
          rejectPull = reject;
        });
      if (command === "ollama_cancel_pull") {
        rejectPull?.("Download cancelled");
        return Promise.resolve();
      }
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Download qwen3" }),
    );
    await confirmDownload();

    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel download qwen3" }),
    );
    expect(
      await screen.findByRole("button", { name: "Download qwen3" }),
    ).toBeTruthy();
  });

  it("asks for the model size again after cancelling a selected variant", async () => {
    let rejectPull: ((reason?: string) => void) | undefined;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_catalog")
        return Promise.resolve({
          models: [
            {
              name: "size-choice-model",
              description: "A model with two parameter sizes.",
              capabilities: ["chat"],
              downloads: "10K",
              sizes: ["1b", "5b"],
              variants: [
                { tag: "1b", downloadSize: "1GB" },
                { tag: "5b", downloadSize: "5GB" },
              ],
            },
          ],
          page: 1,
          hasMore: false,
        });
      if (command === "ollama_pull_model")
        return new Promise((_, reject) => {
          rejectPull = reject;
        });
      if (command === "ollama_cancel_pull") {
        rejectPull?.("Download cancelled");
        return Promise.resolve();
      }
      return Promise.resolve([]);
    });
    render(<App />);
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Download size-choice-model" }),
    );
    fireEvent.click(await screen.findByRole("radio", { name: /1b.*1GB/ }));
    await confirmDownload();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Cancel download size-choice-model",
      }),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Download size-choice-model" }),
    );
    expect(await screen.findByRole("radio", { name: /1b.*1GB/ })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /5b.*5GB/ })).toBeTruthy();
  });

  it("renders streamed Ollama pull progress in Downloads", async () => {
    let reportProgress:
      | ((payload: {
          model: string;
          status: "downloading" | "complete";
          message: string;
          completed: number | null;
          total: number | null;
        }) => void)
      | undefined;
    vi.mocked(listen).mockImplementation((_event, handler) => {
      reportProgress = (payload) =>
        (handler as (event: { payload: typeof payload }) => void)({ payload });
      return Promise.resolve(() => {});
    });
    let finish: (() => void) | undefined;
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_pull_model")
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      return Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_catalog"
            ? {
                models: [
                  {
                    name: "qwen3",
                    description: "Reasoning model.",
                    capabilities: ["thinking"],
                    downloads: "25.8M",
                    sizes: ["8b"],
                    variants: [{ tag: "8b", downloadSize: null }],
                  },
                ],
                page: 1,
                hasMore: false,
              }
            : [],
      );
    });
    render(<App />);
    await waitFor(() => expect(reportProgress).toBeTypeOf("function"));
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Download qwen3" }),
    );
    await confirmDownload();
    await waitFor(() =>
      expect(
        vi
          .mocked(invoke)
          .mock.calls.some(([command]) => command === "ollama_pull_model"),
      ).toBe(true),
    );
    await waitFor(() => expect(reportProgress).toBeTypeOf("function"));
    act(() =>
      reportProgress?.({
        model: "qwen3:8b",
        status: "downloading",
        message: "pulling model layers",
        completed: 3,
        total: 10,
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Downloads" }),
    );
    expect(await screen.findByText("3 B / 10 B")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "30",
    );
    expect(screen.getByText("30%")).toBeTruthy();
    await act(async () => finish?.());
    expect(screen.getByText("Download complete")).toBeTruthy();
    act(() =>
      reportProgress?.({
        model: "qwen3:8b",
        status: "downloading",
        message: "stale progress",
        completed: 4,
        total: 10,
      }),
    );
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByText("Download complete")).toBeTruthy();
  });

  it("shows counts on navigation buttons and connection status in the footer without a service card", async () => {
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_models"
            ? [ollamaModel("alpha:latest"), ollamaModel("beta:latest")]
            : command === "ollama_running_models"
              ? [{ name: "alpha:latest", sizeVram: null, expiresAt: null }]
              : [],
      ),
    );
    render(<App />);
    const sidebar = within(screen.getByRole("complementary"));
    expect(sidebar.queryByRole("region", { name: "Local Ollama" })).toBeNull();
    expect(sidebar.queryByText("127.0.0.1:11434")).toBeNull();
    expect(sidebar.queryByText("MODELS")).toBeNull();
    const footer = within(screen.getByRole("contentinfo"));
    expect(await footer.findByText("Connected")).toBeTruthy();
    expect(footer.queryByText("Development build")).toBeNull();
    await waitFor(() => {
      expect(
        within(
          sidebar.getByRole("button", {
            name: "Navigate to Installed models",
            description: "2",
          }),
        ).getByText("2"),
      ).toBeTruthy();
      expect(
        within(
          sidebar.getByRole("button", {
            name: "Navigate to Running models",
            description: "1",
          }),
        ).getByText("1"),
      ).toBeTruthy();
    });
  });

  it("keeps unknown and failed sidebar counts distinct from zero", async () => {
    let rejectModels: (reason: Error) => void = () => {};
    vi.mocked(invoke).mockImplementation((command) => {
      if (command === "ollama_connection") return Promise.resolve("0.1.0");
      if (command === "ollama_models")
        return new Promise((_resolve, reject) => {
          rejectModels = reject;
        });
      return Promise.resolve([]);
    });
    render(<App />);
    const installed = within(
      screen.getByRole("button", { name: "Navigate to Installed models" }),
    );
    expect(installed.queryByText("0")).toBeNull();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("ollama_models"));
    await act(async () => rejectModels(new Error("unavailable")));
    expect(await screen.findByText("Could not load models")).toBeTruthy();
    expect(installed.queryByText("0")).toBeNull();
    expect(
      within(
        screen.getByRole("button", { name: "Navigate to Running models" }),
      ).getByText("0"),
    ).toBeTruthy();
  });
});

describe("page density settings", () => {
  function currentDensity() {
    return screen.getByRole("main").closest<HTMLElement>("[data-density]")
      ?.dataset.density;
  }

  it("starts in standard mode and remembers the selection across views and restarts", async () => {
    const { unmount } = render(<App />);
    await screen.findByText("Connected");
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    const group = screen.getByRole("radiogroup", { name: "Page style" });
    expect(
      within(group).getByRole("radio", { name: "Standard", checked: true }),
    ).toBeTruthy();
    fireEvent.click(within(group).getByRole("radio", { name: "Compact" }));
    expect(localStorage.getItem("lokvyn.density")).toBe("compact");
    fireEvent.click(
      screen.getByRole("button", { name: "Navigate to Discover" }),
    );
    expect(currentDensity()).toBe("compact");
    unmount();

    localStorage.setItem("lokvyn.locale", "zh-CN");
    render(<App />);
    await screen.findByText("已连接");
    expect(currentDensity()).toBe("compact");
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
    const chinese = screen.getByRole("radiogroup", { name: "页面风格" });
    expect(
      within(chinese).getByRole("radio", { name: "紧凑", checked: true }),
    ).toBeTruthy();
    fireEvent.click(within(chinese).getByRole("radio", { name: "标准" }));
    expect(localStorage.getItem("lokvyn.density")).toBe("standard");
    expect(currentDensity()).toBe("standard");
  });

  it("falls back to standard for an unknown page style", async () => {
    localStorage.setItem("lokvyn.density", "unknown");
    render(<App />);
    await screen.findByText("Connected");
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(
      screen.getByRole("radio", { name: "Standard", checked: true }),
    ).toBeTruthy();
  });

  it("can still switch for this session when storage is blocked", async () => {
    vi.stubGlobal("localStorage", undefined);
    render(<App />);
    await screen.findByText("Connected");
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("radio", { name: "Compact" }));
    expect(
      screen.getByRole("radio", { name: "Compact", checked: true }),
    ).toBeTruthy();
  });
});

describe("language and application version settings", () => {
  it("switches all application UI to Chinese and persists the preference", async () => {
    const { unmount } = render(<App />);
    await screen.findByText("Connected");
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Language" }));
    fireEvent.click(screen.getByRole("option", { name: "简体中文" }));

    expect(
      screen.getByRole("heading", { name: "设置", level: 1 }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "导航到发现模型" })).toBeTruthy();
    expect(screen.getByText("已连接")).toBeTruthy();
    expect(screen.getByText("应用版本")).toBeTruthy();
    expect(screen.getAllByText("0.1.0")).toHaveLength(2);
    expect(localStorage.getItem("lokvyn.locale")).toBe("zh-CN");

    for (const [label, heading] of [
      ["发现模型", "发现模型"],
      ["已安装模型", "已安装模型"],
      ["运行中的模型", "运行中的模型"],
      ["下载", "下载"],
      ["对话", "对话"],
      ["API 访问", "API 访问"],
      ["设置", "设置"],
    ]) {
      fireEvent.click(screen.getByRole("button", { name: `导航到${label}` }));
      expect(
        screen.getByRole("heading", { name: heading, level: 1 }),
      ).toBeTruthy();
    }

    unmount();
    render(<App />);
    expect(
      await screen.findByRole("heading", { name: "已安装模型", level: 1 }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "导航到设置" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "导航到设置" }));
    fireEvent.click(screen.getByRole("combobox", { name: "语言" }));
    fireEvent.click(screen.getByRole("option", { name: "English" }));
    expect(
      screen.getByRole("heading", { name: "Settings", level: 1 }),
    ).toBeTruthy();
    expect(localStorage.getItem("lokvyn.locale")).toBe("en");
    expect(document.documentElement.lang).toBe("en");
  });

  it("localizes model dates and labels while preserving Ollama content", async () => {
    localStorage.setItem("lokvyn.locale", "zh-CN");
    vi.mocked(invoke).mockImplementation((command) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.2.0"
          : command === "ollama_models"
            ? [
                {
                  name: "Chat:latest",
                  size: 512,
                  modifiedAt: "2025-01-02T03:04:05Z",
                },
              ]
            : command === "ollama_model_details"
              ? {
                  format: "gguf",
                  parameters: "temperature 0.7",
                  system: "Chat",
                  model_info: {},
                }
              : [],
      ),
    );
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Chat:latest" }));
    expect(screen.getByText("512 字节")).toBeTruthy();
    expect(
      screen.getByText(
        new Intl.DateTimeFormat("zh-CN", {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date("2025-01-02T03:04:05Z")),
      ),
    ).toBeTruthy();
    expect(await screen.findByText("temperature 0.7")).toBeTruthy();
    expect(screen.getByText("Chat")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重命名模型" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "复制模型" })).toBeTruthy();
    expect(document.documentElement.lang).toBe("zh-CN");
  });

  it("keeps catalog filters working with translated options", async () => {
    localStorage.setItem("lokvyn.locale", "zh-CN");
    vi.mocked(invoke).mockImplementation((command, args) =>
      Promise.resolve(
        command === "ollama_connection"
          ? "0.1.0"
          : command === "ollama_catalog"
            ? {
                models: [
                  {
                    name: "qwen3",
                    description: "推理与多语言对话。",
                    capabilities: ["thinking"],
                    downloads: "25.8M",
                    sizes: ["8b"],
                    variants: [{ tag: "8b", downloadSize: null }],
                  },
                  {
                    name: "nomic-embed-text",
                    description: "用于搜索与检索的文本向量。",
                    capabilities: ["embedding"],
                    downloads: "2.1M",
                    sizes: ["latest"],
                    variants: [{ tag: "latest", downloadSize: null }],
                  },
                ].filter((model) =>
                  (args as { capability?: string }).capability === "embedding"
                    ? model.name === "nomic-embed-text"
                    : true,
                ),
                page: 1,
                hasMore: false,
              }
            : [],
      ),
    );
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "导航到发现模型" }));
    expect(screen.getByRole("table", { name: "模型目录" })).toBeTruthy();
    expect(await screen.findByText("qwen3")).toBeTruthy();
    expect(await screen.findByText("nomic-embed-text")).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox", { name: "能力类型" }));
    fireEvent.click(screen.getByRole("option", { name: "向量嵌入" }));
    await waitFor(() => expect(screen.queryByText("qwen3")).toBeNull());
    expect(await screen.findByText("nomic-embed-text")).toBeTruthy();
    expect(screen.getByText("用于搜索与检索的文本向量。")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "下载 nomic-embed-text" }),
    ).toBeTruthy();
    await screen.findByText("已连接");
  });

  it("falls back to English for an unsupported saved locale", async () => {
    localStorage.setItem("lokvyn.locale", "fr");
    render(<App />);
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(document.documentElement.lang).toBe("en");
  });

  it("shows a localized fallback when the runtime version is unavailable", async () => {
    localStorage.setItem("lokvyn.locale", "zh-CN");
    vi.mocked(getVersion).mockRejectedValue(new Error("unavailable"));
    render(<App />);
    await screen.findByText("已连接");
    fireEvent.click(screen.getByRole("button", { name: "导航到设置" }));
    expect(screen.getAllByText("版本信息不可用")).toHaveLength(2);
    expect(screen.getByRole("combobox", { name: "语言" })).toBeTruthy();
  });

  it("shows the Tauri runtime version in the footer and Settings", async () => {
    vi.mocked(getVersion).mockResolvedValue("1.2.3");
    render(<App />);
    expect(await screen.findByText("1.2.3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(await screen.findAllByText("1.2.3")).toHaveLength(2);
  });
});

describe("workspace preferences", () => {
  function openSettings() {
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
  }
  function select(name: string, option: string) {
    fireEvent.click(screen.getByRole("combobox", { name }));
    fireEvent.click(screen.getByRole("option", { name: option }));
  }
  it("shows ownership, blocks disruptive restarts and stops only an owned process", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection")
        return { version: "0.40.26", source: "managed", owner: 7 };
      if (command === "runtime_control") {
        if (!canStop) throw "runtimeInUse";
        return null;
      }
      return [];
    });
    let canStop = false;
    render(<App />);
    await screen.findByText("Connected");
    openSettings();
    await screen.findByText("Managed by Lokvyn");
    fireEvent.click(screen.getByRole("button", { name: "Restart Ollama" }));
    expect(await screen.findByText(/Wait for active requests/)).toBeTruthy();
    expect(screen.getByText("Connected")).toBeTruthy();
    canStop = true;
    fireEvent.click(screen.getByRole("button", { name: "Stop Ollama" }));
    expect(
      await screen.findByRole("button", { name: "Start Ollama" }),
    ).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("runtime_control", {
      owner: 7,
      restart: false,
    });
  });
  it.each(["Stop", "Restart"])(
    "keeps %s available for an owned child during a failed health check",
    async (action) => {
      const child = { source: "managed", owner: 7 };
      vi.mocked(invoke).mockImplementation(async (command) => {
        if (command === "ollama_connection")
          return { ...child, version: "0.40.26" };
        if (command === "ollama_probe") throw child;
        if (command === "runtime_control")
          return action === "Restart"
            ? { ...child, owner: 8, version: "0.40.26" }
            : null;
        return [];
      });
      render(<App />);
      await screen.findByText("Connected");
      openSettings();
      fireEvent(window, new Event("focus"));
      await screen.findByText("Unavailable");
      expect(screen.queryByText("Ollama 0.40.26")).toBeNull();
      expect(screen.getByText("Managed by Lokvyn")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Start Ollama" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
      await screen.findByText("Unavailable");
      fireEvent.click(screen.getByRole("button", { name: action + " Ollama" }));
      expect(invoke).toHaveBeenCalledWith("runtime_control", {
        owner: 7,
        restart: action === "Restart",
      });
      if (action === "Restart") await screen.findByText("Connected");
      else await screen.findByRole("button", { name: "Start Ollama" });
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([cmd]) => cmd === "ollama_connection"),
      ).toHaveLength(1);
    },
  );

  it("drops unhealthy child controls when the backend reports its exit", async () => {
    const child = { source: "system", owner: 6 };
    let alive = true;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection")
        return { ...child, version: "0.40.16" };
      if (command === "ollama_probe") throw alive ? child : "unavailable";
      return [];
    });
    render(<App />);
    await screen.findByText("Connected");
    openSettings();
    fireEvent(window, new Event("focus"));
    await screen.findByText("Unavailable");
    expect(screen.getByRole("button", { name: "Stop Ollama" })).toBeTruthy();
    alive = false;
    fireEvent(window, new Event("focus"));
    await screen.findByRole("button", { name: "Start Ollama" });
    expect(screen.queryByRole("button", { name: "Stop Ollama" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Restart Ollama" })).toBeNull();
    expect(
      screen.queryByText("System installation started by Lokvyn"),
    ).toBeNull();
  });
  it("drops owned controls when a replacement service reports the same version", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "ollama_connection")
        return { version: "0.40.26", source: "system", owner: 6 };
      if (cmd === "ollama_probe")
        return { version: "0.40.26", source: "external" };
      return [];
    });
    render(<App />);
    await screen.findByText("Connected");
    openSettings();
    await screen.findByText("System installation started by Lokvyn");
    fireEvent(window, new Event("focus"));
    await screen.findByText("External service");
    expect(screen.queryByRole("button", { name: "Stop Ollama" })).toBeNull();
  });
  it("never offers stop or restart for an external process", async () => {
    render(<App />);
    await screen.findByText("Connected");
    openSettings();
    expect(await screen.findByText("External service")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Check for engine updates" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop Ollama" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Restart Ollama" })).toBeNull();
  });
  it("checks managed releases on demand, requires confirmation and updates the displayed owner", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    localStorage.setItem("lokvyn.density", "compact");
    const turns = [
      { prompt: "Hello", answer: "Hi", status: "complete" as const },
    ];
    await saveChat(
      {
        id: "saved",
        title: "Hello",
        model: "smollm2:135m",
        digest: null,
        updatedAt: Date.now(),
      },
      turns,
    );
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection")
        return { source: "managed", owner: 3, version: "0.40.25" };
      if (command === "runtime_check")
        return { version: "0.40.26", size: 199141603 };
      if (command === "runtime_upgrade")
        return { source: "managed", owner: 4, version: "0.40.26" };
      return [];
    });
    render(<App />);
    await screen.findByText("Connected");
    openSettings();
    expect(
      vi.mocked(invoke).mock.calls.some(([c]) => c === "runtime_check"),
    ).toBe(false);
    fireEvent.click(
      screen.getByRole("button", { name: "Check for engine updates" }),
    );
    await screen.findByText(/0.40.26.*189.9 MiB/);
    fireEvent.click(screen.getByRole("button", { name: "Update engine" }));
    expect(
      vi.mocked(invoke).mock.calls.some(([c]) => c === "runtime_upgrade"),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
    await screen.findByText("Ollama 0.40.26");
    expect(invoke).toHaveBeenCalledWith(
      "runtime_upgrade",
      expect.objectContaining({ owner: 3, version: "0.40.26" }),
    );
    expect(await readChat("saved")).toEqual(turns);
    expect(localStorage.getItem("lokvyn.density")).toBe("compact");
  });

  it.each([
    [
      "updateRolledBack",
      "Update failed. The previous engine is running again.",
    ],
    [
      "updateRecovery",
      "Automatic recovery failed. Check the local service, then start the previous engine from Settings.",
    ],
    ["runtimeCancelled", "Update cancelled. The existing engine is unchanged."],
    ["runtimeNetwork", "Download interrupted. Check your network and retry."],
  ])("explains %s after probing the active service", async (error, message) => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection")
        return { source: "managed", owner: 3, version: "0.40.25" };
      if (command === "runtime_check")
        return { version: "0.40.26", size: 199141603 };
      if (command === "runtime_upgrade") throw error;
      if (command === "runtime_control") return null;
      if (command === "ollama_probe") {
        if (error === "updateRecovery") throw "offline";
        if (error === "runtimeNetwork") throw { source: "managed", owner: 5 };
        return { source: "managed", owner: 5, version: "0.40.25" };
      }
      return [];
    });
    render(<App />);
    await screen.findByText("Connected");
    openSettings();
    fireEvent.click(
      screen.getByRole("button", { name: "Check for engine updates" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Update engine" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
    expect(await screen.findByText(message)).toBeTruthy();
    if (error === "updateRecovery")
      expect(screen.getByRole("button", { name: "Start Ollama" })).toBeTruthy();
    else if (error === "runtimeNetwork") {
      expect(screen.getByText("Unavailable")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Start Ollama" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Check for engine updates" }),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Restart Ollama" }),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Stop Ollama" }));
      expect(invoke).toHaveBeenCalledWith("runtime_control", {
        owner: 5,
        restart: false,
      });
      await screen.findByRole("button", { name: "Start Ollama" });
    } else expect(screen.getByText("Ollama 0.40.25")).toBeTruthy();
  });

  it.each([
    [
      "runtimeNetwork",
      "Unable to check for updates. Check your connection and retry.",
    ],
    [
      "updateRateLimit",
      "GitHub’s update check limit was reached. Try again later.",
    ],
    [
      "updateIncompatible",
      "This release is outside the supported stable engine series.",
    ],
  ])(
    "reports %s during automatic checks and never auto-installs",
    async (error, message) => {
      localStorage.setItem("lokvyn.engineChecks", "true");
      vi.mocked(invoke).mockImplementation(async (command) => {
        if (command === "ollama_connection")
          return { source: "managed", owner: 8, version: "0.40.25" };
        if (command === "runtime_check") throw error;
        return [];
      });
      render(<App />);
      await screen.findByText("Connected");
      openSettings();
      await screen.findByText(message);
      expect(
        vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "runtime_check"),
      ).toHaveLength(1);
      expect(
        vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "runtime_upgrade"),
      ).toBe(false);
    },
  );
  it("tracks external stops and restarts in Settings without starting Ollama or reloading unchanged inventories", async () => {
    vi.useFakeTimers();
    let version: string | null = "0.1.0";
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_connection") return "0.1.0";
      if (command === "ollama_probe") {
        if (!version) throw new Error("offline");
        return version;
      }
      return [];
    });
    await act(async () => {
      render(<App />);
    });
    openSettings();
    vi.mocked(invoke).mockClear();
    const tick = () => act(() => vi.advanceTimersByTimeAsync(5000));
    await tick();
    expect(invoke).toHaveBeenCalledWith("ollama_probe");
    expect(invoke).toHaveBeenCalledTimes(1);
    version = null;
    await tick();
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(screen.getByText("Disconnected")).toBeTruthy();
    expect(screen.queryByText("Version 0.1.0")).toBeNull();
    version = "0.2.0";
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getByText("Ollama 0.2.0")).toBeTruthy();
    expect(screen.getByText("Version 0.2.0")).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("ollama_models");
    expect(invoke).toHaveBeenCalledWith("ollama_running_models");
    expect(invoke).not.toHaveBeenCalledWith("ollama_connection");
  });

  it("skips hidden and overlapping probes and ignores stale results after a manual check", async () => {
    vi.useFakeTimers();
    await act(async () => {
      render(<App />);
    });
    openSettings();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      vi.mocked(invoke).mockClear();
      await act(() => vi.advanceTimersByTimeAsync(10000));
      expect(invoke).not.toHaveBeenCalled();
      hidden.mockReturnValue(false);
      let finish!: (value: string) => void;
      vi.mocked(invoke).mockReturnValueOnce(
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
      );
      document.dispatchEvent(new Event("visibilitychange"));
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Connected")).toBeTruthy();
      vi.mocked(invoke).mockResolvedValueOnce("0.3.0");
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Test connection" }),
        );
      });
      await act(async () => finish("0.1.0"));
      expect(screen.getByText("Version 0.3.0")).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Navigate to Downloads" }),
      );
      vi.mocked(invoke).mockClear();
      window.dispatchEvent(new Event("focus"));
      await act(() => vi.advanceTimersByTimeAsync(10000));
      expect(invoke).not.toHaveBeenCalledWith("ollama_probe");
    } finally {
      hidden.mockRestore();
    }
  });

  it("opens the selected startup page on restart including the lazy Chat view", async () => {
    const { unmount } = render(<App />);
    await screen.findByText("Connected");
    openSettings();
    select("Startup page", "Chat");
    expect(
      screen.getByRole("heading", { name: "Settings", level: 1 }),
    ).toBeTruthy();
    unmount();
    render(<App />);
    expect(
      screen.getByRole("heading", { name: "Chat", level: 1 }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: "Send message" }),
    ).toBeTruthy();
  });
  it("uses the saved polling interval only in Running models and can turn it off", async () => {
    const { unmount } = render(<App />);
    await screen.findByText("Connected");
    openSettings();
    select("Startup page", "Running models");
    select("Running models refresh", "10 seconds");
    unmount();
    vi.useFakeTimers();
    await act(async () => {
      render(<App />);
    });
    expect(screen.getByText("No models running")).toBeTruthy();
    expect(screen.getByText("Updates every 10 seconds")).toBeTruthy();
    const polls = () =>
      vi
        .mocked(invoke)
        .mock.calls.filter(([name]) => name === "ollama_running_models").length;
    const initial = polls();
    await act(() => vi.advanceTimersByTimeAsync(9999));
    expect(polls()).toBe(initial);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(polls()).toBe(initial + 1);
    openSettings();
    select("Running models refresh", "Manual");
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Navigate to Running models" }),
      );
    });
    const count = polls();
    expect(screen.getByText("Manual refresh")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(60000));
    expect(polls()).toBe(count);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Refresh models" }));
    });
    expect(polls()).toBeGreaterThan(count);
  });
  it("checks without launching a service, honors disabled startup on retry and allows one manual start", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "ollama_probe") throw "private failure";
      if (command === "ollama_connection") return "0.2.0";
      return [];
    });
    const { unmount } = render(<App />);
    await screen.findByText("Connected");
    openSettings();
    fireEvent.click(
      screen.getByRole("switch", { name: "Start Ollama automatically" }),
    );
    expect(invoke).not.toHaveBeenCalledWith("ollama_probe");
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText("Disconnected")).toBeTruthy();
    expect(screen.queryByText("private failure")).toBeNull();
    unmount();
    vi.mocked(invoke).mockClear();
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry connection" }),
    );
    await screen.findByText("Disconnected");
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).not.toHaveBeenCalledWith("ollama_connection");
    openSettings();
    fireEvent.click(screen.getByRole("button", { name: "Start Ollama" }));
    await screen.findByText("Connected");
    expect(invoke).toHaveBeenCalledWith("ollama_connection");
    expect(
      screen.getByRole("switch", {
        name: "Start Ollama automatically",
        checked: false,
      }),
    ).toBeTruthy();
  });
  it("updates the version after a read-only check and prevents overlapping checks", async () => {
    render(<App />);
    await screen.findByText("Connected");
    openSettings();
    let done!: (s: string) => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise((resolve) => {
        done = resolve;
      }),
    );
    const test = screen.getByRole<HTMLButtonElement>("button", {
      name: "Test connection",
    });
    fireEvent.click(test);
    expect(test.disabled).toBe(true);
    expect(invoke).toHaveBeenCalledWith("ollama_probe");
    await act(async () => done("1.2.9"));
    expect(screen.getByText("Version 1.2.9")).toBeTruthy();
    expect(screen.getByText(/Last check.*[0-9]+ ms/)).toBeTruthy();
    expect(test.disabled).toBe(false);
  });
  it("restores only preferences after confirmation and preserves unrelated data", async () => {
    localStorage.setItem("lokvyn.other", "keep");
    const { unmount } = render(<App />);
    await screen.findByText("Connected");
    openSettings();
    select("Startup page", "Downloads");
    fireEvent.click(screen.getByRole("radio", { name: "Compact" }));
    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByRole("radio", { name: "Compact", checked: true }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore defaults" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm reset" }));
    expect(
      screen.getByRole("radio", { name: "Standard", checked: true }),
    ).toBeTruthy();
    expect(localStorage.getItem("lokvyn.other")).toBe("keep");
    unmount();
    render(<App />);
    expect(
      await screen.findByRole("heading", {
        name: "Installed models",
        level: 1,
      }),
    ).toBeTruthy();
  });
  it("rejects unknown preference values and warns if changes cannot persist", async () => {
    localStorage.setItem("lokvyn.startPage", "bad");
    localStorage.setItem("lokvyn.runtimeRefresh", "-1");
    render(<App />);
    await screen.findByText("Connected");
    expect(
      screen.getByRole("heading", { name: "Installed models", level: 1 }),
    ).toBeTruthy();
    openSettings();
    expect(
      screen.getByRole("combobox", { name: "Running models refresh" })
        .textContent,
    ).toBe("5 seconds");
    vi.stubGlobal("localStorage", undefined);
    select("Startup page", "Downloads");
    expect(screen.getByRole("alert").textContent).toMatch(/this session/);
    expect(
      screen.getByRole("combobox", { name: "Startup page" }).textContent,
    ).toBe("Downloads");
  });
});
