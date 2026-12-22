import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { SnapshotIndex } from "../server/data-transfer/snapshot-index";
import { makePreview } from "../server/data-transfer/validation";
import type { TransferColumn, TransferFile, TransferMapping, TransferRow, TransferSchema } from "../shared/data-transfer";

// Synthetic, in-memory only. No application imports, credentials or DB access.
const source: TransferRow[] = [
  { a: "x|y", b: "z" }, { a: "x", b: "y|z" }, { a: null }, {},
  { a: "null" }, { a: "" }, { a: "نص", b: "1" }, { a: "نص", b: "1" },
];
const index = new SnapshotIndex({ fixture: source });
for (const columns of [["a"], ["b"], ["a", "b"], ["b", "a"]]) {
  for (const values of [...source, { a: "absent" }]) {
    assert.deepEqual(index.matches("fixture", columns, values),
      source.filter(row => columns.every(column => row[column] === values[column])));
  }
}
assert.equal(index.matches("fixture", ["a", "b"], { parent_a: "نص", parent_b: "1" }, ["parent_a", "parent_b"]).length, 2);
assert.equal(index.matches("missing", ["id"], { id: "new" }).length, 0);
index.add("missing", { id: "new" });
assert.equal(index.matches("missing", ["id"], { id: "new" }).length, 1);
index.add("fixture", { a: "نص", b: "1" });
assert.equal(index.matches("fixture", ["a", "b"], { a: "نص", b: "1" }).length, 3);
assert.equal(new SnapshotIndex({ fixture: [{ a: "different" }] }).matches("fixture", ["a"], { a: "نص" }).length, 0,
  "Indexes must not survive across snapshots");

const column = (name: string, nullable = false): TransferColumn => ({
  name, type: "text", nullable, writable: true, generated: false, default: null,
  maxLength: null, precision: null, scale: null, labelAr: name, labelEn: name,
});
const schema: TransferSchema = {
  ready: true, version: "test", environment: "test",
  limits: { bytes: 5e6, rows: 2000, retentionDays: 30 },
  tables: [{
    name: "fixture", labelAr: "", labelEn: "", group: "other", approved: true,
    exportable: true, importable: true, reasonAr: "", reasonEn: "",
    columns: [column("id"), column("code"), column("parent_id", true)],
    keys: [["id"], ["code"]], relations: [{ columns: ["parent_id"], table: "fixture", targets: ["id"] }],
  }],
};
const mapping: TransferMapping[] = [{
  table: "fixture", fileTable: "file", columns: { id: "id", code: "code", parent_id: "parent_id" },
  matchKey: ["id"], nullColumns: [],
}];
const file = (rows: TransferRow[]): TransferFile => ({
  source: "external", tables: [{ name: "file", headers: ["id", "code", "parent_id"], rows }],
});
const graph = { fixture: [{ id: "existing", code: "taken" }] };
const preview = makePreview(schema, file([
  { id: "child", code: "child-code", parent_id: "parent" }, // Reverse dependency order.
  { id: "parent", code: "parent-code" },
  { id: "existing", code: "" },
  { id: "unique-conflict", code: "taken" },
  { id: "orphan", code: "orphan-code", parent_id: "unknown" },
  { id: "rejected-child", code: "rejected-child-code", parent_id: "orphan" },
  { id: "cycle-a", code: "cycle-a-code", parent_id: "cycle-b" },
  { id: "cycle-b", code: "cycle-b-code", parent_id: "cycle-a" },
  { id: "self", code: "self-code", parent_id: "self" },
]), mapping, graph, true);
assert.deepEqual(preview.filter(row => row.status === "new").map(row => row.values.id), ["child", "parent", "self"]);
assert.equal(preview.find(row => row.values.id === "unique-conflict")?.status, "conflict");
for (const id of ["orphan", "rejected-child", "cycle-a", "cycle-b"])
  assert.equal(preview.find(row => row.values.id === id)?.status, "invalid");
assert.equal(preview.some(row => row.values.id === "existing"), false);
assert.deepEqual(graph, { fixture: [{ id: "existing", code: "taken" }] });
const corrected = makePreview(schema, file([{ id: "orphan", code: "good", parent_id: "unknown" }]),
  mapping, graph, true, [{ index: 0, values: { parent_id: "existing" } }]);
assert.equal(corrected[0].status, "new");

// Count property reads instead of asserting noisy wall-clock timings.
// A 2,000 x 20,000 full scan would read tens of millions of keys.
let reads = 0;
const large = Array.from({ length: 20000 }, (_, i) => Object.defineProperty({ code: `code-${i}` }, "id", {
  enumerable: true, get() { reads++; return `saved-${i}`; },
}) as TransferRow);
const largeIndex = new SnapshotIndex({ fixture: large });
for (let i = 0; i < 2000; i++) assert.equal(largeIndex.matches("fixture", ["id"], { id: `saved-${i}` }).length, 1);
assert.ok(reads <= 60000, `Repeated lookups must reuse the index; read ${reads} keys`);

const start = performance.now();
const incoming = Array.from({ length: 2000 }, (_, i) => ({
  id: `new-${i}`, code: `new-code-${i}`, parent_id: "saved-19999",
}));
const result = makePreview(schema, file(incoming), mapping, { fixture: large }, true);
assert.equal(result.length, 2000);
assert.ok(result.every(row => row.status === "new"));
console.log(`Snapshot index and validation checks passed; 2,000 rows / 20,000 saved: ${Math.round(performance.now() - start)}ms.`);
