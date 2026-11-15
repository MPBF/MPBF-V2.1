export type VariableKind = "text" | "number" | "date" | "time" | "duration";
export type VariableGroup = "recipient" | "calendar" | "attendance" | "customer" | "order" | "production" | "custom";
export type VariableDefinition = {
  key: string; ar: string; en: string; group: VariableGroup; kind: VariableKind;
  record?: "customer" | "order" | "production"; permissions?: readonly string[];
};
const hr = ["manage_hr", "manage_attendance", "admin"];
const customers = ["manage_customers", "manage_orders", "view_orders", "admin"];
const orders = ["view_orders", "manage_orders", "manage_production", "admin"];
const production = ["view_production", "manage_production", "admin"];
/** Explicit public field allowlist: never expose arbitrary columns or credentials. */
export const NOTIFICATION_VARIABLES: readonly VariableDefinition[] = [
  { key: "recipient_name", ar: "اسم الموظف", en: "Employee name", group: "recipient", kind: "text" },
  { key: "username", ar: "اسم المستخدم", en: "Username", group: "recipient", kind: "text" },
  { key: "phone", ar: "رقم هاتف المستخدم", en: "User phone", group: "recipient", kind: "text" },
  { key: "section_name", ar: "اسم القسم", en: "Section name", group: "recipient", kind: "text" },
  ...([
    ["date", "التاريخ", "Date", "date"], ["time", "الوقت", "Time", "time"],
    ["day", "اليوم", "Day", "date"], ["month", "الشهر", "Month", "date"], ["year", "السنة", "Year", "date"],
  ] as const).map(([key, ar, en, kind]) => ({ key, ar, en, kind, group: "calendar" as const })),
  ...([
    ["shift_name", "اسم الوردية", "Shift name", "text"],
    ["shift_start", "بداية الوردية", "Shift start", "time"], ["shift_end", "نهاية الوردية", "Shift end", "time"],
    ["check_in", "وقت الحضور", "Check-in time", "time"], ["check_out", "وقت الانصراف", "Check-out time", "time"],
    ["work_hours", "ساعات العمل", "Work hours", "duration"], ["overtime_hours", "ساعات الإضافي", "Overtime hours", "duration"],
  ] as const).map(([key, ar, en, kind]) => ({ key, ar, en, kind, group: "attendance" as const, permissions: hr })),
  ...([
    ["customer_name", "اسم العميل", "Customer name"], ["customer_code", "رمز العميل", "Customer code"],
    ["customer_phone", "هاتف العميل", "Customer phone"],
  ] as const).map(([key, ar, en]) => ({ key, ar, en, kind: "text" as const, group: "customer" as const, record: "customer" as const, permissions: customers })),
  ...([
    ["order_number", "رقم الطلب", "Order number", "text"],
    ["order_status", "حالة الطلب", "Order status", "text"],
    ["order_date", "تاريخ الطلب", "Order date", "date"],
    ["delivery_date", "تاريخ التسليم", "Delivery date", "date"],
  ] as const).map(([key, ar, en, kind]) => ({ key, ar, en, kind, group: "order" as const, record: "order" as const, permissions: orders })),
  ...([
    ["production_order_number", "رقم أمر الإنتاج", "Production order number", "text"],
    ["production_status", "حالة أمر الإنتاج", "Production status", "text"],
    ["production_quantity", "كمية أمر الإنتاج بالكيلو", "Production quantity in kg", "number"],
  ] as const).map(([key, ar, en, kind]) => ({ key, ar, en, kind, group: "production" as const, record: "production" as const, permissions: production })),
  ...([
    ["custom_text", "نص مخصص", "Custom text", "text"],
    ["custom_number", "رقم مخصص", "Custom number", "number"],
    ["custom_date", "تاريخ مخصص", "Custom date", "date"],
    ["custom_time", "وقت مخصص", "Custom time", "time"],
    ["custom_duration", "مدة مخصصة", "Custom duration", "duration"],
  ] as const).map(([key, ar, en, kind]) => ({ key, ar, en, kind, group: "custom" as const })),
];
export type TemplateVariableMapping = {
  sources: string[]; revision: string; template_signature: string; valid: boolean;
};
export type NotificationVariableValue = { mode: "auto" | "manual" | "record"; value?: string };
export const variableAllowed = (definition: VariableDefinition, permissions: readonly string[]) =>
  !definition.permissions || definition.permissions.some(p => permissions.includes(p) || (p !== "admin" && permissions.includes("*")));
