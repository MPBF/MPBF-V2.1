const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");
const { test } = require("node:test");

const root = path.resolve(__dirname, "..");
const blocked = {
  dompurify: new Set(["3.4.17", "3.4.18"]),
  minimatch: new Set(["11.0.4", "11.0.10"]),
  ws: new Set(["8.21.1", "8.21.3", "8.23.1"]),
  glob: new Set(["7.2.3", "14.0.3", "14.0.7"]),
  "js-yaml": new Set(["3.15.2", "4.3.2"]),
  "cross-spawn": new Set(["7.0.6"]),
  "fast-xml-parser": new Set(["5.12.0"]),
};
const pruned = new Set([
  "node_modules", ".git", "vendor", ".venv", "venv", "target",
  "dist", "build", ".next", ".cache",
  // Ignored, untracked platform caches: never installed by the app or merged.
  ".local",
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

test("DOMPurify blocks both template-reparse attacks and preserves safe HTML in Chromium", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dompurify-security-"));
  try {
    const purifier = require("dompurify");
    assert.equal(purifier.version, "3.5.1");
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json")));
    assert.equal(pkg.overrides.dompurify, purifier.version);
    const bundle = path.join(path.dirname(require.resolve("dompurify")), "purify.min.js");
    const inputs = [
      // GHSA-hrxw-jjj6-2g2j and GHSA-qm7q-q8h9-jg8q: nested forms.
      "<form><div>{</form><form>{constructor.constructor('alert(1)')()}</form>}",
      // GHSA-qm7q-q8h9-jg8q: orphaned end tags after template stripping.
      "<b><i>}<x></x>}{</i>{constructor.constructor('alert(1)')()}</b>}",
      "<p>{{constructor.constructor('alert(1)')()}}</p>",
    ];
    const html = path.join(temp, "regression.html");
    fs.writeFileSync(html, `<!doctype html><meta charset="utf-8">
      <script src="${require("node:url").pathToFileURL(bundle).href}"></script>
      <body><script>
      try {
        if (!DOMPurify.isSupported) throw Error("Sanitizer did not initialize");
        for (const input of ${JSON.stringify(inputs)}) {
          let clean = DOMPurify.sanitize(input, { SAFE_FOR_TEMPLATES: true });
          for (let pass = 0; pass < 3; pass++) {
            const host = document.createElement("div");
            host.innerHTML = clean;
            if (/{{|}}/.test(host.textContent)) throw Error("Template expression reassembled");
            clean = host.innerHTML;
          }
        }
        const normal = DOMPurify.sanitize('<p>Hello <strong>world</strong></p>');
        if (normal !== '<p>Hello <strong>world</strong></p>') throw Error("Safe markup changed");
        const unsafe = DOMPurify.sanitize('<img src=x onerror=alert(1)><script>alert(1)<\\/script>');
        const host = document.createElement("div");
        host.innerHTML = unsafe;
        if (host.querySelector("script,[onerror]")) throw Error("Active markup survived");
        document.body.textContent = "DOMPURIFY_REGRESSIONS_PASSED";
      } catch (error) { document.body.textContent = "FAILED: " + error.message; }
      </script>`);
    const chrome = process.env.CHROMIUM_PATH ||
      execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
    const output = execFileSync(chrome, [
      "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
      `--user-data-dir=${path.join(temp, "profile")}`, "--dump-dom",
      require("node:url").pathToFileURL(html).href,
    ], { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] });
    assert.match(output, /<body>DOMPURIFY_REGRESSIONS_PASSED<\/body>/);
    // Exercise the actual dependency's consumer, not only the sanitizer API.
    const { jsPDF } = require("jspdf");
    const pdf = new jsPDF();
    pdf.text("Security dependency smoke test", 10, 10);
    assert.ok(pdf.output().startsWith("%PDF-"));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("DOMPurify manifests and lockfiles throughout the tree use patched versions", () => {
  const files = manifests();
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(text, /dompurify(?:@|["']?\s*:\s*["']?)(?:\^|~)?3\.4\.(?:17|18)(?=[\s:'"(),]|$)/);
    if (file.endsWith(".json")) {
      const data = JSON.parse(text);
      for (const [location, pkg] of Object.entries(data.packages || {})) {
        if (pkg.name === "dompurify" || location.endsWith("node_modules/dompurify")) {
          const [major, minor] = pkg.version.split(".").map(Number);
          assert.ok(major > 3 || (major === 3 && minor >= 5), `${file}: DOMPurify ${pkg.version}`);
        }
      }
    }
  }
  console.log(`Verified DOMPurify across ${files.length} filesystem-discovered manifests, configs and locks.`);
});

test("local security archive contains the reviewed source and patched matcher pin", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json")));
  const archive = path.join(root, pkg.dependencies.minimatch.replace("file:", ""));
  for (const file of ["package.json", "index.cjs", "README.md"]) {
    const archived = execFileSync("tar", ["-xOf", archive, `package/${file}`]);
    assert.deepEqual(archived, fs.readFileSync(path.join(root, "packages/minimatch-legacy", file)));
  }
  const source = JSON.parse(fs.readFileSync(path.join(root, "packages/minimatch-legacy/package.json")));
  assert.equal(source.dependencies.minimatch, "11.0.31");
  assert.ok(!fs.existsSync(path.join(root, "packages/mpbf-minimatch-legacy-1.0.3.tgz")));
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

test("glob adapter archive matches reviewed source and pins patched upstream", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json")));
  const archive = path.join(root, pkg.dependencies.glob.replace("file:", ""));
  for (const file of ["package.json", "index.cjs", "README.md"]) {
    assert.deepEqual(execFileSync("tar", ["-xOf", archive, `package/${file}`]),
      fs.readFileSync(path.join(root, "packages/glob-legacy", file)));
  }
  assert.equal(require("../packages/glob-legacy/package.json").dependencies.glob, "15.0.20");
});

test("absolute ignores remain effective in brace-containing roots for sync, callback and Promise calls", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "glob-ignore-"));
  try {
    const cwd = path.join(temp, "root{7,8}");
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(cwd, "keep.txt"), "public fixture");
    fs.writeFileSync(path.join(cwd, "skip.log"), "excluded fixture");
    const options = { cwd, root: cwd, ignore: ["/skip.log"] };
    const glob = require("glob");
    assert.deepEqual(glob.sync("*", options), ["keep.txt"]);
    assert.deepEqual(await glob("*", options), ["keep.txt"]);
    assert.deepEqual(await new Promise((resolve, reject) =>
      glob("*", options, (error, files) => error ? reject(error) : resolve(files))), ["keep.txt"]);
    assert.deepEqual(await new Promise((resolve, reject) =>
      glob(path.join(cwd, "*.missing").replaceAll("{", "[{]").replaceAll("}", "[}]"),
        (error, files) => error ? reject(error) : resolve(files))), []);
    await assert.rejects(new Promise((resolve, reject) =>
      glob(null, {}, (error, files) => error ? reject(error) : resolve(files))), TypeError);
    const modern = createRequire(require.resolve("swagger-jsdoc"))("glob");
    assert.deepEqual(await modern.glob("*", options), ["keep.txt"]);
    const archiveFiles = createRequire(require.resolve("archiver"))("archiver-utils").file;
    assert.deepEqual(archiveFiles.expand(options, "*"), ["keep.txt"]);
    const zipFiles = createRequire(require.resolve("zip-stream"))("archiver-utils").file;
    assert.deepEqual(zipFiles.expand(options, "*"), ["keep.txt"]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("Excel workbook import/export and archive glob consumers work with patched glob", async () => {
  const ExcelJS = require("exceljs");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Regression");
  sheet.addRow(["Name", "Amount"]);
  sheet.addRow(["اختبار", 123.45]);
  const bytes = await workbook.xlsx.writeBuffer();
  const restored = new ExcelJS.Workbook();
  await restored.xlsx.load(bytes);
  assert.equal(restored.worksheets[0].getCell("A2").value, "اختبار");
  assert.equal(restored.worksheets[0].getCell("B2").value, 123.45);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "glob-archive-"));
  try {
    fs.writeFileSync(path.join(temp, "keep.txt"), "fixture");
    fs.writeFileSync(path.join(temp, "skip.log"), "excluded fixture");
    const archive = require("archiver")("zip");
    const chunks = [];
    const finished = new Promise((resolve, reject) => {
      archive.on("data", chunk => chunks.push(chunk));
      archive.on("error", reject);
      archive.on("end", resolve);
    });
    archive.glob("**/*", { cwd: temp, ignore: ["**/*.log"] });
    await archive.finalize();
    await finished;
    const zip = await require("jszip").loadAsync(Buffer.concat(chunks));
    assert.deepEqual(Object.keys(zip.files), ["keep.txt"]);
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
