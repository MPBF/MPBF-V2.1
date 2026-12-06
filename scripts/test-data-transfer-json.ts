import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseFile, makeBundle, verifyBundleShape } from "../server/data-transfer/files";
import type { TransferSchema } from "../shared/data-transfer";

let checks = 0;
let bundles = 0;
const verify = async (obj: any) => {
  bundles++;
  verifyBundleShape(obj);
  return {
    source: "external" as const,
    tables: obj.tables.map((table: any) => ({
      name: table.name, headers: table.columns.map((column: any) => column.name), rows: table.rows,
    })),
  };
};
const parse = (text: string) => parseFile(Buffer.from(text), "input.json", verify);
async function rejects(text: string, message: RegExp) {
  await assert.rejects(() => parse(text), message);
  checks++;
}

const file = await parse('\uFEFF[{"id":9007199254740993,"amount":1.234567890123456789,"active":true,"name":"عميل","blank":null},{"name":"Next","phone":"0500000000","active":false}]');
assert.equal(file.source, "external");
assert.deepEqual(file.tables[0].headers, ["id", "amount", "active", "name", "blank", "phone"]);
assert.deepEqual(file.tables[0].rows[0], {
  id: "9007199254740993", amount: "1.234567890123456789", active: "true", name: "عميل", blank: null,
});
assert.deepEqual(file.tables[0].rows[1], { name: "Next", phone: "0500000000", active: "false" });
assert.equal(Object.hasOwn(file.tables[0].rows[1], "blank"), false);
assert.equal(bundles, 0);
checks += 6;
for (const text of ['[null]', '[1]', '["row"]', '[[]]', '[{"nested":{}}]']) {
  await rejects(text, /JSON rows must be flat objects|Array must contain text or null values/);
}
assert.equal((await parse('[{"colors":[]}]')).tables[0].rows[0].colors, "[]"); checks++;
await rejects("[]", /Empty file/);
await rejects("[{", /Malformed JSON/);
await rejects("null", /Unsupported JSON package/);
await rejects('{"customers":[]}', /Unsupported JSON package/);
await rejects('[{"__proto__":"bad"}]', /Invalid or duplicate headers/);
await rejects('[{"constructor":"bad"}]', /Invalid or duplicate headers/);
await rejects('[{"":"empty"}]', /Invalid or duplicate headers/);
await rejects(JSON.stringify(Array.from({ length: 2001 }, () => ({ id: "1" }))), /Row limit/);
await rejects(JSON.stringify([Object.fromEntries(Array.from({ length: 151 }, (_, i) => [`c${i}`, "x"]))]), /Invalid or duplicate headers/);
const maximum = await parse(JSON.stringify(Array.from({ length: 2000 }, () => ({ id: "1" }))));
assert.equal(maximum.tables[0].rows.length, 2000); checks++;

const schema = { version: "test", tables: [{ name: "customers", columns: [{ name: "id" }], relations: [] }] } as unknown as TransferSchema;
const bundle = makeBundle(schema, { customers: [{ id: "1" }] }, "fixture");
const native = await parse(JSON.stringify(bundle));
assert.deepEqual(native.tables[0].rows, [{ id: "1" }]); checks++;
await rejects(JSON.stringify({ ...bundle, checksum: "tampered" }), /Package checksum mismatch/);
await rejects(JSON.stringify({ ...bundle, format: "MPBF_TRANSFER_V2" }), /Unsupported JSON package/);
assert.equal((await parseFile(Buffer.from("id,name\n1,Fixture"), "input.csv", verify)).tables[0].rows[0].id, "1"); checks++;

// Optional local regression fixture: read only, never connect to an application DB.
if (process.argv[2]) {
  const imported = await parseFile(await readFile(process.argv[2]), "input.json", verify);
  const original = JSON.parse(await readFile(process.argv[2], "utf8"));
  assert.equal(imported.tables[0].rows.length, original.length);
  for (let i = 0; i < original.length; i++) {
    for (const [key, value] of Object.entries(original[i])) {
      assert.equal(imported.tables[0].rows[i][key], value === null ? null : Array.isArray(value) ? JSON.stringify(value) : String(value));
    }
  }
  console.log(`Uploaded fixture: ${original.length} rows verified without database access.`);
  checks++;
}
console.log(`Passed ${checks} JSON transfer checks.`);
