# Lokvyn

Lokvyn is a desktop GUI focused on local Ollama. It checks the connection, lists installed and running models with refresh and retry, shows available model sizes and update times, displays read-only model metadata and configuration, and loads or unloads installed models in Ollama memory. The Tauri workspace also supports browsing and caching the Ollama catalog, choosing parameter and quantization variants, and downloading models with progress, pause, resume, and cancellation. Chat, API access, and model rename, duplicate, and deletion have preview interfaces.

The Ollama service connection uses `127.0.0.1:11434`. The Tauri model catalog fetches public metadata from `https://ollama.com`. When Ollama is installed and the service is not already running, Lokvyn starts `ollama serve` in the background without opening the Ollama GUI. An existing service is reused. If Ollama is unavailable, install it and retry from the application. The address is not configurable.

In the Tauri workspace Settings, choose English or Simplified Chinese. The interface updates immediately and remembers the selection on this computer using the webview's local storage. English is the initial default. Model names and Ollama configuration values retain their original content. Settings and the status bar show the application version from Tauri metadata, separately from the connected Ollama server version.

## Development

The validated development platform is macOS. Other operating systems and distribution formats are not yet confirmed or validated. Install Node.js 24, Rust and the macOS prerequisites described in the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), including Xcode Command Line Tools.

```sh
npm ci
npm run tauri dev
```

The desktop development command starts a local Vite server and opens the Tauri window. Ollama must be installed for model features; Lokvyn attempts to start its service automatically.

## CPUI native entry

An opt-in Rust-native frontend is available alongside the Tauri workspace. It shares the bounded Ollama HTTP transport, CLI startup, parsers, and load/unload operations. After installing Rust and the macOS prerequisites above, run from the repository root:

```sh
cargo run --manifest-path src-tauri/Cargo.toml --no-default-features --features native --bin lokvyn-cpui
```

With Node.js and dependencies installed, `npm run cpui` runs the same command. `npm run tauri dev` opens the Tauri workspace. Cargo's default entry is Tauri, and CPUI dependencies are enabled through the `native` feature.

The native window currently uses Simplified Chinese and provides installed/running lists, search, refresh, file sizes, modification times, and per-model load/unload feedback. Operations run off the UI thread and reconcile with Ollama before completing. Connection failures retain the last successful list and pending outcomes for an explicit refresh retry.

The next migration slices cover native model discovery, downloads, chat, API access, settings, and distribution. Native GUI launch, visual acceptance, and real-model lifecycle acceptance are performed separately. Automated native checks use local HTTP fixtures and state-transition tests.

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
cargo test --manifest-path src-tauri/Cargo.toml --locked --no-default-features --features native
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --no-default-features --features native --all-targets -- -D warnings
cargo build --manifest-path src-tauri/Cargo.toml --locked --no-default-features --features native --bin lokvyn-cpui
```

CI runs these checks on macOS. Bundling and release distribution are not configured yet. See [the architecture draft](docs/architecture.md) for current boundaries and outstanding decisions.

With a local Ollama server running, verify the real connection separately:

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked connects_to_local_ollama -- --ignored
```

Read-only local-service integration checks:

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked -- --ignored
```

To manually verify model lifecycle controls, run `npm run tauri dev`, open an installed model's details, load it, refresh running status, then unload it and refresh again. Confirm the loaded state follows Ollama's `/api/ps` response. Loading uses Ollama's default keep-alive behavior and does not start or stop the Ollama service. These lifecycle actions change local model runtime state; perform this check only when it is safe to load and unload a model on the machine.
