// @vitest-environment node
import { spawnSync } from "node:child_process";
import { it, expect } from "vitest";
import { manifest } from "./update-manifest.mjs";
const fixture = {
  version: "0.2.1",
  notes: "Improvements",
  size: 123456,
  signature: "signed-by-tauri\n",
};
it("publishes a version-pinned Apple Silicon download and inline signature", () => {
  expect(manifest(fixture)).toEqual({
    version: "0.2.1",
    notes: "Improvements",
    platforms: {
      "darwin-aarch64": {
        size: 123456,
        url: "https://github.com/sunerien/lokvyn/releases/download/v0.2.1/Lokvyn.app.tar.gz",
        signature: "signed-by-tauri",
      },
    },
  });
});
it.each([
  { version: "0.2.1-rc.1" },
  { version: "0.2.1+debug" },
  { version: "01.2.1" },
  { signature: " " },
  { size: 0 },
  { size: 300000000 },
])("rejects invalid or non-stable input %j", (changes) => {
  expect(() => manifest({ ...fixture, ...changes })).toThrow();
});

it.each([
  ["workflow_dispatch", "v0.2.1"],
  ["push", "v0.2.1-rc.1"],
  ["push", "v0.2.1"],
])(
  "blocks signing without release credentials or a stable push %s %s",
  (event, tag) => {
    const run = spawnSync("bash", ["scripts/sign-update.sh"], {
      env: {
        GITHUB_EVENT_NAME: event,
        GITHUB_REF: "refs/tags/" + tag,
        GITHUB_REF_NAME: tag,
      },
      encoding: "utf8",
    });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain(
      tag === "v0.2.1" && event === "push"
        ? "LOKVYN_UPDATER_PUBLIC_KEY"
        : "Expected a stable release tag",
    );
  },
);
