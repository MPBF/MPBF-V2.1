import ExcelJS from "exceljs";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import { correctionInput, validateCorrection } from "./hr-correction";
import { validateWorkbookArchive } from "./payroll-excel";
import type { AttendanceWorkbookPreviewRow } from "@shared/attendance-workbook";

export const actions = ["check_in", "break_start", "break_end", "check_out"] as const;
const headers = ["UserId", "Name", "ShiftDate", "SessionId", "CheckIn", "BreakStart", "BreakEnd", "CheckOut", "Status", "Snapshot"];
const eventSchema = z.object({
  id: z.number().int().positive(), action: z.enum(actions),
  occurred_at: z.string().datetime(), updated_at: z.string().datetime(),
}).strict();
const snapshotSchema = z.object({
  version: z.literal(1), month: z.string(), user_id: z.number().int().positive(),
  shift_date: z.string(), session_id: z.number().int().positive().nullable(),
  name: z.string().max(300), events: z.array(eventSchema).max(100),
}).strict();
export type WorkbookSnapshot = z.infer<typeof snapshotSchema>;
export type WorkbookCorrection = z.infer<typeof correctionInput>;
export type ParsedAttendance = { row: AttendanceWorkbookPreviewRow; correction?: WorkbookCorrection };
export function workbookError(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}
function sign(value: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) workbookError("تعذر تجهيز ملف الحضور؛ إعدادات الأمان غير مكتملة.", 503);
  return createHmac("sha256", secret).update("attendance-workbook-v1:").update(value).digest("hex");
}
export function sealSnapshot(value: WorkbookSnapshot) {
  const payload = Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
function unsealSnapshot(value: string): WorkbookSnapshot {
  if (value.length > 30000) workbookError("بيانات مرجع السجل أكبر من المسموح.");
  const [payload, mac, extra] = value.split(".");
  if (!payload || !mac || extra || !/^[a-f0-9]{64}$/.test(mac) ||
    !timingSafeEqual(Buffer.from(mac, "hex"), Buffer.from(sign(payload), "hex"))) {
    workbookError("مرجع السجل غير صالح أو تم تعديله؛ صدّر ملفًا جديدًا.");
  }
  try { return snapshotSchema.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))); }
  catch { return workbookError("مرجع السجل غير صالح؛ صدّر ملفًا جديدًا."); }
}
export function localStamp(iso: string) {
  return new Date(Date.parse(iso) + 10800000).toISOString().replace("T", " ").slice(0, 19);
}
function isoStamp(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2} [0-2]\d:[0-5]\d(?::[0-5]\d)?$/.test(value.trim())) {
    return workbookError("استخدم التاريخ والوقت بصيغة YYYY-MM-DD HH:mm أو YYYY-MM-DD HH:mm:ss بتوقيت الرياض.");
  }
  const text = value.trim().length === 16 ? `${value.trim()}:00` : value.trim();
  const date = new Date(`${text.replace(" ", "T")}+03:00`);
  if (!Number.isFinite(date.getTime()) || localStamp(date.toISOString()) !== text) workbookError("التاريخ أو الوقت غير صالح.");
  return date.toISOString();
}
export const snapshotTimes = (snapshot: WorkbookSnapshot) =>
  actions.map(action => snapshot.events.filter(event => event.action === action).map(event => localStamp(event.occurred_at)).join(" | "));

export async function createAttendanceWorkbook(month: string, snapshots: WorkbookSnapshot[],
  branding: { nameAr: string; nameEn: string; logo: string }) {
  if (snapshots.length > 10000) workbookError("عدد السجلات كبير؛ صدّر قسمًا أو موظفًا محددًا.");
  const book = new ExcelJS.Workbook();
  book.creator = "Modern Plastic Bag Factory";
  const help = book.addWorksheet("Instructions", { views: [{ rightToLeft: true }] });
  help.getColumn(1).width = 115;
  help.addRow([branding.nameAr]); help.addRow([branding.nameEn]);
  help.addRow(["كشف الحضور الشهري الفعلي | Monthly actual attendance", month]);
  const image = /^data:image\/(png|jpeg);base64,/.exec(branding.logo);
  if (!image) workbookError("يتطلب تصدير الحضور شعار المصنع بصيغة PNG أو JPEG ضمن إعدادات المصنع.");
  const imageId = book.addImage({ base64: branding.logo, extension: image[1] as "png" | "jpeg" });
  help.addImage(imageId, { tl: { col: 1, row: 0 }, ext: { width: 100, height: 80 } });
  [
    "عدّل ورقة Attendance فقط ثم استوردها من نفس الشهر. الصفوف غير الموجودة لا تحذف شيئًا.",
    "Edit Attendance only, then import under the same month. Omitted rows never delete records.",
    "أعمدة الأوقات E:H: YYYY-MM-DD HH:mm:ss بتوقيت الرياض (+03:00). يمكن إدخال الدقائق دون الثواني.",
    "Times E:H use YYYY-MM-DD HH:mm:ss, Asia/Riyadh (+03:00). Seconds are optional.",
    "الخانات الفارغة تحفظ الوقت السابق؛ لا تعني الحذف. املأ حضورًا وانصرافًا للأيام الخالية.",
    "Blank cells preserve existing times. For empty days, explicitly enter check-in and checkout.",
    "لا تغيّر رقم المستخدم أو تاريخ الوردية أو معرّف الجلسة أو Snapshot. الاسم للتوضيح فقط.",
    "Do not edit UserId, ShiftDate, SessionId or Snapshot. Names are informational, never used for matching.",
    "الوردية الليلية تتبع تاريخ بدايتها؛ أدخل التاريخ الفعلي التالي لأوقات ما بعد منتصف الليل.",
    "Overnight shifts belong to the start date; use the actual following date for after-midnight times.",
    "الحركات المكررة ظاهرة كاملة ومحمية من التعديل بهذا الملف؛ راجعها يدويًا. الأوقات المستقبلية مرفوضة.",
    "Duplicate historical actions are fully shown but read-only. Future timestamps are rejected.",
    "الحفظ بعد المعاينة والتأكيد فقط. أي خطأ يرفض المجموعة كاملة. لا تحديث تلقائي لمسيرات الرواتب المحفوظة.",
    "Preview and confirmation required. Any error rejects the whole batch. Saved payroll never changes.",
  ].forEach(text => help.addRow([text]));
  const sheet = book.addWorksheet("Attendance", { views: [{ state: "frozen", ySplit: 1, rightToLeft: true }] });
  sheet.addRow(headers);
  sheet.columns.forEach((column, index) => { column.width = index === 1 ? 30 : index >= 4 && index <= 7 ? 24 : 15; });
  sheet.getColumn(10).hidden = true;
  snapshots.forEach(snapshot => {
    const duplicated = actions.some(action => snapshot.events.filter(event => event.action === action).length > 1);
    const row = sheet.addRow([snapshot.user_id, snapshot.name, snapshot.shift_date, snapshot.session_id ?? "",
      ...snapshotTimes(snapshot), duplicated ? "مكرر / Duplicate" : snapshot.events.length ? "مسجل / Recorded" : "خالي / Empty", sealSnapshot(snapshot)]);
    for (let i = 5; i <= 8; i++) row.getCell(i).numFmt = "@";
  });
  sheet.autoFilter = { from: "A1", to: "I1" };
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF155E75" } };
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** The bounded parser runs off the request thread. No spreadsheet expressions are evaluated. */
export async function attendanceWorkbookRows(buffer: Buffer): Promise<unknown[][]> {
  try { validateWorkbookArchive(buffer); }
  catch { workbookError("ارفع ملف XLSX صالحًا لا يتجاوز 3 ميجابايت؛ الحد بعد فك الضغط 16 ميجابايت."); }
  return new Promise((resolve, reject) => {
    const worker = new Worker(`
      const {parentPort,workerData}=require("node:worker_threads");
      (async()=>{
        const ExcelJS=require("exceljs"), book=new ExcelJS.Workbook();
        await book.xlsx.load(Buffer.from(workerData)); const sheet=book.getWorksheet("Attendance");
        if(!sheet || sheet.rowCount>10001 || sheet.columnCount!==10) throw Error("ملف الحضور لا يطابق النموذج أو يتجاوز 10000 صف.");
        const rows=[];
        sheet.eachRow((row,index)=>{
          const values=[]; for(let i=1;i<=10;i++){
            const value=row.getCell(i).value;
            if(value!==null && value!==undefined && typeof value!=="string" && typeof value!=="number") throw Error("الصيغ والروابط وخلايا التاريخ التلقائية غير مسموحة؛ استخدم أوقاتًا نصية.");
            if(typeof value==="string" && value.length>30000) throw Error("نص خلية أطول من المسموح.");
            values.push(value==null?"":value);
          }
          // Preserve Excel row numbers, including blank/deleted rows.
          if(values.some(value=>value!=="")) rows.push([index,...values]);
        });
        parentPort.postMessage({rows});
      })().catch(error=>parentPort.postMessage({error:error.message}));
    `, { eval: true, workerData: buffer, resourceLimits: { maxOldGenerationSizeMb: 128 } });
    let settled = false;
    const finish = (error?: Error, rows?: unknown[][]) => {
      if (settled) return; settled = true; clearTimeout(timer); void worker.terminate();
      if (error) reject(Object.assign(error, { status: 400 })); else resolve(rows!);
    };
    const timer = setTimeout(() => finish(new Error("انتهت مهلة قراءة الملف؛ جرّب قسمًا أو موظفًا محددًا.")), 12000);
    worker.once("message", value => finish(value.error ? new Error(value.error) : undefined, value.rows));
    worker.once("error", () => finish(new Error("تعذر قراءة ملف الحضور.")));
    worker.once("exit", () => { if (!settled) finish(new Error("توقفت قراءة ملف الحضور.")); });
  });
}

export function parseAttendanceRows(rows: unknown[][], month: string, allowed: Set<number>): ParsedAttendance[] {
  if (!rows.length || JSON.stringify(rows[0].slice(1)) !== JSON.stringify(headers)) workbookError("عناوين أعمدة الملف لا تطابق نموذج الحضور.");
  const seen = new Set<string>();
  return rows.slice(1).map(values => {
    const row: AttendanceWorkbookPreviewRow = { row: Number(values[0]), userId: Number(values[1]) || 0, name: "", date: String(values[3] ?? ""), before: [], after: [] };
    try {
      const snapshot = unsealSnapshot(String(values[10] ?? ""));
      row.userId = snapshot.user_id; row.name = snapshot.name; row.date = snapshot.shift_date;
      const identity = `${snapshot.user_id}:${snapshot.session_id == null ? snapshot.shift_date : `session:${snapshot.session_id}`}`;
      if (seen.has(identity)) workbookError("السجل مكرر في الملف.");
      seen.add(identity);
      if (snapshot.month !== month || !snapshot.shift_date.startsWith(`${month}-`) || !allowed.has(snapshot.user_id) ||
        Number(values[1]) !== snapshot.user_id || String(values[3]) !== snapshot.shift_date ||
        String(values[4] ?? "") !== String(snapshot.session_id ?? "")) workbookError("تغيرت هوية السجل أو الشهر، أو الموظف خارج نطاق الاختيار.");
      row.before = snapshotTimes(snapshot);
      row.after = row.before.map((old, index) => {
        const value = values[index + 5];
        if (value === "" || value == null) return old;
        if (String(value).trim() === old) return old;
        return localStamp(isoStamp(value));
      });
      if (row.after.every((value, index) => value === row.before[index])) return { row };
      if (actions.some(action => snapshot.events.filter(event => event.action === action).length > 1)) workbookError("السجل يحتوي حركات مكررة؛ راجعه يدويًا دون حذف الحركات.");
      const input = correctionInput.parse({
        user_id: snapshot.user_id, session_id: snapshot.session_id, shift_date: snapshot.shift_date,
        reason: "استيراد تصحيحات كشف الحضور (Excel)",
        expected_events: snapshot.events.map(({ id, updated_at }) => ({ id, updated_at })),
        events: actions.flatMap((action, index) => {
          const value = row.after[index];
          if (!value) return [];
          const old = snapshot.events.find(event => event.action === action);
          return [{ ...(old ? { id: old.id } : {}), action,
            occurred_at: value === row.before[index] && old ? old.occurred_at : isoStamp(value) }];
        }),
      });
      validateCorrection(input, snapshot.events.map(event => ({ ...event, occurred_at: new Date(event.occurred_at), updated_at: new Date(event.updated_at) })));
      return { row, correction: input };
    } catch (error) {
      row.error = error instanceof z.ZodError ? "يجب إكمال الحضور والانصراف وتحديد تاريخ صحيح والحفاظ على مرجع الجلسة." : (error as Error).message;
      return { row };
    }
  });
}
