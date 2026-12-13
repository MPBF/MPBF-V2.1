import { z } from "zod";

export function isCalendarDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= "0001-01-01"
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

const calendarDate = z.string().refine(isCalendarDate, "التاريخ غير صالح");
export const correctionActionSchema = z.enum(["check_in", "break_start", "break_end", "check_out"]);
export const correctionTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "وقت التصحيح غير صالح");

export const requestInput = z.object({
  type: z.enum(["leave", "permission", "correction", "other"]),
  title: z.string().trim().max(200).optional().default(""),
  details: z.string().trim().max(10000).optional().default(""),
  leave_start_date: calendarDate.nullable().optional(),
  leave_end_date: calendarDate.nullable().optional(),
  correction_date: calendarDate.nullable().optional(),
  correction_action: correctionActionSchema.nullable().optional(),
  correction_time: correctionTimeSchema.nullable().optional(),
  correction_session_id: z.number().int().positive().nullable().optional(),
}).strict().superRefine((input, context) => {
  if (input.type !== "correction") {
    if (!input.title) {
      context.addIssue({ code: "custom", path: ["title"], message: "عنوان الطلب مطلوب" });
    }
    if (!input.details) {
      context.addIssue({ code: "custom", path: ["details"], message: "تفاصيل الطلب مطلوبة" });
    }
  }
  if (input.type === "leave") {
    if (!input.leave_start_date || !input.leave_end_date) {
      context.addIssue({ code: "custom", path: ["leave_start_date"], message: "تاريخ بداية ونهاية الإجازة مطلوبان" });
    } else if (input.leave_start_date > input.leave_end_date) {
      context.addIssue({ code: "custom", path: ["leave_end_date"], message: "نهاية الإجازة يجب ألا تسبق بدايتها" });
    }
  } else if (input.leave_start_date != null || input.leave_end_date != null) {
    context.addIssue({ code: "custom", message: "تواريخ الإجازة متاحة لطلبات الإجازة فقط" });
  }
  if (input.type === "correction") {
    if (!input.correction_date) {
      context.addIssue({ code: "custom", path: ["correction_date"], message: "اختر سجل اليوم المراد تصحيحه" });
    }
    if (!input.correction_action) {
      context.addIssue({ code: "custom", path: ["correction_action"], message: "اختر العملية المراد تصحيحها" });
    }
    if (!input.correction_time) {
      context.addIssue({ code: "custom", path: ["correction_time"], message: "اختر الوقت الصحيح المطلوب" });
    }
  } else if (
    input.correction_date != null
    || input.correction_action != null
    || input.correction_time != null
    || input.correction_session_id != null
  ) {
    context.addIssue({ code: "custom", message: "بيانات تصحيح الحضور متاحة لطلبات التصحيح فقط" });
  }
});

export const reviewInput = z.object({
  status: z.enum(["approved", "rejected"]).optional(),
  response: z.string().trim().max(4000).optional(),
  leave_start_date: calendarDate.optional(),
  leave_end_date: calendarDate.optional(),
  skip_apply: z.boolean().optional(),
}).strict().superRefine((input, context) => {
  if (!input.status && !input.leave_start_date) {
    context.addIssue({ code: "custom", message: "حدد قرار الطلب أو فترة الإجازة" });
  }
  if (Boolean(input.leave_start_date) !== Boolean(input.leave_end_date)) {
    context.addIssue({ code: "custom", message: "تاريخ بداية ونهاية الإجازة مطلوبان" });
  }
  if (input.leave_start_date && input.leave_end_date && input.leave_start_date > input.leave_end_date) {
    context.addIssue({ code: "custom", message: "نهاية الإجازة يجب ألا تسبق بدايتها" });
  }
  if (!input.status && input.response !== undefined) {
    context.addIssue({ code: "custom", message: "تعديل الرد يتطلب تحديد قرار الطلب" });
  }
});
