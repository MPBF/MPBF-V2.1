import assert from "node:assert/strict";
import fs from "node:fs";
import { types } from "pg";
import { arrayValue } from "../server/data-transfer/array-value";
import { parseFile } from "../server/data-transfer/files";
import { makePreview, valueFor } from "../server/data-transfer/validation";
import type { TransferColumn, TransferSchema } from "../shared/data-transfer";

const parse = types.getTypeParser(1009, "text");
const arrayColumn = { name: "front_print_colors", type: "ARRAY", nullable: true, maxLength: null } as TransferColumn;
const cases: (string | null)[][] = [
  [], ["", "", "", ""], ["أحمر", "أزرق"], [null, "NULL", "null", ""],
  ['a,b', "{brace}", 'a"b', "a\\b", "line\nbreak", " space "],
];
for (const values of cases) {
  const literal = arrayValue(JSON.stringify(values));
  assert.deepEqual(parse(literal), values);
  assert.equal(valueFor(arrayColumn, JSON.stringify(values)), literal);
  assert.equal(valueFor({ ...arrayColumn, type: "text" }, JSON.stringify(values)), JSON.stringify(values));
  assert.equal(arrayValue(literal), literal);
}
assert.equal(arrayValue('{"red","blue"}'), '{"red","blue"}');
for (const invalid of ["[", "[{}]", "[[]]", "[1]", "[true]", '["\\u0000"]', JSON.stringify(["a".repeat(10000)])])
  assert.throws(() => arrayValue(invalid));

const column: TransferColumn = { ...arrayColumn, labelAr: "", labelEn: "", default: null,
  generated: false, writable: true, precision: null, scale: null };
const schema: TransferSchema = { ready: true, version: "fixture", environment: "test",
  limits: { bytes: 1e7, rows: 2000, retentionDays: 30 }, tables: [{
    name: "customer_products", labelAr: "", labelEn: "", group: "catalogue", approved: true,
    exportable: true, importable: true, reasonAr: "", reasonEn: "",
    columns: [{ ...column, name: "id", type: "text" }, column], keys: [["id"]], relations: [],
  }] };
const preview = makePreview(schema, { source: "external", tables: [{
  name: "file", headers: ["id", "front_print_colors"],
  rows: [{ id: "new-good", front_print_colors: '["أحمر","أزرق"]' },
    { id: "new-bad", front_print_colors: "[{}]" },
    { id: "existing", front_print_colors: "[{}]" }],
}] }, [{ table: "customer_products", fileTable: "file",
  columns: { id: "id", front_print_colors: "front_print_colors" },
  matchKey: ["id"], nullColumns: [] }], { customer_products: [{ id: "existing" }] });
assert.equal(preview.length, 2, "Existing rows must remain skipped");
assert.equal(preview[0].status, "new");
assert.deepEqual(parse(preview[0].values.front_print_colors!), ["أحمر", "أزرق"]);
assert.equal(preview[1].status, "invalid", "Bad list must not block the valid row");
assert.equal(preview[1].errors[0].column, "front_print_colors");

// Inspect only the two array columns; never print customer/product records.
if (process.argv[2]) {
  const file = await parseFile(fs.readFileSync(process.argv[2]), process.argv[2], async () => {
    throw new Error("CSV must not enter the JSON bundle verifier");
  });
  const rows = file.tables[0].rows;
  let checked = 0;
  for (const row of rows) for (const key of ["front_print_colors", "back_print_colors"]) {
    const value = row[key];
    if (value?.trimStart().startsWith("[")) {
      assert.deepEqual(parse(arrayValue(value)), JSON.parse(value));
      checked++;
    }
  }
  console.log(`Verified ${checked} color lists from ${rows.length} rows; no database writes.`);
}
console.log("Array normalization checks passed.");
