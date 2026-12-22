import { Router } from "express";
import { requireAnyPermission, requireAuth } from "./auth";
import { getLegacyPool, isLegacyDbConfigured } from "./legacy-db";

const legacyRouter = Router();

const legacyRead = requireAnyPermission(
  "view_legacy_database",
  "manage_legacy_database",
  "manage_definitions",
  "manage_customers",
  "admin",
);

const legacyCountCache = new Map<string, { total: number; expiresAt: number }>();

const RAW_MATERIAL_FILTERS = new Set(["HDPE", "LDPE", "REGRIND"]);

legacyRouter.get("/customer-products", requireAuth, legacyRead, async (req, res) => {
  try {
    if (!isLegacyDbConfigured()) {
      return res.status(503).json({
        code: "legacy_not_configured",
        message: "قاعدة البيانات القديمة غير مهيأة. أضف السر LEGACY_DATABASE_URL.",
        message_en: "Legacy database is not configured. Add the LEGACY_DATABASE_URL secret.",
      });
    }

    const pool = getLegacyPool();
    if (!pool) {
      return res.status(503).json({
        code: "legacy_not_configured",
        message: "تعذر الاتصال بقاعدة البيانات القديمة.",
        message_en: "Could not connect to the legacy database.",
      });
    }

    const q = String(req.query.q || "").trim();
    const rawMaterialFilter = String(req.query.raw_material || "").trim().toUpperCase();
    const printedFilter = String(req.query.printed || "").trim().toLowerCase();
    const limitRaw = parseInt(String(req.query.limit || "50"), 10);
    const offsetRaw = parseInt(String(req.query.offset || "0"), 10);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50;
    const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;

    const cols = `cp.id,
      cu.name AS customer_name, cu.name_ar AS customer_name_ar,
      cu.plate_drawer_code AS drawer_code,
      ca.name AS category_name, ca.name_ar AS category_name_ar,
      it.name AS item_name, it.full_name AS item_full_name,
      cp.size_caption, cp.width, cp.left_f, cp.right_f, cp.thickness,
      cp.thickness_one, cp.printing_cylinder, cp.length_cm, cp.cutting_length_cm,
      cp.raw_material,
      mb.name AS master_batch_name,
      cp.printed, cp.cutting_unit, cp.unit_weight_kg, cp.packing, cp.punching,
      cp.cover, cp.volum, cp.knife, cp.notes, cp.unit_qty, cp.package_kg`;

    const joins = `LEFT JOIN public.customers cu ON cu.id = cp.customer_id
      LEFT JOIN public.categories ca ON ca.id = cp.category_id
      LEFT JOIN public.items it ON it.id = cp.item_id
      LEFT JOIN public.master_batches mb ON mb.id = cp.master_batch_id`;

    const params: (string | number)[] = [];
    const conditions: string[] = [];

    if (q) {
      params.push(`%${q}%`);
      const p = `$${params.length}`;
      conditions.push(`(
        COALESCE(cp.customer_id::text,'') ILIKE ${p}
        OR COALESCE(cu.name,'') ILIKE ${p}
        OR COALESCE(cu.name_ar,'') ILIKE ${p}
        OR COALESCE(cu.plate_drawer_code,'') ILIKE ${p}
        OR COALESCE(ca.name,'') ILIKE ${p}
        OR COALESCE(ca.name_ar,'') ILIKE ${p}
        OR COALESCE(it.name,'') ILIKE ${p}
        OR COALESCE(it.full_name,'') ILIKE ${p}
        OR COALESCE(mb.name,'') ILIKE ${p}
        OR COALESCE(cp.item_id::text,'') ILIKE ${p}
        OR COALESCE(cp.size_caption,'') ILIKE ${p}
        OR COALESCE(cp.raw_material,'') ILIKE ${p}
        OR COALESCE(cp.notes,'') ILIKE ${p}
        OR COALESCE(cp.printed,'') ILIKE ${p}
        OR COALESCE(cp.packing,'') ILIKE ${p}
      )`);
    }

    if (rawMaterialFilter && RAW_MATERIAL_FILTERS.has(rawMaterialFilter)) {
      params.push(rawMaterialFilter);
      conditions.push(`UPPER(TRIM(COALESCE(cp.raw_material, ''))) = $${params.length}`);
    }

    if (printedFilter === "yes") {
      conditions.push(`(
        LOWER(TRIM(COALESCE(cp.printed, ''))) IN ('yes', 'true', '1', 'نعم', 'مطبوع', 'printed')
        OR (TRIM(COALESCE(cp.printing_cylinder, '')) <> '' AND TRIM(COALESCE(cp.printing_cylinder, '')) NOT IN ('بدون طباعة', '0', 'None', 'none', 'null'))
      )`);
    } else if (printedFilter === "no") {
      conditions.push(`NOT (
        LOWER(TRIM(COALESCE(cp.printed, ''))) IN ('yes', 'true', '1', 'نعم', 'مطبوع', 'printed')
        OR (TRIM(COALESCE(cp.printing_cylinder, '')) <> '' AND TRIM(COALESCE(cp.printing_cylinder, '')) NOT IN ('بدون طباعة', '0', 'None', 'none', 'null'))
      )`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const isUnfiltered = conditions.length === 0;

    let total: number | null = null;
    const cacheKey = "legacy_cp_total";
    const now = Date.now();
    if (isUnfiltered) {
      const cached = legacyCountCache.get(cacheKey);
      if (cached && cached.expiresAt > now) total = cached.total;
    }

    const dataParams = [...params, limit, offset];
    const totalExpr = total === null ? "COUNT(*) OVER()::int" : "NULL::int";
    const dataSql = `SELECT ${cols}, ${totalExpr} AS __total
      FROM public.customer_products cp
      ${joins}
      ${where}
      ORDER BY cp.id DESC
      LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`;

    const dataRes = await pool.query(dataSql, dataParams);

    if (total === null) {
      if (dataRes.rows.length > 0) {
        total = dataRes.rows[0]?.__total ?? 0;
      } else {
        const countSql = `SELECT COUNT(*)::int AS total
          FROM public.customer_products cp
          ${joins}
          ${where}`;
        const countRes = await pool.query(countSql, params);
        total = countRes.rows[0]?.total ?? 0;
      }
      if (isUnfiltered && typeof total === "number") {
        legacyCountCache.set(cacheKey, {
          total,
          expiresAt: now + 60_000,
        });
      }
    }

    const rows = dataRes.rows.map((r: Record<string, unknown>) => {
      const { __total: _omit, ...rest } = r;
      return rest;
    });

    return res.json({ rows, total: total ?? 0, limit, offset });
  } catch (error) {
    console.error("Error reading legacy customer_products:", (error as { code?: string }).code || "query_error");
    return res.status(500).json({
      code: "legacy_query_failed",
      message: "خطأ في قراءة بيانات القاعدة القديمة",
      message_en: "Failed to read legacy database records",
    });
  }
});

legacyRouter.get("/customer-products/:id/cliches", requireAuth, legacyRead, async (req, res) => {
  try {
    if (!isLegacyDbConfigured()) {
      return res.status(503).json({
        code: "legacy_not_configured",
        message: "قاعدة البيانات القديمة غير مهيأة. أضف السر LEGACY_DATABASE_URL.",
        message_en: "Legacy database is not configured. Add the LEGACY_DATABASE_URL secret.",
      });
    }

    const pool = getLegacyPool();
    if (!pool) {
      return res.status(503).json({
        code: "legacy_not_configured",
        message: "تعذر الاتصال بقاعدة البيانات القديمة.",
        message_en: "Could not connect to the legacy database.",
      });
    }

    const id = parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({
        code: "invalid_id",
        message: "معرّف السجل غير صالح",
        message_en: "Invalid record ID",
      });
    }

    const result = await pool.query(
      `SELECT cliche_front_design AS front, cliche_back_design AS back
         FROM public.customer_products
        WHERE id = $1
        LIMIT 1`,
      [id],
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        code: "not_found",
        message: "السجل غير موجود في القاعدة القديمة",
        message_en: "Legacy record not found",
      });
    }

    const row = result.rows[0] as { front: string | null; back: string | null };
    return res.json({
      front: row.front || null,
      back: row.back || null,
    });
  } catch (error) {
    console.error("Error reading legacy clichés:", (error as { code?: string }).code || "query_error");
    return res.status(500).json({
      code: "legacy_query_failed",
      message: "خطأ في قراءة صور الكليشة",
      message_en: "Failed to load cliché images",
    });
  }
});

export default legacyRouter;
