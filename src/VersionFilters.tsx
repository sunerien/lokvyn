import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { Select } from "./FormControls";
import {
  defaultFilters,
  type VersionFilters as Filters,
} from "./catalogVersions";
import { translate, type Locale } from "./i18n";

export default function VersionFilters({
  value,
  onChange,
  locale,
}: {
  value: Filters;
  onChange: (filters: Filters) => void;
  locale: Locale;
}) {
  const t = (s: string) => translate(locale, s);
  const [open, setOpen] = useState(false);
  const count = [value.size, value.parameters, value.precision].filter(
    Boolean,
  ).length;
  function field(
    key: "size" | "parameters" | "precision",
    label: string,
    choices: string[][],
  ) {
    return (
      <Select
        label={t(label)}
        value={value[key]}
        onChange={(next) => onChange({ ...value, [key]: next })}
        options={[
          { value: "", label: t(label) },
          ...choices.map(([id, text]) => ({ value: id, label: t(text) })),
        ]}
      />
    );
  }
  return (
    <div className="version-filters">
      <div className="filter-options">
        <label>
          <input
            type="checkbox"
            checked={value.fit}
            onChange={(e) => onChange({ ...value, fit: e.target.checked })}
          />
          {t("Runs on this Mac")}
        </label>
        <button
          type="button"
          className="text-button more-filters"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <SlidersHorizontal size={14} />
          {t("Version filters")}
          {count > 0 && " (" + count + ")"}
        </button>
        {(count > 0 || value.fit) && (
          <button
            type="button"
            className="text-button"
            onClick={() => onChange(defaultFilters)}
          >
            {t("Reset filters")}
          </button>
        )}
      </div>
      {open && (
        <div className="version-fields">
          {field("size", "All download sizes", [
            ["2", "≤ 2 GB"],
            ["6", "≤ 6 GB"],
            ["10", "≤ 10 GB"],
            ["20", "≤ 20 GB"],
            ["over", "> 20 GB"],
          ])}
          {field("parameters", "All parameters", [
            ["3", "≤ 3B"],
            ["8", "≤ 8B"],
            ["14", "≤ 14B"],
            ["32", "≤ 32B"],
            ["over", "> 32B"],
          ])}
          {field("precision", "All precisions", [
            ...["2", "3", "4", "5", "6", "8", "16", "32"].map((n) => [
              n,
              n + (locale === "zh-CN" ? " 位" : " bit"),
            ]),
            ["unknown", "Not tagged"],
          ])}
          <small>
            {t(
              "Parameters and precision use version tags. Size ranges use the upper bound.",
            )}
          </small>
        </div>
      )}
    </div>
  );
}
