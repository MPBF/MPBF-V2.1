import type { AttendanceBreakMode } from "../shared/attendance-calculation";

export type ShiftDefinition = {
  id: string;
  nameAr?: string;
  nameEn?: string;
  startTime: string;
  endTime: string;
  nextDayCheckinTime?: string;
  earlyCheckinMinutes: number;
  lateCheckinMinutes?: number;
  lateCheckoutMinutes: number;
  breakMinutes?: number;
  breakWindowStart?: string | null;
  breakWindowEnd?: string | null;
  cutoffTime?: string | null;
  expectedCheckoutTime?: string | null;
  breakMode?: AttendanceBreakMode;
  overtimeEnabled?: boolean;
  overtimeMaxMinutes?: number | null;
  overtimeMultiplier?: number | null;
  allowedSiteIds?: string[] | null;
  geofenceEnabled: boolean;
  geofenceCenterLat?: number;
  geofenceCenterLng?: number;
  geofenceRadiusMeters?: number;
};

export type ActiveShift = {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  geofenceStatus: "enabled" | "disabled" | "invalid";
  radiusMeters: number | null;
};

export type ShiftWindow = { start: Date; end: Date };
export type ShiftOccurrence = ShiftWindow & {
  shiftStartAt: Date;
  shiftEndAt: Date;
  shiftDate: string;
  expectedMinutes: number;
};

type ValidGeofence = {
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
};

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseTimeMinutes(value: string): number | null {
  const match = String(value || "").trim().match(TIME_PATTERN);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function currentShiftOccurrence(shift: ShiftDefinition, now = new Date()): ShiftOccurrence | null {
  const startMinutes = parseTimeMinutes(shift.startTime);
  const endMinutes = parseTimeMinutes(shift.endTime);
  if (startMinutes === null || endMinutes === null || startMinutes === endMinutes) return null;
  const riyadhOffset = 3 * 60 * 60 * 1000;
  const localNow = new Date(now.getTime() + riyadhOffset);
  const year = localNow.getUTCFullYear();
  const month = localNow.getUTCMonth();
  const day = localNow.getUTCDate();
  const overnight = endMinutes <= startMinutes;
  for (const dayOffset of [0, -1, 1]) {
    const localMidnightUtc = Date.UTC(year, month, day + dayOffset);
    const shiftStartAt = new Date(localMidnightUtc + startMinutes * 60_000 - riyadhOffset);
    const shiftEndAt = new Date(localMidnightUtc + (endMinutes + (overnight ? 1440 : 0)) * 60_000 - riyadhOffset);
    const start = new Date(shiftStartAt.getTime() - shift.earlyCheckinMinutes * 60_000);
    const end = new Date(shiftEndAt.getTime() + shift.lateCheckoutMinutes * 60_000);
    if (now >= start && now <= end) {
      const localDate = new Date(localMidnightUtc);
      const shiftDate = `${localDate.getUTCFullYear()}-${String(localDate.getUTCMonth() + 1).padStart(2, "0")}-${String(localDate.getUTCDate()).padStart(2, "0")}`;
      return {
        start,
        end,
        shiftStartAt,
        shiftEndAt,
        shiftDate,
        expectedMinutes: Math.max(0, Math.round((shiftEndAt.getTime() - shiftStartAt.getTime()) / 60_000) - (shift.breakMinutes ?? 0)),
      };
    }
  }
  return null;
}

export function validGeofence(shift: ShiftDefinition): ValidGeofence | null {
  const { geofenceCenterLat: lat, geofenceCenterLng: lng, geofenceRadiusMeters: radius } = shift;
  if (lat === undefined || lat < -90 || lat > 90) return null;
  if (lng === undefined || lng < -180 || lng > 180) return null;
  if (radius === undefined || radius < 20 || radius > 5000) return null;
  return { centerLat: lat, centerLng: lng, radiusMeters: radius };
}

export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRadians = (value: number) => (value * Math.PI) / 180;
  const earthRadius = 6_371_000;
  const latitudeDifference = toRadians(lat2 - lat1);
  const longitudeDifference = toRadians(lng2 - lng1);
  const a =
    Math.sin(latitudeDifference / 2) ** 2
    + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2))
    * Math.sin(longitudeDifference / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
