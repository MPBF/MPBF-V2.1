// Synthetic data in a fixed disposable PostgreSQL only; no app credentials.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import pg from "pg";
import { DataTransferService } from "../server/data-transfer/service";
import { hash, relatedTables, snapshot, stable } from "../server/data-transfer/schema";
import { MAX_EXPORT_ROWS } from "../server/data-transfer/policy";
import type { TransferRow } from "../shared/data-transfer";

const pool = new pg.Pool({ connectionString: "postgres://fixture@127.0.0.1:55483/postgres", max: 4 });
const ns = "transfer_scope_fixture";
const service = new DataTransferService(pool, ns);
let checks = 0;
const metrics: object[] = [];
function check(name: string, value: unknown) {
  assert.ok(value, name); checks++; console.log(`PASS ${name}`);
}
async function reject(run: () => Promise<unknown>, message: RegExp) {
  await assert.rejects(run, message); checks++;
}
async function preview(table = "independent", values: TransferRow = { id: "NEW", name: "Synthetic" }) {
  const schema = await service.schema();
  const file = await service.readFile(1, Buffer.from(JSON.stringify([values])), "synthetic.json");
  return service.preview(1, schema.version, { receipt: file.receipt! }, [{
    fileTable: file.tables[0].name, table, matchKey: ["id"], nullColumns: [],
    columns: Object.fromEntries(Object.keys(values).map(key => [key, key])),
  }], true);
}
async function document(id: string) {
  return (await pool.query(`SELECT document FROM ${ns}.data_transfer_previews WHERE id=$1`, [id])).rows[0].document;
}
async function absent(table: string, id = "NEW") {
  return !(await pool.query(`SELECT 1 FROM ${ns}.${table} WHERE id=$1`, [id])).rowCount;
}
async function changed(table: string, values: TransferRow, sql: string) {
  const p = await preview(table, values);
  check(`${table}: preview accepted fixture`, p.rows.every(r => r.status === "new"));
  await pool.query(sql);
  await reject(() => service.apply(1, p.id, [], true), /Data or relationships changed/);
  check(`${table}: changed dependency prevented writes`, await absent(table, values.id!));
}
try {
  await pool.query(`DROP SCHEMA IF EXISTS ${ns} CASCADE; CREATE SCHEMA ${ns};
    CREATE TABLE ${ns}.independent(id text PRIMARY KEY,name text NOT NULL);
    CREATE TABLE ${ns}.unrelated_large(id integer PRIMARY KEY,payload text);
    CREATE TABLE ${ns}.parent(id text PRIMARY KEY,name text);
    CREATE TABLE ${ns}.child(id text PRIMARY KEY,parent_id text REFERENCES ${ns}.parent(id));
    CREATE TABLE ${ns}.grandchild(id text PRIMARY KEY,child_id text REFERENCES ${ns}.child(id));
    CREATE TABLE ${ns}.categories(id text PRIMARY KEY,name text NOT NULL,parent_id text);
    CREATE TABLE ${ns}.items(id text PRIMARY KEY,name text,category_id text);
    CREATE TABLE ${ns}.customer_products(id text PRIMARY KEY,category_id text);
    CREATE TABLE ${ns}.customers(id text PRIMARY KEY,name text,sales_rep_id text);
    CREATE TABLE ${ns}.roles(id text PRIMARY KEY,name text,permissions jsonb);
    CREATE TABLE ${ns}.users(id text PRIMARY KEY,username text,role_id text,status text,password text);
    CREATE TABLE ${ns}.internal_dependents(id text PRIMARY KEY,parent_id text REFERENCES ${ns}.parent(id),secret text);
    CREATE TABLE ${ns}.data_transfer_previews(id uuid PRIMARY KEY,actor_id integer,document jsonb,expires_at timestamptz);
    CREATE TABLE ${ns}.data_transfer_operations(id uuid PRIMARY KEY,actor_id integer,kind text,status text,counts jsonb,result jsonb,approval_hash text,created_at timestamptz DEFAULT clock_timestamp());
    CREATE TABLE ${ns}.data_transfer_backups(id uuid PRIMARY KEY,actor_id integer,document jsonb,checksum text,expires_at timestamptz);
    CREATE TABLE ${ns}.data_transfer_templates(id uuid PRIMARY KEY,actor_id integer,name text,schema_version text,mappings jsonb);
    INSERT INTO ${ns}.roles VALUES('ADMIN','Administrator','["admin"]'),('SALES','Sales representative','["view_customers"]');
    INSERT INTO ${ns}.users VALUES('1','fixture','ADMIN','active','synthetic-only'),('2','sales','SALES','active','synthetic-only');
    INSERT INTO ${ns}.parent VALUES('P','Parent');
    INSERT INTO ${ns}.child VALUES('C','P');
    INSERT INTO ${ns}.grandchild VALUES('G','C');
    INSERT INTO ${ns}.categories VALUES('CAT','Category',NULL);
    INSERT INTO ${ns}.items VALUES('I','Item','CAT');
    INSERT INTO ${ns}.internal_dependents VALUES('HIDDEN','P','synthetic-only');`);

  const schema = await service.schema();
  check("Independent component excludes unrelated data and account fan-out",
    stable(relatedTables(schema, ["independent"])) === stable(["independent"]));
  check("Incoming and outgoing FKs include transitive descendants",
    stable(relatedTables(schema, ["child"])) === stable(["child", "grandchild", "parent"]));
  check("Logical links and derivation-only category reads are included bidirectionally",
    stable(relatedTables(schema, ["items"])) === stable(["categories", "customer_products", "items"]));
  check("Sales-representative and administrator dependencies survive absent database FKs",
    stable(relatedTables(schema, ["customers"])) === stable(["customers", "roles", "users"]));
  check("Multiple roots are combined without duplicates",
    relatedTables(schema, ["independent", "child", "child"]).length === 4);
  await reject(async () => relatedTables(schema, ["internal_dependents"]), /not approved/);

  // The same synthetic relation descriptors cover composite keys and cycles:
  // table traversal must not rely on relation arity or a topological ordering.
  const cyclic = structuredClone(schema);
  cyclic.tables.find(t => t.name === "parent")!.relations.push({
    table: "grandchild", columns: ["id", "name"], targets: ["id", "child_id"],
  });
  check("Cycles and composite relation descriptors terminate at the same component",
    stable(relatedTables(cyclic, ["parent"])) === stable(["child", "grandchild", "parent"]));

  // Baseline without a large table, then the exact same import with >20k
  // unrelated rows. Capture only aggregate synthetic timings and sizes.
  for (const size of [0, MAX_EXPORT_ROWS + 1]) {
    await pool.query(`TRUNCATE ${ns}.independent`);
    if (size) await pool.query(`INSERT INTO ${ns}.unrelated_large SELECT n,'synthetic' FROM generate_series(1,$1) n`, [size]);
    const start = performance.now();
    const p = await preview("independent", { id: `ROW_${size}`, name: "Synthetic" });
    const d = await document(p.id);
    const previewMs = performance.now() - start;
    const applyStart = performance.now();
    check(`Independent import succeeds with ${size} unrelated rows`,
      (await service.apply(1, p.id, [], true)).counts.inserted === 1);
    const applyMs = performance.now() - applyStart;
    check("Stored preview contains only the requested component",
      stable(Object.keys(d.graph)) === stable(["independent"]));
    const backup = await service.backup(1, p.id);
    check("Durable backup retains the exact scoped graph",
      hash(backup.document.graph) === hash(d.graph));
    const restore = await service.restorePreview(1, p.id);
    check("Restore preview reuses backup scope without reading oversized unrelated tables",
      stable(Object.keys((await document(restore.id)).graph)) === stable(["independent"]));
    metrics.push({ unrelatedRows: size, previewMs: Math.round(previewMs),
      applyMs: Math.round(applyMs), snapshotBytes: Buffer.byteLength(stable(d.graph)) });
  }
  await reject(() => snapshot(pool, schema, ns), /safe transfer row limit/);
  await reject(() => preview("unrelated_large", { id: "99999", payload: "Synthetic" }), /safe transfer row limit/);

  // Unrelated payload alone exceeds the 30 MiB graph budget as well.
  await pool.query(`TRUNCATE ${ns}.unrelated_large;
    INSERT INTO ${ns}.unrelated_large SELECT n,repeat('x',1024*1024) FROM generate_series(1,31) n`);
  await reject(() => snapshot(pool, schema, ns), /Related snapshot exceeds safe transfer limits/);
  let p = await preview("independent", { id: "BYTE_LIMIT", name: "Synthetic" });
  check("Unrelated oversized graph does not prevent preview/apply", (await service.apply(1, p.id, [], true)).counts.inserted === 1);

  // Each actual dependency changes between preview and confirmation.
  await changed("child", { id: "NEW", parent_id: "P" }, `UPDATE ${ns}.parent SET name='Changed' WHERE id='P'`);
  await changed("parent", { id: "NEW", name: "Synthetic" }, `INSERT INTO ${ns}.grandchild VALUES('PHANTOM','C')`);
  await changed("categories", { id: "NEW", name: "Synthetic" }, `UPDATE ${ns}.items SET name='Changed' WHERE id='I'`);
  await changed("customer_products", { id: "NEW", category_id: "CAT" }, `UPDATE ${ns}.categories SET name='Derived input changed' WHERE id='CAT'`);
  await changed("parent", { id: "NEW", name: "Synthetic" }, `UPDATE ${ns}.internal_dependents SET secret='Changed' WHERE id='HIDDEN'`);
  await changed("customers", { id: "NEW", name: "Synthetic", sales_rep_id: "2" },
    `UPDATE ${ns}.roles SET name='Sales changed' WHERE id='SALES'`);
  await changed("independent", { id: "NEW", name: "Synthetic" }, `UPDATE ${ns}.users SET password='Changed' WHERE id='1'`);
  await changed("independent", { id: "NEW", name: "Synthetic" }, `UPDATE ${ns}.users SET role_id='SALES' WHERE id='1'`);
  await pool.query(`UPDATE ${ns}.users SET role_id='ADMIN' WHERE id='1'`);
  await changed("independent", { id: "NEW", name: "Synthetic" }, `UPDATE ${ns}.roles SET permissions='[]' WHERE id='ADMIN'`);
  await pool.query(`UPDATE ${ns}.roles SET permissions='["admin"]' WHERE id='ADMIN'`);
  await changed("independent", { id: "NEW", name: "Synthetic" }, `INSERT INTO ${ns}.independent VALUES('PHANTOM','Synthetic')`);

  p = await preview("independent", { id: "UNRELATED_CHANGE", name: "Synthetic" });
  await pool.query(`UPDATE ${ns}.unrelated_large SET payload='Changed' WHERE id=1`);
  check("Unrelated edits do not invalidate a scoped preview", (await service.apply(1, p.id, [], true)).counts.inserted === 1);

  // Changes after durable backup commit, before acquiring business locks,
  // must still be caught by the second guard inside the write transaction.
  p = await preview("parent");
  let injected = false;
  const queries: string[] = [];
  const wrappedPool = {
    query: pool.query.bind(pool),
    async connect() {
      const client = await pool.connect();
      return {
        release: () => client.release(),
        async query(text: string, values?: any[]) {
          queries.push(text);
          if (!injected && text.startsWith("LOCK TABLE")) {
            injected = true;
            await pool.query(`INSERT INTO ${ns}.grandchild VALUES('RACE','C')`);
          }
          return client.query(text, values);
        },
      };
    },
  };
  await reject(() => new DataTransferService(wrappedPool, ns).apply(1, p.id, [], true), /Data, relationships or schema changed/);
  check("Write-transaction guard catches changes after backup", injected && await absent("parent"));
  check("Write locks cover descendants, hidden children, users and roles",
    ["parent", "child", "grandchild", "internal_dependents", "users", "roles"].every(name =>
      queries.some(sql => sql.startsWith(`LOCK TABLE "${ns}"."${name}" `))));
  check("Bookkeeping and unrelated large table are never locked",
    !queries.some(sql => sql.startsWith("LOCK TABLE") && /data_transfer_|unrelated_large/.test(sql)));

  // Full historical scopes remain valid inputs; new scoped snapshots do not
  // silently shrink an existing saved document or its backup.
  await pool.query(`TRUNCATE ${ns}.unrelated_large`);
  p = await preview("independent", { id: "HISTORICAL", name: "Synthetic" });
  const legacy = await document(p.id);
  legacy.graph = await snapshot(pool, await service.schema(), ns);
  legacy.guard = await (service as any).guard(pool, Object.keys(legacy.graph));
  await pool.query(`UPDATE ${ns}.data_transfer_previews SET document=$2::jsonb WHERE id=$1`, [p.id, stable(legacy)]);
  check("Existing full-scope previews remain usable", (await service.apply(1, p.id, [], true)).counts.inserted === 1);
  const restored = await service.restorePreview(1, p.id);
  check("Historical full-scope backups keep their original scope",
    hash(Object.keys((await document(restored.id)).graph).sort()) === hash(Object.keys(legacy.graph).sort()));

  p = await preview("roles", { id: "NEW_ADMIN", name: "Synthetic admin", permissions: '["admin"]' });
  check("Scoped role imports still require administrator-grant confirmation", p.requiresAdminConfirmation);
  await reject(() => service.apply(1, p.id, [], true), /administrator grant confirmation/);
  check("Unconfirmed administrator grant never reaches the database", await absent("roles", "NEW_ADMIN"));
  check("Explicitly confirmed administrator grant remains supported",
    (await service.apply(1, p.id, [], true, true)).counts.inserted === 1);

  // The scope optimization must not loosen either aggregate budget for data
  // which really is connected to the requested table.
  await pool.query(`INSERT INTO ${ns}.parent SELECT 'BULK_'||n,'Synthetic' FROM generate_series(1,10000) n;
    INSERT INTO ${ns}.child SELECT 'BULK_'||n,'BULK_'||n FROM generate_series(1,10000) n`);
  await reject(() => preview("parent"), /Related snapshot exceeds safe transfer limits/);
  check("Aggregate row limit still blocks a genuinely oversized component", await absent("parent"));
  await pool.query(`DELETE FROM ${ns}.child WHERE id LIKE 'BULK_%';
    DELETE FROM ${ns}.parent WHERE id LIKE 'BULK_%';
    UPDATE ${ns}.parent SET name=repeat('x',31*1024*1024) WHERE id='P'`);
  await reject(() => preview("parent"), /Related snapshot exceeds safe transfer limits/);
  check("Aggregate byte limit still blocks a genuinely oversized component", await absent("parent"));
  console.log(JSON.stringify({ checks, measurements: metrics }, null, 2));
} finally {
  await pool.query(`DROP SCHEMA IF EXISTS ${ns} CASCADE`);
  await pool.end();
}
