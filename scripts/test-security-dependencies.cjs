const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");
const { test } = require("node:test");

const root = path.resolve(__dirname, "..");
const blocked = {
  minimatch: new Set(["11.0.4"]),
  ws: new Set(["8.21.1", "8.21.3"]),
  glob: new Set(["14.0.3"]),
  "cross-spawn": new Set(["7.0.6"]),
  "fast-xml-parser": new Set(["5.12.0"]),
};
const pruned = new Set([
  "node_modules", ".git", "vendor", ".venv", "venv", "target",
  "dist", "build", ".next", ".cache",
]);
function manifests(dir = root, result = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory() && !pruned.has(entry.name)) manifests(file, result);
    else if (entry.isFile() && [
      "package.json", "package-lock.json", "npm-shrinkwrap.json",
      "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock",
    ].includes(entry.name)) result.push(file);
  }
  return result;
}
function safe(name, version, file) {
  assert.ok(!blocked[name]?.has(version), `${path.relative(root, file)} pins ${name}@${version}`);
}

test("all filesystem-discovered manifests and locks exclude reported package/version pairs", () => {
  const files = manifests();
  assert.ok(files.includes(path.join(root, "packages/minimatch-legacy/package.json")));
  assert.ok(files.includes(path.join(root, ".agents/skills/brainstorming/scripts/package-lock.json")));
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    if (file.endsWith(".json")) {
      const data = JSON.parse(text);
      for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides", "resolutions"]) {
        for (const [name, version] of Object.entries(data[field] || {})) {
          if (typeof version === "string") safe(name.split("@")[0], version, file);
        }
      }
      for (const [location, pkg] of Object.entries(data.packages || {})) {
        safe(pkg.name || location.split("node_modules/").at(-1), pkg.version, file);
      }
      // npm v1 locks use a recursive dependency map.
      function legacy(deps) {
        for (const [name, pkg] of Object.entries(deps || {})) {
          if (pkg && typeof pkg === "object") {
            safe(name, pkg.version, file);
            legacy(pkg.dependencies);
          }
        }
      }
      legacy(data.dependencies);
    } else {
      for (const [name, versions] of Object.entries(blocked)) {
        for (const version of versions) {
          const escaped = version.replaceAll(".", "\\.");
          assert.ok(!new RegExp(`(?:^|[\\s'"])${name}(?:@|:\\s*['"]?)${escaped}(?=[\\s:'"(),]|$)`, "m").test(text),
            `${file} pins ${name}@${version}`);
        }
      }
    }
  }
  console.log(`Checked ${files.length} manifest/config/lock files, including editor metadata and ignored tooling.`);
});

test("local security archive contains the reviewed source and patched matcher pin", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json")));
  const archive = path.join(root, pkg.dependencies.minimatch.replace("file:", ""));
  for (const file of ["package.json", "index.cjs", "README.md"]) {
    const archived = execFileSync("tar", ["-xOf", archive, `package/${file}`]);
    assert.deepEqual(archived, fs.readFileSync(path.join(root, "packages/minimatch-legacy", file)));
  }
  const source = JSON.parse(fs.readFileSync(path.join(root, "packages/minimatch-legacy/package.json")));
  assert.equal(source.dependencies.minimatch, "11.0.10");
  assert.ok(!fs.existsSync(path.join(root, "packages/mpbf-minimatch-legacy-1.0.2.tgz")));
});

test("legacy and modern glob consumers traverse real files with the patched matcher", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dependency-glob-"));
  try {
    fs.mkdirSync(path.join(temp, "nested"));
    fs.writeFileSync(path.join(temp, "nested", "example.txt"), "fixture");
    fs.writeFileSync(path.join(temp, "nested", "skip.js"), "fixture");
    const legacy = require("minimatch");
    assert.equal(typeof legacy, "function");
    assert.ok(legacy("nested/example.txt", "**/*.txt"));
    assert.ok(legacy.defaults({ nocase: true })("EXAMPLE.TXT", "*.txt"));
    const glob = require("glob");
    assert.deepEqual(glob.sync("**/*.txt", { cwd: temp }), ["nested/example.txt"]);
    assert.deepEqual(await new Promise((resolve, reject) =>
      glob("**/*.txt", { cwd: temp }, (error, files) => error ? reject(error) : resolve(files))),
    ["nested/example.txt"]);
    const modern = createRequire(require.resolve("swagger-jsdoc"))("glob");
    assert.deepEqual(await modern.glob("**/*", { cwd: temp, nodir: true, ignore: ["**/*.js"] }),
      ["nested/example.txt"]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("patched process spawning and XML validation preserve normal behavior", () => {
  const result = require("cross-spawn").sync(process.execPath, ["-e", "process.stdout.write('safe')"], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "safe");
  const { XMLParser, XMLValidator } = require("fast-xml-parser");
  assert.equal(XMLValidator.validate('<root attr="ok"><value>7</value></root>'), true);
  assert.deepEqual(new XMLParser().parse("<root><value>7</value></root>"), { root: { value: 7 } });
  assert.notEqual(XMLValidator.validate('<root attr="unterminated></root>'), true);
});

test("patched WebSocket server exchanges data and automatic pong responses", async () => {
  const { WebSocketServer, WebSocket } = require("ws");
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  let client;
  const timer = setTimeout(() => client?.terminate(), 5000);
  try {
    await new Promise(resolve => server.once("listening", resolve));
    server.on("connection", socket => socket.on("message", data => socket.send(data)));
    client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    await new Promise((resolve, reject) => { client.once("open", resolve); client.once("error", reject); });
    const message = new Promise(resolve => client.once("message", data => resolve(data.toString())));
    client.send("fixture");
    assert.equal(await message, "fixture");
    const pong = new Promise(resolve => client.once("pong", data => resolve(data.toString())));
    client.ping("ping");
    assert.equal(await pong, "ping");
  } finally {
    clearTimeout(timer);
    client?.terminate();
    await new Promise(resolve => server.close(resolve));
  }
});
