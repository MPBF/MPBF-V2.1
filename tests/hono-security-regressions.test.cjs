const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const semver = require("semver");

// Exercise the copy used by MCP, rather than a separate test dependency.
const mcp = createRequire(require.resolve("@modelcontextprotocol/sdk/server/mcp.js"));
const { Hono } = mcp("hono");
const { csrf } = mcp("hono/csrf");
const { validator } = mcp("hono/validator");
const { mount } = mcp("hono/mount");
const { css, Style } = mcp("hono/css");
const { html } = mcp("hono/html");
const root = path.resolve(__dirname, "..");

test("npm and pnpm resolve Hono beyond all five vulnerable ranges", () => {
  const manifest = JSON.parse(readFileSync(path.join(root, "package.json")));
  assert.ok(semver.gte(manifest.overrides.hono, "4.13.16"));
  const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json")));
  const entries = Object.entries(lock.packages).filter(([location]) => location.endsWith("node_modules/hono"));
  assert.ok(entries.length);
  for (const [location, entry] of entries) {
    assert.ok(semver.gte(entry.version, "4.13.16"), `${location}@${entry.version}`);
  }
  const pnpm = readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8");
  const versions = [...pnpm.matchAll(/^ {2}hono@(\d+\.\d+\.\d+):/gm)];
  assert.ok(versions.length);
  for (const [, version] of versions) assert.ok(semver.gte(version, "4.13.16"));
});

test("GHSA-h7mg-cq63-vhpq: wildcard authentication cannot be skipped", async () => {
  const app = new Hono();
  app.use("/api/:tenant{[^/]+}/admin/*", c => c.text("denied", 401));
  app.get("/api/:tenant/admin/:id", c => c.text("private"));
  assert.equal((await app.request("/api/acme/admin/1")).status, 401);

  const wildcard = new Hono();
  wildcard.use("/admin/*", c => c.text("denied", 401));
  wildcard.get("/admin*", c => c.text("private"));
  assert.equal((await wildcard.request("/admin/secret")).status, 401);

  const global = new Hono();
  global.use("*", c => c.text("denied", 401));
  for (const terminator of ["%0A", "%0D", "%E2%80%A8", "%E2%80%A9"]) {
    assert.equal((await global.request(`/missing${terminator}`)).status, 401);
  }
});

test("GHSA-4m76-xfj5-7975: mounting preserves protected paths", async () => {
  for (const middleware of [false, true]) {
    const child = new Hono();
    child.get("/admin/secret", c => c.text("private"));
    child.get("/public", c => c.text("public"));
    const app = new Hono();
    app.use("/app/admin/*", c => c.text("denied", 401));
    if (middleware) app.all("/app/*", mount(child.fetch));
    else app.mount("/app", child.fetch);
    assert.equal((await app.request("/app/public")).status, 200);
    assert.equal((await app.request("/app/admin/secret")).status, 401);
    assert.notEqual((await app.request("/app/public%5C..%5Cadmin/secret")).status, 200);

    const dynamic = new Hono();
    dynamic.use("/api/:tenant/admin/*", c => c.text("denied", 401));
    if (middleware) dynamic.all("/api/:tenant/*", mount(child.fetch));
    else dynamic.mount("/api/:tenant", child.fetch);
    assert.equal((await dynamic.request("/api/a/public")).status, 200);
    assert.notEqual((await dynamic.request("/api/a/xxxxx/admin/secret")).status, 200);
  }
});

test("GHSA-46wx-v44x-9hh2: CSRF rejects cross-origin hyperlink auditing", async () => {
  const app = new Hono();
  app.use("*", csrf());
  app.post("/toggle", c => c.text("changed"));
  for (const origin of ["https://attacker.invalid", "http://localhost"]) {
    const response = await app.request("/toggle", {
      method: "POST",
      headers: { "Content-Type": "text/ping", Origin: origin },
      body: "PING",
    });
    assert.equal(response.status, origin === "http://localhost" ? 200 : 403);
  }
});

test("GHSA-4h7h-rv7c-7m2v: form validation sees fields with extra content-type parameters", async () => {
  const app = new Hono();
  app.post("/", validator("form", (value, c) => {
    if (value.role === "admin") return c.text("denied", 403);
    return value;
  }), c => c.json(c.req.valid("form")));
  for (const parameters of ["; charset=utf-8", ""]) {
    const response = await app.request("/", {
      method: "POST",
      headers: { "Content-Type": `multipart/form-data;  boundary=synthetic${parameters}` },
      body: '--synthetic\r\nContent-Disposition: form-data; name="role"\r\n\r\nadmin\r\n--synthetic--\r\n',
    });
    assert.equal(response.status, 403);
  }
  const normal = new FormData();
  normal.append("role", "reader");
  const response = await app.request("/", { method: "POST", body: normal });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { role: "reader" });
});

test("GHSA-3gg2-335m-rxc6: CSS interpolation cannot split a closing style tag", async () => {
  const injected = '/style><script>alert("synthetic")</script>';
  for (const className of [css`content:"<${injected}"`, css`content:"${"<"}${injected}"`]) {
    const output = String(await html`${Style()}<div class="${className}">safe</div>`);
    assert.ok(!output.includes("<script>"), output);
    assert.equal((output.match(/<\/style>/g) || []).length, 1, output);
  }
});
