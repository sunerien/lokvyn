// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const keys = [
  "APPLE_CERTIFICATE",
  "APPLE_CERTIFICATE_PASSWORD",
  "APPLE_SIGNING_IDENTITY",
  "APPLE_ID",
  "APPLE_PASSWORD",
  "APPLE_TEAM_ID",
];

// Exercise the tag step with synthetic inputs and no access to the real bundler.
function bundle(configured, exitCode = 0) {
  const dir = mkdtempSync(join(tmpdir(), "lokvyn-signing-"));
  const output = join(dir, "output");
  try {
    writeFileSync(output, "");
    const env = {
      GITHUB_OUTPUT: output,
      PATH: "",
      EXIT_CODE: String(exitCode),
    };
    for (const key of keys)
      env[key] = configured.includes(key) ? "fixture" : "";
    const result = spawnSync(
      "/bin/bash",
      [
        "-ec",
        'npm() { echo "$* ${!APPLE_@}"; return "$EXIT_CODE"; }\nsource ./bundle-macos.sh',
      ],
      { env, cwd: import.meta.dirname, encoding: "utf8" },
    );
    return { ...result, output: readFileSync(output, "utf8").trim() };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

it("removes empty Apple variables before ad hoc bundling", () => {
  const result = bundle([]);
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe("run tauri -- bundle --ci");
  expect(result.output).toBe("signing=adhoc");
});

it.each(keys)("rejects a missing %s before bundling", (missing) => {
  const result = bundle(keys.filter((key) => key !== missing));
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(missing);
  expect(result.stderr).not.toContain("fixture");
  expect(result.stdout).toBe("");
  expect(result.output).toBe("");
});

it("keeps all credentials for Developer ID signing and notarization", () => {
  const result = bundle(keys);
  expect(result.status).toBe(0);
  for (const key of keys) expect(result.stdout).toContain(key);
  expect(result.output).toBe("signing=developer-id");
});

it("never retries a failed signed bundle as ad hoc", () => {
  const result = bundle(keys, 7);
  expect(result.status).toBe(7);
  expect(result.stdout.match(/run tauri/g)).toHaveLength(1);
  expect(result.output).toBe("");
});
