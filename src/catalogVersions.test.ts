import { describe, expect, it } from "vitest";
import {
  isCloud,
  updateState,
  recommend,
  filterVersions,
  defaultFilters,
  formatDownloads,
} from "./catalogVersions";

const hardware = {
  memoryBytes: 16 * 1024 ** 3,
  diskBytes: 100 * 1024 ** 3,
  chip: "Apple M4",
};
const versions = [
  { tag: "cloud", downloadSize: null },
  { tag: "latest", downloadSize: "37GB" },
  { tag: "32b-q4_K_M", downloadSize: "20GB" },
  { tag: "8b-q4_K_M", downloadSize: "5GB" },
  { tag: "3b-q8_0", downloadSize: "3GB" },
];

describe("catalog versions", () => {
  it("separates cloud aliases from downloadable tags, even in mixed families", () => {
    expect(isCloud(versions[0])).toBe(true);
    expect(isCloud({ tag: "1214-cloud", downloadSize: null })).toBe(true);
    expect(isCloud({ tag: "cloudy-4b", downloadSize: "4GB" })).toBe(false);
    expect(isCloud({ tag: "latest", cloud: true, downloadSize: null })).toBe(
      true,
    );
  });
  it("matches all filters on one version, including parameter and precision hints from aliases", () => {
    const filters = {
      ...defaultFilters,
      fit: true,
      parameters: "8",
      precision: "4",
      size: "6",
    };
    expect(
      filterVersions(versions, filters, hardware, []).map((v) => v.tag),
    ).toEqual(["8b-q4_K_M"]);
    expect(
      filterVersions(versions, { ...filters, parameters: "3" }, hardware, []),
    ).toEqual([]);
    const alias = [
      { tag: "latest", downloadSize: "5GB", digest: "0123456789ab" },
      { ...versions[3], digest: "0123456789ab" },
    ];
    expect(filterVersions(alias, filters, hardware, [])).toHaveLength(2);
    expect(filterVersions(versions, filters, null, [])).toEqual([]);
  });
  it("prefers a viable default, skips unavailable tags and never recommends an unsafe size", () => {
    expect(recommend(versions, hardware, [])?.tag).toBe("8b-q4_K_M");
    expect(recommend(versions, hardware, ["8b-q4_K_M"])?.tag).toBe("3b-q8_0");
    expect(
      recommend(
        [...versions.slice(2), { tag: "latest", downloadSize: "2GB" }],
        hardware,
        [],
      )?.tag,
    ).toBe("latest");
    expect(recommend(versions.slice(0, 3), hardware, [])).toBeUndefined();
  });
  it("only compares a valid tag digest with a full local digest", () => {
    const remote = { tag: "4b", digest: "0123456789ab", downloadSize: "3GB" };
    expect(updateState(remote, "sha256:0123456789AB" + "a".repeat(52))).toBe(
      "current",
    );
    expect(updateState(remote, "0".repeat(64))).toBe("update");
    expect(updateState(remote, "short")).toBe("unknown");
    expect(updateState({ ...remote, digest: null }, "0".repeat(64))).toBe(
      "unknown",
    );
  });
  it("localizes counts without losing the English source", () => {
    expect(formatDownloads("2,203,314 downloads", "zh-CN")).toBe("220.3 万次");
    expect(formatDownloads("789 downloads", "zh-CN")).toBe("789 次");
    expect(formatDownloads("2,203,314 downloads", "en")).toBe(
      "2,203,314 downloads",
    );
  });
});
