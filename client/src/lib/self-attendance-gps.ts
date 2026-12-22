import { ATTENDANCE_LOCATION_MAX_ACCURACY } from "@shared/attendance-calculation";

export type GeofenceSite = {
  id?: string;
  name?: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
};

export type GeofenceEvaluation = {
  inRange: boolean;
  siteName: string | null;
  distanceMeters: number;
};

export function geofenceDistanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function resolvePolicyGeofenceSites(policy: {
  sites?: ReadonlyArray<Partial<GeofenceSite>>;
  centerLat?: number | null;
  centerLng?: number | null;
  radiusMeters?: number | null;
} | null | undefined): GeofenceSite[] {
  if (!policy) return [];
  const validSites = (policy.sites ?? []).filter(
    (site): site is GeofenceSite =>
      typeof site.latitude === "number" && Number.isFinite(site.latitude)
      && typeof site.longitude === "number" && Number.isFinite(site.longitude)
      && typeof site.radiusMeters === "number" && Number.isFinite(site.radiusMeters) && site.radiusMeters > 0,
  );
  if (validSites.length) return validSites;
  if (
    typeof policy.centerLat === "number" && Number.isFinite(policy.centerLat)
    && typeof policy.centerLng === "number" && Number.isFinite(policy.centerLng)
    && typeof policy.radiusMeters === "number" && Number.isFinite(policy.radiusMeters) && policy.radiusMeters > 0
  ) {
    return [{ latitude: policy.centerLat, longitude: policy.centerLng, radiusMeters: policy.radiusMeters }];
  }
  return [];
}

export function evaluateGeofenceStatus(
  coords: { latitude: number; longitude: number },
  sites: ReadonlyArray<GeofenceSite>,
): GeofenceEvaluation | null {
  if (!sites.length || !Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude)) return null;
  let nearestInside: { site: GeofenceSite; distance: number } | null = null;
  let nearestOverall: { site: GeofenceSite; distance: number } | null = null;
  for (const site of sites) {
    const dist = geofenceDistanceMeters(coords.latitude, coords.longitude, site.latitude, site.longitude);
    if (!nearestOverall || dist < nearestOverall.distance) {
      nearestOverall = { site, distance: dist };
    }
    if (dist <= site.radiusMeters && (!nearestInside || dist < nearestInside.distance)) {
      nearestInside = { site, distance: dist };
    }
  }
  if (nearestInside) {
    return {
      inRange: true,
      siteName: nearestInside.site.name ?? null,
      distanceMeters: Math.round(nearestInside.distance),
    };
  }
  if (!nearestOverall) return null;
  return {
    inRange: false,
    siteName: nearestOverall.site.name ?? null,
    distanceMeters: Math.round(nearestOverall.distance),
  };
}

export type AttendanceGpsSession = {
  sessionStatus?: "open" | "completed" | "missing_checkout";
  geofenceEnabled?: boolean;
  gpsAccuracyEnforced?: boolean;
  gpsAccuracyThresholdMeters?: number;
};

export type AttendanceGpsPolicy = {
  scheduledAttendance?: boolean;
  geofenceEnabled?: boolean;
  gpsAccuracyEnforced?: boolean;
  gpsAccuracyThresholdMeters?: number;
};

export type EffectiveSessionGpsPolicy = {
  enforceAccuracy: boolean;
  accuracyThresholdMeters: number;
};

export function effectiveSessionGeofenceRequired(
  currentSession: AttendanceGpsSession | null | undefined,
  policy: AttendanceGpsPolicy | null | undefined,
): boolean {
  const openSession = currentSession?.sessionStatus === "open" ? currentSession : null;
  if (typeof openSession?.geofenceEnabled === "boolean") return openSession.geofenceEnabled;
  return policy?.geofenceEnabled !== false;
}

export function effectiveSessionGpsPolicy(
  currentSession: AttendanceGpsSession | null | undefined,
  policy: AttendanceGpsPolicy | null | undefined,
): EffectiveSessionGpsPolicy {
  const openSession = currentSession?.sessionStatus === "open" ? currentSession : null;
  const accuracyThresholdMeters =
    openSession?.gpsAccuracyThresholdMeters
    ?? policy?.gpsAccuracyThresholdMeters
    ?? ATTENDANCE_LOCATION_MAX_ACCURACY;
  const geofenceRequired = effectiveSessionGeofenceRequired(currentSession, policy);
  const enforceAccuracy = openSession?.gpsAccuracyEnforced !== undefined
    ? openSession.gpsAccuracyEnforced
    : (policy?.gpsAccuracyEnforced ?? true) && geofenceRequired;
  return { enforceAccuracy, accuracyThresholdMeters };
}

export type GeolocationLike = Pick<Geolocation, "getCurrentPosition" | "watchPosition" | "clearWatch">;

export type LocateMessages = {
  unsupported: string;
  permissionDenied: string;
  timeout: string;
  unavailable: string;
  missingAccuracy: string;
  lowAccuracy: (measuredMeters: number) => string;
};

export class AttendanceLocationError extends Error {
  status: number;
  code?: string;
  measuredAccuracyMeters?: number;

  constructor(message: string, status: number, code?: string, measuredAccuracyMeters?: number) {
    super(message);
    this.name = "AttendanceLocationError";
    this.status = status;
    this.code = code;
    this.measuredAccuracyMeters = measuredAccuracyMeters;
  }
}

export async function locateAttendancePosition(options: {
  geolocation: GeolocationLike | undefined;
  accuracyLimit?: number;
  improveTimeoutMs?: number;
  messages: LocateMessages;
}): Promise<{ latitude: number; longitude: number; accuracy: number }> {
  const { geolocation, accuracyLimit, improveTimeoutMs = 10_000, messages } = options;
  if (!geolocation) throw new Error(messages.unsupported);
  const geoOptions: PositionOptions = { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 };
  const readOnce = () => new Promise<GeolocationCoordinates>((resolve, reject) => {
    let settled = false;
    // Safety net: mobile browsers resuming from background sometimes fail to invoke
    // either geolocation callback, which would otherwise lock the attendance buttons.
    const guard = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(messages.timeout));
    }, 17_000);
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      fn();
    };
    geolocation.getCurrentPosition(
      ({ coords }) => done(() => resolve(coords)),
      (error) => done(() => reject(Object.assign(new Error(
        error.code === 1 ? messages.permissionDenied
          : error.code === 3 ? messages.timeout
            : messages.unavailable,
      ), { geoCode: error.code }))),
      geoOptions,
    );
  });
  let first: GeolocationCoordinates;
  try {
    first = await readOnce();
  } catch (err) {
    // One quick retry on transient POSITION_UNAVAILABLE right after mobile tab resume.
    if ((err as { geoCode?: number })?.geoCode === 2) {
      await new Promise((r) => setTimeout(r, 600));
      first = await readOnce();
    } else {
      throw err;
    }
  }
  const validAccuracy = (value: number) => Number.isFinite(value) && value >= 0;
  let best = first;
  if (
    accuracyLimit !== undefined
    && (!validAccuracy(first.accuracy) || first.accuracy > accuracyLimit)
    && typeof geolocation.watchPosition === "function"
  ) {
    best = await new Promise<GeolocationCoordinates>((resolve) => {
      let watchId: number | undefined;
      let settled = false;
      let current = first;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (watchId !== undefined) geolocation.clearWatch(watchId);
        resolve(current);
      };
      const timer = setTimeout(finish, improveTimeoutMs);
      watchId = geolocation.watchPosition(
        ({ coords }) => {
          if (!validAccuracy(coords.accuracy)) return;
          if (!validAccuracy(current.accuracy) || coords.accuracy < current.accuracy) current = coords;
          if (coords.accuracy <= accuracyLimit) finish();
        },
        finish,
        geoOptions,
      );
      if (settled) geolocation.clearWatch(watchId);
    });
  }
  if (!validAccuracy(best.accuracy)) {
    throw new Error(messages.missingAccuracy);
  }
  if (accuracyLimit !== undefined && best.accuracy > accuracyLimit) {
    const measuredMeters = Math.ceil(best.accuracy);
    throw new AttendanceLocationError(
      messages.lowAccuracy(measuredMeters),
      403,
      "LOW_LOCATION_ACCURACY",
      measuredMeters,
    );
  }
  return { latitude: best.latitude, longitude: best.longitude, accuracy: best.accuracy };
}

export type AttendanceCorrectionAction = "check_in" | "break_start" | "break_end" | "check_out";

export type GpsAccuracyCorrectionDraft = {
  type: "other";
  title: string;
  details: string;
  leave_start_date: "";
  leave_end_date: "";
};

const correctionActionLabels: Record<AttendanceCorrectionAction, { ar: string; en: string }> = {
  check_in: { ar: "تسجيل الحضور", en: "check-in" },
  break_start: { ar: "بدء الاستراحة", en: "break start" },
  break_end: { ar: "استكمال العمل", en: "break end" },
  check_out: { ar: "تسجيل الانصراف", en: "check-out" },
};

export function buildGpsAccuracyCorrectionRequest(options: {
  action: AttendanceCorrectionAction;
  accuracyThresholdMeters: number;
  measuredAccuracyMeters?: number;
  formatMeters: (value: number) => string;
  localized: (arabic: string, english: string) => string;
}): GpsAccuracyCorrectionDraft {
  const actionLabel = correctionActionLabels[options.action];
  const threshold = options.formatMeters(options.accuracyThresholdMeters);
  const hasMeasured = typeof options.measuredAccuracyMeters === "number"
    && Number.isFinite(options.measuredAccuracyMeters)
    && options.measuredAccuracyMeters >= 0;
  const measured = hasMeasured ? options.formatMeters(Math.ceil(options.measuredAccuracyMeters!)) : null;

  return {
    type: "other",
    title: options.localized(
      `طلب تصحيح إداري — تعذر ${actionLabel.ar} بسبب ضعف دقة GPS`,
      `HR attendance correction — ${actionLabel.en} rejected due to low GPS accuracy`,
    ),
    details: measured
      ? options.localized(
        `تعذر ${actionLabel.ar} بسبب ضعف دقة GPS (قراءة الجهاز ${measured} متر، والحد المطلوب ${threshold} متر أو أفضل) رغم محاولة تحسين الإشارة. لم يُسجّل أي وقت للحركة المرفوضة، وأرجو مراجعة الحالة ومعالجة التصحيح الإداري.`,
        `Unable to record ${actionLabel.en} due to low GPS accuracy (device reported ${measured} m; required ${threshold} m or better) despite retrying. No movement time was recorded; please review and process an administrative correction.`,
      )
      : options.localized(
        `تعذر ${actionLabel.ar} بسبب ضعف دقة GPS (الحد المطلوب ${threshold} متر أو أفضل) رغم محاولة تحسين الإشارة. لم يُسجّل أي وقت للحركة المرفوضة، وأرجو مراجعة الحالة ومعالجة التصحيح الإداري.`,
        `Unable to record ${actionLabel.en} due to low GPS accuracy (required ${threshold} m or better) despite retrying. No movement time was recorded; please review and process an administrative correction.`,
      ),
    leave_start_date: "",
    leave_end_date: "",
  };
}

export function formatSessionGpsAccuracyBadge(
  effective: EffectiveSessionGpsPolicy,
  geofenceConfigured: boolean,
  formatMeters: (value: number) => string,
  localized: (arabic: string, english: string) => string,
): string | null {
  if (!geofenceConfigured || !effective.enforceAccuracy) return null;
  const formatted = formatMeters(effective.accuracyThresholdMeters);
  return localized(`دقة GPS ≤ ${formatted} م`, `GPS accuracy ≤ ${formatted} m`);
}

export function formatLowAccuracyErrorTitle(
  accuracyThreshold: number,
  localized: (arabic: string, english: string) => string,
): string {
  return localized(
    `دقة الموقع المطلوبة ${accuracyThreshold} متر أو أفضل`,
    `Location accuracy of ${accuracyThreshold} m or better is required`,
  );
}

export async function runAttendancePunch<TAction extends string>(options: {
  action: TAction;
  currentSession: AttendanceGpsSession | null | undefined;
  policy: AttendanceGpsPolicy | null | undefined;
  locate: (accuracyLimit?: number) => Promise<{ latitude: number; longitude: number; accuracy: number }>;
  post: (path: string, body: { action: TAction; latitude?: number; longitude?: number; accuracy?: number }) => Promise<unknown>;
  onSuccess: () => Promise<void>;
  localized: (arabic: string, english: string) => string;
  outsideGeofenceTitle: string;
}): Promise<
  | { ok: true; accuracyThreshold: number }
  | { ok: false; error: string; errorTitle: string; code?: string; accuracyThreshold: number; measuredAccuracyMeters?: number }
> {
  const geofenceRequired = effectiveSessionGeofenceRequired(options.currentSession, options.policy);
  const effective = effectiveSessionGpsPolicy(options.currentSession, options.policy);
  try {
    if (!geofenceRequired) {
      await options.post("/attendance", { action: options.action });
    } else {
      const location = await options.locate(effective.enforceAccuracy ? effective.accuracyThresholdMeters : undefined);
      await options.post("/attendance", { action: options.action, ...location });
    }
    await options.onSuccess();
    return { ok: true, accuracyThreshold: effective.accuracyThresholdMeters };
  } catch (cause) {
    const apiError = cause as { message?: string; code?: string; measuredAccuracyMeters?: number };
    let errorTitle = "";
    if (apiError.code === "LOW_LOCATION_ACCURACY") {
      errorTitle = formatLowAccuracyErrorTitle(effective.accuracyThresholdMeters, options.localized);
    } else if (apiError.code === "OUTSIDE_GEOFENCE") {
      errorTitle = options.outsideGeofenceTitle;
    } else if (apiError.code === "INVALID_GEOFENCE") {
      errorTitle = options.localized("إعداد الموقع المعتمد غير مكتمل", "Approved site configuration is incomplete");
    }
    return {
      ok: false,
      error: apiError.message || "",
      errorTitle,
      code: apiError.code,
      accuracyThreshold: effective.accuracyThresholdMeters,
      ...(typeof apiError.measuredAccuracyMeters === "number"
        ? { measuredAccuracyMeters: apiError.measuredAccuracyMeters }
        : {}),
    };
  }
}

