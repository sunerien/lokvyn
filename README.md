# <img src="src-tauri/icons/128x128.png" alt="" width="40" height="40" align="center" /> Lokvyn

Lokvyn is a desktop GUI for local Ollama. You can discover and download models, search installed models by name, parameter count or quantization, and filter by running status. A single refresh updates both the installed list and the running status. Select a model to inspect its metadata and configuration, load or unload it, or manage its local name.

## Installation

Lokvyn targets **Apple Silicon Macs**. Install [Ollama](https://ollama.com/download/mac) separately to use models. The disk image contains only Lokvyn.

1. Download the `.dmg` and its matching `.dmg.sha256` file from the same [GitHub release](https://github.com/sunerien/lokvyn/releases). Keep both files in Downloads with their original names.
2. In Terminal, replace `0.1.0` below with the version you downloaded and run the following commands.

   ```sh
   cd ~/Downloads
   shasum -a 256 -c Lokvyn_0.1.0_aarch64.dmg.sha256
   ```

3. Continue only if the expected DMG filename is followed by `OK`. If verification fails, discard both files. A matching checksum confirms the download matches the published file. It cannot establish who published it or whether the app is safe.
4. Open the DMG, drag Lokvyn to Applications, eject the disk image and open Lokvyn from Applications.

**First launch on macOS.** Releases marked **ad hoc** have no Apple Developer ID signature or Apple notarization. Gatekeeper may block them. If the only warning is that Apple cannot verify the developer or app, proceed only if you trust the source and understand the risk. After the blocked launch, go to **System Settings → Privacy & Security** and use **Open Anyway** for Lokvyn if available. See [Apple’s guidance](https://support.apple.com/en-us/102445).

If macOS reports malware, damage or tampering, stop. Do not disable Gatekeeper or remove quarantine attributes.

## Using Lokvyn

Open a model in Chat or select one from the Chat toolbar. Chat supports installed local models that report text completion capability. Press Enter to send, or Shift + Enter for a new line. Replies render Markdown as they stream, including lists, headings, quotes, code blocks and tables. Copying a reply preserves the original Markdown. Links and image descriptions appear as text without loading external content. You can stop generation, retry an interrupted reply, or copy a response. Only completed turns are sent with your next message.

New chat starts a separate conversation. Open Chat history to search by title or model, continue a conversation, delete one chat or clear all chats. Each title comes from the first prompt. A chat is read-only when the original model is missing or its digest has changed. You can also read history while Ollama is offline.

Lokvyn saves each turn in the local webview’s IndexedDB when the reply finishes, stops or fails. Chat history survives app restarts in the same profile. Drafts stay in memory. If a write fails, Lokvyn warns that changes are available only for this session. Deletion requires confirmation and cannot be undone. Chat supports local text models only.

In API access, choose Ollama or OpenAI compatible and copy the base URL and model name into your client. List models works without a download. For text chat or embeddings, select a compatible local model and send a test request, or copy the cURL or Python example. Examples include the current input. Test requests do not enter Chat history. Lokvyn does not start a gateway or issue API keys.

Duplicating a model creates another name for the same weights. Renaming copies the model, verifies the new tag against the original digest, then removes the old tag. If the last step fails, both names may remain. Refresh the list before retrying. Unload a model before renaming or deleting it. Deletion requires confirmation.

The application connects only to `127.0.0.1:11434`. By default, when Ollama is installed and the service is not already running, Lokvyn starts `ollama serve` in the background without opening the Ollama GUI. An existing service is reused. If Ollama is unavailable, install it and retry from the application. The address is not configurable.

## Settings

- Choose English or Simplified Chinese and standard or compact spacing. Select the page to open on the next launch. The defaults are English, standard spacing and Installed models.
- Set the Running models refresh interval to 5, 10 or 30 seconds, or choose Manual to disable polling. Opening the page still refreshes the list.
- Test the local connection, check the service version and copy the base URL. A connection test only reads the Ollama version. Turn off automatic startup to make launch and retry read-only as well. If Ollama is offline, you can start it once from Settings. Changing the switch leaves a running service alone.
- Preferences are saved in this webview profile. Restore defaults asks for confirmation and resets only these preferences. It keeps downloaded models and chat history.

## Development

The initial development environment is macOS. Other operating systems and distribution formats are not yet confirmed or validated. Install Node.js 24, Rust and the macOS prerequisites described in the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), including Xcode Command Line Tools.

```sh
npm ci
npm run tauri dev
```

The desktop development command starts a local Vite server and opens the Tauri window. Ollama must be installed for model features; Lokvyn attempts to start its service automatically.

## Checks

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --locked
cargo clippy --manifest-path src-tauri/Cargo.toml --locked -- -D warnings
npm run tauri build
```

CI runs on pull requests and pushes to `main`. Each new PR update cancels the previous run for that PR. Ubuntu checks the workflows with actionlint, checks shell syntax, runs the frontend and release tests, and builds the frontend.

PRs limited to documentation and the [listed CI and release scripts](scripts/ci-scope.sh) skip macOS. Changes to the app, icons, dependencies or any unlisted path run the Rust checks and Tauri build on macOS, even in mixed PRs. Every push to `main` runs the full suite. The macOS job caches Cargo dependencies and their compiled artifacts for `src-tauri`.

The desktop job builds and verifies the app bundle. See [macOS packaging and releases](docs/releases.md) for DMG builds, preview artifacts, signing and tag-based releases.

With a local Ollama server running, verify the real connection separately:

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked connects_to_local_ollama -- --ignored
```

Read-only local-service integration checks:

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked -- --ignored
```

To manually verify model lifecycle controls, run `npm run tauri dev`, open an installed model's details, load it, refresh running status, then unload it and refresh again. Confirm the loaded state follows Ollama's `/api/ps` response. Loading uses Ollama's default keep-alive behavior and does not start or stop the Ollama service. These lifecycle actions change local model runtime state; perform this check only when it is safe to load and unload a model on the machine.
