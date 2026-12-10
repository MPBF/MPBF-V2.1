import { shift_definitions, system_settings } from "@shared/schema";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { requireAnyPermission } from "./auth";
import {
  ATTENDANCE_POLICY_KEY,
  ATTENDANCE_SETTINGS_LOCK,
  attendancePolicyRevision,
  WEEKLY_REST_DAYS,
  attendancePolicyInput,
  effectiveFactorySites,
  normalizeFactorySites,
  readAttendancePolicy,
  siteInput,
} from "./attendance-policy";
import { db } from "./db";
import {
  approveOfficialHolidays,
  officialHolidaysDraftInput,
  previewOfficialHolidays,
  readOfficialHolidaysState,
  saveOfficialHolidaysDraft,
} from "./official-holidays";

const router = Router();
const canReadHolidays = requireAnyPermission("manage_settings", "approve_official_holidays", "admin");
const canManageSettings = requireAnyPermission("manage_settings", "admin");
const canApproveHolidays = requireAnyPermission("approve_official_holidays", "admin");

router.get("/official-holidays", canReadHolidays, async (req, res, next) => {
  try {
    const state = await readOfficialHolidaysState();
    const permissions = req.user?.permissions ?? [];
    res.set("Cache-Control", "private, no-store");
    res.json({
      ...state,
      canEditDraft: permissions.some((key) => ["manage_settings", "admin", "*"].includes(key)),
      canApprove: permissions.some((key) => ["approve_official_holidays", "admin", "*"].includes(key)),
    });
  } catch (error) { next(error); }
});

router.put("/official-holidays/draft", canManageSettings, async (req, res, next) => {
  try {
    const parsed = officialHolidaysDraftInput.parse(req.body);
    const saved = await saveOfficialHolidaysDraft(parsed.holidays, req.user!.id);
    const permissions = req.user?.permissions ?? [];
    res.set("Cache-Control", "private, no-store").json({
      ...saved,
      canEditDraft: true,
      canApprove: permissions.some((key) => ["approve_official_holidays", "admin", "*"].includes(key)),
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        message: "راجع بيانات العطل الرسمية (يُسمح بالأعياد والعطل الوطنية الرسمية فقط بتواريخ صحيحة).",
        message_en: "Review official holiday entries (only official Eid and national holidays with valid dates are allowed).",
      });
    }
    if (error && typeof error === "object" && "code" in error && error.code === "INVALID_OFFICIAL_HOLIDAYS") {
      const failure = error as unknown as Error & { status?: number; message_en?: string };
      return res.status(failure.status ?? 400).json({ message: failure.message, message_en: failure.message_en });
    }
    next(error);
  }
});

router.post("/official-holidays/preview", canReadHolidays, async (req, res, next) => {
  try {
    const hasOverride = req.body && typeof req.body === "object" && "holidays" in req.body;
    const override = hasOverride ? officialHolidaysDraftInput.parse(req.body).holidays : undefined;
    const preview = await previewOfficialHolidays(db, override);
    res.set("Cache-Control", "private, no-store").json(preview);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        message: "راجع بيانات العطل الرسمية قبل المعاينة.",
        message_en: "Review official holiday entries before previewing.",
      });
    }
    if (error && typeof error === "object" && "code" in error && error.code === "INVALID_OFFICIAL_HOLIDAYS") {
      const failure = error as unknown as Error & { status?: number; message_en?: string };
      return res.status(failure.status ?? 400).json({ message: failure.message, message_en: failure.message_en });
    }
    next(error);
  }
});

router.post("/official-holidays/approve", canApproveHolidays, async (req, res, next) => {
  try {
    const { draftHash } = z.object({ draftHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(req.body);
    const saved = await approveOfficialHolidays(draftHash, req.user!.id);
    const permissions = req.user?.permissions ?? [];
    res.set("Cache-Control", "private, no-store").json({
      ...saved,
      canEditDraft: permissions.some((key) => ["manage_settings", "admin", "*"].includes(key)),
      canApprove: true,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        message: "يجب معاينة التواريخ أولًا قبل الاعتماد.",
        message_en: "Preview the dates before approving.",
      });
    }
    if (error && typeof error === "object" && "code" in error &&
        (error.code === "HOLIDAY_PREVIEW_STALE" || error.code === "INVALID_OFFICIAL_HOLIDAYS")) {
      const failure = error as Error & { status?: number; code: string; message_en?: string };
      return res.status(failure.status ?? 409).json({
        code: failure.code,
        message: failure.message,
        message_en: failure.message_en,
      });
    }
    next(error);
  }
});

router.use(canManageSettings);

const factoryAttendanceUpdateInput = z.object({
  revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  sites: z.array(siteInput).max(30),
  scheduledAttendance: z.boolean(),
  geofenceEnabled: z.boolean().optional(),
  gpsAccuracyEnforced: z.boolean().optional(),
  gpsAccuracyThresholdMeters: z.number().int().min(20).max(1000).optional(),
  weeklyRestDay: z.enum(WEEKLY_REST_DAYS).optional(),
  dailyBasicHours: z.number().int().min(4).max(12).optional(),
  overtimeMultiplier: z.number().finite().min(1).max(3).optional(),
  restDayOvertimeEnabled: z.boolean().optional(),
  maxDailyOvertimeHours: z.number().int().min(0).max(8).optional(),
  shiftOverridePriority: z.enum(["shift_overrides_factory", "factory_only"]).optional(),
}).strict().refine(value => {
  const explicitIds = value.sites.flatMap(site => site.id ? [site.id] : []);
  return new Set(explicitIds).size === explicitIds.length;
}, { message: "يجب أن يكون لكل موقع معرّف مستقل" });

function presentPolicy(policy: Awaited<ReturnType<typeof readAttendancePolicy>>) {
  return {
    configured: policy.configured,
    revision: attendancePolicyRevision(policy),
    scheduledAttendance: policy.scheduledAttendance ?? false,
    geofenceEnabled: policy.geofenceEnabled,
    sites: effectiveFactorySites(policy),
    gpsAccuracyEnforced: policy.gpsAccuracyEnforced,
    gpsAccuracyThresholdMeters: policy.gpsAccuracyThresholdMeters,
    weeklyRestDay: policy.weeklyRestDay,
    dailyBasicHours: policy.dailyBasicHours,
    overtimeMultiplier: policy.overtimeMultiplier,
    restDayOvertimeEnabled: policy.restDayOvertimeEnabled,
    maxDailyOvertimeHours: policy.maxDailyOvertimeHours,
    shiftOverridePriority: policy.shiftOverridePriority,
  };
}

router.get("/", async (_req, res, next) => {
  try {
    const policy = await readAttendancePolicy();
    res.set("Cache-Control", "private, no-store");
    res.json(presentPolicy(policy));
  } catch (error) { next(error); }
});

router.put("/", async (req, res, next) => {
  try {
    const { revision, ...update } = factoryAttendanceUpdateInput.parse(req.body);
    if (update.scheduledAttendance && update.geofenceEnabled !== false && !update.sites.length) {
      return res.status(400).json({ message: "أضف موقع حضور واحدًا على الأقل أو أوقف تقييد الموقع قبل الحفظ." });
    }
    // Missing IDs are new identities, not positions in a list. Positional IDs
    // could reuse a removed linked site's identity for an unrelated replacement.
    // Keep deterministic normalization only for reading historical policies.
    const normalizedSites = normalizeFactorySites(update.sites.map(site => ({
      ...site, id: site.id ?? `site-${randomUUID()}`,
    })));
    const now = new Date();
    const actorId = req.user!.id;

    const saved = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${ATTENDANCE_SETTINGS_LOCK})`);
      const current = await readAttendancePolicy(tx);
      if (revision && revision !== attendancePolicyRevision(current)) {
        // Recover a committed save whose HTTP reply was lost. Never reapply a
        // stale payload: only acknowledge it if every submitted field already
        // equals the current server value.
        const presented = presentPolicy(current);
        const desired = { ...update, sites: normalizedSites };
        if (Object.entries(desired).every(([key, value]) =>
          JSON.stringify(presented[key as keyof typeof presented]) === JSON.stringify(value))) {
          return current;
        }
        throw Object.assign(new Error("تغيرت إعدادات الحضور. أعد تحميلها وراجع مسودتك قبل الحفظ."), {
          status: 409, code: "SETTINGS_CONFLICT",
          message_en: "Attendance settings changed. Reload and review your draft before saving.",
        });
      }
      const keptIds = new Set(normalizedSites.map(site => site.id));
      const removedIds = new Set(effectiveFactorySites(current).filter(site => !keptIds.has(site.id)).map(site => site.id));
      if (removedIds.size) {
        // Attendance locations are managed centrally in Factory Settings rather
        // than per shift; clear any legacy shift-level site references when sites change.
        await tx.update(shift_definitions)
          .set({ allowed_site_ids: null })
          .where(sql`${shift_definitions.allowed_site_ids} IS NOT NULL`);
      }
      const { configured: _configured, ...previous } = current;
      // Once the explicit site list is saved it is authoritative. Retaining
      // legacy center coordinates could silently resurrect a removed site.
      const nextGeofenceEnabled = update.geofenceEnabled !== undefined
        ? update.geofenceEnabled
        : (update.scheduledAttendance || previous.geofenceEnabled);
      const value = attendancePolicyInput.parse({
        ...previous, ...update, sites: normalizedSites,
        centerLat: null, centerLng: null,
        geofenceEnabled: nextGeofenceEnabled,
      });
      const upsert = async (key: string, settingValue: string, settingType: string, description: string) => {
        await tx.insert(system_settings).values({
          setting_key: key,
          setting_value: settingValue,
          setting_type: settingType,
          description,
          updated_by: actorId,
          updated_at: now,
        }).onConflictDoUpdate({
          target: system_settings.setting_key,
          set: { setting_value: settingValue, updated_by: actorId, updated_at: now },
        });
      };

      await upsert(ATTENDANCE_POLICY_KEY, JSON.stringify(value), "json", "سياسة حضور المصنع والمواقع المعتمدة");
      if (value.weeklyRestDay) {
        await upsert("weekly_holiday_day", value.weeklyRestDay, "string", "يوم العطلة الأسبوعي");
      }
      if (value.overtimeMultiplier !== undefined) {
        await upsert("overtime_factor", value.overtimeMultiplier.toFixed(2), "number", "معامل ساعة العمل الإضافي");
      }
      if (value.restDayOvertimeEnabled !== undefined) {
        await upsert("enable_holiday_overtime", String(value.restDayOvertimeEnabled), "boolean", "تفعيل احتساب إضافي في يوم العطلة");
      }
      return readAttendancePolicy(tx);
    });

    res.set("Cache-Control", "private, no-store").json(presentPolicy(saved));
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({
      message: "راجع قيم سياسة الحضور وحدد موقعًا صالحًا قبل الحفظ.",
      message_en: "Review attendance policy values and select a valid site before saving.",
    });
    if (error && typeof error === "object" && "code" in error &&
        (error.code === "SITE_IN_USE" || error.code === "SETTINGS_CONFLICT")) {
      const conflict = error as Error & { code: string; message_en: string };
      return res.status(409).json({ code: conflict.code, message: conflict.message, message_en: conflict.message_en });
    }
    next(error);
  }
});

export default router;
