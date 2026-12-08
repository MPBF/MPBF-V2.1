import { eq } from "drizzle-orm";
import { z } from "zod";
import { system_settings } from "../shared/schema";
import { DEFAULT_ATTENDANCE_POLICY, validAttendancePolicy } from "../shared/attendance-calculation";
import { db } from "./db";
import { distanceMeters } from "./shift-geofence";
import { isCalendarDate } from "./self-service-inputs";

export const attendancePolicyInput = z.object({
  maxSessionMinutes: z.number().int().min(60).max(1440),
  basicWindowMinutes: z.number().int().min(60).max(1380),
  basicBreakMinutes: z.number().int().min(0).max(240),
  geofenceEnabled: z.boolean(),
  centerLat: z.number().finite().min(-90).max(90).nullable(),
  centerLng: z.number().finite().min(-180).max(180).nullable(),
  radiusMeters: z.number().int().min(20).max(5000),
}).strict().refine(validAttendancePolicy, { message: "يجب أن تكون مدة الجلسة أكبر من الدوام الأساسي، والدوام أكبر من الاستراحة" })
  .refine(p => !p.geofenceEnabled || (p.centerLat !== null && p.centerLng !== null),
    { message: "حدد إحداثيات نطاق الحضور المعتمد" });
export type AttendanceConfiguration = z.infer<typeof attendancePolicyInput>;
export const ATTENDANCE_POLICY_KEY = "attendance_session_policy";

export async function readAttendancePolicy(reader: Pick<typeof db, "select"> = db) {
  const [row] = await reader.select({ value: system_settings.setting_value }).from(system_settings)
    .where(eq(system_settings.setting_key, ATTENDANCE_POLICY_KEY)).limit(1);
  if (row) {
    let value: unknown;
    try { value = JSON.parse(row.value ?? "null"); } catch { value = null; }
    const parsed = attendancePolicyInput.safeParse(value);
    if (parsed.success) return { ...parsed.data, configured: true };
  }
  // No geographic fallback to a permissive or arbitrary shift location.
  return { ...DEFAULT_ATTENDANCE_POLICY, geofenceEnabled: true, centerLat: null as number | null,
    centerLng: null as number | null, radiusMeters: 200, configured: false };
}

export function enforceAttendanceLocation(
  policy: Awaited<ReturnType<typeof readAttendancePolicy>>,
  input: { latitude: number; longitude: number },
) {
  if (!policy.configured) throw Object.assign(new Error("يجب اعتماد إعدادات الحضور ونطاق الموقع من إدارة الموارد البشرية أولًا"), { status: 409, code: "INVALID_GEOFENCE" });
  if (!policy.geofenceEnabled) return;
  if (policy.centerLat === null || policy.centerLng === null)
    throw Object.assign(new Error("إعداد نطاق الحضور غير مكتمل"), { status: 409, code: "INVALID_GEOFENCE" });
  if (distanceMeters(input.latitude, input.longitude, policy.centerLat, policy.centerLng) > policy.radiusMeters)
    throw Object.assign(new Error("موقعك خارج نطاق الحضور المسموح"), { status: 403, code: "OUTSIDE_GEOFENCE" });
}

export async function readAttendanceEffectiveDate(reader: Pick<typeof db, "select"> = db): Promise<string | undefined> {
  const [row] = await reader.select({ value: system_settings.setting_value }).from(system_settings)
    .where(eq(system_settings.setting_key, "attendance_session_effective_date")).limit(1);
  return row?.value && isCalendarDate(row.value) ? row.value : undefined;
}
