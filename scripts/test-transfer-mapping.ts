import assert from "node:assert/strict";
import { exactMappingSuggestions, writableMappingColumns, mappedNullColumns } from "../client/src/lib/data-transfer-mapping";
import type { TransferColumn, TransferTable } from "../shared/data-transfer";

const column = (name: string, labelAr = name, labelEn = name): TransferColumn => ({
  name, labelAr, labelEn, type: "text", nullable: true, writable: true,
  generated: false, default: null, maxLength: null, precision: null, scale: null,
});
const table = {
  name: "customer_products", columns: [
    column("id", "المعرف", "identifier"), column("customer_id", "العميل", "customer"),
    column("front_print_colors", "ألوان الأمام", "front print colors"),
    column("cliche_front_design"), column("cliche_back_design"),
    { ...column("bag_weight_grams"), writable: false },
    column("other", "أخرى", "customer_id"),
  ],
} as TransferTable;
const headers = ["id", " CUSTOMER_ID ", "front print colors", "cliche_front_design", "cliche_back_design", "bag_weight_grams", "unknown"];
assert.deepEqual(exactMappingSuggestions(headers, table), {
  id: "id", " CUSTOMER_ID ": "customer_id", "front print colors": "front_print_colors",
});
assert.deepEqual(exactMappingSuggestions(["customer_id", "العميل"], table), { customer_id: "customer_id" });
assert.deepEqual(exactMappingSuggestions(["customer", "العميل"], table), {});
assert.deepEqual(exactMappingSuggestions(["id", " ID ", "المعرف"], table), {});
assert.deepEqual(exactMappingSuggestions(["custmer_id"], table), {});
assert.deepEqual(exactMappingSuggestions(["ألوان الأمام"], table), { "ألوان الأمام": "front_print_colors" });
assert.deepEqual(writableMappingColumns(headers, table, { id: "id", unknown: "bag_weight_grams", removed: "id", cliche_front_design: "cliche_front_design" }),
  { id: "id", unknown: "", cliche_front_design: "cliche_front_design" });
assert.deepEqual(mappedNullColumns(table, { id: "id" }, ["bag_weight_grams", "id"]), ["id"]);
console.log("8 exact mapping, ambiguity, protected-field and explicit image-choice checks passed.");
