const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const http = require("node:http");
const { createRequire } = require("node:module");
const test = require("node:test");

// Resolve through the actual application consumers, not a separately installed copy.
const cloud = createRequire(require.resolve("@google-cloud/storage"));
const mcp = createRequire(require.resolve("@modelcontextprotocol/sdk/server/mcp.js"));
const { createAdaptorServer } = mcp("@hono/node-server");

async function listen(t, options) {
  const server = createAdaptorServer(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  return server;
}

function request(server, path) {
  return new Promise((resolve, reject) => {
    const req = http.get({
      hostname: "127.0.0.1", port: server.address().port, path,
    }, res => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
  });
}

test("Cloud Storage XML parser preserves normal XML and bounds unterminated stop nodes", () => {
  const { XMLParser } = cloud("fast-xml-parser");
  const parser = new XMLParser({ stopNodes: ["stop"] });
  assert.deepEqual(parser.parse("<stop><b>raw</b></stop>"), { stop: "<b>raw</b>" });
  assert.deepEqual(new XMLParser().parse("<List><Key>synthetic.xml</Key></List>"), {
    List: { Key: "synthetic.xml" },
  });
  // Isolate a CPU-exhaustion regression so it cannot hang the entire test runner.
  const output = execFileSync(process.execPath, ["-e", `
    const assert = require("node:assert/strict");
    const { XMLParser } = require(${JSON.stringify(cloud.resolve("fast-xml-parser"))});
    assert.throws(() => new XMLParser({ stopNodes: ["stop"] })
      .parse("<stop>" + "<a ".repeat(250000)));
    console.log("bounded");
  `], { encoding: "utf8", timeout: 5000 });
  assert.match(output, /bounded/);
});

test("MCP's Hono adapter rejects raw path backslashes without rejecting query or encoded backslashes", async t => {
  const server = await listen(t, { fetch: () => new Response("synthetic") });
  for (const path of ["/admin\\secret", "/public\\..\\admin/secret", "http://example.invalid/admin\\secret"]) {
    assert.equal(await request(server, path), 400, path);
  }
  for (const path of ["/public", "/public?q=\\", "/public%5Cfile"]) {
    assert.equal(await request(server, path), 200, path);
  }
});

test("MCP's Hono adapter handles a socket reset while asynchronous WebSocket authorization is pending", async t => {
  const { WebSocketServer } = require("ws");
  const wss = new WebSocketServer({ noServer: true });
  t.after(() => wss.close());
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const server = await listen(t, {
    websocket: { server: wss },
    fetch: async req => {
      if (new URL(req.url).pathname === "/ws") await pending;
      return new Response("synthetic");
    },
  });
  const upgraded = once(server, "upgrade");
  const req = http.get({
    hostname: "127.0.0.1", port: server.address().port, path: "/ws",
    headers: {
      Connection: "Upgrade", Upgrade: "websocket",
      "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "c3ludGhldGljLXRlc3QhIQ==",
    },
  });
  req.on("error", () => {}); // The deliberately reset client is expected to fail.
  t.after(() => { finish(); req.destroy(); });
  const [, socket] = await upgraded;
  // The adapter must install its listener before awaiting the application.
  assert.ok(socket.listenerCount("error") > 0, "pending upgrade must have a socket error handler");
  const closed = new Promise(resolve => socket.once("close", resolve));
  // Inject the same server-side event as a TCP reset, without OS timing races.
  socket.emit("error", Object.assign(new Error("synthetic reset"), { code: "ECONNRESET" }));
  socket.destroy();
  await closed;
  finish();
  assert.equal(await request(server, "/health"), 200, "server remains usable after reset");
});
