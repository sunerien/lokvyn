import { Select } from "./FormControls";
import { translate, type Locale } from "./i18n";
import type { Filters } from "./installedInventory";

export function InstalledFilters({
  locale,
  filters,
  onChange,
  hasStatus,
}: {
  locale: Locale;
  filters: Filters;
  onChange: (v: Filters) => void;
  hasStatus: boolean;
}) {
  const t = (text: string) => translate(locale, text);
  return (
    <>
      <Select
        label={t("Runtime status")}
        value={hasStatus ? filters.runtime : "all"}
        disabled={!hasStatus}
        onChange={(runtime) => onChange({ ...filters, runtime })}
        options={[
          { value: "all", label: t("All statuses") },
          { value: "loaded", label: t("Running only") },
          { value: "idle", label: t("Not loaded") },
        ]}
      />
      <Select
        label={t("Sort by")}
        value={filters.sort}
        onChange={(sort) => onChange({ ...filters, sort })}
        options={[
          { value: "updated", label: t("Recently updated") },
          { value: "name", label: t("Name A–Z") },
          { value: "largest", label: t("Largest first") },
          { value: "smallest", label: t("Smallest first") },
        ]}
      />
    </>
  );
}
