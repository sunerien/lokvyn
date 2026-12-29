import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { env, stdout } from "node:process";

export function releaseMode(event, ref, versions) {
  const [version] = versions;
  if (!version || versions.some((v) => v !== version)) {
    throw new Error("Inconsistent release versions: " + versions.join(", "));
  }
  if (event === "workflow_dispatch") return "preview";
  const valid =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-(alpha|beta|rc)\.(0|[1-9]\d*))?$/;
  if (
    event !== "push" ||
    ref !== "refs/tags/v" + version ||
    !valid.test(version)
  ) {
    throw new Error("Expected a version tag matching v" + version);
  }
  return version.includes("-") ? "prerelease" : "stable";
}

export function releaseNotesDigest(tag, directory = "docs/release-notes") {
  const path = join(directory, tag + ".md");
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return "generated";
  if (!file.isFile()) throw new Error(`Expected a regular file at ${path}`);
  const body = readFileSync(path);
  if (!body.toString("utf8").trim())
    throw new Error(`Release notes are empty: ${path}`);
  return createHash("sha256").update(body).digest("hex");
}

if (import.meta.main) {
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const lock = json("package-lock.json");
  const metadata = execFileSync(
    "cargo",
    [
      "metadata",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--format-version",
      "1",
      "--no-deps",
      "--locked",
    ],
    { encoding: "utf8" },
  );
  const versions = [
    json("src-tauri/tauri.conf.json").version,
    json("package.json").version,
    lock.version,
    lock.packages[""].version,
    JSON.parse(metadata).packages.find((pkg) => pkg.name === "lokvyn").version,
  ];
  const mode = releaseMode(env.GITHUB_EVENT_NAME, env.GITHUB_REF, versions);
  stdout.write("mode=" + mode + "\n");
  if (mode !== "preview") {
    stdout.write("notes=" + releaseNotesDigest("v" + versions[0]) + "\n");
  }
}
