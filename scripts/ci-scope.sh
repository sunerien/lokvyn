#!/bin/bash
set -euo pipefail

# Only skip macOS when the entire PR is covered by the Linux checks.
# Keep both sides of renames and default to a full build on diff errors.
desktop=true
if [[ $GITHUB_EVENT_NAME == pull_request && -n ${BASE_SHA:-} && -n ${HEAD_SHA:-} ]]; then
  if git diff --quiet --no-renames "$BASE_SHA...$HEAD_SHA" -- . \
    ':(exclude,glob)*.md' ':(exclude)docs/' \
    ':(exclude).github/workflows/ci.yml' ':(exclude).github/workflows/release.yml' \
    ':(exclude)scripts/ci-scope.sh' ':(exclude)scripts/ci-scope.test.mjs' \
    ':(exclude)scripts/release.mjs' ':(exclude)scripts/release.test.mjs' \
    ':(exclude)scripts/bundle-macos.sh' ':(exclude)scripts/bundle-macos.test.mjs' \
    ':(exclude)scripts/verify-macos.sh'; then
    desktop=false
  fi
fi
echo "desktop=$desktop"
