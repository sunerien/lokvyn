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

For a test build on GitHub, choose **Actions → macOS release → Run workflow**. A manual run on any ref, including a tag, produces the `Lokvyn-macOS-arm64` Actions artifact for seven days. It does not read Apple credentials or create a GitHub Release. Artifact visibility follows repository access.

## Configure public distribution

Before the first release, restrict creation, modification and deletion of `v*` tags to trusted maintainers using a repository ruleset. Protect `main` and review changes to the workflow and build scripts. The workflow uses the built-in GitHub token. Only the publish job requests write access to repository contents.

Signing is independent of the release channel. The same rules apply to stable and prerelease tags.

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

## Write release notes

Commit the release body as `docs/release-notes/<tag>.md` before tagging. Use the exact tag, including the leading `v` and any prerelease suffix. For example, `v0.1.0` uses [v0.1.0.md](release-notes/v0.1.0.md), while `v0.1.0-rc.1` uses `docs/release-notes/v0.1.0-rc.1.md`.

If the matching file is absent, GitHub generates the notes. If it exists, the workflow checks its SHA-256 digest against the copy fetched from the tagged commit. Empty files, failed downloads and mismatches stop publication. Keep signing warnings out of the Markdown. The workflow adds the warning to ad hoc builds for either source of release notes.

## Publish a release

1. Update the same version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`. Refresh both lockfiles. Keep the existing bundle identifier unless a data migration is planned.
2. Merge the reviewed changes and wait for the push CI run on that exact `main` commit to pass. Test a preview on a clean Mac, including first launch, missing Ollama, connection, downloads, chat and restart.
3. Only when ready to publish, push a **new** tag matching the version with a `v` prefix on that commit. A tag such as `v0.1.0` creates a public release. Tags ending in `-alpha.N`, `-beta.N` or `-rc.N` create public prereleases that are excluded from Latest. Branch pushes, pull requests and manual builds do not publish.
4. The workflow verifies the DMG, mounts it read-only and checks the bundled app's version, arm64 architecture, signature integrity and expected signing identity. It applies the additional Developer ID checks above when configured. It generates and verifies a SHA-256 file, then checks the downloaded artifact against that file and rechecks the tag before creating a GitHub Release with the selected notes, the DMG and its checksum.
5. Download both files into the same directory, run `shasum -a 256 -c Lokvyn_*.dmg.sha256` and check installation and launch on a clean Mac.

If CI was pending or the signing configuration was incomplete, fix the problem and rerun the failed tag workflow. A manual dispatch only builds a preview. If an upload fails, inspect any draft and assets before retrying. Keep published tags and assets immutable and ship fixes under a new version.
