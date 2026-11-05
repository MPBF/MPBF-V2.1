import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { Pool, type PoolClient } from "pg";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { deleteOrderProduction, lockOrderProductionDeletion } from "../server/order-production-delete";

// Opt-in, disposable local PostgreSQL only. Never use the application's database.
const socket = process.env.ORDER_DELETE_TEST_SOCKET;
if (socket && !/^\/tmp\/order-delete-test-[\w-]+$/.test(socket)) {
  throw new Error("Order deletion integration tests require a disposable /tmp socket");
}
const dialect = new PgDialect();
const tables = [
  "orders", "production_orders", "factory_execution", "factory_rolls", "factory_queues",
  "factory_receipts", "factory_receipt_items", "factory_movements", "factory_inventory",
  "factory_deliveries", "factory_delivery_items", "factory_delivery_movements",
  "factory_mixes", "factory_mix_items", "factory_raw_movements",
  "factory_roll_mix_tracking", "factory_mix_allocations", "factory_production_events",
];

(socket ? describe : describe.skip)("order deletion with real restrictive PostgreSQL foreign keys", () => {
  let pool: Pool;
  let client: PoolClient;
  const schema = `order_delete_test_${process.pid}`;
  const tx = { execute: async (query: SQL) => {
    const compiled = dialect.sqlToQuery(query);
    return client.query(compiled.sql, compiled.params);
  } };
  const ids = async (table: string, column = "id") =>
    (await client.query(`SELECT ${column} AS id FROM ${table} ORDER BY ${column}`)).rows.map(r => r.id);
  const remove = async (...orderIds: number[]) => {
    await lockOrderProductionDeletion(tx);
    for (const id of [...orderIds].sort((a, b) => a - b)) {
      await client.query("SELECT id FROM orders WHERE id=$1 FOR UPDATE", [id]);
      await deleteOrderProduction(tx, id);
      await client.query("DELETE FROM orders WHERE id=$1", [id]);
    }
  };
  const snapshot = async () => {
    const result: Record<string, unknown[]> = {};
    for (const table of tables)
      result[table] = (await client.query(`SELECT * FROM ${table} r ORDER BY to_jsonb(r)::text`)).rows;
    return result;
  };

  beforeAll(async () => {
    pool = new Pool({ host: socket!, port: 5432, database: "postgres", user: "runner", max: 1 });
    client = await pool.connect();
    await client.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}`);
    await client.query(`
      CREATE TABLE orders(id int PRIMARY KEY);
      CREATE TABLE production_orders(id int PRIMARY KEY,order_id int REFERENCES orders ON DELETE CASCADE);
      CREATE TABLE factory_execution(production_order_id int PRIMARY KEY REFERENCES production_orders);
      CREATE TABLE factory_rolls(id int PRIMARY KEY,production_order_id int REFERENCES factory_execution);
      CREATE TABLE factory_queues(id int PRIMARY KEY,production_order_id int REFERENCES production_orders);
      CREATE TABLE factory_receipts(id int PRIMARY KEY);
      CREATE TABLE factory_receipt_items(id int PRIMARY KEY,receipt_id int REFERENCES factory_receipts,
        production_order_id int REFERENCES factory_execution,UNIQUE(id,receipt_id));
      CREATE TABLE factory_movements(id int PRIMARY KEY,receipt_item_id int,receipt_id int,
        FOREIGN KEY(receipt_item_id,receipt_id) REFERENCES factory_receipt_items(id,receipt_id));
      CREATE TABLE factory_inventory(id int PRIMARY KEY,production_order_id int REFERENCES factory_execution);
      CREATE TABLE factory_deliveries(id int PRIMARY KEY);
      CREATE TABLE factory_delivery_items(id int PRIMARY KEY,delivery_id int REFERENCES factory_deliveries,
        inventory_id int REFERENCES factory_inventory,production_order_id int REFERENCES factory_execution);
      CREATE TABLE factory_delivery_movements(id int PRIMARY KEY,
        delivery_item_id int REFERENCES factory_delivery_items,inventory_id int REFERENCES factory_inventory);
      CREATE TABLE factory_mixes(id int PRIMARY KEY,total_kg numeric(14,2));
      CREATE TABLE factory_mix_items(id int PRIMARY KEY,mix_id int REFERENCES factory_mixes);
      CREATE TABLE factory_raw_movements(id int PRIMARY KEY,mix_id int REFERENCES factory_mixes,quantity_kg numeric(14,2));
      CREATE TABLE factory_roll_mix_tracking(roll_id int PRIMARY KEY REFERENCES factory_rolls,uncovered_kg numeric(14,2));
      CREATE TABLE factory_mix_allocations(mix_id int REFERENCES factory_mixes,
        roll_id int REFERENCES factory_roll_mix_tracking,allocated_kg numeric(14,2),PRIMARY KEY(mix_id,roll_id));
      CREATE TABLE factory_production_events(id int PRIMARY KEY,roll_id int REFERENCES factory_rolls,stage text);
    `);
  });
  beforeEach(async () => {
    await client.query(`TRUNCATE ${tables.join(",")}`);
    await client.query(`
      INSERT INTO orders VALUES(1),(2),(3);
      INSERT INTO production_orders VALUES(11,1),(12,1),(21,2);
      INSERT INTO factory_execution VALUES(11),(12),(21);
      INSERT INTO factory_rolls VALUES(101,11),(102,12),(201,21);
      INSERT INTO factory_queues VALUES(1,11),(2,12),(3,21);
      INSERT INTO factory_receipts VALUES(1),(2),(3);
      INSERT INTO factory_receipt_items VALUES(1,1,11),(2,1,21),(3,2,12),(4,3,21);
      INSERT INTO factory_movements VALUES(1,1,1),(2,2,1),(3,3,2),(4,4,3);
      INSERT INTO factory_inventory VALUES(1,11),(2,12),(3,21);
      INSERT INTO factory_deliveries VALUES(1),(2),(3);
      INSERT INTO factory_delivery_items VALUES(1,1,1,11),(2,1,3,21),(3,2,2,12),(4,3,3,21);
      INSERT INTO factory_delivery_movements VALUES(1,1,1),(2,2,3),(3,3,2),(4,4,3);
      INSERT INTO factory_mixes VALUES(1,100),(2,50);
      INSERT INTO factory_mix_items VALUES(1,1),(2,2);
      INSERT INTO factory_raw_movements VALUES(1,1,-100),(2,2,-50);
      INSERT INTO factory_roll_mix_tracking VALUES(101,0),(102,5),(201,0);
      INSERT INTO factory_mix_allocations VALUES(1,101,20),(2,102,10),(1,201,30);
      INSERT INTO factory_production_events VALUES(1,101,'film'),(2,101,'printing'),
        (3,101,'cutting'),(4,102,'film'),(5,201,'film');
    `);
  });
  afterAll(async () => {
    await client.query("ROLLBACK");
    await client.query(`DROP SCHEMA ${schema} CASCADE`);
    client.release();
    await pool.end();
  });

  it("removes all order-owned data, retaining shared vouchers, mixes and other orders", async () => {
    const before = await snapshot();
    await client.query("BEGIN");
    await remove(1);
    await client.query("COMMIT");
    expect(await ids("orders")).toEqual([2, 3]);
    expect(await ids("production_orders")).toEqual([21]);
    expect(await ids("factory_execution", "production_order_id")).toEqual([21]);
    expect(await ids("factory_rolls")).toEqual([201]);
    expect(await ids("factory_roll_mix_tracking", "roll_id")).toEqual([201]);
    expect(await ids("factory_mix_allocations", "roll_id")).toEqual([201]);
    expect(await ids("factory_production_events")).toEqual([5]);
    expect(await ids("factory_queues")).toEqual([3]);
    expect(await ids("factory_inventory")).toEqual([3]);
    for (const table of ["factory_receipts", "factory_deliveries"])
      expect(await ids(table)).toEqual([1, 3]);
    for (const table of ["factory_receipt_items", "factory_movements",
      "factory_delivery_items", "factory_delivery_movements"])
      expect(await ids(table)).toEqual([2, 4]);
    const after = await snapshot();
    for (const table of ["factory_mixes", "factory_mix_items", "factory_raw_movements"])
      expect(after[table]).toEqual(before[table]);
    expect(after.factory_mix_allocations).toEqual([{ mix_id: 1, roll_id: 201, allocated_kg: "30.00" }]);
  });

  it("deletes shared voucher headers only after the last selected order is removed", async () => {
    await client.query("BEGIN");
    await remove(1, 2);
    await client.query("COMMIT");
    for (const table of tables.filter(t => !["orders", "factory_mixes", "factory_mix_items", "factory_raw_movements"].includes(t)))
      expect((await client.query(`SELECT * FROM ${table}`)).rows).toEqual([]);
    expect(await ids("orders")).toEqual([3]);
    expect(await ids("factory_mixes")).toEqual([1, 2]);
  });

  it("rolls back the entire selection when a later dependent deletion fails", async () => {
    const before = await snapshot();
    await client.query(`CREATE FUNCTION block_second_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF OLD.production_order_id=21 THEN RAISE EXCEPTION 'simulated failure'; END IF; RETURN OLD; END $$;
      CREATE TRIGGER block_second_delete BEFORE DELETE ON factory_execution
      FOR EACH ROW EXECUTE FUNCTION block_second_delete()`);
    try {
      await client.query("BEGIN");
      await expect(remove(1, 2)).rejects.toThrow("simulated failure");
      await client.query("ROLLBACK");
      expect(await snapshot()).toEqual(before);
    } finally {
      await client.query("ROLLBACK");
      await client.query("DROP TRIGGER block_second_delete ON factory_execution; DROP FUNCTION block_second_delete()");
    }
  });

  it("supports orders without production and legacy rolls without mix tracking", async () => {
    await client.query("DELETE FROM factory_mix_allocations; DELETE FROM factory_roll_mix_tracking; DELETE FROM factory_production_events");
    await client.query("BEGIN");
    await remove(3, 1);
    await client.query("COMMIT");
    expect(await ids("orders")).toEqual([2]);
    expect(await ids("factory_rolls")).toEqual([201]);
    expect(await ids("factory_mixes")).toEqual([1, 2]);
  });
});
