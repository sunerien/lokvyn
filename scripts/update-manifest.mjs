import { Buffer } from "node:buffer";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "node:process";
import { releaseMode } from "./release.mjs";

export function manifest({ version, signature, size, notes }) {
  if (
    releaseMode("push", "refs/tags/v" + version, [version]) !== "stable" ||
    !signature.trim() ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > 256 * 1024 * 1024
  ) {
    throw new Error("Invalid stable updater package");
  }
  return {
    version,
    notes,
    platforms: {
      "darwin-aarch64": {
        url: `https://github.com/sunerien/lokvyn/releases/download/v${version}/Lokvyn.app.tar.gz`,
        signature: signature.trim(),
        size,
      },
    },
  };
}

if (import.meta.main) {
  const version = env.GITHUB_REF_NAME.slice(1);
  if (
    releaseMode(env.GITHUB_EVENT_NAME, env.GITHUB_REF, [version]) !== "stable"
  )
    throw new Error("Expected a stable release tag");
  const directory = env.LOKVYN_UPDATE_DIR;
  const archive = join(directory, "Lokvyn.app.tar.gz");
  const data = manifest({
    version,
    signature: readFileSync(archive + ".sig", "utf8"),
    size: statSync(archive).size,
    notes:
      env.NOTES === "generated"
        ? ""
        : readFileSync(`docs/release-notes/v${version}.md`, "utf8"),
  });
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > 1024 * 1024)
    throw new Error("Update manifest exceeds the client limit");
  writeFileSync(join(directory, "latest.json"), body);
}
