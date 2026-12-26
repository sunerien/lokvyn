export type InstalledModel = {
  name: string;
  digest?: string | null;
  size: number | null;
  modifiedAt: string | null;
  parameters?: string | null;
  quantization?: string | null;
};

export const initialFilters = { runtime: "all", sort: "updated" };
export type Filters = typeof initialFilters;
export function filterInstalled(
  models: InstalledModel[],
  loaded: Set<string> | null,
  search: string,
  filters: Filters,
) {
  const query = search.trim().toLowerCase();
  const results = models.filter((m) => {
    if (
      loaded &&
      filters.runtime !== "all" &&
      loaded.has(m.name) !== (filters.runtime === "loaded")
    )
      return false;
    return [m.name, m.parameters, m.quantization].some((text) =>
      text?.toLowerCase().includes(query),
    );
  });
  const date = (m: InstalledModel) => Date.parse(m.modifiedAt ?? "") || 0;
  return results.sort((a, b) => {
    if (filters.sort === "name")
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    if (filters.sort === "largest") return (b.size ?? -1) - (a.size ?? -1);
    if (filters.sort === "smallest")
      return (a.size ?? Infinity) - (b.size ?? Infinity);
    return date(b) - date(a);
  });
}
