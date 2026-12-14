import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Router, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { payroll_months, payroll_previews, payroll_reviews, users } from "@shared/schema";
import {
  PAYROLL_REVIEW_ACTIONS,
  PAYROLL_REVIEWS_DEFAULT_LIMIT,
  PAYROLL_REVIEWS_MAX_LIMIT,
  PAYROLL_REVIEWS_MAX_OFFSET,
  type PayrollEntry,
  type PayrollPreview,
} from "@shared/payroll";
import { db } from "./db";
import { assertPayrollEditable, assertPayrollReady, markManualChanges, mergeAttendance, monthDays, payrollChanges, payrollError, payrollTotals, validateEntries } from "./payroll-engine";
import { actualPayrollMonth, readPayrollMonth, readPayrollReview, readPayrollReviewDetail, readPayrollReviewsPage } from "./payroll-store";
import { createPayrollTemplate, createSavedPayrollWorkbook, parsePayrollWorkbook } from "./payroll-excel";
import { arabicPayrollError } from "./payroll-errors";
import { attendanceWorkbookBranding } from "./attendance-workbook-store";
import { payrollConfigIssues, readPayrollRules, validPayrollRules } from "./payroll-rules";
import { notifyEmployeesOfApprovedPayroll } from "./payroll-notifications";

const router = Router();
const permission = (...required: string[]) => (req: Request, res: Response, next: NextFunction) => {
  const english = req.get("Accept-Language")?.startsWith("en");
  if (!req.user) return res.status(401).json({ message: english ? "Sign-in is required." : "تسجيل الدخول مطلوب." });
  const permissions = req.user.permissions ?? [];
  if (required.some(key => permissions.includes(key) || (key !== "admin" && permissions.includes("*")))) return next();
  return res.status(403).json({ message: english ? "You do not have payroll permission." : "لا تملك صلاحية مسير الرواتب." });
};
const write = permission("manage_payroll", "admin");
const canApprove = (req: Request) => (req.user?.permissions ?? []).some(key => ["approve_payroll", "admin", "*"].includes(key));
const canReopen = (req: Request) => (req.user?.permissions ?? []).some(key => ["reopen_payroll", "admin", "*"].includes(key));
const readMonth = async (month: string, req: Request) => ({ ...await readPayrollMonth(month), canApprove: canApprove(req), canReopen: canReopen(req) });
// Mount independently of hr.ts: attendance access is not a financial grant.
router.use(permission("view_payroll", "manage_payroll", "admin"));
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
const route = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);
const revision = z.number().int().min(0);
const previewInput = z.object({
  revision, kind: z.enum(["attendance", "manual"]), entries: z.unknown().optional(),
  replaceManual: z.boolean().optional(),
}).strict();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 1, fields: 1, parts: 2 } });

const reviewPaginationQuery = z.object({
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(PAYROLL_REVIEWS_MAX_LIMIT)).optional(),
  offset: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(0).max(PAYROLL_REVIEWS_MAX_OFFSET)).optional(),
  action: z.enum(PAYROLL_REVIEW_ACTIONS).optional(),
});
const positiveRevisionParam = z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().positive().max(2147483647));

async function savePreview(month: string, base: number, entries: PayrollEntry[], actor: number): Promise<PayrollPreview> {
  const current = await readPayrollMonth(month, { includeReviewCount: false });
  assertPayrollEditable(current.status);
  if (current.revision !== base) payrollError("Payroll changed. Reload the month before previewing.", 409);
  const allowed = new Set(current.employees.map(employee => employee.id));
  entries = validateEntries(month, entries, allowed);
  const id = randomUUID(), expires = new Date(Date.now() + 15 * 60000);
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(18502, ${Number(month.replace("-", ""))})`);
    const [latest] = await tx.select().from(payroll_months).where(eq(payroll_months.month, month));
    assertPayrollEditable(latest?.status);
    if ((latest?.revision ?? 0) !== base) payrollError("Payroll changed. Reload the month before previewing.", 409);
    await tx.insert(payroll_previews).values({ id, month, revision: base, actor_id: actor, entries, expires_at: expires });
  });
  return { id, month, revision: base, entries, totals: payrollTotals(entries, month),
    configIssues: payrollConfigIssues(entries, current.ruleDefaults?.configured),
    changes: payrollChanges(current.entries, entries), expiresAt: expires.toISOString() };
}
router.get("/:month", route(async (req, res) => res.json(await readMonth(req.params.month, req))));
router.get("/:month/reviews", route(async (req, res) => {
  const { limit, offset, action } = reviewPaginationQuery.parse({
    limit: req.query.limit === undefined ? undefined : String(req.query.limit),
    offset: req.query.offset === undefined ? undefined : String(req.query.offset),
    action: req.query.action === undefined ? undefined : String(req.query.action),
  });
  res.json(await readPayrollReviewsPage(req.params.month, {
    limit: limit ?? PAYROLL_REVIEWS_DEFAULT_LIMIT,
    offset: offset ?? 0,
    action,
  }));
}));
router.get("/:month/reviews/:revision", route(async (req, res) => {
  const selectedRevision = positiveRevisionParam.parse(req.params.revision);
  res.json(await readPayrollReviewDetail(req.params.month, selectedRevision));
}));
const exportPayrollExcel = route(async (req, res) => {
  const selectedRevision = req.params.revision == null ? null : positiveRevisionParam.parse(req.params.revision);
  const current = selectedRevision == null ? await readPayrollMonth(req.params.month, { includeReviewCount: false })
    : await readPayrollReview(req.params.month, selectedRevision);
  const english = req.get("Accept-Language")?.startsWith("en");
  if (current.revision < 1 || !current.entries.length) return res.status(409).json({ message: english
    ? "Save a payroll with employees before exporting Excel."
    : "احفظ مسيرًا يحتوي على موظفين قبل تصدير Excel." });
  const workbook = await createSavedPayrollWorkbook(current, english ? "en" : "ar", await attendanceWorkbookBranding());
  res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.set("Content-Disposition", `attachment; filename="payroll-saved-${current.month}-r${current.revision}-${english ? "en" : "ar"}.xlsx"`);
  res.send(workbook);
});
router.get("/:month/excel", exportPayrollExcel);
router.get("/:month/reviews/:revision/excel", exportPayrollExcel);
// Export only committed server snapshots, never a preview or client-submitted money.
router.get("/:month/report", route(async (req, res) => {
  const current = await readMonth(req.params.month, req);
  if (current.revision < 1 || current.entries.length === 0) {
    return res.status(409).json({ message: req.get("Accept-Language")?.startsWith("en")
      ? "Save a payroll with employees before printing or downloading PDF."
      : "احفظ مسيرًا يحتوي على موظفين قبل الطباعة أو تنزيل PDF." });
  }
  res.json(current);
}));
// Same financial grants as the month report; returns only committed employee-scoped payslip payloads.
router.get("/:month/payslips", route(async (req, res) => {
  const expectedRevision = req.query.revision == null ? null
    : positiveRevisionParam.parse(String(req.query.revision));
  const current = await readPayrollMonth(req.params.month, { includeReviewCount: false });
  const english = req.get("Accept-Language")?.startsWith("en");
  if (current.revision < 1 || current.entries.length === 0) {
    return res.status(409).json({ message: english
      ? "Save a payroll with employees before downloading payslips."
      : "احفظ مسيرًا يحتوي على موظفين قبل تنزيل قسائم الرواتب." });
  }
  if (expectedRevision !== null && current.revision !== expectedRevision) {
    payrollError("Payroll changed. Reload the month.", 409);
  }
  const employeesById = new Map(current.employees.map(item => [item.id, item]));
  const payslips = current.entries.map(entry => {
    const totals = current.totals[String(entry.userId)];
    if (!totals) payrollError("Payroll is incomplete.", 409);
    const employee = employeesById.get(entry.userId) ??
      { id: entry.userId, nameAr: null, nameEn: null, username: null };
    return { month: current.month, revision: current.revision, status: current.status, employee, entry, totals };
  });
  res.json({
    month: current.month,
    revision: current.revision,
    status: current.status,
    count: payslips.length,
    payslips,
  });
}));
// Same financial grants as the month report; employee self-service payslips live under /api/self/payslips.
router.get("/:month/payslips/:userId", route(async (req, res) => {
  const userId = z.coerce.number().int().positive().parse(req.params.userId);
  const current = await readPayrollMonth(req.params.month, { includeReviewCount: false });
  const english = req.get("Accept-Language")?.startsWith("en");
  if (current.revision < 1) return res.status(409).json({ message: english
    ? "Save payroll before issuing a payslip." : "احفظ المسير قبل إصدار قسيمة راتب." });
  const entry = current.entries.find(item => item.userId === userId);
  if (!entry) return res.status(404).json({ message: english
    ? "The employee has no saved payroll entry for this month." : "لا يوجد بند راتب محفوظ لهذا الموظف في الشهر المختار." });
  const employee = current.employees.find(item => item.id === userId) ??
    { id: userId, nameAr: null, nameEn: null, username: null };
  res.json({ month: current.month, revision: current.revision, status: current.status,
    employee, entry, totals: current.totals[String(userId)] });
}));
router.get("/:month/template", route(async (req, res) => {
  const current = await readPayrollMonth(req.params.month, { includeReviewCount: false });
  const branding = await attendanceWorkbookBranding();
  if (!branding.logo) payrollError("Factory logo must be PNG or JPEG.");
  const workbook = await createPayrollTemplate(current.month, current.employees, current.entries, current.salaryDefaults, branding.logo);
  res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.set("Content-Disposition", `attachment; filename="payroll-${current.month}.xlsx"`);
  res.send(workbook);
}));
router.post("/:month/preview", write, route(async (req, res) => {
  const input = previewInput.parse(req.body), month = req.params.month;
  const current = await readPayrollMonth(month, { includeReviewCount: false });
  assertPayrollEditable(current.status);
  if (current.revision !== input.revision) payrollError("Payroll changed. Reload the month.", 409);
  let entries: PayrollEntry[];
  if (input.kind === "attendance") {
    entries = mergeAttendance(
      current.entries,
      await actualPayrollMonth(month, current.entries, {
        salaryDefaults: current.salaryDefaults,
        ruleDefaults: current.ruleDefaults,
      }),
      input.replaceManual ?? false,
    );
  } else {
    entries = validateEntries(month, input.entries, new Set(current.employees.map(employee => employee.id)));
    markManualChanges(current.entries, entries);
    entries = entries.map(entry => {
      const previous = current.entries.find(old => old.userId === entry.userId);
      // Rule snapshots and adjustment audit metadata are server owned.
      entry.overtimeRatePercent = previous?.overtimeRatePercent;
      entry.adjustments = previous?.adjustments;
      entry.ruleSnapshot = previous?.ruleSnapshot;
      const financialInputs = (value: PayrollEntry) => ({
        salary: value.salary, food: value.food, other: value.other ?? "0.00", monthlySummary: value.monthlySummary,
        days: value.days.map(({ date, status, minutes, scheduled, attendanceTotals }) =>
          ({ date, status, minutes, scheduled, attendanceTotals })),
      });
      const same = previous && isDeepStrictEqual(financialInputs(entry), financialInputs(previous));
      if (entry.monthlySummary && Number(entry.salary) <= 0) {
        payrollError(`Missing positive basic salary for employee ID: ${entry.userId}`);
      }
      return same ? { ...entry, calculationVersion: previous.calculationVersion } : {
        ...entry, calculationVersion: 3, ruleSnapshot: validPayrollRules(current.ruleDefaults) ? current.ruleDefaults : undefined,
        overtimeRatePercent: undefined, attendancePolicyReview: undefined,
      };
    });
  }
  if (input.kind === "attendance") entries = entries.map(entry => ({ ...entry, attendancePolicyReview: undefined }));
  res.json(await savePreview(month, input.revision, entries, req.user!.id));
}));
router.post("/:month/adjustment-preview", write, route(async (req, res) => {
  const input = z.object({ revision, userId: z.number().int().positive(),
    type: z.enum(["reward_overtime", "deduction_absence"]), amount: z.number().finite().positive().max(744),
    unit: z.enum(["hours", "days"]), reason: z.string().trim().min(1).max(1000),
  }).strict().parse(req.body);
  const current = await readPayrollMonth(req.params.month, { includeReviewCount: false });
  assertPayrollEditable(current.status);
  if (input.revision !== current.revision) payrollError("Payroll changed. Reload the month.", 409);
  if ((input.type === "reward_overtime" && input.unit !== "hours") || (input.unit === "days" && input.amount > 30) ||
      Math.abs(input.amount * 100 - Math.round(input.amount * 100)) > 1e-8) payrollError("Invalid payroll data: adjustment quantity.");
  if (!current.entries.some(entry => entry.userId === input.userId)) payrollError("Unknown employee ID: " + input.userId);
  const entries = current.entries.map(entry => entry.userId !== input.userId ? entry : {
    ...entry, calculationVersion: 3 as const, ruleSnapshot: validPayrollRules(current.ruleDefaults) ? current.ruleDefaults : undefined, overtimeRatePercent: undefined,
    adjustments: [...entry.adjustments ?? [], { id: randomUUID(), type: input.type, amount: input.amount, unit: input.unit,
      reason: input.reason, actorId: req.user!.id, createdAt: new Date().toISOString() }],
  });
  res.json(await savePreview(req.params.month, input.revision, entries, req.user!.id));
}));
router.post("/:month/import-preview", write, (req, res, next) => {
  // Multer errors happen before the handler; never let them escape as an unhandled error.
  upload.single("file")(req, res, error => {
    if (error) return res.status(400).json({ message: req.get("Accept-Language")?.startsWith("en")
      ? "Upload one XLSX file, at most 3 MiB." : "ارفع ملف XLSX واحدًا لا يتجاوز 3 ميجابايت." });
    next();
  });
}, route(async (req, res) => {
  const month = req.params.month;
  const base = Number(req.body.revision);
  if (!req.file || !req.file.originalname.toLowerCase().endsWith(".xlsx") || req.body.revision == null || !revision.safeParse(base).success) {
    payrollError("An XLSX file and a valid month revision are required.");
  }
  const current = await readPayrollMonth(month, { includeReviewCount: false });
  assertPayrollEditable(current.status);
  if (base !== current.revision) payrollError("Payroll changed. Reload the month.", 409);
  const entries = await parsePayrollWorkbook(req.file.buffer, month, new Set(current.employees.map(employee => employee.id)), current.entries, current.salaryDefaults);
  res.json(await savePreview(month, base, entries.map(entry => ({ ...entry,
    calculationVersion: 3, ruleSnapshot: validPayrollRules(current.ruleDefaults) ? current.ruleDefaults : undefined, overtimeRatePercent: undefined,
    adjustments: current.entries.find(previous => previous.userId === entry.userId)?.adjustments,
    attendancePolicyReview: undefined,
  })), req.user!.id));
}));
router.post("/:month/commit", write, route(async (req, res) => {
  const { previewId } = z.object({ previewId: z.string().uuid() }).strict().parse(req.body);
  const month = req.params.month;
  monthDays(month);
  const result = await db.transaction(async tx => {
    // One month-wide lock even when the first snapshot does not exist yet.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(18502, ${Number(month.replace("-", ""))})`);
    const [preview] = await tx.select().from(payroll_previews).where(and(
      eq(payroll_previews.id, previewId), eq(payroll_previews.month, month), eq(payroll_previews.actor_id, req.user!.id),
    )).for("update");
    if (!preview) payrollError("Preview was not found.", 404);
    const [current] = await tx.select().from(payroll_months).where(eq(payroll_months.month, month));
    // Recovery comes before expiration or revision checks. Never apply an old preview twice.
    if (preview.committed_revision != null) {
      return { recovered: true, revision: preview.committed_revision };
    }
    assertPayrollEditable(current?.status);
    if (preview.expires_at.getTime() < Date.now()) payrollError("Preview expired. Create a new preview.", 409);
    if ((current?.revision ?? 0) !== preview.revision) payrollError("Payroll changed after this preview. Reload and review again.", 409);
    // Attendance visibility is a display rule, never an instruction to erase saved money.
    // Recheck before commit so a stale preview cannot restore a now-hidden employee.
    const visibleUsers = await tx.select({ id: users.id }).from(users).where(eq(users.include_in_attendance, true));
    const visibleIds = new Set(visibleUsers.map(user => user.id));
    if (preview.entries.some(entry => !visibleIds.has(entry.userId))) {
      payrollError("Employee attendance visibility changed. Reload and review again.", 409);
    }
    const storedEntries = [
      ...preview.entries,
      ...(current?.entries ?? []).filter(entry => !visibleIds.has(entry.userId)),
    ];
    const nextRevision = preview.revision + 1;
    await tx.insert(payroll_months).values({
      month, revision: nextRevision, entries: storedEntries, last_commit_id: previewId, updated_by: req.user!.id,
    }).onConflictDoUpdate({ target: payroll_months.month, set: {
      revision: nextRevision, entries: storedEntries, last_commit_id: previewId, updated_by: req.user!.id, updated_at: new Date(),
    } });
    await tx.update(payroll_previews).set({ committed_revision: nextRevision }).where(eq(payroll_previews.id, previewId));
    await tx.insert(payroll_reviews).values({
      month, revision: nextRevision, action: "save", actor_id: req.user!.id, entries: storedEntries, totals: payrollTotals(storedEntries, month),
    });
    return { recovered: false, revision: nextRevision };
  });
  res.json({ ...await readMonth(month, req), committedRevision: result.revision, recovered: result.recovered });
}));

// Approval, reopening and saves share the same month lock and revision sequence.
// Reopening changes only the financial state, never the stored amounts or attendance.
router.post("/:month/approve", permission("approve_payroll", "admin"), route(async (req, res) => {
  const input = z.object({ revision }).strict().parse(req.body);
  const month = req.params.month;
  monthDays(month);
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(18502, ${Number(month.replace("-", ""))})`);
    const [current] = await tx.select().from(payroll_months).where(eq(payroll_months.month, month));
    assertPayrollEditable(current?.status);
    if ((current?.revision ?? 0) !== input.revision) payrollError("Payroll changed. Reload the month.", 409);
    const visibleUsers = await tx.select({ id: users.id }).from(users).where(eq(users.include_in_attendance, true));
    const visibleIds = new Set(visibleUsers.map(user => user.id));
    const entries = validateEntries(month, (current?.entries ?? []).filter(entry => visibleIds.has(entry.userId)), visibleIds);
    assertPayrollReady(entries, month);
    if (entries.some(entry => entry.calculationVersion !== 3 || !validPayrollRules(entry.ruleSnapshot)))
      payrollError("Recalculate payroll using Article 107 before approval.", 409);
    const rules = await readPayrollRules(month);
    if (payrollConfigIssues(entries, rules.configured).length)
      payrollError("Factory payroll configuration is missing or invalid.", 409);
    const nextRevision = current!.revision + 1;
    await tx.update(payroll_months).set({ status: "approved", revision: nextRevision,
      updated_by: req.user!.id, updated_at: new Date() }).where(eq(payroll_months.month, month));
    await tx.insert(payroll_reviews).values({
      month, revision: nextRevision, action: "approve", actor_id: req.user!.id, entries: current!.entries, totals: payrollTotals(current!.entries, month),
    });
    await notifyEmployeesOfApprovedPayroll(tx, {
      actorId: req.user!.id,
      month,
      revision: nextRevision,
      employeeIds: entries.map(entry => entry.userId),
    });
  });
  res.json(await readMonth(month, req));
}));
router.post("/:month/reopen", permission("reopen_payroll", "admin"), route(async (req, res) => {
  const input = z.object({ revision, reason: z.string().trim().min(1).max(1000) }).strict().parse(req.body);
  const month = req.params.month;
  monthDays(month);
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(18502, ${Number(month.replace("-", ""))})`);
    const [current] = await tx.select().from(payroll_months).where(eq(payroll_months.month, month));
    if (!current || current.status !== "approved") payrollError("Payroll is not approved.", 409);
    if (current.revision !== input.revision) payrollError("Payroll changed. Reload the month.", 409);
    const nextRevision = current.revision + 1;
    await tx.update(payroll_months).set({ status: "draft", revision: nextRevision,
      updated_by: req.user!.id, updated_at: new Date() }).where(eq(payroll_months.month, month));
    await tx.insert(payroll_reviews).values({
      month, revision: nextRevision, action: "reopen", actor_id: req.user!.id, reason: input.reason, entries: current.entries, totals: payrollTotals(current.entries, month),
    });
  });
  res.json(await readMonth(month, req));
}));
// Keep English mode free of Arabic validation/permission fallback text.
router.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
  const cause = error as Error & { status?: number };
  const status = error instanceof z.ZodError ? 400 : cause.status ?? 500;
  const english = req.get("Accept-Language")?.startsWith("en");
  const message = status >= 500 ? (english ? "Payroll request failed. Please retry." : "تعذر تنفيذ طلب الرواتب. أعد المحاولة.")
    : error instanceof z.ZodError ? (english ? "Invalid payroll input." : "بيانات المسير غير صالحة.")
      : english ? cause.message : arabicPayrollError(cause.message);
  res.status(status).json({ message });
});
export default router;
