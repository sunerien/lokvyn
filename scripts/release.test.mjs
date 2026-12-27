// @vitest-environment node
import { expect, it } from "vitest";
import { releaseMode } from "./release.mjs";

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
