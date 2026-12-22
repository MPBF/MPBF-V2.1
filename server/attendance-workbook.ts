import { randomUUID } from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { requireAnyPermission } from "./auth";
import { db } from "./db";
import { correctAttendanceInTransaction } from "./hr-correction";
import { attendanceWorkbookRows, createAttendanceWorkbook, parseAttendanceRows, workbookError, type WorkbookCorrection } from "./attendance-workbook-excel";
import { attendanceWorkbookBranding, readAttendanceScope, type AttendanceScope } from "./attendance-workbook-store";
import type { AttendanceWorkbookPreview } from "@shared/attendance-workbook";

const router = Router();
router.use(requireAnyPermission("manage_hr", "manage_attendance", "admin"));
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);
const scopeSchema = z.object({
  month: z.string().regex(/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/),
  user_id: z.preprocess(value => value === "" ? undefined : value, z.coerce.number().int().positive().max(2147483647).optional()),
  section_id: z.preprocess(value => value === "" ? undefined : value, z.string().max(20).optional()),
}).strict();
function scopeFor(req: Request): AttendanceScope {
  const value = scopeSchema.safeParse(req.query);
  if (!value.success) workbookError("حدد شهرًا وقسمًا وموظفًا صالحين.");
  return { month: value.data.month, userId: value.data.user_id, sectionId: value.data.section_id };
}
type SavedPreview = { owner: number; scope: AttendanceScope; preview: AttendanceWorkbookPreview;
  corrections: WorkbookCorrection[]; done?: number; committing?: boolean };
// Short-lived, private, actor-scoped previews. Restart invalidates previews, never their committed data.
const previews = new Map<string, SavedPreview>();
function prune() {
  for (const [key, value] of previews) if (Date.parse(value.preview.expiresAt) < Date.now() && value.done == null && !value.committing ||
    Date.parse(value.preview.expiresAt) + 86400000 < Date.now() && !value.committing) previews.delete(key);
}
router.get("/", wrap(async (req, res) => {
  const scope = scopeFor(req);
  const [{ snapshots }, branding] = await Promise.all([readAttendanceScope(scope), attendanceWorkbookBranding()]);
  if (!snapshots.length) workbookError("لا توجد سجلات أو موظفون مطابقون للاختيار.");
  const file = await createAttendanceWorkbook(scope.month, snapshots, branding);
  res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.set("Content-Disposition", `attachment; filename="attendance-${scope.month}.xlsx"`);
  res.send(file);
}));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 1, fields: 0, parts: 1 } });
router.post("/preview", requireAnyPermission("manage_attendance", "admin"), (req, res, next) => {
  upload.single("file")(req, res, error => {
    if (error) return res.status(400).json({ message: "ارفع ملف XLSX واحدًا لا يتجاوز 3 ميجابايت." });
    next();
  });
}, wrap(async (req, res) => {
  const scope = scopeFor(req);
  if (!req.file || !req.file.originalname.toLowerCase().endsWith(".xlsx")) workbookError("ارفع ملف XLSX المصدّر من كشف الحضور.");
  prune();
  const owned = [...previews.entries()].filter(([, value]) => value.owner === req.user!.id && value.done == null && !value.committing);
  // Replacing one's own abandoned previews must not block correcting a bad upload.
  if (owned.length >= 4) previews.delete(owned[0][0]);
  const completed = [...previews.entries()].filter(([, value]) => value.done != null);
  if (completed.length >= 100) previews.delete(completed[0][0]);
  if ([...previews.values()].filter(value => value.done == null).length >= 20) {
    workbookError("توجد معاينات كثيرة؛ انتظر انتهاء المعاينات السابقة ثم أعد المحاولة.", 429);
  }
  const [{ employees }, rows] = await Promise.all([readAttendanceScope(scope), attendanceWorkbookRows(req.file.buffer)]);
  const parsed = parseAttendanceRows(rows, scope.month, new Set(employees.map(user => user.id)));
  // Never store a forged spreadsheet name. The signed label is presentation only.
  const names = new Map(employees.map(user => [user.id, req.get("Accept-Language")?.startsWith("en") ?
    user.nameEn && !/[\u0600-\u06ff]/.test(user.nameEn) ? user.nameEn : `User ${user.id}` :
    user.nameAr || user.nameEn || `مستخدم ${user.id}`]));
  parsed.forEach(value => { value.row.name = names.get(value.row.userId) || ""; });
  const changed = parsed.filter(value => value.correction);
  if (changed.length > 3000) workbookError("يمكن تحديث 3000 سجل في الاستيراد الواحد؛ قسّم الملف حسب القسم.");
  await db.transaction(async tx => {
    for (const id of [...new Set(changed.map(value => value.correction!.user_id))].sort((a, b) => a - b)) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(18497, ${id})`);
    }
    for (const value of changed) {
      try { await correctAttendanceInTransaction(tx, value.correction!, req.user!.id, true, "workbook"); }
      catch (error) {
        const cause = error as Error & { status?: number };
        if (!cause.status || cause.status >= 500) throw error;
        value.row.error = cause.message; value.correction = undefined;
      }
    }
  });
  const preview: AttendanceWorkbookPreview = {
    id: randomUUID(), month: scope.month, expiresAt: new Date(Date.now() + 20 * 60000).toISOString(),
    changedCount: parsed.filter(value => value.correction && !value.row.error).length,
    errorCount: parsed.filter(value => value.row.error).length,
    unchangedCount: parsed.filter(value => !value.correction && !value.row.error).length,
    rows: parsed.filter(value => value.correction || value.row.error).map(value => value.row),
  };
  previews.set(preview.id, { owner: req.user!.id, scope, preview, corrections: parsed.flatMap(value => value.correction ? [value.correction] : []) });
  res.json(preview);
}));
router.post("/commit", requireAnyPermission("manage_attendance", "admin"), wrap(async (req, res) => {
  const body = z.object({ previewId: z.string().uuid() }).strict().safeParse(req.body);
  if (!body.success) workbookError("مرجع المعاينة غير صالح.");
  const saved = previews.get(body.data.previewId);
  if (!saved || saved.owner !== req.user!.id) workbookError("المعاينة غير متاحة؛ أعد رفع الملف ومراجعته.", 409);
  // A lost success reply can be recovered even after preview expiration.
  if (saved.done != null) return res.json({ success: true, corrected: saved.done });
  if (saved.committing) workbookError("جارٍ حفظ هذه المعاينة؛ انتظر ثم أعد المحاولة.", 409);
  if (Date.parse(saved.preview.expiresAt) < Date.now() || saved.preview.errorCount || !saved.corrections.length) {
    workbookError("المعاينة منتهية أو تحتوي أخطاء أو لا تتضمن تغييرات؛ أعد رفع الملف.", 409);
  }
  saved.committing = true;
  try {
    const { employees } = await readAttendanceScope(saved.scope);
    const allowed = new Set(employees.map(user => user.id));
    if (saved.corrections.some(value => !allowed.has(value.user_id))) workbookError("تغير نطاق الموظفين؛ أعد المعاينة.", 409);
    await db.transaction(async tx => {
      for (const id of [...new Set(saved.corrections.map(value => value.user_id))].sort((a, b) => a - b)) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(18497, ${id})`);
      }
      for (const correction of saved.corrections) {
        try { await correctAttendanceInTransaction(tx, { ...correction, reason: "استيراد تصحيحات كشف الحضور (Excel)" }, req.user!.id, false, "workbook"); }
        catch (error) {
          const cause = error as Error & { status?: number };
          if (!cause.status || cause.status >= 500) throw error;
          workbookError(`الموظف ${correction.user_id} · ${correction.shift_date}: ${cause.message}؛ لم يُحفظ أي تغيير.`, cause.status);
        }
      }
    });
    saved.done = saved.corrections.length;
    // Release private timestamps promptly; retain only the replay receipt.
    saved.corrections = []; saved.preview.rows = [];
    return res.json({ success: true, corrected: saved.done });
  } finally { saved.committing = false; }
}));
router.use((error: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  const status = error.status && error.status >= 400 && error.status < 500 ? error.status : 500;
  res.status(status).json({ message: status === 500 ? "تعذر تنفيذ طلب كشف الحضور؛ حاول مجددًا." : error.message });
});
export default router;
