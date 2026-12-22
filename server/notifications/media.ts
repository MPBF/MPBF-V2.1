import { createHash, randomUUID } from "node:crypto";
import type { Response } from "express";
import { WHATSAPP_MEDIA_FILE_LIMIT, WHATSAPP_MEDIA_TOTAL_LIMIT, WHATSAPP_MEDIA_TYPES,
  type WhatsAppMediaPolicy } from "../../shared/whatsapp-media";
import { httpError, transaction, type Database, type Queryable } from "../integrations/common";
import { readSettings } from "./service";
import { allowedMediaMime, downloadMetaMedia, MediaError, mediaErrorCode } from "./media-provider";

export interface PrivateMediaStore {
  upload(key: string, bytes: Buffer): Promise<void>;
  download(key: string): Promise<Buffer>;
}
// Lazy initialization: disabled rollout does not contact App Storage.
export function privateMediaStore(): PrivateMediaStore {
  const client = import("@replit/object-storage").then(({Client}) => new Client());
  return {
    async upload(key,bytes) {
      const result = await (await client).uploadFromBytes(key,bytes,{compress:false});
      if (!result.ok) throw new MediaError("STORAGE_UNAVAILABLE");
    },
    async download(key) {
      const stream = (await client).downloadAsStream(key,{decompress:false});
      const timer = setTimeout(()=>stream.destroy(new MediaError("STORAGE_TIMEOUT")),60000);
      const chunks: Buffer[]=[]; let size=0;
      try {
        for await (const chunk of stream) {
          const bytes=Buffer.from(chunk);size+=bytes.length;
          if (size>WHATSAPP_MEDIA_FILE_LIMIT) throw new MediaError("FILE_TOO_LARGE");
          chunks.push(bytes);
        }
        return Buffer.concat(chunks);
      } finally {clearTimeout(timer);stream.destroy();}
    },
  };
}
export async function mediaSchemaReady(db: Queryable) {
  return !!(await db.query(`SELECT to_regclass('notification_whatsapp_media') IS NOT NULL
    AND to_regclass('notification_whatsapp_media_policy') IS NOT NULL AS ready`)).rows[0]?.ready;
}
export async function mediaPolicy(db: Queryable): Promise<WhatsAppMediaPolicy> {
  const ready = await mediaSchemaReady(db);
  const row = ready ? (await db.query(`SELECT p.enabled,
    (SELECT COALESCE(sum(allocated_bytes),0)::text FROM notification_whatsapp_media) AS allocated
    FROM notification_whatsapp_media_policy p WHERE id=1`)).rows[0] : null;
  const primary = process.env.NODE_ENV === "production";
  return {schema_ready:ready,enabled:primary && !!row?.enabled,primary,
    file_limit:WHATSAPP_MEDIA_FILE_LIMIT,total_limit:WHATSAPP_MEDIA_TOTAL_LIMIT,
    allocated_bytes:primary ? Number(row?.allocated ?? 0) : 0,retention:"permanent"};
}

// Called only for newly journaled, directly verified primary webhooks, never
// replicated packets. Policy activation is prospective; no backfill query.
export async function enqueueMedia(db: Queryable, input: {
  archive_key: string; phone_number_id: string; type: string; content: any; occurred_at: string;
}) {
  if (process.env.NODE_ENV !== "production" || !WHATSAPP_MEDIA_TYPES.includes(input.type as any)) return;
  if (!await mediaSchemaReady(db)) return;
  const policy = (await db.query(`SELECT enabled,activated_at FROM notification_whatsapp_media_policy WHERE id=1`)).rows[0];
  if (!policy?.enabled || !policy.activated_at || new Date(input.occurred_at) < new Date(policy.activated_at)) return;
  const mediaId = input.content?.[input.type]?.id;
  if (typeof mediaId !== "string" || !/^\d{1,40}$/.test(mediaId)) return;
  const id = randomUUID();
  await db.query(`INSERT INTO notification_whatsapp_media(id,archive_key,phone_number_id,media_id,media_type,object_key)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(archive_key) DO NOTHING`,
  [id,input.archive_key,input.phone_number_id,mediaId,input.type,`whatsapp-media/${id}`]);
}

type MediaDependencies = {
  store?: PrivateMediaStore;
  download?: typeof downloadMetaMedia;
};
function deadline<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([promise,new Promise<T>((_resolve,reject) => {
    timer = setTimeout(() => reject(new MediaError("STORAGE_TIMEOUT")),60000);
  })]).finally(() => clearTimeout(timer));
}
export async function processOneMedia(db: Database, deps: MediaDependencies = {}) {
  if (process.env.NODE_ENV !== "production" || !await mediaSchemaReady(db)) return false;
  const claimed = await transaction(db,async tx => {
    // Global reservation lock: concurrent app instances cannot exceed 10 GiB.
    await tx.query("SELECT pg_advisory_xact_lock(913727)");
    const policy = (await tx.query("SELECT enabled FROM notification_whatsapp_media_policy WHERE id=1")).rows[0];
    if (!policy?.enabled) return null;
    // A pre-upload crash is safe to retry. An interrupted upload may have
    // succeeded: keep its full reservation and expose uncertainty, never delete.
    await tx.query(`UPDATE notification_whatsapp_media SET
      state=CASE WHEN state='uploading' THEN 'uncertain' WHEN attempts<3 THEN 'queued' ELSE 'failed' END,
      error_code=CASE WHEN state='uploading' THEN 'STORAGE_OUTCOME_UNKNOWN' ELSE 'DOWNLOAD_INTERRUPTED' END,
      allocated_bytes=CASE WHEN state='uploading' THEN allocated_bytes ELSE 0 END,
      lease=NULL,updated_at=clock_timestamp()
      WHERE state IN('downloading','uploading') AND updated_at<clock_timestamp()-interval '5 minutes'`);
    const settings = await readSettings(tx);
    const job = (await tx.query(`SELECT * FROM notification_whatsapp_media
      WHERE state='queued' AND phone_number_id=$1 ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
    [settings.phone_number_id])).rows[0];
    if (!job) return null;
    const allocated = Number((await tx.query("SELECT COALESCE(sum(allocated_bytes),0)::text AS total FROM notification_whatsapp_media")).rows[0].total);
    if (allocated + WHATSAPP_MEDIA_FILE_LIMIT > WHATSAPP_MEDIA_TOTAL_LIMIT) {
      await tx.query(`UPDATE notification_whatsapp_media SET state='capacity_exceeded',error_code='STORAGE_LIMIT',
        updated_at=clock_timestamp() WHERE id=$1`,[job.id]);
      return null;
    }
    const lease = randomUUID();
    await tx.query(`UPDATE notification_whatsapp_media SET state='downloading',allocated_bytes=$2,
      attempts=attempts+1,lease=$3,error_code=NULL,updated_at=clock_timestamp() WHERE id=$1`,
    [job.id,WHATSAPP_MEDIA_FILE_LIMIT,lease]);
    return {...job,lease,graph_version:settings.graph_version,attempts:job.attempts+1};
  });
  if (!claimed) return false;
  let uploading = false;
  try {
    const file = await (deps.download ?? downloadMetaMedia)(claimed);
    // Fence late download completions after crash recovery/reclaim.
    const transition = await db.query(`UPDATE notification_whatsapp_media SET state='uploading',
      byte_size=$3,mime=$4,sha256=$5,updated_at=clock_timestamp()
      WHERE id=$1 AND lease=$2 AND state='downloading' RETURNING id`,
    [claimed.id,claimed.lease,file.bytes.length,file.mime,file.sha256]);
    if (!transition.rows.length) return false;
    uploading = true;
    await deadline((deps.store ?? privateMediaStore()).upload(claimed.object_key,file.bytes));
    await db.query(`UPDATE notification_whatsapp_media SET state='stored',allocated_bytes=$3,
      lease=NULL,error_code=NULL,updated_at=clock_timestamp() WHERE id=$1 AND lease=$2 AND state='uploading'`,
    [claimed.id,claimed.lease,file.bytes.length]);
    return true;
  } catch (error) {
    const code = mediaErrorCode(error);
    const rejected = ["UNSAFE_MEDIA_URL","UNSAFE_MEDIA_ADDRESS","INVALID_MEDIA_ID","INVALID_MEDIA_METADATA",
      "FILE_TOO_LARGE","UNSUPPORTED_MEDIA_TYPE","MEDIA_INTEGRITY_FAILED","MEDIA_TYPE_MISMATCH"].includes(code);
    const state = uploading ? "uncertain" : rejected ? "rejected" : claimed.attempts < 3 ? "queued" : "failed";
    await db.query(`UPDATE notification_whatsapp_media SET state=$3,error_code=$4,allocated_bytes=$5,
      lease=NULL,updated_at=clock_timestamp() WHERE id=$1 AND lease=$2`,
    [claimed.id,claimed.lease,state,uploading ? "STORAGE_OUTCOME_UNKNOWN" : code,uploading ? WHATSAPP_MEDIA_FILE_LIMIT : 0]);
    return false;
  }
}
export function startWhatsAppMediaWorker(db: Database) {
  let running = false, consecutiveFailures = 0, warned = false;
  let schemaMissingUntil = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  const tick = () => {
    if (running || process.env.NODE_ENV !== "production") return;
    if (schemaMissingUntil > Date.now()) return;
    running = true;
    void (async () => {
      if (!await mediaSchemaReady(db)) {
        // Back off schema-readiness checks when optional media tables are absent.
        schemaMissingUntil = Date.now() + 60_000;
        return;
      }
      schemaMissingUntil = 0;
      await processOneMedia(db);
    })()
      .then(() => { consecutiveFailures = 0; warned = false; })
      .catch(() => {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 2 && !warned) {
          console.error("WhatsApp attachment worker unavailable.");
          warned = true;
        }
      })
      .finally(() => { running = false; });
  };
  const startup = setTimeout(() => {
    tick();
    timer = setInterval(tick, 5000);
    timer.unref();
  }, 15000);
  startup.unref();
  return () => {
    clearTimeout(startup);
    if (timer) clearInterval(timer);
  };
}

export async function readStoredMedia(db: Queryable, archiveKey: string, store?: PrivateMediaStore) {
  if (!await mediaSchemaReady(db)) throw httpError(503,"تخزين المرفقات غير جاهز","Attachment storage is not ready");
  const settings = await readSettings(db);
  const row = (await db.query(`SELECT m.* FROM notification_whatsapp_media m
    JOIN notification_whatsapp_archive a ON a.archive_key=m.archive_key
    WHERE m.archive_key=$1 AND m.phone_number_id=$2 AND a.superseded_by IS NULL`,
  [archiveKey,settings.phone_number_id])).rows[0];
  if (!row || row.state !== "stored") throw httpError(404,"المرفق غير محفوظ أو لم يكتمل حفظه","Attachment is not stored or has not finished saving");
  if (!/^whatsapp-media\/[a-f0-9-]{36}$/.test(row.object_key) || !allowedMediaMime(row.media_type,row.mime))
    throw httpError(502,"تعذر التحقق من المرفق","Attachment verification failed");
  let bytes: Buffer;
  try { bytes = await deadline((store ?? privateMediaStore()).download(row.object_key)); }
  catch { throw httpError(502,"تعذر تحميل المرفق من التخزين الخاص","Could not retrieve the attachment from private storage"); }
  if (bytes.length !== row.byte_size || bytes.length > WHATSAPP_MEDIA_FILE_LIMIT
    || createHash("sha256").update(bytes).digest("hex") !== row.sha256)
    throw httpError(502,"تعذر التحقق من المرفق","Attachment verification failed");
  return {bytes,mime:row.mime as string};
}
export function sendMedia(res: Response, file: {bytes: Buffer; mime: string}) {
  // Always an attachment: documents, HTML-like text and SVG never execute in
  // the application's origin. Do not use untrusted original filenames.
  res.set({
    "Content-Type":file.mime,"Content-Disposition":'attachment; filename="whatsapp-attachment"',
    "Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff",
    "Content-Security-Policy":"default-src 'none'; sandbox",
    "Cross-Origin-Resource-Policy":"same-origin",
  });
  res.send(file.bytes);
}

export function publicArchiveContent(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(publicArchiveContent);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/url|link|token|secret|authorization|object_key|path/i.test(key))
    .map(([key,item]) => [key,publicArchiveContent(item)]));
  if (typeof value === "string") return value.replace(/https?:\/\/[^\s"<>]+/gi,"[redacted]");
  return value;
}
