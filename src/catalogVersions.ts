import {
  assessFit,
  parseCatalogSizeValues,
  type Hardware,
} from "./fitEstimate";
import type { Locale } from "./i18n";
import type { ModelVersion } from "./ModelVersionDialog";

export function isCloud(v: ModelVersion) {
  return v.cloud === true || /(?:^|-)cloud$/i.test(v.tag);
}

export function updateState(v: ModelVersion, local?: string | null) {
  const digest = local?.replace(/^sha256:/i, "").toLowerCase();
  if (
    isCloud(v) ||
    !digest ||
    !/^[a-f0-9]{64}$/.test(digest) ||
    !v.digest ||
    !/^(?:[a-f0-9]{12}|[a-f0-9]{64})$/i.test(v.digest)
  )
    return "unknown";
  return digest.startsWith(v.digest.toLowerCase()) ? "current" : "update";
}

export function tagPrecision(tag: string) {
  return tag
    .match(
      /(?:^|-)((?:i?q[0-9]+|tq[0-9]+)(?:_[a-z0-9]+)*|(?:nv|mx)?fp[0-9]+|bf16|f16|f32|int[48])(?:-|$)/i,
    )?.[1]
    .toUpperCase();
}
function parameters(tag: string) {
  const m = tag.match(/(?:^|-)e?(\d+(?:\.\d+)?)([bm])(?:-|$)/i);
  return m ? Number(m[1]) / (m[2].toLowerCase() === "m" ? 1000 : 1) : undefined;
}

export const defaultFilters = {
  fit: false,
  size: "",
  parameters: "",
  precision: "",
};
export type VersionFilters = typeof defaultFilters;

export function filterVersions(
  versions: ModelVersion[],
  filters: VersionFilters,
  hardware: Hardware | null | undefined,
  installed: string[],
) {
  // Aliases such as latest can share a manifest with an explicit parameter tag.
  const aliases = new Map<
    string,
    { parameters?: number; precision?: string }
  >();
  for (const v of versions) {
    if (!v.digest) continue;
    const hints = aliases.get(v.digest) ?? {};
    hints.parameters ??= parameters(v.tag);
    hints.precision ??= tagPrecision(v.tag);
    aliases.set(v.digest, hints);
  }
  return versions.filter((v) => {
    if (isCloud(v)) return false;
    if (
      filters.fit &&
      assessFit(v.downloadSize, hardware, installed.includes(v.tag)).tone !==
        "good"
    )
      return false;
    if (filters.size) {
      const bytes = parseCatalogSizeValues(v.downloadSize).at(-1)?.bytes;
      if (
        !bytes ||
        (filters.size === "over"
          ? bytes <= 20e9
          : bytes > Number(filters.size) * 1e9)
      )
        return false;
    }
    const hints = v.digest ? aliases.get(v.digest) : undefined;
    if (filters.parameters) {
      const count = parameters(v.tag) ?? hints?.parameters;
      if (
        !count ||
        (filters.parameters === "over"
          ? count <= 32
          : count > Number(filters.parameters))
      )
        return false;
    }
    if (filters.precision) {
      const bits = (tagPrecision(v.tag) ?? hints?.precision)?.match(/\d+/)?.[0];
      if ((bits ?? "unknown") !== filters.precision) return false;
    }
    return true;
  });
}

export function recommend(
  versions: ModelVersion[],
  hardware: Hardware | null | undefined,
  installed: string[],
) {
  if (!hardware) return;
  // Favor the publisher's default if it fits. Otherwise prefer a larger
  // parameter class with a smaller download as a tie breaker.
  const fits = versions.filter(
    (v) =>
      !isCloud(v) &&
      !installed.includes(v.tag) &&
      assessFit(v.downloadSize, hardware).tone === "good",
  );
  return (
    fits.find((v) => v.tag === "latest") ??
    fits.sort(
      (a, b) =>
        (parameters(b.tag) ?? 0) - (parameters(a.tag) ?? 0) ||
        parseCatalogSizeValues(a.downloadSize).at(-1)!.bytes -
          parseCatalogSizeValues(b.downloadSize).at(-1)!.bytes,
    )[0]
  );
}

export function formatDownloads(value: string | null, locale: Locale) {
  if (locale !== "zh-CN" || !value) return value;
  const m = value.match(/^([\d,.]+)\s*([kmb]?)\s*(?:downloads?|pulls?)?$/i);
  if (!m) return value;
  const count =
    Number(m[1].replaceAll(",", "")) *
    1000 ** " KMB".indexOf(m[2].toUpperCase());
  if (!Number.isFinite(count)) return value;
  if (count >= 1e8) return Number((count / 1e8).toFixed(1)) + " 亿次";
  if (count >= 1e4) return Number((count / 1e4).toFixed(1)) + " 万次";
  return count.toLocaleString("zh-CN") + " 次";
}
