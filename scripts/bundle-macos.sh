#!/bin/bash
# Tag builds only. Manual previews run without Apple secrets.
set -euo pipefail

keys=(APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID)
missing=()
for key in "${keys[@]}"; do
  if [[ -z "${!key:-}" ]]; then
    missing+=("$key")
  fi
done

if (( ${#missing[@]} == ${#keys[@]} )); then
  # Actions supplies empty strings for absent secrets. Let Tauri use signingIdentity "-".
  unset "${keys[@]}"
  signing=adhoc
elif (( ${#missing[@]} > 0 )); then
  echo "::error::Incomplete Apple signing configuration. Missing ${missing[*]}" >&2
  exit 1
else
  signing=developer-id
fi

npm run tauri -- bundle --ci
echo "signing=$signing" >> "$GITHUB_OUTPUT"
