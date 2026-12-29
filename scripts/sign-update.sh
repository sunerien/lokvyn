#!/bin/bash
# Sign only the verified, version-matched Apple Silicon application.
set -euo pipefail

if [[ $GITHUB_EVENT_NAME != push || $GITHUB_REF != "refs/tags/$GITHUB_REF_NAME" || ! $GITHUB_REF_NAME =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Expected a stable release tag" >&2
  exit 1
fi
: "${LOKVYN_UPDATER_PUBLIC_KEY:?}" "${TAURI_SIGNING_PRIVATE_KEY:?}" "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:?}"
bundle=${LOKVYN_BUNDLE_DIR:-src-tauri/target/release/bundle/macos}
app="$bundle/Lokvyn.app"
version=${GITHUB_REF_NAME#v}
test "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" = "$version"
codesign --verify --deep --strict "$app"
lipo "$app/Contents/MacOS/lokvyn" -verify_arch arm64

mkdir -p "$LOKVYN_UPDATE_DIR"
archive="$LOKVYN_UPDATE_DIR/Lokvyn.app.tar.gz"
COPYFILE_DISABLE=1 /usr/bin/tar -czf "$archive" -C "$bundle" Lokvyn.app
node_modules/.bin/tauri signer sign --app-version "$version" "$archive" >/dev/null
