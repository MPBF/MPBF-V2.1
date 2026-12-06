// Synthetic HTTP and database doubles only. Never imports the application's DB.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import express from "express";
import { archiveSyncEnabled } from "../server/notifications/bridge-config";
import { createWhatsAppBridge, readPrimaryMedia, startWhatsAppArchiveWorker, synchronizeWhatsAppArchive, whatsappRuntimeStatus } from "../server/notifications/bridge";
import { createWhatsAppWebhook } from "../server/notifications/delivery";
import { requestAttendanceAuthority } from "../server/notifications/attendance-authority";
import type { Database } from "../server/integrations/common";

let checks = 0;
function check(name: string, value: unknown) {
  assert.ok(value, name); checks++; console.log(`PASS ${name}`);
}
const syntheticKey = "fixture-only-archive-authority-key-".repeat(2);
const statements: { sql: string; params: unknown[] }[] = [];
const instance = "00000000-0000-4000-8000-000000000001";
const query = async (sql: string, params: unknown[] = []) => {
  statements.push({sql, params});
  if (sql.includes("to_regclass")) return { rows: [{ready:true}] };
  if (sql.includes("SELECT * FROM notification_settings")) return { rows: [{
    waba_id:"12345", phone_number_id:"67890", enabled:false,
  }] };
  if (sql.includes("SELECT * FROM notification_whatsapp_sync"))
    return { rows: [{instance_id:instance, pull_cursor:"0", push_cursor:"0", peer_url:null}] };
  if (sql.includes("last_success_at,error_code")) return { rows: [{last_success_at:null,error_code:null}] };
  if (sql.includes("max(created_at)")) return { rows: [{stamp:null}] };
  if (sql.includes("INSERT INTO notification_whatsapp_events")) return { rows:[{id:"1"}] };
  return { rows: [] };
};
const db = { query, connect:async () => ({query, release(){}}) } as unknown as Database;
let networkCalls = 0;
const neverFetch = (async () => { networkCalls++; throw new Error("Archive network must not run"); }) as typeof fetch;
const app = express();
app.use("/bridge", express.json(), createWhatsAppBridge(db));
app.use("/webhook", express.raw({type:"application/json"}), createWhatsAppWebhook(db));
app.use((error: any, _req: any, res: any, _next: any) =>
  res.status(error.status ?? 500).json({message:error.message}));
const server = app.listen(0, "127.0.0.1");
try {
  await once(server, "listening");
  const port = (server.address() as {port:number}).port;
  const base = `http://127.0.0.1:${port}`;
  process.env.WHATSAPP_PRIMARY_URL = "https://primary.example.com";
  process.env.WHATSAPP_SYNC_SECRET = syntheticKey;
  process.env.META_APP_SECRET = "fixture-only-meta-app-secret";
  process.env.META_VERIFY_TOKEN = "fixture-only-meta-verify-token";
  for (const flag of [undefined, "false", "TRUE", "1"]) {
    if (flag === undefined) delete process.env.WHATSAPP_ARCHIVE_SYNC_ENABLED;
    else process.env.WHATSAPP_ARCHIVE_SYNC_ENABLED = flag;
    check(`Replication requires explicit opt-in (${flag ?? "unset"})`, !archiveSyncEnabled());
    process.env.NODE_ENV = "development";
    const before = statements.length;
    const result = await synchronizeWhatsAppArchive(db, neverFetch);
    check("Disabled worker does not read/write the DB", statements.length === before);
    check("Disabled worker returns an explicit reason", result.reason === "ARCHIVE_SYNC_DISABLED");
    await assert.rejects(readPrimaryMedia("synthetic-archive-key", neverFetch),
      (error: any) => error.status === 503 && /disabled to isolate environments/.test(error.message_en));
  }
  process.env.WHATSAPP_ARCHIVE_SYNC_ENABLED = "false";
  for (const environment of ["development", "production"]) {
    process.env.NODE_ENV = environment;
    const status = await whatsappRuntimeStatus(db);
    check(`${environment} status does not advertise synchronization`, !status.sync.configured && status.sync.primary_url === null);
    for (const [method,path] of [["GET","/events?after=0"],["POST","/events"],["GET","/media?key=fixture"]]) {
      const before = statements.length;
      const response = await fetch(`${base}/bridge${path}`, {
        method, headers:{Authorization:`Bearer ${syntheticKey}`, "Content-Type":"application/json"},
        ...(method === "POST" ? {body:JSON.stringify({events:[]})} : {}),
      });
      check(`${environment} blocks ${method} ${path}`, response.status === 503 && (await response.json()).code === "ARCHIVE_SYNC_DISABLED");
      check("Blocked bridge route does not access the DB", statements.length === before);
    }
    const unsigned = await fetch(`${base}/webhook`, {method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({object:"whatsapp_business_account"})});
    check(`${environment} still rejects unsigned webhooks`, unsigned.status === 403);
  }
  const claim = {action:"reserve" as const,waba_id:"12345",phone_number_id:"67890",occurrence_key:"a".repeat(64)};
  const noAuth = await fetch(`${base}/bridge/attendance/claim`, {method:"POST",
    headers:{"Content-Type":"application/json"},body:JSON.stringify(claim)});
  check("Attendance authority still requires its own authentication", noAuth.status === 401);
  process.env.NODE_ENV = "development";
  const mirrorClaim = await fetch(`${base}/bridge/attendance/claim`, {method:"POST",
    headers:{Authorization:`Bearer ${syntheticKey}`,"Content-Type":"application/json"},body:JSON.stringify(claim)});
  check("Development cannot become sending authority", mirrorClaim.status === 409);
  let authorityCalls = 0;
  const decision = await requestAttendanceAuthority(claim, (async (url, options) => {
    authorityCalls++;
    check("Authority request is not an archive transfer", String(url).endsWith("/attendance/claim"));
    check("Authority retains authenticated no-redirect protection", options?.redirect === "error"
      && String((options?.headers as Record<string,string>).Authorization).startsWith("Bearer "));
    return new Response(JSON.stringify({allowed:false,reason:"NOT_PRIMARY"}), {status:200});
  }) as typeof fetch);
  check("Disabling archive never grants sending authority", !decision.allowed && authorityCalls === 1);
  delete process.env.WHATSAPP_PRIMARY_URL;
  await assert.rejects(requestAttendanceAuthority(claim, neverFetch));
  check("Unavailable authority fails closed without archive fallback", networkCalls === 0);
  process.env.NODE_ENV = "production";
  const body = JSON.stringify({object:"whatsapp_business_account", entry:[{id:"12345",changes:[{
    field:"messages",value:{metadata:{phone_number_id:"67890"},contacts:[],messages:[{
      id:"fixture-message-only",from:"15550000000",type:"text",timestamp:"1796550000",text:{body:"synthetic"},
    }]},
  }]}]});
  const signature = "sha256=" + createHmac("sha256", process.env.META_APP_SECRET!).update(body).digest("hex");
  const signed = await fetch(`${base}/webhook`, {method:"POST",
    headers:{"Content-Type":"application/json","x-hub-signature-256":signature},body});
  check("Primary signed reception remains available with outbound disabled", signed.status === 200);
  check("Signed incoming message still enters its local archive", statements.some(s=>s.sql.includes("INSERT INTO notification_whatsapp_archive")));
  const verified = await fetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=fixture-only-meta-verify-token&hub.challenge=fixture-ok`);
  check("Meta verification remains available", verified.status === 200 && await verified.text() === "fixture-ok");
  check("No existing archive rows are deleted", !statements.some(s=>/\bDELETE\b/i.test(s.sql)));
  check("No unintended archive network calls", networkCalls === 0);
  // A stale source URL must not start the worker or reopen archive endpoints.
  process.env.WHATSAPP_PRIMARY_URL = "https://primary.example.com";
  check("Retained peer settings do not enable replication", !archiveSyncEnabled());
  process.env.NODE_ENV = "development";
  const realInterval = globalThis.setInterval;
  const realFetch = globalThis.fetch;
  let workerTick: (() => void) | undefined;
  const fixtureTimer = {unref(){}} as ReturnType<typeof setInterval>;
  try {
    globalThis.setInterval = ((callback: () => void) => {
      workerTick = callback; return fixtureTimer;
    }) as typeof setInterval;
    globalThis.fetch = neverFetch;
    const stopWorker = startWhatsAppArchiveWorker(db);
    try {
      assert.ok(workerTick);
      workerTick();
      for (let i=0; i<5; i++) await new Promise<void>(resolve => setImmediate(resolve));
      check("Background worker keeps local archiving without remote transfer", networkCalls === 0);
    } finally { stopWorker(); }
  } finally { globalThis.setInterval = realInterval; globalThis.fetch = realFetch; }
  const dbSource = readFileSync("server/db.ts", "utf8");
  check("Both app/session pools use the runtime database", (dbSource.match(/connectionString: process\.env\.DATABASE_URL/g) ?? []).length === 2);
  check("Production cannot load a workspace .env fallback", dbSource.includes('if (process.env.NODE_ENV !== "production") loadDotEnvFile();'));
  console.log(`Verified ${checks} environment isolation checks with synthetic data only.`);
} finally {
  await new Promise<void>(resolve => server.close(() => resolve()));
}
