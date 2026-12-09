import { eq, inArray } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { shift_definitions, system_settings } from "../shared/schema";
import {
  ATTENDANCE_LOCATION_MAX_ACCURACY,
  DEFAULT_ATTENDANCE_POLICY,
  type AttendancePolicy,
  type AttendanceSiteSnapshot,
  validAttendancePolicy,
} from "../shared/attendance-calculation";
import { db } from "./db";
import { distanceMeters } from "./shift-geofence";
import { isCalendarDate } from "./self-service-inputs";

export const WEEKLY_REST_DAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;
export type WeeklyRestDay = (typeof WEEKLY_REST_DAYS)[number];
export type ShiftOverridePriority = "shift_overrides_factory" | "factory_only";

export const DEFAULT_SITE_RADIUS_METERS = 300;
export const DEFAULT_SAUDI_BASIC_HOURS = 8;
export const DEFAULT_SAUDI_OVERTIME_MULTIPLIER = 1.5;
export const DEFAULT_MAX_DAILY_OVERTIME_HOURS = 4;

export const siteInput = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  name: z.string().trim().min(1).max(120),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  radiusMeters: z.number().int().min(20).max(5000).default(DEFAULT_SITE_RADIUS_METERS),
}).strict();

export type FactorySite = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
};

export type MatchedAttendanceSite = {
  id: string | null;
  name: string | null;
  distanceMeters: number;
};

const shiftLocationInput = siteInput.omit({ name: true, id: true });
export type ShiftLocation = z.infer<typeof shiftLocationInput>;

export function normalizeFactorySites(
  sites: ReadonlyArray<z.infer<typeof siteInput>> | undefined,
): FactorySite[] {
  if (!sites?.length) return [];
  const used = new Set<string>();
  return sites.map((site, index) => {
    let id = site.id?.trim() || `site-${index + 1}`;
    let suffix = 2;
    while (used.has(id)) {
      id = `${site.id?.trim() || "site"}-${suffix++}`;
    }
    used.add(id);
    return {
      id,
      name: site.name,
      latitude: site.latitude,
      longitude: site.longitude,
      radiusMeters: site.radiusMeters ?? DEFAULT_SITE_RADIUS_METERS,
    };
  });
}

export const attendancePolicyInput = z.object({
  maxSessionMinutes: z.number().int().min(60).max(1440),
  basicWindowMinutes: z.number().int().min(60).max(1380),
  basicBreakMinutes: z.number().int().min(0).max(240),
  scheduledAttendance: z.boolean().optional(),
  sites: z.array(siteInput).max(30).optional(),
  gpsAccuracyEnforced: z.boolean().optional(),
  gpsAccuracyThresholdMeters: z.number().int().min(20).max(1000).optional(),
  weeklyRestDay: z.enum(WEEKLY_REST_DAYS).optional(),
  dailyBasicHours: z.number().int().min(4).max(12).optional(),
  overtimeMultiplier: z.number().finite().min(1).max(3).optional(),
  restDayOvertimeEnabled: z.boolean().optional(),
  maxDailyOvertimeHours: z.number().int().min(0).max(8).optional(),
  shiftOverridePriority: z.enum(["shift_overrides_factory", "factory_only"]).optional(),
  geofenceEnabled: z.boolean(),
  centerLat: z.number().finite().min(-90).max(90).nullable(),
  centerLng: z.number().finite().min(-180).max(180).nullable(),
  radiusMeters: z.number().int().min(20).max(5000),
}).strict().refine(validAttendancePolicy, { message: "يجب أن تكون مدة الجلسة أكبر من الدوام الأساسي، والدوام أكبر من الاستراحة" })
  .refine(p => (!p.geofenceEnabled && !p.scheduledAttendance) || Boolean(p.sites?.length) ||
    (p.centerLat !== null && p.centerLng !== null),
    { message: "حدد إحداثيات نطاق الحضور المعتمد" });

export type AttendanceConfiguration = z.infer<typeof attendancePolicyInput>;
export const ATTENDANCE_POLICY_KEY = "attendance_session_policy";
// Shared by factory, HR policy and shift-site writers. Always acquire before
// reading configuration, including when the settings row does not exist yet.
export const ATTENDANCE_SETTINGS_LOCK = 74221;

export function attendancePolicyRevision(policy: Awaited<ReturnType<typeof readAttendancePolicy>>) {
  return createHash("sha256").update(JSON.stringify(policy)).digest("hex");
}

export function effectiveFactorySites(
  policy: Pick<Awaited<ReturnType<typeof readAttendancePolicy>>, "sites" | "centerLat" | "centerLng" | "radiusMeters">,
): FactorySite[] {
  if (policy.sites.length) return policy.sites;
  if (policy.centerLat !== null && policy.centerLng !== null) {
    return [{
      id: "factory-primary",
      name: "الموقع الرئيسي",
      latitude: policy.centerLat,
      longitude: policy.centerLng,
      radiusMeters: policy.radiusMeters,
    }];
  }
  return [];
}

export async function readAttendancePolicy(reader: Pick<typeof db, "select"> = db) {
  const rows = await reader.select({
    key: system_settings.setting_key,
    value: system_settings.setting_value,
  }).from(system_settings).where(inArray(system_settings.setting_key, [
    ATTENDANCE_POLICY_KEY,
    "weekly_holiday_day",
    "overtime_factor",
    "enable_holiday_overtime",
  ]));
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  const restDayRaw = byKey.get("weekly_holiday_day") ?? "";
  const settingsRestDay: WeeklyRestDay = (WEEKLY_REST_DAYS as readonly string[]).includes(restDayRaw)
    ? (restDayRaw as WeeklyRestDay)
    : "friday";
  const parsedFactor = Number(byKey.get("overtime_factor"));
  const settingsOvertimeMultiplier = Number.isFinite(parsedFactor) && parsedFactor >= 1 && parsedFactor <= 3
    ? parsedFactor
    : DEFAULT_SAUDI_OVERTIME_MULTIPLIER;
  const holidayOvertimeRaw = byKey.get("enable_holiday_overtime");
  const settingsRestDayOvertime = holidayOvertimeRaw === undefined || holidayOvertimeRaw === null || holidayOvertimeRaw === ""
    ? true
    : String(holidayOvertimeRaw).toLowerCase() !== "false";

  const rawPolicy = byKey.get(ATTENDANCE_POLICY_KEY);
  if (rawPolicy) {
    let value: unknown;
    try { value = JSON.parse(rawPolicy ?? "null"); } catch { value = null; }
    const parsed = attendancePolicyInput.safeParse(value);
    if (parsed.success) {
      return {
        ...parsed.data,
        sites: normalizeFactorySites(parsed.data.sites),
        gpsAccuracyEnforced: parsed.data.gpsAccuracyEnforced ?? true,
        gpsAccuracyThresholdMeters: parsed.data.gpsAccuracyThresholdMeters ?? ATTENDANCE_LOCATION_MAX_ACCURACY,
        weeklyRestDay: parsed.data.weeklyRestDay ?? settingsRestDay,
        dailyBasicHours: parsed.data.dailyBasicHours ?? DEFAULT_SAUDI_BASIC_HOURS,
        overtimeMultiplier: parsed.data.overtimeMultiplier ?? settingsOvertimeMultiplier,
        restDayOvertimeEnabled: parsed.data.restDayOvertimeEnabled ?? settingsRestDayOvertime,
        maxDailyOvertimeHours: parsed.data.maxDailyOvertimeHours ?? DEFAULT_MAX_DAILY_OVERTIME_HOURS,
        shiftOverridePriority: parsed.data.shiftOverridePriority ?? ("shift_overrides_factory" as ShiftOverridePriority),
        configured: true,
      };
    }
  }
  // No geographic fallback to a permissive or arbitrary shift location.
  return {
    ...DEFAULT_ATTENDANCE_POLICY,
    geofenceEnabled: true,
    centerLat: null as number | null,
    centerLng: null as number | null,
    radiusMeters: DEFAULT_SITE_RADIUS_METERS,
    gpsAccuracyEnforced: true,
    gpsAccuracyThresholdMeters: ATTENDANCE_LOCATION_MAX_ACCURACY,
    weeklyRestDay: settingsRestDay,
    dailyBasicHours: DEFAULT_SAUDI_BASIC_HOURS,
    overtimeMultiplier: settingsOvertimeMultiplier,
    restDayOvertimeEnabled: settingsRestDayOvertime,
    maxDailyOvertimeHours: DEFAULT_MAX_DAILY_OVERTIME_HOURS,
    shiftOverridePriority: "shift_overrides_factory" as ShiftOverridePriority,
    configured: false,
    scheduledAttendance: false,
    sites: [] as FactorySite[],
  };
}

export async function readShiftAttendanceLocation(reader: Pick<typeof db, "select">, shiftId: string) {
  const [shift] = await reader.select({
    enabled: shift_definitions.geofence_enabled,
    latitude: shift_definitions.geofence_center_lat,
    longitude: shift_definitions.geofence_center_lng,
    radiusMeters: shift_definitions.geofence_radius_meters,
  }).from(shift_definitions).where(eq(shift_definitions.id, shiftId));
  if (!shift?.enabled) return undefined;
  const location = shiftLocationInput.safeParse({
    latitude: shift.latitude === null ? null : Number(shift.latitude),
    longitude: shift.longitude === null ? null : Number(shift.longitude),
    radiusMeters: shift.radiusMeters,
  });
  if (!location.success) throw Object.assign(new Error("حدد موقعًا صالحًا لهذه الوردية من الموارد البشرية"), {
    status: 409, code: "INVALID_GEOFENCE",
  });
  return location.data;
}

export async function resolveShiftAllowedSites(
  reader: Pick<typeof db, "select">,
  shiftId: string,
  policy: Awaited<ReturnType<typeof readAttendancePolicy>>,
): Promise<AttendanceSiteSnapshot[] | undefined> {
  const [shift] = await reader.select({
    id: shift_definitions.id,
    nameAr: shift_definitions.name_ar,
    allowedSiteIds: shift_definitions.allowed_site_ids,
    geofenceEnabled: shift_definitions.geofence_enabled,
    latitude: shift_definitions.geofence_center_lat,
    longitude: shift_definitions.geofence_center_lng,
    radiusMeters: shift_definitions.geofence_radius_meters,
  }).from(shift_definitions).where(eq(shift_definitions.id, shiftId)).limit(1);

  if (!shift) return undefined;
  const factorySites = effectiveFactorySites(policy);

  if (policy.shiftOverridePriority !== "factory_only" && Array.isArray(shift.allowedSiteIds) && shift.allowedSiteIds.length > 0) {
    const allowedSet = new Set(shift.allowedSiteIds);
    const matched = factorySites.filter((site) => allowedSet.has(site.id));
    if (!matched.length) {
      throw Object.assign(
        new Error("المواقع المعتمدة المرتبطة بهذه الوردية لم تعد موجودة في إعدادات المصنع"),
        { status: 409, code: "INVALID_GEOFENCE" },
      );
    }
    return matched;
  }

  // Legacy shift-specific coordinate override (preserved for backwards compatibility only).
  if (
    policy.shiftOverridePriority !== "factory_only" &&
    shift.geofenceEnabled &&
    shift.latitude !== null &&
    shift.longitude !== null
  ) {
    const location = shiftLocationInput.safeParse({
      latitude: Number(shift.latitude),
      longitude: Number(shift.longitude),
      radiusMeters: shift.radiusMeters,
    });
    if (!location.success) {
      throw Object.assign(new Error("حدد موقعًا صالحًا لهذه الوردية من الموارد البشرية"), {
        status: 409, code: "INVALID_GEOFENCE",
      });
    }
    return [{
      id: `shift:${shift.id}`,
      name: shift.nameAr || shift.id,
      ...location.data,
    }];
  }

  return undefined;
}

export function sessionGpsAccuracyPolicy(
  session: {
    shift_id: string;
    policy_snapshot: AttendancePolicy | null;
  } | null | undefined,
  policy: Pick<Awaited<ReturnType<typeof readAttendancePolicy>>, "scheduledAttendance" | "geofenceEnabled" | "gpsAccuracyThresholdMeters"> & {
    gpsAccuracyEnforced?: boolean;
  },
): { enforceAccuracy: boolean; accuracyThresholdMeters: number } {
  const defaultThreshold = policy.gpsAccuracyThresholdMeters ?? ATTENDANCE_LOCATION_MAX_ACCURACY;
  if (!session) {
    return {
      enforceAccuracy: (policy.gpsAccuracyEnforced ?? true) && Boolean(policy.scheduledAttendance || policy.geofenceEnabled),
      accuracyThresholdMeters: defaultThreshold,
    };
  }
  const snapshot = session.policy_snapshot;
  const accuracyThresholdMeters = snapshot?.gpsAccuracyThresholdMeters ?? defaultThreshold;
  if (typeof snapshot?.gpsAccuracyEnforced === "boolean") {
    return {
      enforceAccuracy: snapshot.gpsAccuracyEnforced,
      accuracyThresholdMeters,
    };
  }
  // Pre-change open sessions created before gpsAccuracyEnforced was frozen in
  // policy_snapshot: scheduled shifts and shift-constrained sessions already
  // enforced accuracy, while pre-change open daily sessions did not.
  const hadShiftConstraint = Boolean(snapshot?.allowedSites?.length || snapshot?.shiftLocation);
  const wasScheduledSession = session.shift_id !== "daily-session";
  return {
    enforceAccuracy: wasScheduledSession || hadShiftConstraint,
    accuracyThresholdMeters,
  };
}

export function enforceAttendanceLocation(
  policy: Awaited<ReturnType<typeof readAttendancePolicy>>,
  input: { latitude: number; longitude: number; accuracy: number },
  shiftConstraint?: ShiftLocation | AttendanceSiteSnapshot[],
  accuracyThresholdOverride?: number,
  enforceAccuracyOverride?: boolean,
): MatchedAttendanceSite | null {
  if (!policy.configured) {
    throw Object.assign(new Error("يجب اعتماد إعدادات الحضور ونطاق الموقع من إدارة المصنع أولًا"), {
      status: 409, code: "INVALID_GEOFENCE",
    });
  }

  const constraintSites: AttendanceSiteSnapshot[] | undefined = Array.isArray(shiftConstraint)
    ? (shiftConstraint.length ? shiftConstraint : undefined)
    : shiftConstraint
      ? [shiftConstraint]
      : undefined;

  const accuracyLimit = accuracyThresholdOverride ?? policy.gpsAccuracyThresholdMeters ?? ATTENDANCE_LOCATION_MAX_ACCURACY;

  if (policy.scheduledAttendance || constraintSites) {
    const sites: AttendanceSiteSnapshot[] = constraintSites ?? effectiveFactorySites(policy);
    if (!sites.length) {
      throw Object.assign(new Error("إعداد مواقع الحضور في إدارة المصنع غير مكتمل"), {
        status: 409, code: "INVALID_GEOFENCE",
      });
    }
    const enforceAccuracy = enforceAccuracyOverride ?? (policy.gpsAccuracyEnforced ?? true);
    if (enforceAccuracy && input.accuracy > accuracyLimit) {
      throw Object.assign(new Error(`دقة الموقع المطلوبة ${accuracyLimit} متر أو أفضل`), {
        status: 403, code: "LOW_LOCATION_ACCURACY",
      });
    }
    let bestSite: AttendanceSiteSnapshot | null = null;
    let bestDistance = Infinity;
    for (const site of sites) {
      const dist = distanceMeters(input.latitude, input.longitude, site.latitude, site.longitude);
      if (dist <= site.radiusMeters && dist < bestDistance) {
        bestDistance = dist;
        bestSite = site;
      }
    }
    if (!bestSite) {
      throw Object.assign(
        new Error(constraintSites ? "موقعك خارج النطاق المحدد لهذه الوردية" : "موقعك خارج مواقع الحضور المعتمدة"),
        { status: 403, code: "OUTSIDE_GEOFENCE" },
      );
    }
    return {
      id: bestSite.id ?? null,
      name: bestSite.name ?? null,
      distanceMeters: Math.round(bestDistance),
    };
  }

  if (!policy.geofenceEnabled) return null;
  const openSites = effectiveFactorySites(policy);
  if (!openSites.length) {
    throw Object.assign(new Error("إعداد نطاق الحضور غير مكتمل"), { status: 409, code: "INVALID_GEOFENCE" });
  }
  const enforceAccuracy = enforceAccuracyOverride ?? (policy.gpsAccuracyEnforced ?? true);
  if (enforceAccuracy && input.accuracy > accuracyLimit) {
    throw Object.assign(new Error(`دقة الموقع المطلوبة ${accuracyLimit} متر أو أفضل`), {
      status: 403, code: "LOW_LOCATION_ACCURACY",
    });
  }
  let bestSite: FactorySite | null = null;
  let bestDistance = Infinity;
  for (const site of openSites) {
    const dist = distanceMeters(input.latitude, input.longitude, site.latitude, site.longitude);
    if (dist <= site.radiusMeters && dist < bestDistance) {
      bestDistance = dist;
      bestSite = site;
    }
  }
  if (!bestSite) {
    throw Object.assign(new Error("موقعك خارج نطاق الحضور المسموح"), { status: 403, code: "OUTSIDE_GEOFENCE" });
  }
  return {
    id: bestSite.id,
    name: bestSite.name,
    distanceMeters: Math.round(bestDistance),
  };
}

export async function readAttendanceEffectiveDate(reader: Pick<typeof db, "select"> = db): Promise<string | undefined> {
  const [row] = await reader.select({ value: system_settings.setting_value }).from(system_settings)
    .where(eq(system_settings.setting_key, "attendance_session_effective_date")).limit(1);
  return row?.value && isCalendarDate(row.value) ? row.value : undefined;
}
