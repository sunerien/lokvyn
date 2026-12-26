import { describe, expect, it } from "vitest";
import { assessFit } from "./fitEstimate";

const GiB = 1024 ** 3;
const mac = { memoryBytes: 16 * GiB, diskBytes: 80 * GiB, chip: "Apple M4" };
describe("hardware fit", () => {
  it("budgets runtime and OS memory separately without double-counting unified memory", () => {
    expect(assessFit("5.2GB", mac)).toMatchObject({
      verdict: "Likely to run",
      sizeBytes: 5200000000,
      memoryBytes: 5200000000 + GiB,
    });
    expect(assessFit("12GB", mac).verdict).toBe("Tight on memory");
    expect(assessFit("37GB", mac).verdict).toBe("Likely insufficient memory");
    expect(assessFit("900MB", mac).sizeBytes).toBe(900000000);
    expect(assessFit("1TB", mac).sizeBytes).toBe(1e12);
  });
  it("checks free space separately and skips storage for installed versions", () => {
    const full = { ...mac, diskBytes: 0 };
    expect(assessFit("3GB", full).verdict).toBe("Low disk space");
    expect(assessFit("3GB", full, true).verdict).toBe("Likely to run");
    expect(assessFit("3GB", { ...mac, diskBytes: null }).verdict).toBe(
      "Disk space unknown",
    );
    expect(assessFit("3GB", { ...mac, memoryBytes: null }).verdict).toBe(
      "Memory unknown",
    );
  });
  it("uses the high end of a range and flags mixed outcomes", () => {
    expect(assessFit("2GB – 4GB", mac)).toMatchObject({
      ranged: true,
      sizeBytes: 4000000000,
      verdict: "Likely to run",
    });
    expect(assessFit("8GB - 37GB", mac).verdict).toBe("Depends on size");
    expect(assessFit("37GB - 114GB", mac).verdict).toBe(
      "Likely insufficient memory",
    );
  });
  it("does not guess from parameter counts or invalid sizes", () => {
    for (const value of [
      undefined,
      null,
      "",
      "7b",
      "0GB",
      "-1GB",
      "7GB - ?",
      "8GB - 2GB",
      "1.0.1GB",
      "99GBjunk",
    ])
      expect(assessFit(value, mac).verdict).toBe("Size unknown");
  });
});
