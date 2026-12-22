import type { TransferColumn, TransferTable } from "../../../shared/data-transfer";

export function exactMappingSuggestions(headers: string[], table: TransferTable): Record<string, string> {
  const result: Record<string, string> = {};
  const writable = table.columns.filter(column => column.writable);
  const customerImageFields = table.name === "customer_products"
    ? new Set(["cliche_front_design", "cliche_back_design"])
    : new Set<string>();
  const canonicalByHeader = new Map<string, string>();
  for (const header of headers) {
    const normalized = header.trim().toLocaleLowerCase();
    const canonical = writable.filter(column => column.name.trim().toLocaleLowerCase() === normalized);
    if (canonical.length === 1) canonicalByHeader.set(header, canonical[0].name);
  }
  // Canonical source identifiers win globally over a matching display label.
  const canonicalCounts = new Map<string, number>();
  for (const destination of canonicalByHeader.values()) canonicalCounts.set(destination, (canonicalCounts.get(destination) || 0) + 1);
  const claimed = new Set<string>();
  for (const [header, destination] of canonicalByHeader) {
    if (canonicalCounts.get(destination) === 1 && !customerImageFields.has(destination)) {
      result[header] = destination;
      claimed.add(destination);
    }
  }
  const labelCandidates = new Map<string, string[]>();
  for (const header of headers) {
    if (canonicalByHeader.has(header)) continue;
    const normalized = header.trim().toLocaleLowerCase();
    const labels = writable.filter(column =>
      [column.labelAr, column.labelEn].some(candidate => candidate.trim().toLocaleLowerCase() === normalized),
    );
    if (labels.length === 1 && !customerImageFields.has(labels[0].name) && !canonicalCounts.has(labels[0].name) && !claimed.has(labels[0].name)) {
      const sources = labelCandidates.get(labels[0].name) || [];
      sources.push(header);
      labelCandidates.set(labels[0].name, sources);
    }
  }
  for (const [destination, sources] of labelCandidates) {
    if (sources.length === 1) {
      result[sources[0]] = destination;
      claimed.add(destination);
    }
  }
  return result;
}

// Reconcile cached/template bindings with this file and the current schema.
// Invalid destinations become an explicit skip, never a guessed replacement.
export function writableMappingColumns(
  headers: string[], table: TransferTable, columns: Record<string, string>,
): Record<string, string> {
  const sources = new Set(headers);
  const targets = new Set(table.columns.filter(column => column.writable).map(column => column.name));
  return Object.fromEntries(Object.entries(columns)
    .filter(([source]) => sources.has(source))
    .map(([source, target]) => [source, targets.has(target) ? target : ""]));
}

// Clearing is explicit and only meaningful for a writable mapped destination.
export function clearableMappingColumns(
  table: TransferTable | null,
  columns: Record<string, string>,
): TransferColumn[] {
  const targets = new Set(Object.values(columns).filter(Boolean));
  return table?.columns.filter(column =>
    targets.has(column.name) && column.writable && column.nullable && !column.generated,
  ) ?? [];
}

export function mappedNullColumns(
  table: TransferTable | null,
  columns: Record<string, string>,
  selected: string[],
): string[] {
  const allowed = new Set(clearableMappingColumns(table, columns).map(column => column.name));
  return [...new Set(selected)].filter(name => allowed.has(name));
}
