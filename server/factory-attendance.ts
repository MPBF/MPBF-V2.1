import { system_settings } from "@shared/schema";
import { Router } from "express";
import { z } from "zod";
import { requireAnyPermission } from "./auth";
import { ATTENDANCE_POLICY_KEY, attendancePolicyInput, readAttendancePolicy, siteInput } from "./attendance-policy";
import { db } from "./db";

const router = Router();
router.use(requireAnyPermission("manage_settings", "admin"));

router.get("/", async (_req, res, next) => {
  try {
    const policy = await readAttendancePolicy();
    res.set("Cache-Control", "private, no-store");
    res.json({ scheduledAttendance: policy.scheduledAttendance ?? false, sites: policy.sites?.length ? policy.sites :
      policy.centerLat === null || policy.centerLng === null ? [] : [
        { name: "الموقع الحالي", latitude: policy.centerLat, longitude: policy.centerLng, radiusMeters: policy.radiusMeters },
      ] });
  } catch (error) { next(error); }
});

router.put("/", async (req, res, next) => {
  try {
    const update = z.object({ sites: z.array(siteInput).max(30), scheduledAttendance: z.boolean() }).strict().parse(req.body);
    if (update.scheduledAttendance && !update.sites.length)
      return res.status(400).json({ message: "أضف موقع حضور واحدًا على الأقل قبل تفعيل الورديات." });
    const { configured, ...previous } = await readAttendancePolicy();
    const value = attendancePolicyInput.parse({ ...previous, ...update,
      geofenceEnabled: update.scheduledAttendance || previous.geofenceEnabled });
    const metadata = { updated_by: req.user!.id, updated_at: new Date(), setting_value: JSON.stringify(value) };
    await db.insert(system_settings).values({ setting_key: ATTENDANCE_POLICY_KEY, ...metadata })
      .onConflictDoUpdate({ target: system_settings.setting_key, set: metadata });
    res.json(update);
  } catch (error) { next(error); }
});
export default router;
