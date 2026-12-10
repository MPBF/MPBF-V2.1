/** Central session accounting. All durations are minutes, timestamps are instants. */
import type {
  OfficialHolidayType,
  OfficialHolidayWorkedRule,
  OvertimeSource,
} from "./official-holidays";

export type AttendanceBreakMode = "paid_within_limit" | "unpaid_deducted" | "fixed_deducted";

export type AttendanceSiteSnapshot = {
  id?: string;
  name?: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
};

export type AttendancePolicy = {
  maxSessionMinutes: number;
  basicWindowMinutes: number;
  basicBreakMinutes: number;
  creditRule?: "eight_hours";
  breakMode?: AttendanceBreakMode;
  overtimeEnabled?: boolean;
  overtimeMaxMinutes?: number;
  overtimeMultiplier?: number;
  cutoffAt?: string;
  geofenceEnabled?: boolean;
  gpsAccuracyThresholdMeters?: number;
  gpsAccuracyEnforced?: boolean;
  allowedSites?: AttendanceSiteSnapshot[];
  shiftLocation?: { latitude: number; longitude: number; radiusMeters: number };
  creditStartAt?: string;
  weeklyRest?: boolean;
  officialHoliday?: boolean;
  officialHolidayNameAr?: string;
  officialHolidayNameEn?: string;
  officialHolidayType?: OfficialHolidayType;
  officialHolidayWorkedRule?: OfficialHolidayWorkedRule;
  breakStartAt?: string;
  breakEndAt?: string;
  checkoutStartAt?: string;
};

export const ATTENDANCE_LOCATION_MAX_ACCURACY = 300;

export const LEGACY_ATTENDANCE_MAX_MINUTES = 24 * 60;

export const DEFAULT_ATTENDANCE_POLICY: Readonly<AttendancePolicy> = Object.freeze({
  maxSessionMinutes: 15 * 60,
  basicWindowMinutes: 8 * 60,
  basicBreakMinutes: 60,
});

export type SessionMovement = { action: string; at: Date | string; id?: number };
export type SessionCalculation = {
  accountingDay: string;
  friday: boolean;
  officialHoliday: boolean;
  overtimeSource: OvertimeSource | null;
  state: "open" | "missing_checkout" | "completed" | "invalid";
  elapsedMinutes: number;
  actualBreakMinutes: number;
  basicMinutes: number | null;
  overtimeMinutes: number | null;
  payableMinutes: number | null;
  basicTargetMinutes: number;
  shortfallMinutes: number | null;
};

export function attendanceDay(at: Date | string): string {
  const time = new Date(at).getTime();
  if (!Number.isFinite(time)) throw new Error("Invalid attendance timestamp");
  return new Date(time + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function isAttendanceRestDay(day: string, weekday = 5): boolean {
  return new Date(`${day}T12:00:00+03:00`).getUTCDay() === weekday;
}

export function validAttendancePolicy(policy: AttendancePolicy): boolean {
  return [policy.maxSessionMinutes, policy.basicWindowMinutes, policy.basicBreakMinutes]
    .every(value => Number.isSafeInteger(value) && value >= 0) &&
    policy.maxSessionMinutes > (policy.creditRule === "eight_hours" ? 0 : policy.basicWindowMinutes) &&
    policy.maxSessionMinutes <= 24 * 60 &&
    policy.basicWindowMinutes > policy.basicBreakMinutes;
}

/** Inclusive checkout deadline; expiry is strictly later than the maximum. */
export function attendanceDeadline(checkIn: Date | string, policy: AttendancePolicy = DEFAULT_ATTENDANCE_POLICY): Date {
  return new Date(new Date(checkIn).getTime() + policy.maxSessionMinutes * 60_000);
}

/** Accounting allocation, not the chronological placement of the break. */
export function sessionEntitlement(
  elapsedMinutes: number,
  actualBreakMinutes: number,
  friday: boolean,
  policy: AttendancePolicy = DEFAULT_ATTENDANCE_POLICY,
  basicBreakCreditLimit = policy.basicBreakMinutes,
  officialHoliday = policy.officialHoliday === true,
) {
  if (!validAttendancePolicy(policy) || !Number.isFinite(elapsedMinutes) ||
      !Number.isFinite(actualBreakMinutes) || elapsedMinutes < 0 || actualBreakMinutes < 0 ||
      actualBreakMinutes > elapsedMinutes || elapsedMinutes > policy.maxSessionMinutes)
    throw new Error("Invalid attendance duration");
  const isOffDay = friday || officialHoliday;
  if (policy.creditRule === "eight_hours") {
    const basicTargetMinutes = isOffDay ? 0 : policy.basicWindowMinutes || 480;
    const mode = policy.breakMode ?? "paid_within_limit";
    let breakDeduction: number;
    if (isOffDay || mode === "unpaid_deducted") {
      breakDeduction = actualBreakMinutes;
    } else if (mode === "fixed_deducted") {
      breakDeduction = elapsedMinutes < basicTargetMinutes
        ? actualBreakMinutes
        : Math.max(policy.basicBreakMinutes, actualBreakMinutes);
    } else {
      breakDeduction = Math.max(0, actualBreakMinutes - basicBreakCreditLimit);
    }
    const rawPayable = Math.max(0, elapsedMinutes - breakDeduction);
    const basicMinutes = Math.min(basicTargetMinutes, rawPayable);
    let overtimeMinutes = Math.max(0, rawPayable - basicMinutes);
    if (policy.overtimeEnabled === false) overtimeMinutes = 0;
    else if (!officialHoliday && policy.overtimeMaxMinutes !== undefined && policy.overtimeMaxMinutes >= 0) {
      overtimeMinutes = Math.min(overtimeMinutes, policy.overtimeMaxMinutes);
    }
    return {
      basicMinutes,
      overtimeMinutes,
      payableMinutes: basicMinutes + overtimeMinutes,
      basicTargetMinutes,
      shortfallMinutes: Math.max(0, basicTargetMinutes - basicMinutes),
    };
  }
  const basicTargetMinutes = isOffDay ? 0 : policy.basicWindowMinutes - policy.basicBreakMinutes;
  const payableMinutes = Math.max(0, elapsedMinutes - (
    isOffDay || elapsedMinutes < policy.basicWindowMinutes
      ? actualBreakMinutes : Math.max(policy.basicBreakMinutes, actualBreakMinutes)
  ));
  const basicMinutes = isOffDay ? 0 : Math.min(basicTargetMinutes, payableMinutes);
  const overtimeMinutes = isOffDay ? payableMinutes : Math.min(
    Math.max(0, elapsedMinutes - policy.basicWindowMinutes),
    Math.max(0, payableMinutes - basicTargetMinutes),
  );
  return {
    basicMinutes, overtimeMinutes, payableMinutes: basicMinutes + overtimeMinutes,
    basicTargetMinutes, shortfallMinutes: Math.max(0, basicTargetMinutes - basicMinutes),
  };
}

function resolveOvertimeSource(
  overtimeMinutes: number,
  friday: boolean,
  officialHoliday: boolean,
): OvertimeSource | null {
  if (overtimeMinutes <= 0) return null;
  if (friday && officialHoliday) return "weekly_rest_and_holiday";
  if (officialHoliday) return "official_holiday";
  if (friday) return "weekly_rest";
  return "regular";
}

/** Validate one complete movement chain. Unverified sessions never earn final hours. */
export function calculateAttendanceSession(
  movements: SessionMovement[],
  now: Date = new Date(),
  policy: AttendancePolicy = DEFAULT_ATTENDANCE_POLICY,
  administrativelyClosed = false,
): SessionCalculation {
  return calculateTimeline(movements, now, policy, administrativelyClosed);
}

export function calculateLegacyAttendanceSession(
  movements: SessionMovement[], now: Date, expectedMinutes: number, administrativelyClosed = false,
  maxSessionMinutes = LEGACY_ATTENDANCE_MAX_MINUTES,
): SessionCalculation {
  return calculateTimeline(movements, now, DEFAULT_ATTENDANCE_POLICY, administrativelyClosed,
    { expectedMinutes, maxSessionMinutes });
}

function calculateTimeline(
  movements: SessionMovement[], now: Date, policy: AttendancePolicy, administrativelyClosed: boolean,
  legacy?: { expectedMinutes: number; maxSessionMinutes: number },
): SessionCalculation {
  if (!validAttendancePolicy(policy)) throw new Error("Invalid attendance policy");
  const events = [...movements].sort((a, b) =>
    +new Date(a.at) - +new Date(b.at) || (a.id ?? 0) - (b.id ?? 0));
  const first = events[0];
  const start = first ? +new Date(first.at) : NaN;
  const validStart = Number.isFinite(start);
  const accountingDay = validStart ? attendanceDay(new Date(start)) : "";
  const friday = policy.weeklyRest ?? (validStart && isAttendanceRestDay(accountingDay));
  const officialHoliday = !legacy && policy.officialHoliday === true;
  const isOffDay = friday || officialHoliday;
  const maxMinutes = legacy?.maxSessionMinutes ?? policy.maxSessionMinutes;
  const basicTarget = legacy?.expectedMinutes ?? (isOffDay ? 0 : policy.creditRule === "eight_hours" ? (policy.basicWindowMinutes || 480) : policy.basicWindowMinutes - policy.basicBreakMinutes);
  const cutoffMs = !legacy && policy.cutoffAt ? Date.parse(policy.cutoffAt) : NaN;
  const result: SessionCalculation = {
    accountingDay, friday, officialHoliday, overtimeSource: null, state: "invalid", elapsedMinutes: 0, actualBreakMinutes: 0,
    basicMinutes: null, overtimeMinutes: null, payableMinutes: null,
    basicTargetMinutes: basicTarget,
    shortfallMinutes: null,
  };
  if (!validStart || first.action !== "check_in" || start > +now) return result;
  let state: "working" | "break" | "closed" = "working";
  const creditStart = Math.max(start, Date.parse(policy.creditStartAt ?? "") || start);
  let breakStart = 0, breakMilliseconds = 0, breakCount = 0, end = start;
  for (let i = 1; i < events.length; i++) {
    const event = events[i], at = +new Date(event.at);
    // Stored PostgreSQL instants may differ below JavaScript's millisecond
    // resolution. Stable event IDs preserve their order without inventing time.
    if (!Number.isFinite(at) || at < end || at > +now || at - start > maxMinutes * 60_000 ||
        (Number.isFinite(cutoffMs) && at > cutoffMs))
      return result;
    if (event.action === "break_start" && state === "working" && (++breakCount === 1 || legacy)) {
      state = "break"; breakStart = at;
    } else if (event.action === "break_end" && state === "break") {
      breakMilliseconds += Math.max(0, at - Math.max(breakStart, creditStart)); state = "working";
    } else if (event.action === "check_out" && state === "working") {
      state = "closed";
    } else return result;
    end = at;
  }
  if (state !== "closed") {
    result.state = administrativelyClosed || +now > start + maxMinutes * 60_000 ||
      (Number.isFinite(cutoffMs) && +now > cutoffMs)
      ? "missing_checkout" : "open";
    return result;
  }
  if (administrativelyClosed) return result;
  const elapsedMinutes = (end - start) / 60_000;
  const actualBreakMinutes = breakMilliseconds / 60_000;
  if (legacy) {
    const payableMinutes = elapsedMinutes - actualBreakMinutes;
    const overtimeMinutes = basicTarget > 0 ? Math.max(0, payableMinutes - basicTarget) : 0;
    return { ...result, state: "completed", elapsedMinutes, actualBreakMinutes, payableMinutes,
      basicMinutes: payableMinutes - overtimeMinutes, overtimeMinutes,
      overtimeSource: resolveOvertimeSource(overtimeMinutes, false, false),
      shortfallMinutes: Math.max(0, basicTarget - payableMinutes) };
  }
  const breakCreditLimit = breakCount > 0
    ? Math.min(policy.basicBreakMinutes, Math.max(0, 480 - (breakStart - creditStart) / 60_000))
    : policy.basicBreakMinutes;
  const creditedElapsed = Math.max(0, end - creditStart) / 60_000;
  const entitlement = sessionEntitlement(creditedElapsed, actualBreakMinutes, friday, policy, breakCreditLimit, officialHoliday);
  return { ...result, state: "completed", elapsedMinutes, actualBreakMinutes,
    ...entitlement,
    overtimeSource: resolveOvertimeSource(entitlement.overtimeMinutes, friday, officialHoliday) };
}

/** Returns both accounting days when completed sessions overlap. Touching boundaries are allowed. */
export function overlappingAttendanceDays(spans: { day: string; start: number; end: number }[]) {
  const ordered = spans.slice().sort((a, b) => a.start - b.start);
  const days = new Set<string>();
  for (let i = 0; i < ordered.length; i++) {
    for (let j = i + 1; j < ordered.length && ordered[j].start < ordered[i].end; j++) {
      days.add(ordered[i].day);
      days.add(ordered[j].day);
    }
  }
  return days;
}
