import { Router } from "express";
import { z } from "zod";
import { endpoint, httpError, transaction, type Database } from "../integrations/common";
import { safeEqual } from "../integrations/security";
import { appendArchivePacket, archiveOutbound, archivePacket, packetKey, localArchiveOrigin, readArchiveState } from "./archive";
import { readSettings } from "./service";
import type { WhatsAppRuntimeStatus } from "../../shared/whatsapp-archive";
import { archiveSyncEnabled, bridgeSecret, primaryUrl } from "./bridge-config";
import { applyAttendanceAuthority, attendanceAuthorityInput } from "./attendance-authority";
import { readStoredMedia, sendMedia, startWhatsAppMediaWorker, type PrivateMediaStore } from "./media";
import { WHATSAPP_MEDIA_FILE_LIMIT, WHATSAPP_MEDIA_TYPES } from "../../shared/whatsapp-media";
import { allowedMediaMime } from "./media-provider";

const cursor = z.string().regex(/^\d{1,18}$/);
const envelope = z.object({
  event_key: z.string().regex(/^[a-f0-9]{64}$/),
  origin: z.string().uuid(), payload: archivePacket,
}).strict();
type Envelope = z.infer<typeof envelope>;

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
  const enabled = archiveSyncEnabled();
  const secret = enabled ? bridgeSecret() : null;
  const primary = enabled ? primaryUrl() : null;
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

// The bridge cannot send, change recipients/settings or execute arbitrary SQL.
// Attendance claims are a separate, fixed-purpose capability, not archive events.
export function createWhatsAppBridge(db: Database, store?: PrivateMediaStore) {
  const router = Router();
  // Block both directions, including old authenticated mirrors, without
  // disabling the independent, authenticated attendance authority.
  router.use(["/events", "/media"], (_req,res,next) => {
    res.set("Cache-Control","no-store");
    if (!archiveSyncEnabled()) return res.status(503).json({ code:"ARCHIVE_SYNC_DISABLED" });
    next();
  });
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
  router.post("/attendance/claim",endpoint(async (req,res) => {
    // A mirror (including one with a cloned production DB) is never authority.
    if (process.env.NODE_ENV !== "production")
      throw httpError(409,"حماية الإرسال تُدار من الإنتاج فقط","Sending protection is managed in production only");
    const input = attendanceAuthorityInput.parse(req.body);
    const result = await transaction(db,async tx => {
      const settings = await readSettings(tx,true);
      if (input.waba_id !== settings.waba_id || input.phone_number_id !== settings.phone_number_id)
        throw httpError(409,"حساب واتساب ورقم الهاتف مختلفان بين البيئتين","WhatsApp account and phone do not match across environments");
      // Remote callers can claim ONLY as development, never impersonate production.
      return applyAttendanceAuthority(tx,input,"development");
    });
    res.json(result);
  }));
  router.get("/events",endpoint(async (req,res) => {
    await requireArchiveSchema(db);
    const after = cursor.parse(req.query.after ?? "0");
    const rows = (await db.query(`SELECT e.id::text AS id,e.event_key,e.origin,e.payload FROM notification_whatsapp_events e
      WHERE e.id>$1::bigint ORDER BY e.id LIMIT 10`,[after])).rows;
    res.json({ events: rows, cursor: rows.at(-1)?.id ?? after });
  }));
  // Dedicated, authenticated server-to-server reads only. Browser requests must
  // pass the ordinary WhatsApp permission middleware on the mirror first.
  router.get("/media",endpoint(async (req,res) => {
    if (process.env.NODE_ENV !== "production")
      throw httpError(409,"المرفقات متاحة من المصدر الأساسي فقط","Attachments are available only from the primary environment");
    const key = z.string().min(1).max(500).parse(req.query.key);
    sendMedia(res,await readStoredMedia(db,key,store));
  }));
  router.post("/events",endpoint(async (req,res) => {
    await requireArchiveSchema(db);
    const input = z.object({ events: z.array(envelope).max(10) }).strict().parse(req.body);
    await importEnvelopes(db,input.events);
    res.json({ received:true });
  }));
  return router;
}

export async function readPrimaryMedia(key: string, fetcher: typeof fetch = fetch) {
  if (!archiveSyncEnabled())
    throw httpError(503,"جلب مرفقات الإنتاج إلى المعاينة معطّل لفصل البيئتين","Production attachment access from preview is disabled to isolate environments");
  const url = primaryUrl(), secret = bridgeSecret();
  if (!url || !secret) throw httpError(503,"مزامنة المصدر الأساسي غير مهيأة","Primary archive synchronization is not configured");
  try {
    const response = await fetcher(`${url}/api/notifications/bridge/media?key=${encodeURIComponent(key)}`,{
      redirect:"error",signal:AbortSignal.timeout(70000),headers:{Authorization:`Bearer ${secret}`},
    });
    if (response.status === 404) throw httpError(404,"المرفق غير محفوظ في المصدر الأساسي","Attachment is not stored in the primary archive");
    if (!response.ok || !response.body) throw new Error("UPSTREAM_UNAVAILABLE");
    const mime = (response.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
    if (!WHATSAPP_MEDIA_TYPES.some(t=>allowedMediaMime(t,mime))) {
      await response.body.cancel(); throw new Error("INVALID_MEDIA_TYPE");
    }
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let size=0;
    try {
      while (true) {
        const {done,value} = await reader.read();
        if (done) break;
        size += value.length;
        if (size > WHATSAPP_MEDIA_FILE_LIMIT) throw new Error("MEDIA_TOO_LARGE");
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
    if (!size) throw new Error("EMPTY_MEDIA");
    return {bytes:Buffer.concat(chunks),mime};
  } catch (error) {
    if ((error as any)?.status === 404) throw error;
    throw httpError(502,"تعذر تحميل المرفق من المصدر الأساسي","Could not retrieve the attachment from the primary archive");
  }
}

export async function synchronizeWhatsAppArchive(db: Database, fetcher: typeof fetch = fetch) {
  if (process.env.NODE_ENV === "production") return { synchronized:false, reason:"PRIMARY_ENVIRONMENT" };
  if (!archiveSyncEnabled()) return { synchronized:false, reason:"ARCHIVE_SYNC_DISABLED" };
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
    const local = (await db.query(`SELECT e.id::text AS id,e.event_key,e.origin,e.payload FROM notification_whatsapp_events e
      WHERE e.id>$1::bigint ORDER BY e.id LIMIT 10`,[String(state.push_cursor)])).rows;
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
  const stopMedia = startWhatsAppMediaWorker(db);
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
  return () => {clearInterval(timer);stopMedia();};
}
