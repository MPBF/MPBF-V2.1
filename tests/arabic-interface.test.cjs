const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const postcss = require("postcss");
const createFixture = require("../scripts/lib/arabic-interface-fixture.cjs");

test("local variable fonts have real WOFF2 contents and a redistribution license", () => {
  for (const subset of ["arabic", "latin"]) {
    const font = fs.readFileSync(`client/public/fonts/noto-sans-arabic-${subset}.woff2`);
    assert.equal(font.subarray(0, 4).toString(), "wOF2");
    assert.ok(font.length > 20000 && font.length < 200000);
  }
  assert.match(fs.readFileSync("client/public/fonts/OFL.txt", "utf8"), /SIL OPEN FONT LICENSE/);
});

test("Arabic UI faces support all used weights, swap, and preserve numeric separation", () => {
  const css = fs.readFileSync("client/src/index.css", "utf8");
  const ast = postcss.parse(css);
  const faces = [];
  ast.walkAtRules("font-face", rule => faces.push(rule.toString()));
  assert.equal(faces.length, 2);
  for (const face of faces) {
    assert.match(face, /font-weight:\s*100 900/);
    assert.match(face, /font-display:\s*swap/);
    assert.match(face, /src:\s*url\("\/fonts\//);
  }
  assert.doesNotMatch(css, /family=Cairo|font-family:\s*"Cairo"/);
  assert.match(css, /--font-ui:\s*"Noto Sans Arabic", Tahoma, Arial, sans-serif/);
  assert.match(css, /\.mono\s*\{[^}]*"IBM Plex Mono"[^}]*unicode-bidi:isolate/);
  assert.match(css, /@media screen\s*\{[\s\S]*letter-spacing:\s*normal/);
  assert.doesNotMatch(css, /font-family:[^;]*!important/);
});

test("paper and voucher typography stay independent of screen font", () => {
  assert.match(fs.readFileSync("client/src/components/OrderPrintPage.css", "utf8"), /font-family: "Times New Roman", Times, serif/);
  assert.match(fs.readFileSync("client/src/lib/receipt-print.ts", "utf8"), /font-family:Tahoma,Arial,sans-serif/);
});

test("role-only presentation is lazy and HR grids constrain wide tables", () => {
  assert.doesNotMatch(fs.readFileSync("client/src/index.css", "utf8"), /\.permission-group-head/);
  assert.match(fs.readFileSync("client/src/pages/admin/RolesAdmin.tsx", "utf8"), /import "\.\/RolesAdmin.css"/);
  assert.match(fs.readFileSync("client/src/pages/human-resources.css", "utf8"), /\.hr-page \{[^}]*grid-template-columns:minmax\(0,1fr\)/);
});

test("shared muted Arabic text meets normal-text contrast on paper and white", () => {
  const css = fs.readFileSync("client/src/styles/theme-tokens.css", "utf8");
  const color = name => css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`))[1];
  const luminance = hex => {
    const [r,g,b] = hex.slice(1).match(/../g).map(value => parseInt(value,16)/255)
      .map(value => value<=0.04045 ? value/12.92 : ((value+0.055)/1.055)**2.4);
    return 0.2126*r+0.7152*g+0.0722*b;
  };
  for (const token of ["muted","theme-customer-product-modal-cp-modal-cp-muted","theme-user-dashboard-self-page-self-muted"]) {
    for (const background of [color("paper"),color("panel")]) {
      assert.ok((luminance(background)+0.05)/(luminance(color(token))+0.05)>=4.5, `${token} contrast on ${background}`);
    }
  }
});

test("audit fixture supports synthetic customer writes without any database or provider", () => {
  const fixture = createFixture({ customer: { id: "CID010", name: "Fixture", name_ar: "تجربة" }, product: {}, order: {}, employee: {} });
  const url = value => new URL(value, "http://fixture.test");
  const created = fixture.respond(url("/api/customers"), "POST", { name: "Synthetic only" }).data;
  assert.equal(fixture.customers.length, 2);
  fixture.respond(url(`/api/customers/${created.id}`), "PUT", { name_ar: "معدل" });
  assert.equal(fixture.customers[1].name_ar, "معدل");
  fixture.respond(url(`/api/customers/${created.id}`), "DELETE");
  assert.equal(fixture.customers.length, 1);
  assert.equal(fixture.writes.length, 3);
  assert.equal(fixture.respond(url("/api/notifications/messages"), "POST", {}), undefined);
});
