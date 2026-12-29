# macOS packaging and releases

Lokvyn targets Apple Silicon Macs. The app can reuse an installed Ollama service or download a verified runtime into per-user storage on first use. The DMG contains Lokvyn and does not include Ollama or model files.

## Test a build without publishing

On an Apple Silicon Mac, install the [development prerequisites](../README.md#development) and run these commands from the project root with no Apple signing credentials in the environment.

```sh
npm ci
npm run tauri -- build --ci
bash scripts/verify-macos.sh preview
```

Find the app in `src-tauri/target/release/bundle/macos/` and the DMG and its SHA-256 file in `src-tauri/target/release/bundle/dmg/`. The default ad hoc signature lets you check local bundle integrity. Gatekeeper may block a downloaded preview.

For a test build on GitHub, choose **Actions → macOS release → Run workflow**. A manual run on any ref, including a tag, produces the `Lokvyn-macOS-arm64` Actions artifact for seven days. It has no updater key, reads no signing secrets and cannot publish a release or an update. Artifact visibility follows repository access.

## Configure public distribution

Before the first release, restrict creation, modification and deletion of `v*` tags to trusted maintainers using a repository ruleset. Protect `main` and review changes to the workflow and build scripts. The workflow uses the built-in GitHub token. Only the publish job requests write access to repository contents.

Apple signing is independent of the release channel. The same rules apply to stable and prerelease tags.

- **No Apple secrets** — Tauri uses the ad hoc identity `-`. The workflow checks for an ad hoc signature and adds a warning and [installation instructions](../README.md#installation) to the release notes. Apple has not notarized this build. Gatekeeper may block it.
- **All six secrets** — The workflow requires a Developer ID Application signature, a stapled notarization ticket and a successful Gatekeeper assessment. A failed signing or verification step stops the release.
- **Partial configuration** — The workflow stops before bundling and names the missing secrets. It never retries a failed Developer ID build with ad hoc signing.

To use [Tauri macOS signing](https://v2.tauri.app/distribute/sign/macos/), configure all six Actions secrets below before tagging. Keep private keys and passwords out of project files. Removing all six secrets returns future tag builds to ad hoc signing.

| Secret                       | Value                                                                                                     |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- |
| `APPLE_CERTIFICATE`          | Base64-encoded Developer ID Application certificate and private key exported as a password-protected .p12 |
| `APPLE_CERTIFICATE_PASSWORD` | Password for that .p12                                                                                    |
| `APPLE_SIGNING_IDENTITY`     | Full Developer ID Application identity matching the certificate                                           |
| `APPLE_ID`                   | Apple account email for notarization                                                                      |
| `APPLE_PASSWORD`             | App-specific password for that account                                                                    |
| `APPLE_TEAM_ID`              | Apple Developer team ID                                                                                   |

## Configure stable app updates

The first updater-enabled stable DMG is planned for v0.2.0. Users of v0.1.0 must install that DMG once. Keep the bundle identifier unchanged so that settings and chat history remain accessible. After migration, **Settings → Software Update** checks the stable GitHub Releases feed independently of Ollama. Startup checks are opt-in. Installation always requires confirmation.

Before the first stable tag, generate a password-protected [Tauri updater key pair](https://v2.tauri.app/plugin/updater/) on a trusted machine outside the working tree. Use the interactive signer and a unique passphrase. Store the public key file contents in the Actions variable `LOKVYN_UPDATER_PUBLIC_KEY`. Store the private key file contents and passphrase in separate Actions secrets named `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Restrict access to trusted release maintainers. Only the stable tag signing step receives these secrets. Keep both keys and the passphrase out of commits, logs and build artifacts, apart from the public key compiled into the app.

Keep an encrypted offline backup of the private key and a separate recoverable copy of the passphrase. Verify a test signature against the original public key before relying on a restored backup. Keep the public key stable across releases. If the private key is lost without a backup or suspected compromised, suspend publication, revoke access to the old secrets and distribute a verified DMG with a new trust key through a trusted channel. Existing clients cannot safely switch to an unrelated key through the feed.

Updater signatures authenticate the archive and its version independently of the Apple identity. Stable builds require matching keys even for ad hoc distribution. Previews and prereleases have no updater credentials. Apple signing and Gatekeeper rules still apply.

### Exercise the updater locally

Use a disposable key pair, a separate bundle identifier and two increasing test versions. Keep the same test identifier across both builds. In a private test copy, route the two fetches to a loopback fixture serving the manifest and archive. Leave the production URLs in the manifest and keep version and signature checks enabled. Never ship fixture routing or credentials.

1. Build both apps with the test public key. Run `bash scripts/sign-update.sh` locally with the test secrets, `LOKVYN_BUNDLE_DIR` pointing to the newer app's parent, an absolute temporary `LOKVYN_UPDATE_DIR`, and simulated stable push metadata matching the newer version. Run `node scripts/update-manifest.mjs` with the same tag metadata and `NOTES=generated` for a fixture without release notes.
2. Verify the archive with `cargo test --locked --manifest-path src-tauri/Cargo.toml -- --ignored --exact app_update::tests::signed_release_artifacts` using the same public key and output directory. This also tests tampered bytes. No Git tags or GitHub uploads are needed.
3. Seed a test chat and change a setting. Defer, retry and cancel an update. Confirm a new attempt waits for active work. Check the version, data and a second update check after relaunch. Exercise an unavailable feed, invalid metadata, incomplete download, bad signature, low space, an unwritable install and a failed relaunch.

## Restore an installation

A failed check, cancelled download or invalid signature leaves the installed app in place. Retry from Settings after resolving the problem. Run the app from a writable Applications folder, outside the DMG, with at least 512 MiB available for staging and backup. macOS may ask for permission to replace the app. If you cannot authorize the change, ask an administrator to install the verified DMG.

Before replacement Lokvyn saves one previous app at `~/Library/Application Support/io.github.weiki886.lokvyn/Lokvyn-previous.zip`. If relaunch fails, first try opening Lokvyn from Applications. If needed, quit the app and follow the [verified DMG installation steps](../README.md#installation). For offline recovery, extract the trusted local backup into a separate folder, check `codesign --verify --deep --strict Lokvyn.app` there and restore that copy to Applications only if you trust its origin. The backup contains the app only. Leave user data and Ollama directories untouched. Ad hoc signing does not establish publisher identity. Keep Gatekeeper enabled and stop if macOS reports damage, malware or tampering.

## Write release notes

Commit the release body as `docs/release-notes/<tag>.md` before tagging. Use the exact tag, including the leading `v` and any prerelease suffix. For example, `v0.1.0` uses [v0.1.0.md](release-notes/v0.1.0.md), while `v0.1.0-rc.1` uses `docs/release-notes/v0.1.0-rc.1.md`.

If the matching file is absent, GitHub generates the notes. If it exists, the workflow checks its SHA-256 digest against the copy fetched from the tagged commit. Empty files, failed downloads and mismatches stop publication. Keep signing warnings out of the Markdown. The workflow adds the warning to ad hoc builds for either source of release notes.

## Publish a release

1. Update the same version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`. Refresh both lockfiles. Keep the existing bundle identifier unless a data migration is planned.
2. Merge the reviewed changes and wait for the push CI run on that exact `main` commit to pass. Test a preview on a clean Mac, including first launch, missing Ollama, connection, downloads, chat and restart.
3. Only when ready to publish, push a **new** tag matching the version with a `v` prefix on that commit. A tag such as `v0.1.0` creates a public release. Tags ending in `-alpha.N`, `-beta.N` or `-rc.N` create public prereleases that are excluded from Latest. Branch pushes, pull requests and manual builds do not publish.
4. The workflow verifies the DMG, mounts it read-only and checks the bundled app's version, arm64 architecture, signature integrity and expected signing identity. It applies the additional Developer ID checks above when configured. It generates and verifies a SHA-256 file, then checks the downloaded artifact against that file and rechecks the tag before creating a GitHub Release with the selected notes, the DMG and its checksum.
5. Stable tags additionally package `Lokvyn.app.tar.gz`, its detached `.sig` and `latest.json` for `darwin-aarch64`. The workflow verifies the signature against the build key, checks the transferred artifacts, stages a draft and includes generated notes when necessary. It checks all five uploaded asset digests and the tag commit before publishing. The client reads [the latest stable manifest](https://github.com/sunerien/lokvyn/releases/latest/download/latest.json) and accepts only a newer stable version with a matching release URL. A failed check leaves the feed unchanged. Inspect any draft before retrying.
6. Download the DMG and its checksum into the same directory, run `shasum -a 256 -c Lokvyn_*.dmg.sha256` and check installation and launch on a clean Mac.

If CI was pending or the signing configuration was incomplete, fix the problem and rerun the failed tag workflow. A manual dispatch only builds a preview. If an upload fails, inspect any draft and assets before retrying. Keep published tags and assets immutable and ship fixes under a new version.
