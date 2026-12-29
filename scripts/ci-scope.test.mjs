// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

function repository() {
  const cwd = mkdtempSync(join(tmpdir(), "lokvyn-scope-"));
  onTestFinished(() => rmSync(cwd, { recursive: true }));
  const options = {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
    env: { PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null" },
  };
  const git = (...args) => execFileSync("git", args, options).trim();
  git("init", "-q");
  git("config", "user.name", "CI fixture");
  git("config", "user.email", "ci@example.invalid");
  function commit(...paths) {
    for (const path of paths) {
      mkdirSync(join(cwd, dirname(path)), { recursive: true });
      writeFileSync(join(cwd, path), path);
    }
    git("add", "-A");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  }
  const base = commit("src/original.ts");
  function scope(head, event = "pull_request") {
    return execFileSync("bash", [join(import.meta.dirname, "ci-scope.sh")], {
      ...options,
      env: {
        ...options.env,
        GITHUB_EVENT_NAME: event,
        BASE_SHA: base,
        HEAD_SHA: head,
      },
    }).trim();
  }
  return { cwd, commit, scope };
}

it("skips desktop for documentation PRs but always runs it on main", () => {
  const { commit, scope } = repository();
  const head = commit("README.md", "docs/release-notes/v0.1.0.md");
  expect(scope(head)).toBe("desktop=false");
  expect(scope(head, "push")).toBe("desktop=true");
});

it("handles release workflows, scripts, tests and docs together on Linux", () => {
  const { commit, scope } = repository();
  const head = commit(
    ".github/workflows/release.yml",
    "scripts/release.mjs",
    "scripts/release.test.mjs",
    "scripts/bundle-macos.sh",
    "scripts/bundle-macos.test.mjs",
    "scripts/verify-macos.sh",
    "docs/releases.md",
  );
  expect(scope(head)).toBe("desktop=false");
});

it.each([
  "src/App.tsx",
  "src-tauri/src/main.rs",
  "src-tauri/tauri.conf.json",
  "app-icon.png",
  "src-tauri/icons/icon.icns",
  "package.json",
  "package-lock.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
  "scripts/new-build.sh",
])("keeps desktop for %s even when the last commit only edits docs", (path) => {
  const { commit, scope } = repository();
  commit(path);
  expect(scope(commit("README.md"))).toBe("desktop=true");
});

it("counts the original path when a source file moves into docs", () => {
  const { cwd, commit, scope } = repository();
  mkdirSync(join(cwd, "docs"));
  renameSync(join(cwd, "src/original.ts"), join(cwd, "docs/example.md"));
  expect(scope(commit())).toBe("desktop=true");
});

it("keeps desktop when the comparison is unavailable", () => {
  expect(repository().scope("missing")).toBe("desktop=true");
});
