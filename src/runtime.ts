import { Channel, invoke } from "@tauri-apps/api/core";
export type Setup =
  | { phase: "download"; received: number; total: number }
  | { phase: "verify" | "starting" | "prepare" };

const messages: Record<string, string> = {
  runtimeCancelled: "Setup cancelled. Retry when you’re ready.",
  runtimePort: "Port 11434 is in use. Check the local service before retrying.",
  runtimePlatform:
    "Automatic setup requires an Apple Silicon Mac with macOS 14 or later.",
  runtimeInvalid:
    "Ollama verification failed. Check the download or reinstall the runtime.",
  runtimeLaunch:
    "Ollama could not start. Check macOS Privacy & Security and retry.",
  runtimeBusy: "Setup is already in progress. Try again when it finishes.",
  runtimeNetwork: "Download interrupted. Check your network and retry.",
  runtimeSpace: "Not enough space. Free at least 1.3 GB and retry.",
  runtimeStorage:
    "Cannot write the runtime. Check available space and folder permissions.",
};
export function setupError(error: unknown) {
  return typeof error === "string" && Object.hasOwn(messages, error)
    ? messages[error]
    : undefined;
}

export async function installRuntime(report: (step: Setup) => void) {
  report({ phase: "prepare" });
  const progress = new Channel<Setup>();
  progress.onmessage = report;
  await invoke("runtime_install", { progress });
  report({ phase: "starting" });
}
