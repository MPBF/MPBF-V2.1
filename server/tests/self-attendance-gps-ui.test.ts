import { describe, expect, jest, test } from "@jest/globals";
import {
  AttendanceLocationError,
  buildGpsAccuracyCorrectionRequest,
  effectiveSessionGpsPolicy,
  evaluateGeofenceStatus,
  formatSessionGpsAccuracyBadge,
  locateAttendancePosition,
  resolvePolicyGeofenceSites,
  runAttendancePunch,
  type GeolocationLike,
  type LocateMessages,
} from "../../client/src/lib/self-attendance-gps";

function makeCoords(latitude: number, longitude: number, accuracy: number): GeolocationCoordinates {
  return {
    latitude,
    longitude,
    accuracy,
    altitude: null,
    altitudeAccuracy: null,
    heading: null,
    speed: null,
    toJSON() {
      return { latitude, longitude, accuracy };
    },
  };
}

function makePosition(coords: GeolocationCoordinates): GeolocationPosition {
  return {
    coords,
    timestamp: Date.now(),
    toJSON() {
      return { coords, timestamp: this.timestamp };
    },
  };
}

const arLocalized = (arabic: string, _english: string) => arabic;
const enLocalized = (_arabic: string, english: string) => english;

const arabicMessages: LocateMessages = {
  unsupported: "المتصفح لا يدعم تحديد الموقع.",
  permissionDenied: "يجب السماح بالوصول إلى الموقع.",
  timeout: "تعذر تحديد الموقع في الوقت المحدد.",
  unavailable: "تعذر تحديد الموقع.",
  missingAccuracy: "المتصفح لم يرسل دقة الموقع.",
  lowAccuracy: (measured) =>
    `لم تُسجّل الحركة لأن دقة قراءة جهازك ${measured} متر. جرّب قرب نافذة أو من هاتف داخل الموقع المعتمد ثم أعد المحاولة.`,
};

describe("Employee dashboard GPS accuracy UX (synthetic readings)", () => {
  test("displays the effective frozen session threshold instead of a later factory change, and hides badge for grandfathered sessions", () => {
    const frozenOpen = effectiveSessionGpsPolicy(
      { sessionStatus: "open", gpsAccuracyEnforced: true, gpsAccuracyThresholdMeters: 200 },
      { scheduledAttendance: false, geofenceEnabled: true, gpsAccuracyThresholdMeters: 100 },
    );
    expect(frozenOpen).toEqual({ enforceAccuracy: true, accuracyThresholdMeters: 200 });
    expect(formatSessionGpsAccuracyBadge(frozenOpen, true, String, arLocalized)).toBe("دقة GPS ≤ 200 م");
    expect(formatSessionGpsAccuracyBadge(frozenOpen, true, String, enLocalized)).toBe("GPS accuracy ≤ 200 m");

    const grandfatheredOpen = effectiveSessionGpsPolicy(
      { sessionStatus: "open", gpsAccuracyEnforced: false, gpsAccuracyThresholdMeters: 200 },
      { scheduledAttendance: true, geofenceEnabled: true, gpsAccuracyThresholdMeters: 100 },
    );
    expect(grandfatheredOpen).toEqual({ enforceAccuracy: false, accuracyThresholdMeters: 200 });
    expect(formatSessionGpsAccuracyBadge(grandfatheredOpen, true, String, arLocalized)).toBeNull();

    const newGeofencedDaily = effectiveSessionGpsPolicy(
      null,
      { scheduledAttendance: false, geofenceEnabled: true, gpsAccuracyThresholdMeters: 180 },
    );
    expect(newGeofencedDaily).toEqual({ enforceAccuracy: true, accuracyThresholdMeters: 180 });
    expect(formatSessionGpsAccuracyBadge(newGeofencedDaily, true, String, arLocalized)).toBe("دقة GPS ≤ 180 م");
  });

  test("attempts to improve a weak GPS reading via watchPosition and submits once accuracy meets the session threshold", async () => {
    let clearedWatchId: number | null = null;
    const geolocation: GeolocationLike = {
      getCurrentPosition: jest.fn<GeolocationLike["getCurrentPosition"]>((success) => {
        success(makePosition(makeCoords(24, 46, 450)));
      }),
      watchPosition: jest.fn<GeolocationLike["watchPosition"]>((success) => {
        setTimeout(() => success(makePosition(makeCoords(24, 46, 320))), 10);
        setTimeout(() => success(makePosition(makeCoords(24, 46, 140))), 20);
        return 77;
      }),
      clearWatch: jest.fn<GeolocationLike["clearWatch"]>((id) => {
        clearedWatchId = id;
      }),
    };

    const posted: Array<{ path: string; body: unknown }> = [];
    const actionTimes: Partial<Record<"check_in" | "check_out", string>> = {};
    const outcome = await runAttendancePunch({
      action: "check_in",
      currentSession: null,
      policy: { scheduledAttendance: false, geofenceEnabled: true, gpsAccuracyThresholdMeters: 200 },
      locate: (accuracyLimit) => locateAttendancePosition({
        geolocation,
        accuracyLimit,
        improveTimeoutMs: 200,
        messages: arabicMessages,
      }),
      post: async (path, body) => {
        posted.push({ path, body });
      },
      onSuccess: async () => {
        actionTimes.check_in = "2026-12-09T07:00:00.000Z";
      },
      localized: arLocalized,
      outsideGeofenceTitle: "تعذر تسجيل الحضور من هذا الموقع",
    });

    expect(outcome).toEqual({ ok: true, accuracyThreshold: 200 });
    expect(geolocation.watchPosition).toHaveBeenCalledTimes(1);
    expect(clearedWatchId).toBe(77);
    expect(posted).toEqual([{
      path: "/attendance",
      body: { action: "check_in", latitude: 24, longitude: 46, accuracy: 140 },
    }]);
    expect(actionTimes.check_in).toBe("2026-12-09T07:00:00.000Z");
  });

  test("rejected weak check-in or check-out shows the effective session threshold and never records a punch time", async () => {
    let clearedWatchId: number | null = null;
    const geolocation: GeolocationLike = {
      getCurrentPosition: jest.fn<GeolocationLike["getCurrentPosition"]>((success) => {
        success(makePosition(makeCoords(24, 46, 520)));
      }),
      watchPosition: jest.fn<GeolocationLike["watchPosition"]>((success) => {
        setTimeout(() => success(makePosition(makeCoords(24, 46, 260))), 10);
        return 91;
      }),
      clearWatch: jest.fn<GeolocationLike["clearWatch"]>((id) => {
        clearedWatchId = id;
      }),
    };

    const post = jest.fn(async () => ({ success: true }));
    const actionTimes: Partial<Record<"check_in" | "check_out", string>> = {
      check_in: "2026-12-09T07:00:00.000Z",
    };
    const onSuccess = jest.fn(async () => {
      actionTimes.check_out = "2026-12-09T15:00:00.000Z";
    });

    // Open session has frozen threshold 200m while factory later tightened to 100m.
    const outcome = await runAttendancePunch({
      action: "check_out",
      currentSession: { sessionStatus: "open", gpsAccuracyEnforced: true, gpsAccuracyThresholdMeters: 200 },
      policy: { scheduledAttendance: false, geofenceEnabled: true, gpsAccuracyThresholdMeters: 100 },
      locate: (accuracyLimit) => locateAttendancePosition({
        geolocation,
        accuracyLimit,
        improveTimeoutMs: 40,
        messages: arabicMessages,
      }),
      post,
      onSuccess,
      localized: arLocalized,
      outsideGeofenceTitle: "تعذر تسجيل الحضور من هذا الموقع",
    });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("LOW_LOCATION_ACCURACY");
      expect(outcome.accuracyThreshold).toBe(200);
      expect(outcome.measuredAccuracyMeters).toBe(260);
      expect(outcome.errorTitle).toBe("دقة الموقع المطلوبة 200 متر أو أفضل");
      expect(outcome.error).toContain("لم تُسجّل الحركة");
      expect(outcome.error).toContain("260");
    }
    expect(clearedWatchId).toBe(91);
    expect(post).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(actionTimes.check_out).toBeUndefined();

    // Server-side 403 LOW_LOCATION_ACCURACY also leaves actionTimes untouched and shows the effective threshold.
    const checkInTimes: Partial<Record<"check_in", string>> = {};
    const serverRejected = await runAttendancePunch({
      action: "check_in",
      currentSession: null,
      policy: { scheduledAttendance: false, geofenceEnabled: true, gpsAccuracyThresholdMeters: 180 },
      locate: async () => ({ latitude: 24, longitude: 46, accuracy: 250 }),
      post: async () => {
        throw new AttendanceLocationError("دقة الموقع المطلوبة 180 متر أو أفضل", 403, "LOW_LOCATION_ACCURACY");
      },
      onSuccess: async () => {
        checkInTimes.check_in = "2026-12-09T07:05:00.000Z";
      },
      localized: arLocalized,
      outsideGeofenceTitle: "تعذر تسجيل الحضور من هذا الموقع",
    });
    expect(serverRejected.ok).toBe(false);
    if (!serverRejected.ok) {
      expect(serverRejected.errorTitle).toBe("دقة الموقع المطلوبة 180 متر أو أفضل");
    }
    expect(checkInTimes.check_in).toBeUndefined();
  });

  test("grandfathered open daily session skips client accuracy blocking so checkout finishes with a weak reading", async () => {
    const geolocation: GeolocationLike = {
      getCurrentPosition: jest.fn<GeolocationLike["getCurrentPosition"]>((success) => {
        success(makePosition(makeCoords(24, 46, 500)));
      }),
      watchPosition: jest.fn<GeolocationLike["watchPosition"]>(() => 1),
      clearWatch: jest.fn<GeolocationLike["clearWatch"]>(),
    };
    const posted: unknown[] = [];
    const outcome = await runAttendancePunch({
      action: "check_out",
      currentSession: { sessionStatus: "open", gpsAccuracyEnforced: false, gpsAccuracyThresholdMeters: 200 },
      policy: { scheduledAttendance: true, geofenceEnabled: true, gpsAccuracyThresholdMeters: 50 },
      locate: (accuracyLimit) => locateAttendancePosition({
        geolocation,
        accuracyLimit,
        improveTimeoutMs: 40,
        messages: arabicMessages,
      }),
      post: async (_path, body) => {
        posted.push(body);
      },
      onSuccess: async () => {},
      localized: arLocalized,
      outsideGeofenceTitle: "تعذر تسجيل الحضور من هذا الموقع",
    });

    expect(outcome).toEqual({ ok: true, accuracyThreshold: 200 });
    expect(geolocation.watchPosition).not.toHaveBeenCalled();
    expect(posted).toEqual([{ action: "check_out", latitude: 24, longitude: 46, accuracy: 500 }]);
  });

  test("factory policy with gpsAccuracyEnforced=false skips accuracy blocking on new desktop check-ins", async () => {
    const disabledPolicy = effectiveSessionGpsPolicy(null, {
      scheduledAttendance: false,
      geofenceEnabled: true,
      gpsAccuracyEnforced: false,
      gpsAccuracyThresholdMeters: 300,
    });
    expect(disabledPolicy).toEqual({ enforceAccuracy: false, accuracyThresholdMeters: 300 });
    expect(formatSessionGpsAccuracyBadge(disabledPolicy, true, String, arLocalized)).toBeNull();

    const geolocation: GeolocationLike = {
      getCurrentPosition: jest.fn<GeolocationLike["getCurrentPosition"]>((success) => {
        success(makePosition(makeCoords(24, 46, 20_000)));
      }),
      watchPosition: jest.fn<GeolocationLike["watchPosition"]>(() => 1),
      clearWatch: jest.fn<GeolocationLike["clearWatch"]>(),
    };
    const posted: unknown[] = [];
    const outcome = await runAttendancePunch({
      action: "check_in",
      currentSession: null,
      policy: {
        scheduledAttendance: false,
        geofenceEnabled: true,
        gpsAccuracyEnforced: false,
        gpsAccuracyThresholdMeters: 300,
      },
      locate: (accuracyLimit) => locateAttendancePosition({
        geolocation,
        accuracyLimit,
        improveTimeoutMs: 40,
        messages: arabicMessages,
      }),
      post: async (_path, body) => {
        posted.push(body);
      },
      onSuccess: async () => {},
      localized: arLocalized,
      outsideGeofenceTitle: "تعذر تسجيل الحضور من هذا الموقع",
    });

    expect(outcome).toEqual({ ok: true, accuracyThreshold: 300 });
    expect(geolocation.watchPosition).not.toHaveBeenCalled();
    expect(posted).toEqual([{ action: "check_in", latitude: 24, longitude: 46, accuracy: 20_000 }]);
  });

  test("builds bilingual HR administrative correction drafts on low GPS accuracy without inventing any punch time", () => {
    const arDraft = buildGpsAccuracyCorrectionRequest({
      action: "check_out",
      accuracyThresholdMeters: 200,
      measuredAccuracyMeters: 260,
      formatMeters: String,
      localized: arLocalized,
    });
    expect(arDraft.type).toBe("other");
    expect(arDraft.leave_start_date).toBe("");
    expect(arDraft.leave_end_date).toBe("");
    expect(arDraft.title).toContain("تسجيل الانصراف");
    expect(arDraft.title).toContain("GPS");
    expect(arDraft.details).toContain("260");
    expect(arDraft.details).toContain("200");
    expect(arDraft.details).toContain("لم يُسجّل أي وقت للحركة المرفوضة");
    expect(arDraft.details).not.toMatch(/\b\d{1,2}:\d{2}\b/);

    const enDraft = buildGpsAccuracyCorrectionRequest({
      action: "check_in",
      accuracyThresholdMeters: 150,
      measuredAccuracyMeters: 310,
      formatMeters: String,
      localized: enLocalized,
    });
    expect(enDraft.type).toBe("other");
    expect(enDraft.title).toContain("check-in");
    expect(enDraft.title).toContain("low GPS accuracy");
    expect(enDraft.details).toContain("310 m");
    expect(enDraft.details).toContain("150 m");
    expect(enDraft.details).toContain("No movement time was recorded");
    expect(enDraft.details).not.toMatch(/\b\d{1,2}:\d{2}\b/);
    // Strict English check: no Arabic characters in English draft
    expect(enDraft.title).not.toMatch(/[\u0600-\u06FF]/);
    expect(enDraft.details).not.toMatch(/[\u0600-\u06FF]/);

    // Server-rejected fallback without measured accuracy still produces a complete draft.
    const serverFallbackDraft = buildGpsAccuracyCorrectionRequest({
      action: "break_end",
      accuracyThresholdMeters: 180,
      formatMeters: String,
      localized: arLocalized,
    });
    expect(serverFallbackDraft.type).toBe("other");
    expect(serverFallbackDraft.details).toContain("180");
    expect(serverFallbackDraft.details).toContain("لم يُسجّل أي وقت للحركة المرفوضة");
    expect(serverFallbackDraft.details).not.toMatch(/\b\d{1,2}:\d{2}\b/);
  });

  test("evaluates live geofence indicator status for sites inside and outside range", () => {
    const sites = resolvePolicyGeofenceSites({
      sites: [{ id: "site-1", name: "MODERN", latitude: 26.453645, longitude: 50.048631, radiusMeters: 300 }],
      centerLat: null,
      centerLng: null,
      radiusMeters: 300,
    });
    expect(sites).toHaveLength(1);

    const inside = evaluateGeofenceStatus({ latitude: 26.4539, longitude: 50.0487 }, sites);
    expect(inside).toEqual({ inRange: true, siteName: "MODERN", distanceMeters: expect.any(Number) });
    expect(inside!.distanceMeters).toBeLessThanOrEqual(300);

    const outside = evaluateGeofenceStatus({ latitude: 26.48, longitude: 50.08 }, sites);
    expect(outside).toEqual({ inRange: false, siteName: "MODERN", distanceMeters: expect.any(Number) });
    expect(outside!.distanceMeters).toBeGreaterThan(300);

    const legacySites = resolvePolicyGeofenceSites({
      sites: [],
      centerLat: 26.453645,
      centerLng: 50.048631,
      radiusMeters: 250,
    });
    expect(legacySites).toHaveLength(1);
    expect(evaluateGeofenceStatus({ latitude: 26.453645, longitude: 50.048631 }, legacySites)?.inRange).toBe(true);
  });

  test("skips GPS lookup and posts directly when geofence restriction is disabled in Factory Settings", async () => {
    const locate = jest.fn(async () => {
      throw new Error("should not call locate when geofence is disabled");
    });
    const post = jest.fn(async (_path: string, _body: unknown) => ({ ok: true }));
    const onSuccess = jest.fn(async () => {});

    const outcome = await runAttendancePunch({
      action: "check_in",
      currentSession: null,
      policy: {
        scheduledAttendance: true,
        geofenceEnabled: false,
        gpsAccuracyEnforced: true,
        gpsAccuracyThresholdMeters: 300,
      },
      locate,
      post,
      onSuccess,
      localized: arLocalized,
      outsideGeofenceTitle: "موقعك خارج النطاق",
    });

    expect(outcome.ok).toBe(true);
    expect(locate).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith("/attendance", { action: "check_in" });
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });
});
