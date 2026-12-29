/** A hidden permission must never be checked by any screen or API. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { RETIRED_PERMISSIONS } from "../shared/retired-permissions";
import { isWarehouseOnlyAccount } from "../shared/warehouse-access";

// These files list keys without checking them as access rules.
const listsOnly = /retired-permissions|warehouse-access|RolesAdmin|finished-goods-permissions|i18n|test/;
const files = ["server", "client/src", "shared"].flatMap(root => (readdirSync(root, { recursive: true }) as string[])
  .filter(name => /\.tsx?$/.test(name)).map(name => `${root}/${name}`)).filter(path => !listsOnly.test(path));
const used = files.flatMap(path => { const source = readFileSync(path, "utf8");
  return [...RETIRED_PERMISSIONS].filter(key => new RegExp(`["'\`]${key}["'\`]`).test(source)).map(key => `${key} in ${path}`); });
assert.deepEqual(used, []);
assert.ok(isWarehouseOnlyAccount({ permissions: ["view_raw_inventory", "view_dashboard"] }));
assert.ok(!isWarehouseOnlyAccount({ permissions: ["view_raw_inventory", "manage_orders"] }));
console.log("retired permissions: all checks passed");
