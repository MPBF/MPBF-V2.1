// No application DB access. Optional uploaded file is read-only; print counts only.
import assert from "node:assert/strict";
import fs from "node:fs";
import { types } from "pg";
import { parseFile } from "../server/data-transfer/files";
import { makePreview } from "../server/data-transfer/validation";
import type { TransferColumn, TransferSchema } from "../shared/data-transfer";

let checks = 0;
const check = (name: string, condition: unknown) => { assert.ok(condition, name); checks++; console.log(`PASS ${name}`); };
const read = (text: string) => parseFile(Buffer.from(text), "synthetic.json", async () => { throw Error("Unexpected bundle"); });
const column = (name: string, type = "text"): TransferColumn => ({
  name, type, labelAr: name, labelEn: name, writable: true, generated: false,
  nullable: true, default: null, maxLength: null, precision: null, scale: null,
});
const schema: TransferSchema = {
  version: "fixture", ready: true, environment: "test", limits: { rows: 2000, bytes: 5e6, retentionDays: 30 },
  tables: [{
    name: "customer_products", labelAr: "", labelEn: "", group: "catalogue", approved: true,
    importable: true, exportable: true, reasonAr: "", reasonEn: "", keys: [["id"]],
    relations: [{ columns: ["customer_id"], table: "customers", targets: ["id"] }],
    columns: [column("id"), column("customer_id"), column("width", "numeric"),
      column("front_print_colors", "ARRAY"), column("back_print_colors", "ARRAY"), column("notes")],
  }],
};
const text = '[{"id":"P1","customer_id":"C1","width":60.00,"front_print_colors":["أحمر",null,"NULL","a,b","a\\\\b"],"back_print_colors":[],"notes":"00012"},{"id":"P2","customer_id":"MISSING"},{"id":"P3","customer_id":"C1","width":"2.5"},{"id":"P4","customer_id":"C1","front_print_colors":"[{}]"}]';
const file = await read(text);
check("All ordinary JSON records and lists are read", file.tables[0].rows.length === 4);
check("Exact decimal token is preserved", file.tables[0].rows[0].width === "60.00");
check("Plain string identifier keeps leading zeroes", file.tables[0].rows[0].notes === "00012");
check("Empty list remains distinct from null", file.tables[0].rows[0].back_print_colors === "[]");
const mapping = [{ table: "customer_products", fileTable: "file",
  columns: Object.fromEntries(file.tables[0].headers.map(h => [h, h])), matchKey: ["id"], nullColumns: [] }];
const preview = makePreview(schema, file, mapping, { customer_products: [], customers: [{ id: "C1" }] });
check("Bad records do not block valid product", preview[0].status === "new" && preview.slice(1).every(r => r.status === "invalid"));
check("Lists convert to PostgreSQL ARRAY with exact contents",
  JSON.stringify(types.getTypeParser(1009, "text")(preview[0].values.front_print_colors!)) === JSON.stringify(["أحمر", null, "NULL", "a,b", "a\\b"]));
check("Missing relationship identifies its source field", preview[1].errors.some(e => e.column === "customer_id" && e.message === "Foreign relationship is missing"));
check("Invalid dimension identifies its source field", preview[2].errors.some(e => e.column === "width"));
check("Unsupported serialized list identifies its source field", preview[3].errors.some(e => e.column === "front_print_colors"));
const unmapped = makePreview(schema, file, [{ ...mapping[0], columns: { id: "id", front_print_colors: "" } }],
  { customer_products: [], customers: [] });
check("Skipped fields never enter preview values", unmapped.every(row => !("front_print_colors" in row.values)));
for (const invalid of ['[{"colors":[1]}]', '[{"colors":[true]}]', '[{"colors":[{}]}]',
  '[{"colors":[[]]}]', '[{"colors":{"nested":"x"}}]', '[null]', '[["x"]]', '[{"__proto__":"x"}]']) {
  await assert.rejects(() => read(invalid)); checks++;
}
const exact = await read('[{"id":9007199254740993123,"amount":0.12345678901234567890,"flag":true,"colors":null}]');
check("Unsafe numeric IDs and fractional tokens remain exact", exact.tables[0].rows[0].id === "9007199254740993123" &&
  exact.tables[0].rows[0].amount === "0.12345678901234567890" && exact.tables[0].rows[0].flag === "true");
if (process.argv[2]) {
  const actual = await parseFile(fs.readFileSync(process.argv[2]), process.argv[2], async () => { throw Error("Unexpected bundle"); });
  check("Attached file reads all 1185 records", actual.tables[0].rows.length === 1185);
  check("Attached file retains all 30 columns", actual.tables[0].headers.length === 30);
  let lists = 0;
  for (const row of actual.tables[0].rows) for (const key of ["front_print_colors", "back_print_colors"]) {
    const value = row[key];
    if (value !== null && value !== undefined) {
      assert.ok(Array.isArray(JSON.parse(value)));
      lists++;
    }
  }
  check("Attached file reads all 1148 color lists without printing business values", lists === 1148);
}
console.log(`${checks} JSON list checks passed; no application database access.`);
