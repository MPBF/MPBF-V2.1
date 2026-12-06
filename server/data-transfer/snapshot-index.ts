import type { TransferRow } from "../../shared/data-transfer";
import type { Snapshot } from "./schema";

// Request-local only: each validation pass owns its snapshot and indexes.
// Tag undefined separately from null, and encode tuples without delimiters.
const tuple = (row: TransferRow, columns: string[]) => JSON.stringify(columns.map(column =>
  row[column] === undefined ? [0] : row[column] === null ? [1] : [2, row[column]]));

export class SnapshotIndex {
  private tables = new Map<string, Map<string, {
    columns: string[]; rows: Map<string, TransferRow[]>;
  }>>();

  constructor(private readonly graph: Snapshot) {}

  matches(table: string, columns: string[], values: TransferRow, valueColumns = columns): TransferRow[] {
    let indexes = this.tables.get(table);
    if (!indexes) this.tables.set(table, indexes = new Map());
    const key = JSON.stringify(columns);
    let index = indexes.get(key);
    if (!index) {
      index = { columns: [...columns], rows: new Map() };
      for (const row of this.graph[table] ?? []) {
        const value = tuple(row, columns);
        const bucket = index.rows.get(value);
        if (bucket) bucket.push(row); else index.rows.set(value, [row]);
      }
      indexes.set(key, index);
    }
    return index.rows.get(tuple(values, valueColumns)) ?? [];
  }

  add(table: string, row: TransferRow) {
    (this.graph[table] ??= []).push(row);
    for (const index of this.tables.get(table)?.values() ?? []) {
      const key = tuple(row, index.columns);
      const bucket = index.rows.get(key);
      if (bucket) bucket.push(row); else index.rows.set(key, [row]);
    }
  }
}
