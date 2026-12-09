import { system_settings } from "@shared/schema";
import { Router } from "express";
import { z } from "zod";
import { requireAnyPermission } from "./auth";
import {
  ATTENDANCE_POLICY_KEY,
  WEEKLY_REST_DAYS,
  attendancePolicyInput,
  effectiveFactorySites,
  normalizeFactorySites,
  readAttendancePolicy,
  siteInput,
} from "./attendance-policy";
import { db } from "./db";

const router = Router();
router.use(requireAnyPermission("manage_settings", "admin"));

const factoryAttendanceUpdateInput = z.object({
  sites: z.array(siteInput).max(30),
  scheduledAttendance: z.boolean(),
  gpsAccuracyThresholdMeters: z.number().int().min(20).max(1000).optional(),
  weeklyRestDay: z.enum(WEEKLY_REST_DAYS).optional(),
  dailyBasicHours: z.number().int().min(4).max(12).optional(),
  overtimeMultiplier: z.number().finite().min(1).max(3).optional(),
  restDayOvertimeEnabled: z.boolean().optional(),
  maxDailyOvertimeHours: z.number().int().min(0).max(8).optional(),
  shiftOverridePriority: z.enum(["shift_overrides_factory", "factory_only"]).optional(),
}).strict();

router.get("/", async (_req, res, next) => {
  try {
    const policy = await readAttendancePolicy();
    res.set("Cache-Control", "private, no-store");
    res.json({
      scheduledAttendance: policy.scheduledAttendance ?? false,
      sites: effectiveFactorySites(policy),
      gpsAccuracyThresholdMeters: policy.gpsAccuracyThresholdMeters,
      weeklyRestDay: policy.weeklyRestDay,
      dailyBasicHours: policy.dailyBasicHours,
      overtimeMultiplier: policy.overtimeMultiplier,
      restDayOvertimeEnabled: policy.restDayOvertimeEnabled,
      maxDailyOvertimeHours: policy.maxDailyOvertimeHours,
      shiftOverridePriority: policy.shiftOverridePriority,
    });
  } catch (error) { next(error); }
});

router.put("/", async (req, res, next) => {
  try {
    const update = factoryAttendanceUpdateInput.parse(req.body);
    if (update.scheduledAttendance && !update.sites.length) {
      return res.status(400).json({ message: "أضف موقع حضور واحدًا على الأقل قبل تفعيل الورديات." });
    }
    const normalizedSites = normalizeFactorySites(update.sites);
    const { configured, ...previous } = await readAttendancePolicy();
    const merged = {
      ...previous,
      ...update,
      sites: normalizedSites,
      geofenceEnabled: update.scheduledAttendance || previous.geofenceEnabled,
    };
    const value = attendancePolicyInput.parse(merged);
    const now = new Date();
    const actorId = req.user!.id;

    await db.transaction(async (tx) => {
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
    });

    res.json({
      scheduledAttendance: value.scheduledAttendance ?? false,
      sites: normalizedSites,
      gpsAccuracyThresholdMeters: value.gpsAccuracyThresholdMeters ?? previous.gpsAccuracyThresholdMeters,
      weeklyRestDay: value.weeklyRestDay ?? previous.weeklyRestDay,
      dailyBasicHours: value.dailyBasicHours ?? previous.dailyBasicHours,
      overtimeMultiplier: value.overtimeMultiplier ?? previous.overtimeMultiplier,
      restDayOvertimeEnabled: value.restDayOvertimeEnabled ?? previous.restDayOvertimeEnabled,
      maxDailyOvertimeHours: value.maxDailyOvertimeHours ?? previous.maxDailyOvertimeHours,
      shiftOverridePriority: value.shiftOverridePriority ?? previous.shiftOverridePriority,
    });
  } catch (error) { next(error); }
});

export default router;
