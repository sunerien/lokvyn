import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type Hardware = {
  memoryBytes: number | null;
  diskBytes: number | null;
  chip: string | null;
};

export function useHardware(enabled = true) {
  const [hardware, setHardware] = useState<Hardware | null>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void invoke<Hardware | null>("local_hardware")
      .then((result) => {
        if (!active) return;
        const memory = result?.memoryBytes;
        const disk = result?.diskBytes;
        setHardware({
          memoryBytes:
            memory && Number.isSafeInteger(memory) && memory > 0
              ? memory
              : null,
          diskBytes:
            disk != null && Number.isSafeInteger(disk) && disk >= 0
              ? disk
              : null,
          chip: result?.chip ?? null,
        });
      })
      .catch(() => {
        if (active) setHardware(null);
      });
    return () => {
      active = false;
    };
  }, [enabled]);
  return hardware;
}

// Catalog sizes are decimal. Physical memory and the reserve use binary units.
export function parseCatalogSizeValues(value: string | null | undefined) {
  const parts = value?.trim().split(/\s+[-–—]\s+/) ?? [];
  if (parts.length > 2) return [];
  const sizes = [];
  for (const part of parts) {
    const match = /^(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB|B)$/.exec(part);
    if (!match) return [];
    const unit = match[2];
    const bytes = Math.round(
      Number(match[1]) * 1000 ** ["B", "KB", "MB", "GB", "TB"].indexOf(unit),
    );
    if (
      !Number.isSafeInteger(bytes) ||
      bytes <= 0 ||
      (sizes.length && bytes < sizes[0].bytes)
    )
      return [];
    sizes.push({ bytes, label: match[1] + unit });
  }
  return sizes;
}

const GiB = 1024 ** 3;
const systemReserve = 3 * GiB;

// A short-context planning estimate, not an Ollama allocation measurement.
// Quantization is already reflected in the published file size.
function memoryEstimate(bytes: number) {
  return bytes + Math.max(GiB, Math.ceil(bytes * 0.2));
}

const advice = {
  "Likely insufficient memory":
    "Try a smaller or more heavily quantized version.",
  "Low disk space": "Free up space or choose a smaller download.",
  "Tight on memory": "Close other apps and keep the context short.",
  "Size unknown": "No reliable download size is available for this version.",
  "Depends on size": "Allow for the upper end of the size range.",
  "Hardware unavailable":
    "Check memory and storage manually before downloading.",
  "Disk space unknown": "Check the free space on your model drive.",
  "Memory unknown": "Check your computer’s memory before downloading.",
  "Likely to run": "Longer contexts and other apps can increase memory use.",
  "Checking hardware…": "",
};

type Verdict = keyof typeof advice;

function verdictFor(
  bytes: number,
  hardware: Hardware,
  installed: boolean,
): Verdict {
  const { memoryBytes, diskBytes } = hardware;
  const estimate = memoryEstimate(bytes);
  if (memoryBytes !== null && estimate > memoryBytes)
    return "Likely insufficient memory";
  if (!installed && diskBytes !== null && bytes > diskBytes)
    return "Low disk space";
  if (memoryBytes === null) return "Memory unknown";
  if (estimate + systemReserve > memoryBytes) return "Tight on memory";
  if (!installed && diskBytes === null) return "Disk space unknown";
  return "Likely to run";
}

export function assessFit(
  size: string | null | undefined,
  hardware: Hardware | null | undefined,
  installed = false,
) {
  const sizes = parseCatalogSizeValues(size);
  const sizeBytes = sizes.at(-1)?.bytes;
  const ranged = sizes.length === 2;
  function verdict(): Verdict {
    if (hardware === undefined) return "Checking hardware…";
    if (!sizeBytes) return "Size unknown";
    if (
      !hardware ||
      (hardware.memoryBytes === null && hardware.diskBytes === null)
    )
      return "Hardware unavailable";
    const upper = verdictFor(sizeBytes, hardware, installed);
    return ranged && verdictFor(sizes[0].bytes, hardware, installed) !== upper
      ? "Depends on size"
      : upper;
  }
  const result = verdict();
  const tone =
    result === "Likely to run"
      ? "good"
      : result === "Likely insufficient memory" || result === "Low disk space"
        ? "poor"
        : result === "Tight on memory" || result === "Depends on size"
          ? "caution"
          : "unknown";
  return {
    verdict: result,
    advice: advice[result],
    tone,
    ranged,
    sizeBytes,
    memoryBytes: sizeBytes ? memoryEstimate(sizeBytes) : undefined,
  };
}
