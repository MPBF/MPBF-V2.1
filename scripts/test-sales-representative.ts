/** The representative rule in SQL and in import validation, on the development database, always rolled back. */
import assert from "node:assert/strict";
import pg from "pg";
import { isSalesRole, salesRoleSql } from "../shared/sales-representative";

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await client.query("BEGIN");
try {
  const roles = async () => (await client.query("SELECT id,name,name_ar,permissions FROM roles ORDER BY id")).rows;
  const matched = async () => (await client.query(`SELECT r.id FROM roles r WHERE ${salesRoleSql("r")} ORDER BY r.id`)).rows.map(row => row.id);
  const inCode = async () => { const all = await roles(); return all.filter(role => isSalesRole(role, all)).map(role => role.id); };
  await client.query("UPDATE roles SET permissions=(permissions::jsonb - 'sales_representative')::json");
  const before = await matched();
  assert.deepEqual(before, await inCode());
  assert.ok(before.length, "the named sales role still counts until a role is ticked");
  const other = (await roles()).find(role => !before.includes(role.id))!.id;
  await client.query("UPDATE roles SET permissions=(permissions::jsonb || '\"sales_representative\"')::json WHERE id=$1", [other]);
  assert.deepEqual(await matched(), [other], "once ticked, only the permission counts");
  assert.deepEqual(await inCode(), [other]);
  console.log("sales representative: all checks passed");
} finally {
  await client.query("ROLLBACK");
  await client.end();
}
