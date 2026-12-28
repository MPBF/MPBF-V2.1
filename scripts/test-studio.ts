/** Studio rules and API on a real database, inside a transaction that is always rolled back. */
import assert from "node:assert/strict";
import express from "express";
import pg from "pg";
import { createStudioRouter } from "../server/studio/routes";
import { containContents, contentsFit, maxContent, cutAreaCm2, defaultConfig, defaultDesign, fitContents, geometryProblems, limitProblems, presetFor, tshirtCut, weigh, BAG_TYPES, type Design } from "../shared/studio";

const make = (change: Partial<Design>): Design => ({ ...defaultDesign(), ...change });
const config = defaultConfig();

// Weight: 2 layers x 40x60 cm x 20 um x 0.95 = 9.12 g, never doubled twice.
const flat = make({ ...presetFor("flat"), width: 40, length: 60 });
assert.equal(+weigh(flat, config).grams.toFixed(3), 9.12);
for (const type of BAG_TYPES) assert.deepEqual(geometryProblems(make(presetFor(type))), [], type);
const tshirt = make(presetFor("tshirt"));
for (const [width, length] of [[8, 10], [30, 55], [60, 90], [120, 40]]) {
  const cut = tshirtCut(width, length);
  assert.deepEqual(geometryProblems(make({ ...presetFor("tshirt"), width, length, gussetLeft: 0, gussetRight: 0, ...cut })), [], `U ${width}x${length}`);
  assert.ok(cut.cutDepth > cut.cutWidth / 2, "U is deeper than a half circle");
}
assert.deepEqual([presetFor("diecut").cutWidth, presetFor("diecut").cutDepth], [9, 2]);
assert.ok(cutAreaCm2(tshirt) > 0 && cutAreaCm2(tshirt) < 2 * 16 * 14);
assert.ok(geometryProblems({ ...tshirt, gussetLeft: 16 }).length, "crossing gussets");
assert.ok(geometryProblems({ ...tshirt, cutWidth: 28 }).length, "handles too narrow");
assert.ok(limitProblems(tshirt, config).length, "unconfigured limits block");
const range = (min: number, max: number) => ({ min, max });
const ready = { ...config, rules: [{ type: "tshirt" as const, resin: "HDPE" as const, enabled: true,
  width: range(10, 60), length: range(20, 90), thickness: range(10, 40), gusset: range(0, 12), handle: range(2.5, 12) }] };
assert.deepEqual(limitProblems(tshirt, ready), []);
assert.ok(limitProblems({ ...tshirt, thickness: 41 }, ready).length);
const box = { kind: "box" as const, width: 16, depth: 10, height: 8, count: 1, color: "#000000", lying: false };
assert.equal(fitContents({ ...tshirt, contents: box }).status, "fits");
assert.equal(fitContents({ ...tshirt, contents: { ...box, width: 60 } }).status, "no");
assert.equal(fitContents({ ...tshirt, contents: { ...box, count: 20 } }).status, "no");

const big = { ...tshirt, contents: { ...box, width: 60, depth: 40, height: 30, count: 6 } };
for (const type of BAG_TYPES) for (const kind of ["box", "sandwich", "cylinder", "drink", "trash"] as const) {
  const design = make({ ...presetFor(type), contents: { ...big.contents, kind } });
  assert.ok(contentsFit({ ...design, contents: containContents(design) }), `${type} ${kind} contained`);
}
const limit = maxContent({ ...tshirt, contents: box }, "width");
assert.ok(contentsFit({ ...tshirt, contents: { ...box, width: limit } }) && !contentsFit({ ...tshirt, contents: { ...box, width: limit + 0.5 } }));

async function api() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("BEGIN");
  // Route transactions become savepoints so the whole run rolls back.
  const nested = (q: string, v?: unknown[]) => client.query(q === "BEGIN" ? "SAVEPOINT s" : q === "COMMIT" ? "RELEASE SAVEPOINT s" : q === "ROLLBACK" ? "ROLLBACK TO SAVEPOINT s" : q, v as any);
  const db: any = { query: nested, connect: async () => ({ query: nested, release() {} }) };
  const users = (await client.query("SELECT id, role_id FROM users ORDER BY id LIMIT 2")).rows;
  const app = express();
  app.use(express.json({ limit: "16mb" }));
  app.use((req: any, _res, next) => {
    req.user = { ...users[Number(req.headers["x-user"] ?? 0)], permissions: String(req.headers["x-permissions"] ?? "").split(",") };
    next();
  });
  app.use(createStudioRouter(db));
  app.use((e: any, _q: any, res: any, _n: any) => res.status(e.status || 500).json({ message: e.message }));
  const server = app.listen(0);
  const call = async (method: string, path: string, body?: unknown, permissions = "view_studio", user = 0) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as any).port}/studio${path}`, {
      method, headers: { "content-type": "application/json", "x-permissions": permissions, "x-user": String(user) },
      body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() as any };
  };
  try {
    assert.equal((await call("GET", "/projects", undefined, "view_orders")).status, 403);
    assert.equal((await call("GET", "/bootstrap")).status, 200);
    assert.equal((await call("GET", "/settings")).status, 403);
    const input = { name: "test", customer_id: null, design: tshirt, snapshot: null };
    const created = await call("POST", "/projects", input);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const project = created.body.id;
    assert.equal((await call("POST", "/projects", { ...input, design: { ...tshirt, gussetLeft: 20 } })).status, 400);
    assert.equal((await call("POST", `/projects/${project}/versions/1/approve`)).status, 409, "no limits yet");
    const settings = await call("GET", "/settings", undefined, "manage_studio");
    assert.equal((await call("PUT", "/settings", { version: settings.body.version, config: ready }, "manage_studio")).status, 200);
    assert.equal((await call("PUT", "/settings", { version: settings.body.version, config: ready }, "manage_studio")).status, 409, "stale");
    const inverted = { ...ready, rules: [{ ...ready.rules[0], width: range(60, 10) }] };
    assert.equal((await call("PUT", "/settings", { version: settings.body.version + 1, config: inverted }, "manage_studio")).status, 400);
    assert.equal((await call("POST", `/projects/${project}/versions/1/approve`)).status, 200);
    assert.equal((await call("PUT", `/projects/${project}`, { ...input, design: { ...tshirt, width: 32 } })).body.version, 2);
    const first = await call("GET", `/projects/${project}?version=1`);
    assert.equal(first.body.version.design.width, 30, "old version unchanged");
    assert.ok(first.body.version.approved_at);
    assert.equal((await call("GET", `/projects/${project}`)).body.version.approved_at, null);
    assert.equal((await call("POST", `/projects/${project}/versions/1/quote`, { notes: "" })).status, 201);
    assert.equal((await call("POST", `/projects/${project}/versions/1/quote`, { notes: "" })).status, 409);
    assert.equal((await call("GET", "/quotes")).body.filter((q: any) => q.project_id === project).length, 1);
    if (users[1]) assert.equal((await call("GET", `/projects/${project}`, undefined, "view_studio", 1)).status, 404, "isolated");
    assert.equal((await call("DELETE", `/projects/${project}`)).status, 409);
  } finally {
    await client.query("ROLLBACK");
    await client.end();
    server.close();
  }
}
api().then(() => console.log("studio: all checks passed"), error => { console.error(error); process.exit(1); });
