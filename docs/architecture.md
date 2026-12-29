# Lokvyn Architecture Draft

**Status: Proposed MVP decision for review.** This document records the current implementation and the selected initial product boundary for review in [Issue #1](https://github.com/Weiki886/lokvyn/issues/1). The implementation remains Ollama-focused; this decision does not authorize a generic provider framework.

## Product Boundary

The current application can detect a local Ollama service, list installed models, refresh the list, display selected model metadata and read-only configuration, and load or unload installed models in memory. Loaded state comes from Ollama's running-model list and can change outside the app or after Ollama's keep-alive timeout.

On Apple Silicon, a missing local installation can trigger a managed runtime download. Rust pins the official Darwin archive and digest, restricts extraction to a temporary directory inside application data, checks Developer ID signatures and activates the verified directory by rename. A failed probe alone cannot authorize a download. Manual connection tests never start a process or request setup.

Managed updates read the latest stable Ollama release from the GitHub API and restrict it to the tested patch series. The backend resolves the exact version again after confirmation and checks the official asset URL, size, digest and Developer ID. The running service stays available during staging. The switch requires exclusive access and the same managed child instance. Only after the new process reports the expected version and lists models does an atomic marker select it for subsequent launches. The previous directory is retained. A failed recovery leaves the original selection and both copies available for inspection and retry.

The application connects to Ollama at `127.0.0.1:11434`. Chat uses installed local models with text completion support. Conversations are scoped to a model name and digest. If the original model is unavailable, saved messages remain readable offline. Drafts live in memory until exit. Other model services and configurable service addresses remain outside this implementation.

The MVP target is macOS. The [release workflow](releases.md) packages an Apple Silicon DMG and checks the app inside it. Windows and Linux are not MVP targets.

## Technology Decisions

| Area | Current choice | Rationale and boundary |
| --- | --- | --- |
| Desktop shell | Tauri 2 with Rust | Provides the native window and a Rust-owned local-service request boundary. |
| User interface | React and TypeScript | Owns presentation, navigation, and transient loading, success, empty, and error states. |
| Persistence | Webview local storage for preferences and IndexedDB for chat history and catalog data | A separate chat database keeps history independent of catalog cache expiry. The list loads summaries, and opening a conversation reads its turns. |
| Build and checks | npm, Vite, TypeScript, Vitest, Cargo | Lockfiles and macOS CI are in place; the documented commands are listed in the README. |

These are the choices reflected by the merged implementation and the selected MVP boundary. Changes to product scope or target platforms require a separate review.

## Current Responsibilities and Data Flow

1. The React UI invokes Tauri commands and renders the returned connection version, installed models, running models, and available details. UI state is transient; Ollama responses are the source of truth.
2. Rust owns all Ollama HTTP requests. The current commands call `GET /api/version`, `GET /api/tags`, `GET /api/ps`, and `POST /api/show` on the fixed loopback address. For text chat, Rust verifies the installed tag, digest and local completion capability before posting the conversation to `/api/chat`. A request-specific Tauri channel streams reply text. Cancelling drops the pending HTTP operation.
3. The Rust layer validates expected response fields and maps request failures to a generic unavailable error. Read-only details include model metadata, parameters, template, system prompt, and bounded scalar model-info fields; absent or out-of-bound fields are omitted.
4. The UI distinguishes connection failure from an empty model list, supports retry and refresh, reconciles each lifecycle action against `/api/ps`, and allows navigation between the list and a selected model's details.

The current request flow is:

`User action -> React state -> Tauri IPC command -> Rust HTTP client -> local Ollama -> validated response -> React state`

The Rust client disables proxy use and redirects, uses a three-second request timeout for routine reads and a ten-minute bounded timeout for model lifecycle requests, and bounds response bodies (4 KiB for the version response, 1 MiB for running-model status, 64 KiB for lifecycle responses, and 4 MiB for model-list and detail responses). These limits are implementation facts and should be revisited if supported Ollama responses require different bounds.

## Security and Privacy

- Requests are restricted in application code to the loopback Ollama endpoint; the address is not user-configurable. Do not add remote targets or address overrides without product and security review.
- No Ollama request is made directly from the webview. The Rust layer validates service data, disables redirects and proxies, applies time and response-size bounds, and returns only the fields required by the UI.
- The current Tauri configuration declares a restrictive content security policy. Any new webview capability or network destination must be justified and covered by review and tests.
- Model names and service responses are untrusted input. Do not log model content, credentials, or sensitive user data. The current application does not add telemetry or send data to third parties.
- Lokvyn stores chat summaries and messages in the local webview profile without application-level encryption. Writes and confirmed deletions use one transaction for both stores. Errors exclude message contents. Chat limits the combined input text and the reply to 1 MiB each.

## Validation Strategy

- Keep routine frontend and Rust tests independent of a running Ollama service by using controlled responses.
- Cover connection success and failure, timeouts, rejected redirects, response-size limits, malformed payloads, empty model lists, refresh, lifecycle request outcomes, running-state reconciliation, missing detail fields, and detail failures.
- The ignored Rust integration tests check connection, installed models, running models, and model details against a real local Ollama service. Record the service version and platform when running them.
- Manually verify load, `/api/ps` state, unload, and refreshed state in the native Tauri app only when changing local model runtime state is safe. Keep this evidence separate from browser tests and read-only integration tests.
- Treat frontend unit tests, Rust tests, Tauri builds, native-window checks, and real-service checks as separate evidence. A successful web build does not prove that native IPC or a packaged application works.
- CI currently runs the repository checks and a Tauri build on macOS. It does not establish support for other operating systems or distribution formats.

## MVP Decisions

The original MVP proposal predates the current chat and model management features.

- **Included:** connection status and retry; installed-model listing and refresh; per-model loaded status and load/unload controls; read-only model metadata and configuration; loading, empty, and failure feedback.
- **Excluded:** chat, model download or deletion, conversation history, settings persistence, configurable or remote Ollama addresses, other model services, and a generic provider framework.
- **Target:** macOS for MVP development and validation. This is not a claim of Windows or Linux support.
- **Distribution:** build locally or use a manual workflow for testing. Public release builds require Developer ID signing and Apple notarization.
- **Storage:** the original proposal relied on transient UI state. See the current persistence choices above.
- **Network boundary:** Rust makes bounded requests to `127.0.0.1:11434`; do not add remote targets or address overrides without a new product and security review.

## Remaining Validation

- Automated browser tests do not exercise Tauri IPC. Native app startup and mocked command tests do not replace manually checking lifecycle controls and configuration in the Tauri window on macOS.
- Real-service integration tests require a running local Ollama instance and must be recorded separately from CI and unit-test results.
- Revisit the deferred scope only when a concrete requirement is raised; future service integrations must be designed from that requirement rather than anticipated in the current code.

Issues #1 and #2 can be closed when this MVP boundary and the architecture are accepted through review. Remaining validation items do not expand the product scope.
