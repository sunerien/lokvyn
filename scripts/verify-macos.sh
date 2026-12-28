#!/bin/bash
# Run from the repository root after bundling on Apple Silicon.
set -euo pipefail

case "${1:-}" in
  preview|adhoc|developer-id) mode=$1 ;;
  *) echo "Usage: bash scripts/verify-macos.sh preview|adhoc|developer-id" >&2; exit 2 ;;
esac

version=$(node -p "require('./src-tauri/tauri.conf.json').version")
cd src-tauri/target/release/bundle/dmg
image="Lokvyn_${version}_aarch64.dmg"
hdiutil verify "$image"
mount=$(mktemp -d)
trap 'rmdir "$mount"' EXIT
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$image"
trap 'hdiutil detach "$mount" && rmdir "$mount"' EXIT

app="$mount/Lokvyn.app"
codesign --verify --deep --strict --verbose=2 "$app"
lipo "$app/Contents/MacOS/lokvyn" -verify_arch arm64
test "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" = "$version"
if [[ $mode == developer-id ]]; then
  if ! codesign -dv --verbose=4 "$app" 2>&1 | grep '^Authority=Developer ID Application:'; then
    echo "Expected a Developer ID Application signature." >&2
    exit 1
  fi
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose "$app"
else
  codesign -dv --verbose=4 "$app" 2>&1 | grep '^Signature=adhoc$'
fi

shasum -a 256 "$image" > "$image.sha256"
shasum -a 256 -c "$image.sha256"
