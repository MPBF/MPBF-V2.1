import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { bagSpecSchema, configSchema, defaultConfig, phoneDigits, quotationSchema, specWeightGrams, DESIGN_EVENTS, MAX_BAGS,
  STUDIO_MANAGE, STUDIO_QUOTES, type Quotation } from "../../shared/studio";
import { requirePermission } from "../auth";
import { pool } from "../db";
import { endpoint, httpError, transaction, type Database, type Queryable } from "../integrations/common";
import { emailDesignRequest } from "./public";

/** Anonymous writes are capped per visitor address and for everyone per day. */
function limiter(perWindow: number, perDay: number) {
  const recent = new Map<string, number[]>();
  let day = "", today = 0;
  return (ip: string) => {
    const now = Date.now(), date = new Date(now).toISOString().slice(0, 10);
    if (day !== date) { day = date; today = 0; recent.clear(); }
    const hits = (recent.get(ip) ?? []).filter(at => now - at < 600_000);
    if (hits.length >= perWindow || today >= perDay) return false;
    recent.set(ip, [...hits, now]);
    today++;
    return true;
  };
}
const visitor = z.string().regex(/^[a-z0-9]{8,32}$/);
const bag = bagSpecSchema.extend({
  image: z.string().max(700_000).regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/=]+$/).nullable(),
}).strict();
const requestInput = z.object({ visitor, phone: z.string().max(30), name: z.string().trim().max(80),
  bags: z.array(bag).min(1).max(MAX_BAGS) }).strict();
const eventInput = z.object({ visitor, event: z.enum(DESIGN_EVENTS).exclude(["request_sent"]),
  detail: z.string().regex(/^[a-z0-9_]{0,30}$/) }).strict();

const invalid = (error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (error instanceof z.ZodError) return res.status(400).json({ message: "البيانات المدخلة غير صالحة", message_en: "Invalid input" });
  next(error);
};
const jsonOnly = (req: Request) => { if (!req.is("application/json")) throw httpError(415, "صيغة غير مدعومة", "Unsupported format"); };

export function publicStudioRequests(db: Queryable = pool as unknown as Queryable, send = emailDesignRequest) {
  const router = Router(), requests = limiter(5, 100), events = limiter(150, 5000);
  router.post("/public-studio/requests", endpoint(async (req, res) => {
    jsonOnly(req);
    const input = requestInput.parse(req.body);
    const phone = phoneDigits(input.phone);
    if (!phone) throw httpError(400, "أدخل رقم واتساب صحيحاً", "Enter a valid WhatsApp number");
    if (!requests(req.ip ?? "")) throw httpError(429, "طلبات كثيرة، حاول لاحقاً", "Too many requests; try later");
    const { rows } = await db.query("INSERT INTO studio_design_requests(phone,name,bags) VALUES($1,$2,$3) RETURNING id",
      [phone, input.name || null, JSON.stringify(input.bags)]);
    const id = rows[0].id as number;
    await db.query("INSERT INTO studio_design_events(visitor,event,detail) VALUES($1,'request_sent',$2)", [input.visitor, `request_${id}`]);
    res.status(201).json({ id });
    void send({ id, phone, name: input.name, bags: input.bags }).catch(() => console.error("PUBLIC_DESIGN_EMAIL_FAILED"));
  }));
  router.post("/public-studio/events", endpoint(async (req, res) => {
    jsonOnly(req);
    const input = eventInput.parse(req.body);
    if (events(req.ip ?? "")) await db.query("INSERT INTO studio_design_events(visitor,event,detail) VALUES($1,$2,$3)",
      [input.visitor, input.event, input.detail || null]);
    res.status(204).end();
  }));
  router.use("/public-studio", invalid);
  return router;
}

const id = z.coerce.number().int().positive().max(2147483647);
const source = z.enum(["design", "project"]);
const COLUMN = { design: "design_request_id", project: "quote_request_id" } as const;

async function config(db: Queryable) {
  const row = (await db.query("SELECT config FROM studio_settings_versions ORDER BY version DESC LIMIT 1")).rows[0];
  return row ? configSchema.parse(row.config) : defaultConfig();
}

/** The starting lines of a quotation, taken from what was requested. */
async function fromRequest(db: Queryable, kind: z.infer<typeof source>, requestId: number): Promise<Quotation> {
  const base = { vat_percent: 15, valid_days: 15, notes: "" };
  const line = (spec: unknown) => ({ ...bagSpecSchema.parse(spec), unit: "kg" as const, price: 0, note: "" });
  if (kind === "design") {
    const row = (await db.query("SELECT phone, name, bags FROM studio_design_requests WHERE id=$1", [requestId])).rows[0];
    if (!row) throw httpError(404, "الطلب غير موجود", "Request not found");
    return { ...base, customer_name: row.name ?? "", phone: row.phone,
      lines: (row.bags as Record<string, unknown>[]).map(({ image: _image, ...spec }) => line(spec)) };
  }
  const row = (await db.query(`SELECT v.design, c.name, c.name_ar, c.phone FROM studio_quote_requests q
    JOIN studio_projects p ON p.id=q.project_id JOIN studio_versions v ON v.project_id=q.project_id AND v.version=q.version
    LEFT JOIN customers c ON c.id=p.customer_id WHERE q.id=$1`, [requestId])).rows[0];
  if (!row) throw httpError(404, "الطلب غير موجود", "Request not found");
  const d = row.design;
  return { ...base, customer_name: row.name_ar || row.name || "", phone: String(row.phone ?? "").slice(0, 20),
    lines: [line({ type: d.type, resin: d.resin, width: d.width, length: d.length, gusset: d.gussetRight, thickness: d.thickness,
      color: d.color, front: d.front.length > 0, back: d.back.length > 0, quantity: d.quantity })] };
}

const saved = async (db: Queryable, kind: z.infer<typeof source>, requestId: number) =>
  (await db.query(`SELECT id, customer_name, phone, lines, vat_percent::float8 vat_percent, valid_days, notes, revision, created_at
    FROM studio_quotations WHERE ${COLUMN[kind]}=$1`, [requestId])).rows[0];

export function studioRequestRoutes(db: Database = pool as unknown as Database) {
  const router = Router();
  const quotes = requirePermission(...STUDIO_QUOTES);
  const logs = requirePermission(...new Set([...STUDIO_QUOTES, ...STUDIO_MANAGE]));
  const noStore = (_req: Request, res: Response, next: NextFunction) => { res.set("Cache-Control", "private, no-store"); next(); };

  router.get("/studio/design-requests", quotes, noStore, endpoint(async (_req, res) => {
    const { rows } = await db.query(`SELECT r.id, r.phone, r.name, r.status, r.created_at, q.id quotation_id,
        (SELECT jsonb_agg(b - 'image') FROM jsonb_array_elements(r.bags) b) bags
      FROM studio_design_requests r LEFT JOIN studio_quotations q ON q.design_request_id=r.id ORDER BY r.id DESC LIMIT 500`);
    res.json(rows);
  }));
  router.get("/studio/design-requests/:id/images", quotes, noStore, endpoint(async (req, res) => {
    const { rows } = await db.query(`SELECT b->>'image' image FROM studio_design_requests r,
      jsonb_array_elements(r.bags) WITH ORDINALITY x(b,n) WHERE r.id=$1 ORDER BY n`, [id.parse(req.params.id)]);
    res.json(rows.map(row => row.image));
  }));
  router.put("/studio/design-requests/:id", quotes, endpoint(async (req, res) => {
    const { status } = z.object({ status: z.enum(["new", "in_progress", "done", "cancelled"]) }).strict().parse(req.body);
    const { rows } = await db.query("UPDATE studio_design_requests SET status=$2 WHERE id=$1 RETURNING id", [id.parse(req.params.id), status]);
    if (!rows.length) throw httpError(404, "الطلب غير موجود", "Request not found");
    res.json({ success: true });
  }));
  router.get("/studio/design-events", logs, noStore, endpoint(async (_req, res) => {
    const { rows } = await db.query("SELECT id::int id, visitor, event, detail, created_at FROM studio_design_events ORDER BY id DESC LIMIT 1000");
    res.json(rows);
  }));

  router.get("/studio/quotations/:source/:id", quotes, noStore, endpoint(async (req, res) => {
    const kind = source.parse(req.params.source), requestId = id.parse(req.params.id);
    const [current, found] = await Promise.all([config(db), saved(db, kind, requestId)]);
    res.json({ config: current, quotation: found ?? { ...(await fromRequest(db, kind, requestId)), id: null, revision: 0, created_at: null } });
  }));

  router.put("/studio/quotations/:source/:id", quotes, endpoint(async (req, res) => {
    const kind = source.parse(req.params.source), requestId = id.parse(req.params.id);
    const { revision, quotation } = z.object({ revision: z.number().int().min(0), quotation: quotationSchema }).strict().parse(req.body);
    const result = await transaction(db, async tx => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`studio-quotation-${kind}-${requestId}`]);
      await fromRequest(tx, kind, requestId);
      const current = await saved(tx, kind, requestId);
      if ((current?.revision ?? 0) !== revision) throw httpError(409, "عدّل مستخدم آخر عرض السعر؛ أعد فتحه", "Someone else changed this quotation; reopen it");
      const weights = await config(tx);
      // Weights are frozen with the prices so later material settings cannot change an issued amount.
      const lines = quotation.lines.map(line => ({ ...line, weightGrams: Number(specWeightGrams(line, weights).toFixed(4)) }));
      const values = [quotation.customer_name, quotation.phone, JSON.stringify(lines), quotation.vat_percent, quotation.valid_days, quotation.notes];
      if (current) await tx.query(`UPDATE studio_quotations SET customer_name=$2,phone=$3,lines=$4,vat_percent=$5,valid_days=$6,notes=$7,
        revision=revision+1,updated_at=now() WHERE id=$1`, [current.id, ...values]);
      else await tx.query(`INSERT INTO studio_quotations(${COLUMN[kind]},customer_name,phone,lines,vat_percent,valid_days,notes,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [requestId, ...values, req.user!.id]);
      await tx.query(`UPDATE ${kind === "design" ? "studio_design_requests" : "studio_quote_requests"} SET status='done' WHERE id=$1`, [requestId]);
      return saved(tx, kind, requestId);
    });
    res.json(result);
  }));
  router.use("/studio", invalid);
  return router;
}
