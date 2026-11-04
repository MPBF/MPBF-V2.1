require("tsx/cjs");
const { test, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { trackEvent, analyticsFailure } = require("../client/src/lib/analytics.ts");
afterEach(() => { delete global.window; });

test("SSR and development without injected tracker are safe", () => {
  assert.doesNotThrow(() => trackEvent("monthly_report", { stage: "started" }));
  global.window = {};
  assert.doesNotThrow(() => trackEvent("monthly_report", { stage: "started" }));
});

test("only explicitly allowed enums and finite aggregate counts are sent", () => {
  const calls = [];
  global.window = { umami: { track: (...args) => calls.push(args) } };
  trackEvent("data_import", {
    stage: "result", outcome: "succeeded", inserted_count: 12, rejected_count: 2,
    duration_ms: 23.8, skipped_count: NaN, record_count: -1, color_count: Infinity,
    employee: "Private employee", customer_id: "secret", filename: "private.xlsx",
    message: "private backend error", mode: "private arbitrary mode", notes: "private",
    side: "front", format: "excel",
  });
  assert.deepEqual(calls, [["data_import", {
    stage: "result", outcome: "succeeded", inserted_count: 12, rejected_count: 2,
    duration_ms: 24, side: "front", format: "excel",
  }]]);
  trackEvent("unknown_user_supplied_name", { stage: "started" });
  assert.equal(calls.length, 1);
});

test("every approved flow supports tracking without passing any business identifiers", () => {
  const calls = [];
  global.window = { umami: { track: (name, data) => calls.push({ name, data }) } };
  for (const name of ["attendance_correction", "warehouse_delivery", "customer_product", "artwork_colors", "data_import", "monthly_report"]) {
    trackEvent(name, { stage: "opened", record_count: 2 });
    trackEvent(name, { stage: "result", outcome: "succeeded", duration_ms: 100 });
  }
  assert.equal(calls.length, 12);
  assert.ok(calls.every(call => call.name.length < 50 && /^[a-z_]+$/.test(call.name)));
});

test("broken tracker, getter, and rejected promise cannot interrupt operations", async () => {
  global.window = { umami: { track() { throw new Error("tracker unavailable"); } } };
  assert.doesNotThrow(() => trackEvent("warehouse_delivery", { stage: "started" }));
  global.window = { get umami() { throw new Error("blocked tracker"); } };
  assert.doesNotThrow(() => trackEvent("warehouse_delivery", { stage: "started" }));
  global.window = { umami: { track: () => Promise.reject(new Error("blocked")) } };
  trackEvent("warehouse_delivery", { stage: "started" });
  await new Promise(resolve => setImmediate(resolve));
});

test("failure categories use status only, never raw messages", () => {
  for (const status of [401, 403]) assert.deepEqual(analyticsFailure({ status, message: "private" }), { outcome: "rejected", error_category: "authorization" });
  assert.deepEqual(analyticsFailure({ status: 409 }), { outcome: "rejected", error_category: "conflict" });
  assert.deepEqual(analyticsFailure({ status: 422 }), { outcome: "rejected", error_category: "validation" });
  assert.deepEqual(analyticsFailure({ status: 500 }), { outcome: "not_confirmed", error_category: "server" });
  assert.deepEqual(analyticsFailure(new TypeError("private URL")), { outcome: "not_confirmed", error_category: "connection" });
  assert.deepEqual(analyticsFailure(new Error("private data")), { outcome: "not_confirmed", error_category: "unknown" });
  assert.deepEqual(analyticsFailure(null), { outcome: "not_confirmed", error_category: "unknown" });
});
