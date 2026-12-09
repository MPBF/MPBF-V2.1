import { ATTENDANCE_LOCATION_MAX_ACCURACY } from "@shared/attendance-calculation";

export type AttendanceGpsSession = {
  sessionStatus?: "open" | "completed" | "missing_checkout";
  gpsAccuracyEnforced?: boolean;
  gpsAccuracyThresholdMeters?: number;
};

export type AttendanceGpsPolicy = {
  scheduledAttendance?: boolean;
  geofenceEnabled?: boolean;
  gpsAccuracyThresholdMeters?: number;
};

export type EffectiveSessionGpsPolicy = {
  enforceAccuracy: boolean;
  accuracyThresholdMeters: number;
};

export function effectiveSessionGpsPolicy(
  currentSession: AttendanceGpsSession | null | undefined,
  policy: AttendanceGpsPolicy | null | undefined,
): EffectiveSessionGpsPolicy {
  const openSession = currentSession?.sessionStatus === "open" ? currentSession : null;
  const accuracyThresholdMeters =
    openSession?.gpsAccuracyThresholdMeters
    ?? policy?.gpsAccuracyThresholdMeters
    ?? ATTENDANCE_LOCATION_MAX_ACCURACY;
  const enforceAccuracy = openSession?.gpsAccuracyEnforced !== undefined
    ? openSession.gpsAccuracyEnforced
    : Boolean(policy?.scheduledAttendance || policy?.geofenceEnabled);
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

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "AttendanceLocationError";
    this.status = status;
    this.code = code;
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
  const first = await new Promise<GeolocationCoordinates>((resolve, reject) => {
    geolocation.getCurrentPosition(
      ({ coords }) => resolve(coords),
      (error) => reject(new Error(
        error.code === 1 ? messages.permissionDenied
          : error.code === 3 ? messages.timeout
            : messages.unavailable,
      )),
      geoOptions,
    );
  });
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
    throw new AttendanceLocationError(
      messages.lowAccuracy(Math.ceil(best.accuracy)),
      403,
      "LOW_LOCATION_ACCURACY",
    );
  }
  return { latitude: best.latitude, longitude: best.longitude, accuracy: best.accuracy };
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
  post: (path: string, body: { action: TAction; latitude: number; longitude: number; accuracy: number }) => Promise<unknown>;
  onSuccess: () => Promise<void>;
  localized: (arabic: string, english: string) => string;
  outsideGeofenceTitle: string;
}): Promise<{ ok: true; accuracyThreshold: number } | { ok: false; error: string; errorTitle: string; code?: string; accuracyThreshold: number }> {
  const effective = effectiveSessionGpsPolicy(options.currentSession, options.policy);
  try {
    const location = await options.locate(effective.enforceAccuracy ? effective.accuracyThresholdMeters : undefined);
    await options.post("/attendance", { action: options.action, ...location });
    await options.onSuccess();
    return { ok: true, accuracyThreshold: effective.accuracyThresholdMeters };
  } catch (cause) {
    const apiError = cause as { message?: string; code?: string };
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
    };
  }
}

