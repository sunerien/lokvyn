// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { releaseMode, releaseNotesDigest } from "./release.mjs";

function notesDir() {
  const dir = mkdtempSync(join(tmpdir(), "lokvyn-notes-"));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  return dir;
}

it.each(["v0.1.0", "v0.1.0-rc.1"])(
  "selects the exact Markdown bytes for %s",
  (tag) => {
    const dir = notesDir();
    const body = "# Lokvyn\n\n**Try it** — `$HOME`\n";
    writeFileSync(join(dir, tag + ".md"), body);
    expect(releaseNotesDigest(tag, dir)).toBe(
      createHash("sha256").update(body).digest("hex"),
    );
  },
);

it("uses generated notes when only another version exists", () => {
  const dir = notesDir();
  writeFileSync(join(dir, "v0.1.0.md"), "Stable");
  expect(releaseNotesDigest("v0.1.0-rc.1", dir)).toBe("generated");
});

it("rejects blank notes and non-file entries", () => {
  const dir = notesDir();
  writeFileSync(join(dir, "v0.1.0.md"), " \n\t");
  mkdirSync(join(dir, "v0.2.0.md"));
  expect(() => releaseNotesDigest("v0.1.0", dir)).toThrow(/empty/);
  expect(() => releaseNotesDigest("v0.2.0", dir)).toThrow(/regular file/);
});

it("keeps manual runs in preview even when dispatched on a release tag", () => {
  expect(releaseMode("workflow_dispatch", "refs/tags/v1.2.3", ["1.2.3"])).toBe(
    "preview",
  );
});

it.each([
  ["1.2.3", "stable"],
  ["0.1.0-alpha.1", "prerelease"],
  ["0.1.0-beta.2", "prerelease"],
  ["1.2.3-rc.1", "prerelease"],
])("classifies matching v%s tags", (version, mode) => {
  expect(releaseMode("push", "refs/tags/v" + version, [version, version])).toBe(
    mode,
  );
});

it.each([
  ["pull_request", "refs/tags/v1.2.3", "1.2.3"],
  ["push", "refs/heads/v1.2.3", "1.2.3"],
  ["push", "refs/tags/v1.2.3", "1.2.4"],
  ["push", "refs/tags/v1.2", "1.2"],
  ["push", "refs/tags/v01.2.3", "01.2.3"],
  ["push", "refs/tags/v1.2.3-rc", "1.2.3-rc"],
  ["push", "refs/tags/v1.2.3-beta.01", "1.2.3-beta.01"],
])("rejects %s %s for version %s", (event, ref, version) => {
  expect(() => releaseMode(event, ref, [version])).toThrow();
});

it("rejects drift between the application and package versions", () => {
  expect(() =>
    releaseMode("push", "refs/tags/v1.2.3", ["1.2.3", "1.2.2"]),
  ).toThrow();
});
