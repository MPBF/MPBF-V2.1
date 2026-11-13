import { Router } from "express";
import { z } from "zod";
import { endpoint, httpError, transaction, type Database } from "../integrations/common";
import { safeEqual } from "../integrations/security";
import { appendArchivePacket, archiveOutbound, archivePacket, packetKey, localArchiveOrigin, readArchiveState } from "./archive";
import { readSettings } from "./service";
import type { WhatsAppRuntimeStatus } from "../../shared/whatsapp-archive";

const cursor = z.string().regex(/^\d{1,18}$/);
const envelope = z.object({
  event_key: z.string().regex(/^[a-f0-9]{64}$/),
  origin: z.string().uuid(), payload: archivePacket,
}).strict();
type Envelope = z.infer<typeof envelope>;

function bridgeSecret() {
  const key = process.env.WHATSAPP_SYNC_SECRET;
  if (!key) return null;
  if (key.length < 32 || key.length > 500)
    throw httpError(503, "تحقق من WHATSAPP_SYNC_SECRET (32 حرفًا على الأقل)", "Check WHATSAPP_SYNC_SECRET (at least 32 characters)");
  return key;
}
function primaryUrl() {
  const raw = process.env.WHATSAPP_PRIMARY_URL;
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw); } catch {
    throw httpError(503, "تحقق من WHATSAPP_PRIMARY_URL", "Check WHATSAPP_PRIMARY_URL");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash
    || url.pathname !== "/" || url.port || url.hostname === "localhost" || /^[\d.[\]:]+$/.test(url.hostname)
    || /\.(local|internal|localhost)$/.test(url.hostname))
    throw httpError(503, "استخدم نطاق الإنتاج HTTPS فقط في WHATSAPP_PRIMARY_URL", "Use only the HTTPS production origin in WHATSAPP_PRIMARY_URL");
  return url.origin;
}

export async function archiveSchemaReady(db: Database) {
  const { rows } = await db.query(`SELECT to_regclass('notification_whatsapp_archive') IS NOT NULL
    AND to_regclass('notification_whatsapp_events') IS NOT NULL
    AND to_regclass('notification_whatsapp_sync') IS NOT NULL
    AND to_regclass('notification_whatsapp_outbound_marks') IS NOT NULL AS ready`);
  return !!rows[0].ready;
}
export async function requireArchiveSchema(db: Database) {
  if (!await archiveSchemaReady(db))
    throw httpError(503, "جداول أرشيف واتساب غير جاهزة؛ طبّق تحديث قاعدة البيانات أولًا", "WhatsApp archive tables are not ready; apply the database update first");
}
export async function whatsappRuntimeStatus(db: Database): Promise<WhatsAppRuntimeStatus> {
  const production = process.env.NODE_ENV === "production";
  const ready = await archiveSchemaReady(db);
  const sync = ready ? (await db.query(`SELECT last_success_at,error_code FROM notification_whatsapp_sync WHERE id=1`)).rows[0] : null;
  const last = ready ? (await db.query(`SELECT max(created_at) AS stamp FROM notification_whatsapp_events
    WHERE payload->>'kind'='webhook'`)).rows[0]?.stamp : null;
  const secret = bridgeSecret();
  const primary = primaryUrl();
  return { environment: production ? "production" : "development", schema_ready: ready, last_webhook_at: last ?? null,
    sync: { mode: production ? "primary" : "mirror", configured: !!secret && (production || !!primary),
      primary_url: primary, last_success_at: sync?.last_success_at ?? null, error_code: sync?.error_code ?? null } };
}

async function importEnvelopes(db: Database, entries: Envelope[]) {
  await transaction(db, async tx => {
    const settings = await readSettings(tx);
    for (const event of entries) {
      if (event.event_key !== packetKey(event.payload))
        throw httpError(400,"بصمة حدث المزامنة غير صالحة","Invalid synchronization event fingerprint");
      if (event.payload.waba_id !== settings.waba_id || event.payload.phone_number_id !== settings.phone_number_id)
        throw httpError(409,"حساب واتساب ورقم الهاتف مختلفان بين البيئتين","WhatsApp account and phone do not match across environments");
      await appendArchivePacket(tx,event.payload,event.origin);
    }
  });
}

// This endpoint has no sending, recipient management, settings or arbitrary SQL
// capabilities. A dedicated secret authorizes archival replication only.
export function createWhatsAppBridge(db: Database) {
  const router = Router();
  router.use((req,res,next) => {
    try {
      const key = bridgeSecret();
      if (!key) return res.status(503).json({ code: "SYNC_NOT_CONFIGURED" });
      const supplied = String(req.headers.authorization ?? "");
      if (!supplied.startsWith("Bearer ") || !safeEqual(supplied.slice(7),key))
        return res.status(401).json({ code: "SYNC_UNAUTHORIZED" });
      res.set("Cache-Control","no-store");
      next();
    } catch (error) { next(error); }
  });
  router.get("/events",endpoint(async (req,res) => {
    await requireArchiveSchema(db);
    const after = cursor.parse(req.query.after ?? "0");
    const rows = (await db.query(`SELECT id::text,event_key,origin,payload FROM notification_whatsapp_events
      WHERE id>$1::bigint ORDER BY id LIMIT 10`,[after])).rows;
    res.json({ events: rows, cursor: rows.at(-1)?.id ?? after });
  }));
  router.post("/events",endpoint(async (req,res) => {
    await requireArchiveSchema(db);
    const input = z.object({ events: z.array(envelope).max(10) }).strict().parse(req.body);
    await importEnvelopes(db,input.events);
    res.json({ received:true });
  }));
  return router;
}

export async function synchronizeWhatsAppArchive(db: Database, fetcher: typeof fetch = fetch) {
  if (process.env.NODE_ENV === "production") return { synchronized:false, reason:"PRIMARY_ENVIRONMENT" };
  const url = primaryUrl(), secret = bridgeSecret();
  if (!url || !secret) return { synchronized:false, reason:"SYNC_NOT_CONFIGURED" };
  await requireArchiveSchema(db);
  const state = await readArchiveState(db);
  if (state.peer_url && state.peer_url !== url)
    throw httpError(409,"تغيّر مصدر المزامنة؛ راجع الإعدادات قبل متابعة الأرشيف","The synchronization origin changed; review configuration before continuing");
  const call = async (path: string, options: RequestInit = {}) => {
    const r = await fetcher(`${url}/api/notifications/bridge${path}`, {
      ...options, redirect:"error", signal:AbortSignal.timeout(20000),
      headers:{ Authorization:`Bearer ${secret}`,"Content-Type":"application/json" },
    });
    if (!r.ok) throw new Error(r.status === 401 ? "SYNC_UNAUTHORIZED" : r.status === 409 ? "SYNC_ACCOUNT_MISMATCH" : "SYNC_UPSTREAM_UNAVAILABLE");
    const text = await r.text();
    if (text.length > 4 * 1024 * 1024) throw new Error("SYNC_RESPONSE_TOO_LARGE");
    return JSON.parse(text);
  };
  try {
    // Push only locally-created events. Imported events never loop back.
    const local = (await db.query(`SELECT id::text,event_key,origin,payload FROM notification_whatsapp_events
      WHERE id>$1::bigint ORDER BY id LIMIT 10`,[String(state.push_cursor)])).rows;
    const outgoing = local.filter(e => e.origin === localArchiveOrigin(state.instance_id)).map(({id:_id,...event}) => event);
    if (outgoing.length) await call("/events",{ method:"POST",body:JSON.stringify({events:outgoing}) });
    if (local.length) await db.query(`UPDATE notification_whatsapp_sync SET push_cursor=GREATEST(push_cursor,$1::bigint),
      peer_url=$2 WHERE id=1`,[local.at(-1)!.id,url]);
    const incoming = await call(`/events?after=${encodeURIComponent(String(state.pull_cursor))}`);
    const response = z.object({
      events:z.array(envelope.extend({id:cursor})).max(10), cursor,
    }).parse(incoming);
    const ids = response.events.map(e => BigInt(e.id));
    if (ids.some((id,i) => id <= BigInt(state.pull_cursor) || (i > 0 && id <= ids[i-1]))
      || response.cursor !== (response.events.at(-1)?.id ?? String(state.pull_cursor)))
      throw new Error("SYNC_INVALID_CURSOR");
    await importEnvelopes(db,response.events.map(({id:_id,...e}) => e));
    await db.query(`UPDATE notification_whatsapp_sync SET pull_cursor=GREATEST(pull_cursor,$1::bigint),
      peer_url=$2,last_success_at=clock_timestamp(),error_code=NULL WHERE id=1`,[response.cursor,url]);
    return { synchronized:true };
  } catch (error) {
    const known = ["SYNC_UNAUTHORIZED","SYNC_ACCOUNT_MISMATCH","SYNC_RESPONSE_TOO_LARGE","SYNC_INVALID_CURSOR"];
    const code = error instanceof Error && known.includes(error.message) ? error.message : "SYNC_UPSTREAM_UNAVAILABLE";
    await db.query("UPDATE notification_whatsapp_sync SET error_code=$1 WHERE id=1",[code]);
    throw httpError(502,"تعذرت مزامنة أرشيف واتساب؛ راجع اتصال الإنتاج وإعدادات المزامنة","WhatsApp archive synchronization failed; check production connectivity and sync configuration");
  }
}

export function startWhatsAppArchiveWorker(db: Database) {
  let running = false, warned = false;
  const tick = () => {
    if (running) return;
    running = true;
    void archiveOutbound(db).then(() => synchronizeWhatsAppArchive(db)).then(() => { warned=false; })
      .catch(() => {
        if (!warned) console.error("WhatsApp archive unavailable; check archive migration and synchronization configuration.");
        warned=true;
      }).finally(() => { running=false; });
  };
  const timer = setInterval(tick,15000);
  timer.unref();
  return () => clearInterval(timer);
}
