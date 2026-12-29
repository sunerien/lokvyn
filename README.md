<div align="center">
  <img src="src-tauri/icons/128x128.png" width="88" height="88" alt="" />
  <h1>Lokvyn</h1>
  <p>A desktop app for Ollama on Mac. Compare models, manage downloads and chat locally.</p>
  <p>
    <a href="https://github.com/sunerien/lokvyn/releases/latest"><img src="https://img.shields.io/github/v/release/sunerien/lokvyn" alt="Latest release" /></a>
    <a href="https://github.com/sunerien/lokvyn/actions/workflows/ci.yml"><img src="https://github.com/sunerien/lokvyn/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI on main" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-blue" alt="Apache License 2.0" /></a>
  </p>
  <p><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>
  <p>
    <a href="#installation">Installation</a> ·
    <a href="#first-chat">First chat</a> ·
    <a href="#model-management">Models</a> ·
    <a href="#local-api">API</a> ·
    <a href="#development">Development</a>
  </p>
</div>

## Installation

**Apple Silicon Macs only.** The disk image contains only Lokvyn. **v0.1.0** requires [Ollama for macOS](https://ollama.com/download/mac) separately. Builds from this branch can set it up automatically on macOS 14 or later.

1. Open the [latest release](https://github.com/sunerien/lokvyn/releases/latest) and save both the `.dmg` and its matching `.dmg.sha256` file to **Downloads**. Keep the original filenames.
2. In Terminal, verify the download. For a different release, replace `0.1.0` with its version.

   ```sh
   cd ~/Downloads
   shasum -a 256 -c Lokvyn_0.1.0_aarch64.dmg.sha256
   ```

3. Check that the expected filename is followed by `OK` (for example, `Lokvyn_0.1.0_aarch64.dmg: OK`). Continue only if you trust the source. If verification fails, discard both files. The checksum confirms file integrity. It cannot verify the publisher or the safety of the app.
4. Open the DMG, drag **Lokvyn** to **Applications**, eject the disk image and open Lokvyn from Applications.

> [!IMPORTANT]
> **First launch on macOS.** The v0.1.0 build is ad hoc signed. It has no Apple Developer ID signature or Apple notarization. If macOS blocks the app, review [Apple’s guidance](https://support.apple.com/en-us/102445). If the only warning concerns an unverified app or developer and you trust the source and accept the risk, look for **Open Anyway** under **System Settings → Privacy & Security**.
>
> **Stop if macOS reports malware, damage or tampering.** Keep Gatekeeper enabled and leave quarantine attributes intact.

### First launch from a current build

Lokvyn reuses a local service or installed Ollama. If neither is available, it downloads the [official Ollama runtime](https://github.com/ollama/ollama/releases/tag/v0.40.26) from GitHub (about 190 MiB). Allow 1.3 GB of free space for setup. Lokvyn verifies the archive and Developer ID before activating it in your user account. It leaves system installations alone. Models download separately.

You can cancel and retry from **Settings → Start Ollama**. With automatic startup disabled, setup requires a manual start. Subsequent launches reuse the verified runtime offline. If port 11434 is occupied, check the service using it before retrying.

### Update Lokvyn

If you use v0.1.0, install the first updater-enabled stable DMG (planned for v0.2.0) once using the steps above. After that, open **Settings → Software Update** to check for stable releases. Ollama can be offline. Optional startup checks are off by default and only show a reminder.

Review the version, size and notes, then choose **Update now** or **Remind me later**. You can cancel until installation begins. Lokvyn verifies the signed archive, waits for active chats, API requests and downloads, then replaces the app and restarts. Your settings, conversations, models and Ollama installation stay in place.

If an update fails, retry from Settings. Run Lokvyn from a writable Applications folder with at least 512 MiB free. If the app fails to reopen, launch it manually or [reinstall the verified DMG](#installation). See [recovery instructions](docs/releases.md#restore-an-installation) for the previous app backup. Preview builds without an updater key require manual installation.

## First chat

1. Open **Settings → Test connection**. A successful check shows the local Ollama version.
2. In **Discover**, open a model by name. Try a small text model such as `qwen2.5:0.5b`. Compare the available versions and download one that fits your Mac. Skip this step if you already have a local text model.
3. Open **Chat**, select the model and ask “Suggest three names for a coffee shop.” Press **Enter**. The reply appears as the model generates it. Use **Shift + Enter** to insert a line break.

To check the connection without downloading a model, open **API access → List models → Send request**. An empty list is a valid response.

## Model management

| Task              | Where to go                                                                                                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Choose a version  | **Discover** shows the default version, download size and quantization. **Hardware fit** estimates memory and disk needs. Longer contexts and other apps can increase memory use.                                          |
| Manage a download | In **Downloads**, follow progress, pause, resume or cancel a transfer.                                                                                                                                                     |
| Inspect a model   | In **Installed models**, search by name, parameter count or quantization. Filter by running status and select a model to inspect its metadata and configuration. One refresh updates both the list and the running status. |
| Free memory       | In **Running models**, check memory and GPU memory usage. Choose **Unload** to release a model while keeping its files. Refresh manually or every 5, 10 or 30 seconds.                                                     |

Unload a model before renaming or deleting it. **Duplicate** adds another name for the same weights. **Rename** creates the new name, verifies its digest and removes the old name. If the last step fails, refresh before retrying because both names may remain. Deleting a model requires confirmation.

## Chat and history

**Chat** supports local models with text completion. Stop generation, retry an interrupted reply or copy the original Markdown. Headings, lists, quotes, code blocks and tables render as the reply streams. Links and image descriptions appear as text without loading external content. Only completed turns accompany your next message.

Choose **New chat** to start over. In **Chat history**, search by title or model and resume a conversation. The first prompt supplies the title. History remains readable when Ollama is offline. If a model is missing or its digest has changed, the original chat becomes read-only.

## Local API

In **API access**, select a protocol and copy the base URL and model name into your client.

| Protocol          | Base URL                    |
| ----------------- | --------------------------- |
| Ollama            | `http://127.0.0.1:11434`    |
| OpenAI compatible | `http://127.0.0.1:11434/v1` |

Select a compatible model to test text chat or embeddings. Copied cURL and Python examples include your current input, so review them before sharing. Test requests stay out of Chat history. Lokvyn uses Ollama’s existing service and does not start an API gateway or issue keys.

## Settings and local data

- **Appearance.** Choose English or Simplified Chinese, standard or compact spacing and a startup page. Defaults are English, standard spacing and **Installed models**. Set the running list to **Manual** to disable polling. Opening the page still refreshes it.
- **Connection.** Lokvyn reuses Ollama at `127.0.0.1:11434`. This address is fixed. By default, if Ollama is installed but offline, Lokvyn starts `ollama serve` in the background without opening the Ollama app. Disable **Start Ollama automatically** for read-only checks at launch and on retry. This leaves a running service alone.
- **Service controls.** Settings identifies a running external service, a system installation started by Lokvyn, or a managed runtime. Stop and restart are available only for processes started by this session. Finish requests and downloads before changing the service. Quitting Lokvyn stops its own child process and leaves external services running.
- **Engine updates.** In Settings, check the runtime source. Only **Managed by Lokvyn** offers updates, even if you also have a private copy on disk. Check manually or enable checks when opening Settings (off by default). Lokvyn checks the latest official Ollama release on GitHub and accepts stable 0.40.x patches. Review the size and release notes, then confirm the restart. You can cancel before activation. Lokvyn waits for active requests and downloads, tests the new service and restores the previous version if checks fail. Models and chats stay in place.
- **Network.** Chat and API tests use local Ollama. **Discover** sends search terms and filters to `ollama.com` and retrieves model details there. Downloading a model asks Ollama to fetch its files over the network.
- **Storage.** Lokvyn saves conversations in the current webview profile’s IndexedDB when a reply finishes, stops or fails. Drafts stay in memory. Deleting one or all conversations requires confirmation and cannot be undone. **Restore defaults** asks for confirmation and resets only the preferences in this profile. Models and history stay in place.

## Troubleshooting

| Symptom                      | What to check                                                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Ollama is offline            | In **Settings**, choose **Start Ollama**, then **Test connection**. The test only reads the service version.                               |
| A model is missing from Chat | Refresh **Installed models** and check that the model supports local text completion. An embedding-only model cannot answer a chat prompt. |
| A conversation is read-only  | Check the original model and its version. If you replaced the model, start a new chat with the installed version.                          |
| History could not be saved   | Changes may last only for this session. Copy any replies you need before closing Lokvyn.                                                   |

## Development

On macOS, install Node.js 24, Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), including Xcode Command Line Tools. Run these commands from the repository root.

```sh
npm ci
npm run tauri dev
```

This starts Vite and opens the Tauri window. Model features require Ollama. Other operating systems and packaging formats have not been validated.

### Checks

<details>
<summary>Frontend, Rust and desktop build</summary>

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

[CI](.github/workflows/ci.yml) runs on pull requests and pushes to `main`. New PR updates cancel earlier runs for the same PR. Ubuntu checks workflow and shell syntax, runs frontend and release tests and builds the frontend. PRs limited to documentation and [listed CI or release tooling](scripts/ci-scope.sh) skip macOS. Other PRs and every push to `main` run the Rust checks and build and verify the app bundle on macOS, with Cargo dependencies and compiled artifacts cached.

</details>

<details>
<summary>Local Ollama integration and model lifecycle</summary>

With Ollama running, use the first command for a connection check or the second for all read-only local integration checks.

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked connects_to_local_ollama -- --ignored
cargo test --manifest-path src-tauri/Cargo.toml --locked -- --ignored
```

For a manual lifecycle check, run `npm run tauri dev`, open an installed model, load it and refresh. Unload it and refresh again. Compare both states with Ollama’s `/api/ps`. This changes runtime state and uses Ollama’s default keep-alive behavior. It leaves the service running. Only do this when loading and unloading the model is safe.

</details>

See [macOS packaging and releases](docs/releases.md) for preview builds, signing and tag-based releases. When [reporting an issue](https://github.com/sunerien/lokvyn/issues/new), include your macOS and Ollama versions and steps to reproduce. Remove private prompts and credentials from logs.

## License

Lokvyn is licensed under the [Apache License 2.0](LICENSE). The [v0.1.0 release](https://github.com/sunerien/lokvyn/blob/v0.1.0/LICENSE) was distributed under GPLv3.
