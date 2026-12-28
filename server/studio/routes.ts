import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { configSchema, defaultConfig, designSchema, geometryProblems, limitProblems, weigh, FEATURES, STUDIO_MANAGE,
  STUDIO_QUOTES, STUDIO_VIEW, type Feature, type StudioConfig } from "../../shared/studio";
import { requirePermission } from "../auth";
import { pool } from "../db";
import { endpoint, httpError, transaction, type Database, type Queryable } from "../integrations/common";

const id = z.coerce.number().int().positive().max(2147483647);
const snapshot = z.string().max(3_000_000).regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/).nullable();
const saveInput = z.object({
  name: z.string().trim().min(1).max(120),
  customer_id: z.string().max(20).nullable(),
  design: designSchema,
  snapshot,
}).strict();

const permissions = (req: Request): string[] => (req.user as { permissions?: string[] } | undefined)?.permissions ?? [];
const holds = (req: Request, list: string[]) => list.some(p => permissions(req).includes(p));
/** Managers and quote handlers see every project; others only their own. */
const seesAll = (req: Request) => holds(req, [...STUDIO_MANAGE, ...STUDIO_QUOTES]);

async function settings(db: Queryable): Promise<{ version: number; config: StudioConfig }> {
  const row = (await db.query("SELECT version, config FROM studio_settings_versions ORDER BY version DESC LIMIT 1")).rows[0];
  return row ? { version: row.version, config: configSchema.parse(row.config) } : { version: 0, config: defaultConfig() };
}
function disabledFor(req: Request, config: StudioConfig): Feature[] {
  if (holds(req, ["admin"])) return [];
  return config.disabled[String((req.user as { role_id?: number }).role_id)] ?? [];
}
async function allow(db: Queryable, req: Request, feature: Feature) {
  const current = await settings(db);
  if (disabledFor(req, current.config).includes(feature))
    throw httpError(403, "هذه الميزة غير مفعّلة لدورك", "This feature is disabled for your role");
  return current;
}
async function ownProject(db: Queryable, req: Request, projectId: number, lock = false) {
  const row = (await db.query(`SELECT * FROM studio_projects WHERE id=$1${lock ? " FOR UPDATE" : ""}`, [projectId])).rows[0];
  if (!row || (!seesAll(req) && row.created_by !== req.user!.id)) throw httpError(404, "المشروع غير موجود", "Project not found");
  return row;
}
function assertGeometry(design: z.infer<typeof designSchema>) {
  const [problem] = geometryProblems(design);
  if (problem) throw httpError(400, problem[0], problem[1]);
}

export function createStudioRouter(db: Database = pool as unknown as Database) {
  const router = Router();
  const view = requirePermission(...STUDIO_VIEW);
  router.use("/studio", view, (_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });

  router.get("/studio/bootstrap", endpoint(async (req, res) => {
    const current = await settings(db);
    const [colors, customers] = await Promise.all([
      db.query("SELECT id, name, name_ar, color_hex FROM master_batch_colors WHERE is_active IS NOT FALSE ORDER BY sort_order, id"),
      db.query("SELECT id, name, name_ar FROM customers WHERE is_active IS NOT FALSE ORDER BY name_ar, name, id"),
    ]);
    res.json({ ...current, disabled: disabledFor(req, current.config), colors: colors.rows, customers: customers.rows });
  }));

  router.get("/studio/settings", requirePermission(...STUDIO_MANAGE), endpoint(async (_req, res) => {
    const [current, roles, history] = await Promise.all([
      settings(db),
      db.query("SELECT id, name, name_ar FROM roles ORDER BY id"),
      db.query(`SELECT s.version, s.created_at, u.display_name_ar, u.display_name, u.username FROM studio_settings_versions s
        LEFT JOIN users u ON u.id=s.created_by ORDER BY s.version DESC LIMIT 50`),
    ]);
    res.json({ ...current, roles: roles.rows, history: history.rows, features: FEATURES });
  }));

  router.put("/studio/settings", requirePermission(...STUDIO_MANAGE), endpoint(async (req, res) => {
    const input = z.object({ version: z.number().int().min(0), config: configSchema }).strict().parse(req.body);
    const version = await transaction(db, async tx => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('studio-settings',0))");
      if ((await settings(tx)).version !== input.version)
        throw httpError(409, "عدّل مستخدم آخر الإعدادات؛ حدّث الصفحة", "Settings changed; refresh and retry");
      const { rows } = await tx.query("INSERT INTO studio_settings_versions(config,created_by) VALUES($1,$2) RETURNING version",
        [JSON.stringify(input.config), req.user!.id]);
      return rows[0].version;
    });
    res.json({ version });
  }));

  router.get("/studio/projects", endpoint(async (req, res) => {
    const { rows } = await db.query(`
      SELECT p.id, p.name, p.customer_id, c.name customer_name, c.name_ar customer_name_ar, p.current_version, p.updated_at,
        v.weight_grams::float8 weight_grams, v.design->>'type' type, v.design->>'resin' resin,
        (v.design->>'width')::float8 width, (v.design->>'length')::float8 length, v.approved_at,
        u.display_name_ar owner_ar, u.display_name owner
      FROM studio_projects p
      JOIN studio_versions v ON v.project_id=p.id AND v.version=p.current_version
      LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN users u ON u.id=p.created_by
      WHERE $1 OR p.created_by=$2 ORDER BY p.updated_at DESC LIMIT 500`, [seesAll(req), req.user!.id]);
    res.json(rows);
  }));

  router.get("/studio/projects/:id", endpoint(async (req, res) => {
    const project = await ownProject(db, req, id.parse(req.params.id));
    const version = id.parse(req.query.version ?? project.current_version);
    const [one, all] = await Promise.all([
      db.query(`SELECT v.version, v.design, v.weight_grams::float8 weight_grams, v.snapshot, v.created_at, v.approved_at,
          u.display_name_ar approver_ar, u.display_name approver
        FROM studio_versions v LEFT JOIN users u ON u.id=v.approved_by WHERE v.project_id=$1 AND v.version=$2`, [project.id, version]),
      db.query("SELECT version, created_at, approved_at FROM studio_versions WHERE project_id=$1 ORDER BY version DESC", [project.id]),
    ]);
    if (!one.rows[0]) throw httpError(404, "الإصدار غير موجود", "Version not found");
    res.json({ project, version: one.rows[0], versions: all.rows });
  }));

  /** Versions are immutable: every save appends one. */
  const save = async (tx: Queryable, req: Request, projectId: number, version: number, input: z.infer<typeof saveInput>) => {
    const { config } = await settings(tx);
    await tx.query(`INSERT INTO studio_versions(project_id,version,design,weight_grams,snapshot,created_by) VALUES($1,$2,$3,$4,$5,$6)`,
      [projectId, version, JSON.stringify(input.design), weigh(input.design, config).grams.toFixed(4), input.snapshot, req.user!.id]);
  };
  const checkPrint = async (req: Request, input: z.infer<typeof saveInput>) => {
    assertGeometry(input.design);
    if (input.design.front.length || input.design.back.length) await allow(db, req, "print");
    if (input.design.contents.kind !== "none") await allow(db, req, "contents");
  };

  router.post("/studio/projects", endpoint(async (req, res) => {
    const input = saveInput.parse(req.body);
    await checkPrint(req, input);
    const result = await transaction(db, async tx => {
      const { rows } = await tx.query("INSERT INTO studio_projects(name,customer_id,created_by) VALUES($1,$2,$3) RETURNING id",
        [input.name, input.customer_id, req.user!.id]);
      await save(tx, req, rows[0].id, 1, input);
      return { id: rows[0].id, version: 1 };
    });
    res.status(201).json(result);
  }));

  router.put("/studio/projects/:id", endpoint(async (req, res) => {
    const input = saveInput.parse(req.body);
    await checkPrint(req, input);
    const projectId = id.parse(req.params.id);
    const result = await transaction(db, async tx => {
      const project = await ownProject(tx, req, projectId, true);
      const version = project.current_version + 1;
      await save(tx, req, projectId, version, input);
      await tx.query("UPDATE studio_projects SET name=$2,customer_id=$3,current_version=$4,updated_at=now() WHERE id=$1",
        [projectId, input.name, input.customer_id, version]);
      return { id: projectId, version };
    });
    res.json(result);
  }));

  router.delete("/studio/projects/:id", endpoint(async (req, res) => {
    const project = await ownProject(db, req, id.parse(req.params.id));
    const { rows } = await db.query(`DELETE FROM studio_projects p WHERE p.id=$1 AND NOT EXISTS
      (SELECT 1 FROM studio_versions v WHERE v.project_id=p.id AND v.approved_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM studio_quote_requests q WHERE q.project_id=p.id) RETURNING id`, [project.id]);
    if (!rows.length) throw httpError(409, "لا يُحذف مشروع معتمد أو له طلب عرض سعر", "Approved or quoted projects cannot be deleted");
    res.json({ success: true });
  }));

  /** Server-side gate shared by approval and quoting. */
  async function manufacturable(req: Request, projectId: number, version: number) {
    await ownProject(db, req, projectId);
    const row = (await db.query("SELECT design FROM studio_versions WHERE project_id=$1 AND version=$2", [projectId, version])).rows[0];
    if (!row) throw httpError(404, "الإصدار غير موجود", "Version not found");
    const design = designSchema.parse(row.design);
    assertGeometry(design);
    const [problem] = limitProblems(design, (await settings(db)).config);
    if (problem) throw httpError(409, problem[0], problem[1]);
  }

  router.post("/studio/projects/:id/versions/:version/approve", endpoint(async (req, res) => {
    const projectId = id.parse(req.params.id), version = id.parse(req.params.version);
    await manufacturable(req, projectId, version);
    const { rows } = await db.query(`UPDATE studio_versions SET approved_by=$3, approved_at=now()
      WHERE project_id=$1 AND version=$2 AND approved_at IS NULL RETURNING version`, [projectId, version, req.user!.id]);
    if (!rows.length) throw httpError(409, "الإصدار معتمد مسبقاً", "Already approved");
    res.json({ success: true });
  }));

  router.post("/studio/projects/:id/versions/:version/quote", endpoint(async (req, res) => {
    const projectId = id.parse(req.params.id), version = id.parse(req.params.version);
    const { notes } = z.object({ notes: z.string().trim().max(1000).default("") }).strict().parse(req.body ?? {});
    await allow(db, req, "quote");
    await manufacturable(req, projectId, version);
    const { rows } = await db.query(`INSERT INTO studio_quote_requests(project_id,version,notes,requested_by) VALUES($1,$2,$3,$4)
      ON CONFLICT (project_id,version) DO NOTHING RETURNING id`, [projectId, version, notes || null, req.user!.id]);
    if (!rows.length) throw httpError(409, "طُلب عرض سعر لهذا الإصدار مسبقاً", "A quote was already requested for this version");
    res.status(201).json({ id: rows[0].id });
  }));

  router.get("/studio/quotes", endpoint(async (req, res) => {
    const { rows } = await db.query(`
      SELECT q.id, q.project_id, q.version, q.notes, q.status, q.created_at, p.name, c.name customer_name, c.name_ar customer_name_ar,
        v.design - 'front' - 'back' design, v.weight_grams::float8 weight_grams, u.display_name_ar requester_ar, u.display_name requester, sq.id quotation_id
      FROM studio_quote_requests q JOIN studio_projects p ON p.id=q.project_id
      JOIN studio_versions v ON v.project_id=q.project_id AND v.version=q.version
      LEFT JOIN customers c ON c.id=p.customer_id LEFT JOIN users u ON u.id=q.requested_by
      LEFT JOIN studio_quotations sq ON sq.quote_request_id=q.id
      WHERE $1 OR q.requested_by=$2 ORDER BY q.id DESC LIMIT 500`, [holds(req, STUDIO_QUOTES), req.user!.id]);
    res.json(rows);
  }));

  router.put("/studio/quotes/:id", requirePermission(...STUDIO_QUOTES), endpoint(async (req, res) => {
    const { status } = z.object({ status: z.enum(["new", "in_progress", "done", "cancelled"]) }).strict().parse(req.body);
    const { rows } = await db.query("UPDATE studio_quote_requests SET status=$2 WHERE id=$1 RETURNING id", [id.parse(req.params.id), status]);
    if (!rows.length) throw httpError(404, "الطلب غير موجود", "Request not found");
    res.json({ success: true });
  }));

  router.use("/studio", (error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ message: "البيانات المدخلة غير صالحة", message_en: "Invalid input" });
    next(error);
  });

  return router;
}
