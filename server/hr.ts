import { sections, user_violations, users } from "@shared/schema";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";

import { requireAnyPermission } from "./auth";
import { db } from "./db";

const router = Router();
const hrAdmin = requireAnyPermission("manage_hr", "manage_attendance", "admin");

const violationInput = z.object({
  user_id: z.number().int().positive(),
  title: z.string().trim().min(1).max(200),
  details: z.string().trim().min(1).max(5000),
}).strict();

function positiveId(value: unknown, label: string) {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw Object.assign(new Error(`${label} غير صالح`), { status: 400 });
  return parsed;
}

function textFilter(value: unknown, max = 80) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function handle(fn: (req: Request, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);
}

router.use(hrAdmin);

router.get("/data", handle(async (_req, res) => {
  const employeeRows = await db.select({
    id: users.id,
    username: users.username,
    display_name: users.display_name,
    display_name_ar: users.display_name_ar,
    section_id: users.section_id,
    section_name: sql<string | null>`COALESCE(${sections.name_ar}, ${sections.name})`,
    section_name_ar: sections.name_ar,
    section_name_en: sections.name,
  }).from(users)
    .leftJoin(sections, eq(users.section_id, sections.id))
    .where(and(eq(users.status, "active"), eq(users.include_in_attendance, true)))
    .orderBy(users.display_name_ar, users.display_name, users.username);
  res.json({ users: employeeRows });
}));

router.get("/violations", handle(async (req, res) => {
  const userId = positiveId(req.query.user_id, "الموظف");
  const sectionId = textFilter(req.query.section_id, 20);
  const conditions: SQL[] = [];
  if (userId) conditions.push(eq(user_violations.user_id, userId));
  if (sectionId) conditions.push(eq(users.section_id, sectionId));
  const rows = await db.select({
    id: user_violations.id,
    user_id: user_violations.user_id,
    username: users.username,
    display_name: users.display_name,
    display_name_ar: users.display_name_ar,
    section_id: users.section_id,
    section_name: sql<string | null>`COALESCE(${sections.name_ar}, ${sections.name})`,
    title: user_violations.title,
    details: user_violations.details,
    created_at: user_violations.created_at,
    acknowledged_at: user_violations.acknowledged_at,
  }).from(user_violations)
    .innerJoin(users, eq(user_violations.user_id, users.id))
    .leftJoin(sections, eq(users.section_id, sections.id))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(user_violations.created_at), desc(user_violations.id));
  res.json(rows);
}));

router.post("/violations", handle(async (req, res) => {
  const input = violationInput.parse(req.body);
  const employee = await db.select({ id: users.id }).from(users).where(eq(users.id, input.user_id)).limit(1);
  if (!employee[0]) return res.status(404).json({ message: "الموظف غير موجود" });
  const [created] = await db.insert(user_violations).values(input).returning();
  res.status(201).json(created);
}));

export default router;
