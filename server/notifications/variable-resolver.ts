import { activeProduction } from "../order-archive";
import type { NotificationVariableValue, VariableDefinition } from "../../shared/notification-variables";
import { httpError, type Queryable } from "../integrations/common";
import { assertVariablePermission, dateValue, parameterText } from "./template-variables";

export const riyadhDate = (date: Date) => new Date(date.getTime() + 10800000).toISOString().slice(0, 10);
const formatTime = (value: string | Date | null) => value
  ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Riyadh" }).format(new Date(value)) : "";
function calendar(key: string, date: string, language: string) {
  if (key === "date" || key === "custom_date") return date;
  return new Intl.DateTimeFormat(language.startsWith("ar") ? "ar-SA-u-nu-latn" : "en-GB", {
    calendar: "gregory", timeZone: "Asia/Riyadh",
    ...(key === "day" ? { weekday: "long" } : key === "month" ? { month: "long" } : { year: "numeric" }),
  }).format(new Date(`${date}T12:00:00+03:00`));
}
function manualValue(d: VariableDefinition, raw: string | undefined, language: string) {
  const v = parameterText.parse(raw);
  if (d.kind === "date") {
    const date = dateValue.parse(v);
    return d.group === "calendar" ? calendar(d.key, date, language) : date;
  }
  if (d.kind === "time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v))
    throw httpError(400, "أدخل الوقت بصيغة ساعة:دقيقة", "Use a valid HH:MM time");
  if (d.kind === "duration" && !/^\d{1,4}:[0-5]\d$/.test(v))
    throw httpError(400, "أدخل المدة بصيغة ساعات:دقائق", "Use an HHHH:MM duration");
  if (d.kind === "number" && (!/^-?\d+(?:\.\d+)?$/.test(v) || !Number.isFinite(Number(v))))
    throw httpError(400, "أدخل رقمًا صالحًا دون فواصل", "Use a valid ungrouped number");
  return v;
}
const statuses: Record<string, [string, string]> = {
  waiting: ["انتظار", "Waiting"], on_hold: ["معلق", "On hold"], in_production: ["قيد الإنتاج", "In production"],
  for_production: ["للإنتاج", "For production"], paused: ["متوقف", "Paused"], cancelled: ["ملغي", "Cancelled"],
  completed: ["مكتمل", "Completed"], delivered: ["تم التسليم", "Delivered"], archived: ["مؤرشف", "Archived"],
  pending: ["قيد الانتظار", "Pending"], active: ["نشط", "Active"],
};
const statusLabel = (v: string, ar: boolean) => statuses[v]?.[ar ? 0 : 1] ?? "";

export async function resolveVariableValues(db: Queryable, sources: string[], values: NotificationVariableValue[],
  users: any[], language: string, permissions: string[], reference: Date, _attendanceDate?: string) {
  if (sources.length !== values.length) throw httpError(400, "عدد قيم المتغيرات غير صحيح", "Variable value count does not match");
  const definitions = sources.map(key => assertVariablePermission(key, permissions));
  const sharedValues = new Map<number, string>();
  const recordCache = new Map<string, any>();
  const ar = language.startsWith("ar");
  for (const [index, d] of definitions.entries()) {
    const value = values[index];
    if (value.mode === "manual") { sharedValues.set(index, manualValue(d, value.value, language)); continue; }
    if (value.mode === "record") {
      if (!d.record || !value.value) throw httpError(400, "اختر سجلًا مناسبًا للمتغير", "Choose a matching record for this variable");
      if (d.record !== "customer" && !/^[1-9]\d{0,9}$/.test(value.value))
        throw httpError(400, "معرف السجل غير صالح", "Invalid record ID");
      const cacheKey = `${d.record}:${value.value}`;
      if (!recordCache.has(cacheKey)) {
        const sql = d.record === "customer" ? "SELECT name,name_ar,code,phone FROM customers WHERE id=$1"
          : d.record === "order" ? "SELECT order_number,status,created_at,delivery_date::text FROM orders WHERE id=$1 AND archived_at IS NULL"
            : `SELECT production_order_number,status,quantity_kg::text FROM production_orders WHERE id=$1 AND ${activeProduction("production_orders.id")}`;
        const row = (await db.query(sql, [value.value])).rows[0];
        if (!row) throw httpError(404, "السجل المحدد غير موجود؛ أعد اختياره", "Selected record no longer exists; select it again");
        recordCache.set(cacheKey, row);
      }
      const row = recordCache.get(cacheKey);
      const recordFields: Record<string, string> = {
        customer_name: ar ? row.name_ar || row.name : row.name, customer_code: row.code, customer_phone: row.phone,
        order_number: row.order_number, order_status: statusLabel(row.status, ar),
        order_date: row.created_at ? riyadhDate(new Date(row.created_at)) : "", delivery_date: row.delivery_date,
        production_order_number: row.production_order_number, production_status: statusLabel(row.status, ar),
        production_quantity: row.quantity_kg,
      };
      sharedValues.set(index, recordFields[d.key] ?? "");
      continue;
    }
    if (value.value !== undefined || d.record || d.group === "custom")
      throw httpError(400, "هذا المتغير يتطلب تحديد قيمة أو سجل", "This variable requires a value or selected record");
    if (d.group === "calendar")
      sharedValues.set(index, d.key === "time" ? formatTime(reference) : calendar(d.key, riyadhDate(reference), language));
  }
  return new Map(users.map(user => {
    const recipientFields: Record<string, string> = {
      recipient_name: ar ? user.display_name_ar || user.display_name || user.username : user.display_name || user.username,
      username: user.username, phone: user.normalized_phone, section_name: ar ? user.section_name_ar || user.section_name : user.section_name,
    };
    return [user.id, definitions.map((d, i) => sharedValues.has(i) ? sharedValues.get(i)!
      : d.group === "recipient" ? recipientFields[d.key] ?? "" : "")] as const;
  }));
}
