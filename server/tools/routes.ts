import { Router } from "express";
import { z } from "zod";
import { requirePermission } from "../auth";
import { pool } from "../db";
import { endpoint, httpError, transaction, type Database } from "../integrations/common";

const numOpt = z.preprocess(
  (v) => (v === "" || v === null || v === undefined ? null : v),
  z.coerce.number().finite().min(0).max(999999).nullable().optional(),
);

const bagWeightRecordInput = z.object({
  bag_type: z.enum(["hanger", "banana", "trash", "table-cover", "roll-tube", "roll-sheet"]),
  width_cm: z.coerce.number().finite().positive().max(1000),
  length_cm: z.coerce.number().finite().positive().max(10000),
  side_gusset_cm: z.coerce.number().finite().min(0).max(500).default(0),
  thickness_micron: z.coerce.number().finite().positive().max(5000),
  layers: z.coerce.number().int().min(1).max(4),
  density: z.coerce.number().finite().min(0.5).max(3),
  grams_per_bag: z.coerce.number().finite().positive().max(1000000),
  bags_per_kg: z.coerce.number().finite().positive().max(10000000),
  area_m2: z.coerce.number().finite().positive().max(100000),
  notes: z.preprocess((v) => (v === "" ? null : v), z.string().trim().max(200).nullable().optional()),
});

const blendItemInput = z.object({
  screw: z.enum(["A", "B"]).default("A"),
  material_type: z.string().trim().min(1).max(50),
  quantity: z.coerce.number().finite().positive().max(100000),
  percentage: z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), z.coerce.number().finite().min(0).max(100).nullable().optional()),
});

const blendInput = z.object({
  blend_number: z.string().trim().min(1).max(50),
  machine_id: z.string().trim().min(1).max(20),
  screw_type: z.enum(["A", "AB", "ABA"]).default("A"),
  notes: z.preprocess((v) => (v === "" ? null : v), z.string().trim().max(2000).nullable().optional()),
  motor_speed_a: numOpt,
  heater1_a: numOpt,
  heater2_a: numOpt,
  heater3_a: numOpt,
  motor_speed_b: numOpt,
  heater1_b: numOpt,
  heater2_b: numOpt,
  heater3_b: numOpt,
  heater_filter: numOpt,
  heater_mold: numOpt,
  heater_mold_head: numOpt,
  film_size_cm: numOpt,
  thickness_u: numOpt,
  items: z.array(blendItemInput).max(50).default([]),
});

const idSchema = z.coerce.number().int().positive().max(2147483647);

export function createToolsRouter(db: Database = pool as unknown as Database) {
  const router = Router();
  const guard = [
    requirePermission("admin", "view_tools"),
    (_req: any, res: any, next: any) => {
      res.set("Cache-Control", "no-store");
      next();
    },
  ];
  router.use(["/bag-weight-records", "/experimental-blends"], ...guard);

  // ==================== Bag Weight Records ====================
  router.get("/bag-weight-records", endpoint(async (req, res) => {
    const { rows } = await db.query(
      `SELECT id, user_id, bag_type, width_cm, length_cm, side_gusset_cm, thickness_micron,
              layers, density, grams_per_bag, bags_per_kg, area_m2, notes, created_at
       FROM bag_weight_records
       WHERE user_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 200`,
      [req.user!.id],
    );
    res.json(rows);
  }));

  router.post("/bag-weight-records", endpoint(async (req, res) => {
    const data = bagWeightRecordInput.parse(req.body);
    const { rows } = await db.query(
      `INSERT INTO bag_weight_records
        (user_id, bag_type, width_cm, length_cm, side_gusset_cm, thickness_micron,
         layers, density, grams_per_bag, bags_per_kg, area_m2, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id, user_id, bag_type, width_cm, length_cm, side_gusset_cm, thickness_micron,
                 layers, density, grams_per_bag, bags_per_kg, area_m2, notes, created_at`,
      [
        req.user!.id,
        data.bag_type,
        data.width_cm,
        data.length_cm,
        data.side_gusset_cm,
        data.thickness_micron,
        data.layers,
        data.density,
        data.grams_per_bag,
        data.bags_per_kg,
        data.area_m2,
        data.notes ?? null,
      ],
    );
    res.status(201).json(rows[0]);
  }));

  router.delete("/bag-weight-records/:id", endpoint(async (req, res) => {
    const recordId = idSchema.parse(req.params.id);
    const { rows } = await db.query(
      `DELETE FROM bag_weight_records WHERE id = $1 AND user_id = $2 RETURNING id`,
      [recordId, req.user!.id],
    );
    if (!rows.length) throw httpError(404, "السجل غير موجود", "Record not found");
    res.json({ success: true });
  }));

  router.delete("/bag-weight-records", endpoint(async (req, res) => {
    await db.query(`DELETE FROM bag_weight_records WHERE user_id = $1`, [req.user!.id]);
    res.json({ success: true });
  }));

  // ==================== Experimental Blends ====================
  router.get("/experimental-blends", endpoint(async (_req, res) => {
    const [blendsRes, itemsRes] = await Promise.all([
      db.query(
        `SELECT b.*, m.name AS machine_name, m.name_ar AS machine_name_ar
         FROM experimental_blends b
         LEFT JOIN machines m ON m.id = b.machine_id
         ORDER BY b.created_at DESC, b.id DESC
         LIMIT 200`,
      ),
      db.query(`SELECT id, blend_id, screw, material_type, quantity, percentage FROM experimental_blend_items ORDER BY id ASC`),
    ]);
    const byBlend = new Map<number, any[]>();
    for (const item of itemsRes.rows) {
      const list = byBlend.get(item.blend_id) || [];
      list.push(item);
      byBlend.set(item.blend_id, list);
    }
    res.json(blendsRes.rows.map((b) => ({ ...b, items: byBlend.get(b.id) || [] })));
  }));

  router.post("/experimental-blends", endpoint(async (req, res) => {
    const data = blendInput.parse(req.body);
    const created = await transaction(db, async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO experimental_blends
          (blend_number, machine_id, screw_type, notes,
           motor_speed_a, heater1_a, heater2_a, heater3_a,
           motor_speed_b, heater1_b, heater2_b, heater3_b,
           heater_filter, heater_mold, heater_mold_head, film_size_cm, thickness_u, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         RETURNING *`,
        [
          data.blend_number, data.machine_id, data.screw_type, data.notes ?? null,
          data.motor_speed_a ?? null, data.heater1_a ?? null, data.heater2_a ?? null, data.heater3_a ?? null,
          data.motor_speed_b ?? null, data.heater1_b ?? null, data.heater2_b ?? null, data.heater3_b ?? null,
          data.heater_filter ?? null, data.heater_mold ?? null, data.heater_mold_head ?? null,
          data.film_size_cm ?? null, data.thickness_u ?? null, req.user!.id,
        ],
      );
      const blend = rows[0];
      const insertedItems: any[] = [];
      for (const item of data.items) {
        const ir = await tx.query(
          `INSERT INTO experimental_blend_items(blend_id, screw, material_type, quantity, percentage)
           VALUES ($1,$2,$3,$4,$5) RETURNING *`,
          [blend.id, item.screw, item.material_type, item.quantity, item.percentage ?? null],
        );
        insertedItems.push(ir.rows[0]);
      }
      return { ...blend, items: insertedItems };
    });
    res.status(201).json(created);
  }));

  router.put("/experimental-blends/:id", endpoint(async (req, res) => {
    const blendId = idSchema.parse(req.params.id);
    const data = blendInput.parse(req.body);
    const updated = await transaction(db, async (tx) => {
      const { rows } = await tx.query(
        `UPDATE experimental_blends
         SET blend_number=$2, machine_id=$3, screw_type=$4, notes=$5,
             motor_speed_a=$6, heater1_a=$7, heater2_a=$8, heater3_a=$9,
             motor_speed_b=$10, heater1_b=$11, heater2_b=$12, heater3_b=$13,
             heater_filter=$14, heater_mold=$15, heater_mold_head=$16, film_size_cm=$17, thickness_u=$18
         WHERE id=$1 RETURNING *`,
        [
          blendId, data.blend_number, data.machine_id, data.screw_type, data.notes ?? null,
          data.motor_speed_a ?? null, data.heater1_a ?? null, data.heater2_a ?? null, data.heater3_a ?? null,
          data.motor_speed_b ?? null, data.heater1_b ?? null, data.heater2_b ?? null, data.heater3_b ?? null,
          data.heater_filter ?? null, data.heater_mold ?? null, data.heater_mold_head ?? null,
          data.film_size_cm ?? null, data.thickness_u ?? null,
        ],
      );
      if (!rows.length) throw httpError(404, "الخلطة غير موجودة", "Blend not found");
      await tx.query(`DELETE FROM experimental_blend_items WHERE blend_id = $1`, [blendId]);
      const insertedItems: any[] = [];
      for (const item of data.items) {
        const ir = await tx.query(
          `INSERT INTO experimental_blend_items(blend_id, screw, material_type, quantity, percentage)
           VALUES ($1,$2,$3,$4,$5) RETURNING *`,
          [blendId, item.screw, item.material_type, item.quantity, item.percentage ?? null],
        );
        insertedItems.push(ir.rows[0]);
      }
      return { ...rows[0], items: insertedItems };
    });
    res.json(updated);
  }));

  router.delete("/experimental-blends/:id", endpoint(async (req, res) => {
    const blendId = idSchema.parse(req.params.id);
    const { rows } = await db.query(`DELETE FROM experimental_blends WHERE id = $1 RETURNING id`, [blendId]);
    if (!rows.length) throw httpError(404, "الخلطة غير موجودة", "Blend not found");
    res.json({ success: true });
  }));

  return router;
}
