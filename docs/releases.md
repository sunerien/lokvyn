# macOS packaging and releases

Lokvyn targets Apple Silicon Macs. The app uses a separately installed Ollama service. The DMG contains Lokvyn and does not include Ollama or model files.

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

Configure these Actions secrets for [Tauri macOS signing](https://v2.tauri.app/distribute/sign/macos/). Keep private keys and passwords out of project files.

| Secret                       | Value                                                                                                     |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- |
| `APPLE_CERTIFICATE`          | Base64-encoded Developer ID Application certificate and private key exported as a password-protected .p12 |
| `APPLE_CERTIFICATE_PASSWORD` | Password for that .p12                                                                                    |
| `APPLE_SIGNING_IDENTITY`     | Full Developer ID Application identity matching the certificate                                           |
| `APPLE_ID`                   | Apple account email for notarization                                                                      |
| `APPLE_PASSWORD`             | App-specific password for that account                                                                    |
| `APPLE_TEAM_ID`              | Apple Developer team ID                                                                                   |

## Publish a release

1. Update the same version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`. Refresh both lockfiles. Keep the existing bundle identifier unless a data migration is planned.
2. Merge the reviewed changes and wait for the push CI run on that exact `main` commit to pass. Test a preview on a clean Mac, including first launch, missing Ollama, connection, downloads, chat and restart.
3. Only when ready to publish, push a **new** tag matching the version with a `v` prefix on that commit. A tag such as `v0.1.0` creates a public release. Tags ending in `-alpha.N`, `-beta.N` or `-rc.N` create public prereleases that are excluded from Latest. Branch pushes, pull requests and manual builds do not publish.
4. The workflow builds the app, signs and notarizes it, verifies the mounted DMG and checks the app's version, architecture, signature, stapled ticket and Gatekeeper assessment. It checks the SHA-256 file and tag again before creating a GitHub Release with generated notes, the DMG and its checksum.
5. Download both files into the same directory, run `shasum -a 256 -c Lokvyn_*.dmg.sha256` and check installation and launch on a clean Mac.

If CI was pending or credentials were missing, fix the problem and rerun the failed tag workflow. A manual dispatch only builds a preview. If an upload fails, inspect any draft and assets before retrying. Keep published tags and assets immutable and ship fixes under a new version.
