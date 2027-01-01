import { sql } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";

import { MAX_PACKAGE_KG, MIN_PACKAGE_KG, packageWeight, packageWeightProblem, trimZeroDecimals } from "../shared/product-corrections";
import { requireAnyPermission } from "./auth";
import { db } from "./db";

type Executor = Pick<typeof db, "execute">;
const fail = (message: string, status: number) => Object.assign(new Error(message), { status });

export async function listCorrections(executor: Executor) {
  const result = await executor.execute(sql`
    SELECT cp.id, c.name AS customer_name, c.name_ar AS customer_name_ar, i.name AS item_name, i.name_ar AS item_name_ar,
      cp.size_caption, cp.cutting_unit, cp.unit_weight_kg::text, cp.unit_quantity, cp.package_weight_kg::text,
      cp.left_facing::text, cp.right_facing::text
    FROM customer_products cp
    LEFT JOIN customers c ON c.id = cp.customer_id
    LEFT JOIN items i ON i.id = cp.item_id
    ORDER BY cp.id`);
  const rows = result.rows as Record<string, any>[];
  return {
    weights: rows.flatMap((row) => {
      const problem = packageWeightProblem(row);
      return problem ? [{ ...row, problem }] : [];
    }),
    facings: rows.filter((row) => row.left_facing === null || row.right_facing === null),
    sizes: rows.filter((row) => row.size_caption !== null && trimZeroDecimals(row.size_caption) !== row.size_caption),
  };
}

const weightInput = z.object({
  unit_weight_kg: z.string().regex(/^\d{1,5}(\.\d{1,3})?$/),
  unit_quantity: z.number().int().positive().max(100000),
  // The values the administrator was looking at, so a newer edit is never overwritten.
  previous: z.object({ unit_weight_kg: z.string().nullable(), unit_quantity: z.number().int().nullable(), package_weight_kg: z.string().nullable() }),
}).strict();

export async function correctWeight(executor: Executor, id: number, body: unknown) {
  const parsed = weightInput.safeParse(body);
  if (!parsed.success) throw fail("أدخل وزن وحدة وعددًا صحيحين", 400);
  const { unit_weight_kg: weight, unit_quantity: quantity, previous } = parsed.data;
  const total = packageWeight(weight, quantity);
  if (total === null || total < MIN_PACKAGE_KG || total > MAX_PACKAGE_KG) {
    throw fail(`وزن العبوة يجب أن يكون بين ${MIN_PACKAGE_KG} و ${MAX_PACKAGE_KG} كجم`, 400);
  }
  const result = await executor.execute(sql`
    UPDATE customer_products SET unit_weight_kg = ${weight}, unit_quantity = ${quantity}, package_weight_kg = ${total.toFixed(2)}
    WHERE id = ${id}
      AND unit_weight_kg IS NOT DISTINCT FROM ${previous.unit_weight_kg}::numeric
      AND unit_quantity IS NOT DISTINCT FROM ${previous.unit_quantity}::integer
      AND package_weight_kg IS NOT DISTINCT FROM ${previous.package_weight_kg}::numeric
    RETURNING id`);
  if (!result.rows.length) throw fail("تغيّر السجل منذ عرضه؛ حدّث القائمة ثم أعد المحاولة", 409);
}

const bulkInput = z.object({
  items: z.array(z.object({ id: z.number().int().positive() }).passthrough()).min(1).max(2000),
}).strict();

// Call inside a transaction: one rejected row cancels the whole save.
export async function correctWeights(executor: Executor, body: unknown) {
  const parsed = bulkInput.safeParse(body);
  if (!parsed.success) throw fail("لم يتم اختيار سجلات", 400);
  // A fixed order, so two bulk saves cannot lock each other's rows in reverse.
  const items = [...parsed.data.items].sort((a, b) => a.id - b.id);
  for (const { id, ...input } of items) {
    try { await correctWeight(executor, id, input); }
    catch (error) {
      const known = error as Error & { status?: number };
      if (known.status) throw fail(`المنتج ${id}: ${known.message}`, known.status);
      throw error;
    }
  }
  return items.length;
}

const facingInput = z.object({ ids: z.array(z.number().int().positive()).min(1).max(10000) }).strict();

// Fills empty facings only; entered values and derived fields are left as they are.
export async function zeroFacings(executor: Executor, body: unknown) {
  const parsed = facingInput.safeParse(body);
  if (!parsed.success) throw fail("لم يتم اختيار سجلات", 400);
  const result = await executor.execute(sql`
    UPDATE customer_products SET left_facing = COALESCE(left_facing, 0), right_facing = COALESCE(right_facing, 0)
    WHERE id IN (${sql.join(parsed.data.ids.map((id) => sql`${id}`), sql`, `)})
      AND (left_facing IS NULL OR right_facing IS NULL)
    RETURNING id`);
  return result.rows.length;
}

// Rewrites the size text only; the stored dimensions and calculated values are not touched.
export async function trimSizes(executor: Executor, body: unknown) {
  const parsed = facingInput.safeParse(body);
  if (!parsed.success) throw fail("لم يتم اختيار سجلات", 400);
  const result = await executor.execute(sql`
    UPDATE customer_products SET size_caption = regexp_replace(size_caption, '([0-9])\\.0+(?![0-9])', '\\1', 'g')
    WHERE id IN (${sql.join(parsed.data.ids.map((id) => sql`${id}`), sql`, `)})
      AND size_caption ~ '[0-9]\\.0+(?![0-9])'
    RETURNING id`);
  return result.rows.length;
}

export const productCorrectionsRouter = Router();
const adminOnly = requireAnyPermission("admin");

productCorrectionsRouter.get("/customer-products/corrections", adminOnly, async (_req, res, next) => {
  try { res.json(await listCorrections(db)); } catch (error) { next(error); }
});
productCorrectionsRouter.patch("/customer-products/corrections/:id", adminOnly, async (req, res, next) => {
  try {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    await correctWeight(db, id, req.body);
    res.json({ ok: true });
  } catch (error) { next(error); }
});
productCorrectionsRouter.post("/customer-products/corrections/bulk", adminOnly, async (req, res, next) => {
  try { res.json({ updated: await db.transaction((tx) => correctWeights(tx, req.body)) }); } catch (error) { next(error); }
});
productCorrectionsRouter.post("/customer-products/corrections/zero-facings", adminOnly, async (req, res, next) => {
  try { res.json({ updated: await zeroFacings(db, req.body) }); } catch (error) { next(error); }
});
productCorrectionsRouter.post("/customer-products/corrections/trim-sizes", adminOnly, async (req, res, next) => {
  try { res.json({ updated: await trimSizes(db, req.body) }); } catch (error) { next(error); }
});
