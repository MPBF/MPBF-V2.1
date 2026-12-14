import { createHash } from "node:crypto";
import { z } from "zod";
import { httpError, transaction, type Database, type Queryable } from "../integrations/common";
import { readSettings } from "./service";
import { applyDeliveryEvent } from "./delivery-status";
import { enqueueMedia, mediaSchemaReady, publicArchiveContent } from "./media";
import { safeProviderErrorCode } from "./provider";

export const archivePacket = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("webhook"), waba_id: z.string().regex(/^\d{1,40}$/),
    phone_number_id: z.string().regex(/^\d{1,40}$/),
    field: z.enum(["messages", "smb_message_echoes"]),
    value: z.record(z.string(), z.unknown()),
  }).strict(),
  z.object({
    kind: z.literal("outbound"), waba_id: z.string().regex(/^\d{1,40}$/),
    phone_number_id: z.string().regex(/^\d{1,40}$/), source: z.string().uuid(),
    message: z.object({
      id: z.number().int().positive(), phone: z.string().max(40),
      recipient_name: z.string().max(300), body: z.string().max(30000),
      template_name: z.string().max(512), language: z.string().max(20),
      provider_id: z.string().max(300).nullable(),
      status: z.enum(["queued","sending","accepted","sent","delivered","read","failed","unknown","cancelled"]),
      error_code: z.string().max(80).nullable(),
      created_at: z.string().datetime(), updated_at: z.string().datetime(),
    }).strict(),
  }).strict(),
]);
export type ArchivePacket = z.infer<typeof archivePacket>;
// Environment separation survives a database copied during first publishing.
export function localArchiveOrigin(instanceId: string) {
  const hex = createHash("sha256").update(`${instanceId}:${process.env.NODE_ENV === "production" ? "production" : "development"}`).digest("hex");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
function canonical(value: unknown): unknown {
  if (typeof value === "string") return value.replace(/\u0000/g,"");
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).sort(([a],[b]) => a.localeCompare(b,"en")).map(([key,v]) => [key.replace(/\u0000/g,""),canonical(v)]));
  return value;
}
export const packetKey = (p: ArchivePacket) => createHash("sha256").update(JSON.stringify(canonical(p))).digest("hex");
export async function readArchiveState(db: Queryable) {
  // Publish may create an empty table: initialize data, never perform runtime DDL.
  await db.query("INSERT INTO notification_whatsapp_sync(id) VALUES(1) ON CONFLICT DO NOTHING");
  return (await db.query("SELECT * FROM notification_whatsapp_sync WHERE id=1")).rows[0];
}
const safeText = (value: unknown, max: number) => typeof value === "string" ? value.replace(/\u0000/g, "").slice(0, max) : "";
const dateFromStamp = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n < 253402300799 ? new Date(n * 1000).toISOString() : new Date().toISOString();
};

async function upsertMessage(db: Queryable, message: {
  key: string; phoneId: string; provider: string | null; direction: string; peer: string; name: string | null;
  type: string; body: string; content: unknown; status: string; error: string | null; occurred: string; updated: string;
}) {
  await db.query(`INSERT INTO notification_whatsapp_archive(archive_key,phone_number_id,provider_id,direction,peer,
    contact_name,message_type,body,content,status,error_code,occurred_at,source_updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13)
    ON CONFLICT(archive_key) DO UPDATE SET
      body=EXCLUDED.body,content=EXCLUDED.content,contact_name=EXCLUDED.contact_name,
      status=CASE WHEN notification_whatsapp_archive.status='read'
        OR (notification_whatsapp_archive.status='delivered' AND EXCLUDED.status<>'read')
        THEN notification_whatsapp_archive.status ELSE EXCLUDED.status END,
      error_code=CASE WHEN notification_whatsapp_archive.status IN('read','delivered') THEN NULL ELSE EXCLUDED.error_code END,
      source_updated_at=EXCLUDED.source_updated_at,updated_at=clock_timestamp()
    WHERE EXCLUDED.source_updated_at >= notification_whatsapp_archive.source_updated_at`,
  [message.key, message.phoneId, message.provider, message.direction, message.peer, message.name,
    message.type, message.body, JSON.stringify(message.content), message.status, message.error, message.occurred, message.updated]);
  if (message.provider && message.direction === "outbound") {
    const events = (await db.query(`SELECT status,error_code FROM notification_delivery_events
      WHERE provider_id=$1 ORDER BY CASE status WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'failed' THEN 2 ELSE 1 END`,
    [message.provider])).rows;
    for (const event of events) await updateArchiveStatus(db, message.phoneId, message.provider, event.status, event.error_code);
  }
}

async function updateArchiveStatus(db: Queryable, phoneId: string, provider: string, status: string, error: string | null) {
  const previous: Record<string, string[]> = {
    sent: ["queued","sending","accepted","unknown"],
    delivered: ["queued","sending","accepted","sent","failed","unknown"],
    read: ["queued","sending","accepted","sent","delivered","failed","unknown"],
    failed: ["queued","sending","accepted","sent","unknown"],
  };
  if (!previous[status]) return;
  await db.query(`UPDATE notification_whatsapp_archive SET status=$3,error_code=$4,updated_at=clock_timestamp()
    WHERE phone_number_id=$1 AND provider_id=$2 AND direction='outbound' AND status=ANY($5::text[])`,
  [phoneId, provider, status, status === "failed" ? error : null, previous[status]]);
}

async function applyPacket(db: Queryable, packet: ArchivePacket, captureMedia: boolean) {
  if (packet.kind === "outbound") {
    const m = packet.message;
    const localKey = `local:${packet.source}:${m.id}`;
    const key = m.provider_id ? `out:${packet.phone_number_id}:${m.provider_id}` : localKey;
    if (!m.provider_id) {
      const newer = (await db.query(`SELECT id FROM notification_whatsapp_archive
        WHERE content->>'source'=$1 AND content->>'local_message_id'=$2
        AND source_updated_at>$3::timestamptz LIMIT 1`,[packet.source,String(m.id),m.updated_at])).rows;
      if (newer.length) return;
    }
    if (m.provider_id) await db.query(`UPDATE notification_whatsapp_archive SET superseded_by=$2
      WHERE archive_key=$1 AND superseded_by IS NULL`, [localKey, key]);
    await upsertMessage(db, { key, phoneId: packet.phone_number_id, provider: m.provider_id, direction: "outbound",
      peer: m.phone, name: m.recipient_name, type: "template", body: m.body,
      content: { template_name: m.template_name, language: m.language, source:packet.source,local_message_id:String(m.id) }, status: m.status,
      error: m.error_code, occurred: m.created_at, updated: m.updated_at });
    return;
  }
  const value: any = packet.value;
  const outbound = packet.field === "smb_message_echoes";
  for (const m of Array.isArray(value.messages) ? value.messages : []) {
    const id = safeText(m?.id, 300);
    if (!id) continue;
    const peer = safeText(outbound ? m.to : m.from, 40);
    const type = safeText(m.type, 40) || "unknown";
    const contact = (Array.isArray(value.contacts) ? value.contacts : []).find((c: any) => c?.wa_id === peer);
    const body = safeText(m.text?.body ?? m[type]?.caption ?? m.button?.text
      ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title, 30000);
    const stamp = dateFromStamp(m.timestamp);
    await upsertMessage(db, { key: `${outbound ? "out" : "in"}:${packet.phone_number_id}:${id}`,
      phoneId: packet.phone_number_id, provider: id, direction: outbound ? "outbound" : "inbound",
      peer, name: safeText(contact?.profile?.name, 300) || null, type, body, content: m,
      status: outbound ? "sent" : "received", error: null, occurred: stamp, updated: stamp });
    if (captureMedia) await enqueueMedia(db,{archive_key:`${outbound ? "out" : "in"}:${packet.phone_number_id}:${id}`,
      phone_number_id:packet.phone_number_id,type,content:m,occurred_at:stamp});
  }
  for (const s of Array.isArray(value.statuses) ? value.statuses : []) {
    if (!s || typeof s.id !== "string" || s.id.length > 300 || !["sent","delivered","read","failed"].includes(s.status)) continue;
    const error = s.status === "failed" ? safeProviderErrorCode(s.errors?.[0]?.code, "DELIVERY_FAILED") : null;
    const key = createHash("sha256").update(JSON.stringify([s.id,s.status,s.timestamp])).digest("hex");
    await db.query(`INSERT INTO notification_delivery_events(event_key,provider_id,status,error_code)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [key,s.id,s.status,error]);
    await applyDeliveryEvent(db,s.id,s.status,error);
    await updateArchiveStatus(db,packet.phone_number_id,s.id,s.status,error);
  }
}

export async function appendArchivePacket(db: Queryable, packet: ArchivePacket, origin: string, captureMedia = false) {
  const clean = archivePacket.parse(canonical(packet));
  if (JSON.stringify(clean).length > 256 * 1024)
    throw httpError(413,"حدث واتساب أكبر من الحد المسموح","WhatsApp event exceeds the allowed size");
  // Serialize journal ID allocation until commit: a pull cursor cannot skip a
  // lower sequence whose writer commits after a higher sequence.
  await db.query("SELECT pg_advisory_xact_lock(913726)");
  const inserted = await db.query(`INSERT INTO notification_whatsapp_events(event_key,origin,payload)
    VALUES($1,$2,$3::jsonb) ON CONFLICT(event_key) DO NOTHING RETURNING id`,
  [packetKey(clean), origin, JSON.stringify(clean)]);
  if (inserted.rows.length) await applyPacket(db,clean,captureMedia);
}

export async function recordWebhook(db: Database, body: any) {
  if (body?.object !== "whatsapp_business_account") return;
  await transaction(db, async tx => {
    const settings = await readSettings(tx);
    const state = await readArchiveState(tx);
    if (!state) throw httpError(503, "طبّق تحديث جداول واتساب أولًا", "Apply the WhatsApp archive migration first");
    for (const entry of Array.isArray(body.entry) ? body.entry : []) {
      if (String(entry?.id) !== settings.waba_id) continue;
      for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
        if (!["messages","smb_message_echoes"].includes(change?.field)
          || String(change.value?.metadata?.phone_number_id) !== settings.phone_number_id) continue;
        const packet = archivePacket.parse({ kind: "webhook", waba_id: settings.waba_id,
          phone_number_id: settings.phone_number_id, field: change.field, value: change.value });
        await appendArchivePacket(tx,packet,localArchiveOrigin(state.instance_id),true);
      }
    }
  });
}

export async function archiveOutbound(db: Database) {
  return transaction(db, async tx => {
    const settings = await readSettings(tx);
    if (!settings.waba_id || !settings.phone_number_id) return;
    const state = await readArchiveState(tx);
    if (!state) throw new Error("WhatsApp archive schema unavailable");
    const rows = (await tx.query(`SELECT m.*,md5(to_jsonb(m)::text) AS fingerprint FROM notification_messages m
      LEFT JOIN notification_whatsapp_outbound_marks mark ON mark.message_id=m.id
      WHERE mark.fingerprint IS DISTINCT FROM md5(to_jsonb(m)::text) ORDER BY m.id LIMIT 100`)).rows;
    for (const m of rows) {
      const packet = archivePacket.parse({ kind: "outbound", waba_id: settings.waba_id,
        phone_number_id: settings.phone_number_id, source: localArchiveOrigin(state.instance_id), message: {
          id: m.id, phone: m.phone, recipient_name: m.recipient_name, body: m.body,
          template_name: m.template_name, language: m.language, provider_id: m.provider_id, status: m.status,
          error_code: m.error_code, created_at: new Date(m.created_at).toISOString(), updated_at: new Date(m.updated_at).toISOString(),
        } });
      await appendArchivePacket(tx,packet,localArchiveOrigin(state.instance_id));
      await tx.query(`INSERT INTO notification_whatsapp_outbound_marks(message_id,fingerprint) VALUES($1,$2)
        ON CONFLICT(message_id) DO UPDATE SET fingerprint=EXCLUDED.fingerprint`, [m.id,m.fingerprint]);
    }
  });
}

export async function readArchive(db: Queryable, limit: number, offset: number, search: string, direction: string) {
  const where = `superseded_by IS NULL AND ($1='all' OR direction=$1)
    AND ($2='' OR concat_ws(' ',peer,contact_name,body) ILIKE $3)`;
  const args = [direction,search,`%${search}%`];
  const rows = (await db.query(`SELECT id::text,direction,peer,contact_name,message_type,body,content,status,
    error_code,provider_id,occurred_at,updated_at FROM notification_whatsapp_archive
    WHERE ${where} ORDER BY occurred_at DESC,id DESC LIMIT $4 OFFSET $5`, [...args,limit,offset])).rows;
  const total = (await db.query(`SELECT count(*)::int AS count FROM notification_whatsapp_archive WHERE ${where}`,args)).rows[0].count;
  const mediaReady = await mediaSchemaReady(db);
  const attachments = mediaReady && rows.length ? (await db.query(`SELECT a.id::text,m.state,m.byte_size,m.mime,m.error_code
    FROM notification_whatsapp_archive a JOIN notification_whatsapp_media m ON m.archive_key=a.archive_key
    WHERE a.id=ANY($1::bigint[])`,[rows.map(r=>r.id)])).rows : [];
  const byId = new Map(attachments.map(r=>[r.id,r]));
  return { rows:rows.map(row => {
    const attachment = byId.get(row.id);
    return {...row,content:publicArchiveContent(row.content),attachment: attachment && process.env.NODE_ENV === "production"
      ? {state:attachment.state,bytes:attachment.byte_size,mime:attachment.mime,error_code:attachment.error_code}
      : {state:process.env.NODE_ENV !== "production" && ["image","audio","video","document"].includes(row.message_type)
        ? "primary" : "not_saved"}};
  }),total };
}
