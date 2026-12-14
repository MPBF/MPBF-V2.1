import { Router, type Request } from "express";
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { employee_salaries, users } from "@shared/schema";
import { db } from "./db";
import { cents, formatCents, payrollError, payrollMoneySchema } from "./payroll-engine";
import { readSalaryRegister, salaryProfile } from "./salary-store";

const router = Router();
const english = (req: Request) => req.get("Accept-Language")?.startsWith("en");
const can = (req: Request, keys: string[]) => req.user?.permissions?.some(key => [...keys, "admin", "*"].includes(key));
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ message: english(req) ? "Please sign in." : "يرجى تسجيل الدخول." });
  if (!can(req, ["view_payroll", "manage_payroll"])) return res.status(403).json({
    message: english(req) ? "You do not have payroll permission." : "لا تملك صلاحية الاطلاع على الرواتب.",
  });
  next();
});
router.get("/", async (_req, res, next) => {
  try { res.json(await readSalaryRegister()); } catch (error) { next(error); }
});
const inputSchema = z.object({
  revision: z.number().int().min(0).max(2147483646),
  requestId: z.string().uuid(),
  salary: payrollMoneySchema.refine(value => Number(value) > 0),
  food: payrollMoneySchema,
  other: payrollMoneySchema,
}).strict();
router.put("/:userId", async (req, res, next) => {
  try {
    if (!can(req, ["manage_payroll"])) return res.status(403).json({
      message: english(req) ? "You cannot edit employee salaries." : "لا تملك صلاحية تعديل رواتب الموظفين.",
    });
    const id = Number(req.params.userId), parsed = inputSchema.safeParse(req.body);
    if (!/^[1-9]\d*$/.test(req.params.userId) || !Number.isSafeInteger(id) || id > 2147483647 || !parsed.success) {
      payrollError("Invalid salary data.");
    }
    const input = parsed.data;
    const money = { salary: formatCents(cents(input.salary)), food: formatCents(cents(input.food)), other: formatCents(cents(input.other)) };
    const result = await db.transaction(async tx => {
      // Serialize creation as well as edits, without touching attendance/month locks.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(18504, ${id})`);
      const [employee] = await tx.select({
        id: users.id,
        status: users.status,
        system: users.is_system_user,
        included: users.include_in_attendance,
      }).from(users).where(eq(users.id, id)).for("share");
      const [old] = await tx.select().from(employee_salaries).where(eq(employee_salaries.user_id, id)).for("update");
      if (!employee || employee.system || !employee.included || (employee.status !== "active" && !old)) {
        payrollError("Employee was not found.", 404);
      }
      if (old?.last_request_id === input.requestId) {
        if (old.updated_by !== req.user!.id || old.salary !== money.salary || old.food !== money.food || old.other !== money.other) {
          payrollError("Salary changed. Reload before saving again.", 409);
        }
        return salaryProfile(old); // Lost response: return original success, never create a second revision.
      }
      if ((old?.revision ?? 0) !== input.revision) payrollError("Salary changed. Reload before saving again.", 409);
      const [saved] = await tx.insert(employee_salaries).values({
        user_id: id, ...money, revision: input.revision + 1, last_request_id: input.requestId,
        updated_by: req.user!.id, updated_at: new Date(),
      }).onConflictDoUpdate({ target: employee_salaries.user_id, set: {
        ...money, revision: input.revision + 1, last_request_id: input.requestId, updated_by: req.user!.id, updated_at: new Date(),
      } }).returning();
      return salaryProfile(saved);
    });
    res.json({ profile: result });
  } catch (error) { next(error); }
});
router.use((error: Error & { status?: number }, req: Request, res: import("express").Response, _next: import("express").NextFunction) => {
  const status = error.status ?? 500;
  const message = status === 409
    ? (english(req) ? "Salary changed. Reload and review before saving again." : "تغير سجل الراتب. أعد التحميل والمراجعة قبل الحفظ مرة أخرى.")
    : status === 404
      ? (english(req) ? "Employee was not found." : "لم يُعثر على الموظف.")
      : status === 400
        ? (english(req) ? "Enter a positive basic salary and nonnegative allowances, with at most two decimal places." : "أدخل راتبًا أساسيًا موجبًا وبدلات غير سالبة، بمنزلتين عشريتين كحد أقصى.")
        : (english(req) ? "Could not access employee salaries. Try again." : "تعذر الوصول إلى رواتب الموظفين. حاول مرة أخرى.");
  res.status(status).json({ message });
});
export default router;
