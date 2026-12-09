/**
 * Official factory holidays calendar types and pure helpers.
 * Scope: official religious Eid and national holidays only (no internal factory holidays, no auto-assumed dates).
 * Worked holiday rule: all actual worked hours count as standard Article 107 overtime, with zero double-counting on weekly rest days.
 */

export const OFFICIAL_HOLIDAY_TYPES = [
  "eid_al_fitr",
  "eid_al_adha",
  "national_day",
  "founding_day",
] as const;

export type OfficialHolidayType = (typeof OFFICIAL_HOLIDAY_TYPES)[number];
export type OfficialHolidayScope = "official_only";
export type OfficialHolidayWorkedRule = "all_hours_overtime";

export type OvertimeSource =
  | "regular"
  | "weekly_rest"
  | "official_holiday"
  | "weekly_rest_and_holiday";

export type OfficialHolidayEntry = {
  id: string;
  type: OfficialHolidayType;
  nameAr: string;
  nameEn: string;
  startDate: string;
  endDate: string;
  note?: string;
};

export type OfficialHolidayCalendarSnapshot = {
  version: 1;
  holidayScope: OfficialHolidayScope;
  workedRule: OfficialHolidayWorkedRule;
  holidays: OfficialHolidayEntry[];
  approvedRevision: number;
  approvedAt: string | null;
  approvedBy: number | null;
  approvedByName?: string | null;
};

export type OfficialHolidayRuleSnapshot = {
  holidayScope: OfficialHolidayScope;
  workedRule: OfficialHolidayWorkedRule;
  approvedRevision: number;
  approvedAt: string | null;
  holidays: OfficialHolidayEntry[];
};

export type OfficialHolidayDayInfo = {
  date: string;
  id: string;
  type: OfficialHolidayType;
  nameAr: string;
  nameEn: string;
};

export const OFFICIAL_HOLIDAY_TYPE_META: Record<OfficialHolidayType, { ar: string; en: string }> = {
  eid_al_fitr: { ar: "عيد الفطر", en: "Eid Al-Fitr" },
  eid_al_adha: { ar: "عيد الأضحى", en: "Eid Al-Adha" },
  national_day: { ar: "اليوم الوطني", en: "National Day" },
  founding_day: { ar: "يوم التأسيس", en: "Founding Day" },
};

export const EMPTY_OFFICIAL_HOLIDAY_CALENDAR: Readonly<OfficialHolidayCalendarSnapshot> = Object.freeze({
  version: 1,
  holidayScope: "official_only",
  workedRule: "all_hours_overtime",
  holidays: [],
  approvedRevision: 0,
  approvedAt: null,
  approvedBy: null,
  approvedByName: null,
});

const DAY_MS = 86_400_000;
const MAX_HOLIDAY_SPAN_DAYS = 30;

export function isOfficialHolidayDate(value: string): boolean {
  if (!/^(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function enumerateOfficialHolidayDates(startDate: string, endDate: string): string[] {
  if (!isOfficialHolidayDate(startDate) || !isOfficialHolidayDate(endDate) || endDate < startDate) return [];
  const start = +new Date(`${startDate}T00:00:00Z`);
  const end = +new Date(`${endDate}T00:00:00Z`);
  const spanDays = Math.floor((end - start) / DAY_MS) + 1;
  if (spanDays < 1 || spanDays > MAX_HOLIDAY_SPAN_DAYS) return [];
  const dates: string[] = [];
  for (let cursor = start; cursor <= end; cursor += DAY_MS) {
    dates.push(new Date(cursor).toISOString().slice(0, 10));
  }
  return dates;
}

export function expandOfficialHolidayDates(
  holidays: readonly OfficialHolidayEntry[] | undefined | null,
): Map<string, OfficialHolidayDayInfo> {
  const byDate = new Map<string, OfficialHolidayDayInfo>();
  if (!holidays?.length) return byDate;
  for (const holiday of holidays) {
    const dates = enumerateOfficialHolidayDates(holiday.startDate, holiday.endDate);
    for (const date of dates) {
      if (!byDate.has(date)) {
        byDate.set(date, {
          date,
          id: holiday.id,
          type: holiday.type,
          nameAr: holiday.nameAr,
          nameEn: holiday.nameEn,
        });
      }
    }
  }
  return byDate;
}

export function findOfficialHolidayForDay(
  day: string,
  holidays: readonly OfficialHolidayEntry[] | undefined | null,
): OfficialHolidayDayInfo | null {
  if (!holidays?.length || !isOfficialHolidayDate(day)) return null;
  for (const holiday of holidays) {
    if (holiday.startDate <= day && holiday.endDate >= day) {
      return {
        date: day,
        id: holiday.id,
        type: holiday.type,
        nameAr: holiday.nameAr,
        nameEn: holiday.nameEn,
      };
    }
  }
  return null;
}

export function isOfficialHolidayDay(
  day: string,
  holidays: readonly OfficialHolidayEntry[] | undefined | null,
): boolean {
  return findOfficialHolidayForDay(day, holidays) !== null;
}

export function officialHolidaysForMonth(
  month: string,
  holidays: readonly OfficialHolidayEntry[] | undefined | null,
): OfficialHolidayEntry[] {
  if (!holidays?.length || !/^(20\d{2})-(0[1-9]|1[0-2])$/.test(month)) return [];
  const [year, part] = month.split("-").map(Number);
  const monthStart = `${month}-01`;
  const lastDay = new Date(Date.UTC(year, part, 0)).getUTCDate();
  const monthEnd = `${month}-${String(lastDay).padStart(2, "0")}`;
  return holidays
    .filter((entry) => entry.startDate <= monthEnd && entry.endDate >= monthStart)
    .map((entry) => ({ ...entry }));
}

export function officialHolidayTypeLabel(type: OfficialHolidayType, english = false): string {
  const meta = OFFICIAL_HOLIDAY_TYPE_META[type];
  return english ? meta.en : meta.ar;
}

export function overtimeSourceLabel(
  source: OvertimeSource | null | undefined,
  english = false,
  holidayName?: string | null,
): string {
  if (!source) return "";
  if (source === "official_holiday") {
    const base = english ? "Official holiday" : "عطلة رسمية";
    return holidayName ? `${base}: ${holidayName}` : base;
  }
  if (source === "weekly_rest_and_holiday") {
    const base = english ? "Official holiday (weekly rest)" : "عطلة رسمية (يوم راحة)";
    return holidayName ? `${base}: ${holidayName}` : base;
  }
  if (source === "weekly_rest") {
    return english ? "Weekly rest day" : "يوم راحة أسبوعي";
  }
  return english ? "Regular overtime" : "إضافي اعتيادي";
}

export function validateOfficialHolidayEntries(
  holidays: readonly OfficialHolidayEntry[],
): { ok: true; expandedCount: number } | { ok: false; messageAr: string; messageEn: string } {
  const ids = new Set<string>();
  const usedDates = new Map<string, OfficialHolidayEntry>();
  for (const entry of holidays) {
    if (!entry.id.trim()) {
      return { ok: false, messageAr: "معرّف العطلة مطلوب.", messageEn: "Holiday ID is required." };
    }
    if (ids.has(entry.id)) {
      return { ok: false, messageAr: "يوجد معرّف عطلة مكرر في القائمة.", messageEn: "Duplicate holiday ID in calendar." };
    }
    ids.add(entry.id);
    if (!OFFICIAL_HOLIDAY_TYPES.includes(entry.type)) {
      return {
        ok: false,
        messageAr: "يُسمح بالأعياد والعطل الوطنية الرسمية فقط.",
        messageEn: "Only official religious Eid and national holidays are allowed.",
      };
    }
    if (!isOfficialHolidayDate(entry.startDate) || !isOfficialHolidayDate(entry.endDate)) {
      return {
        ok: false,
        messageAr: `تاريخ العطلة غير صالح (${entry.nameAr || entry.id}).`,
        messageEn: `Invalid holiday date (${entry.nameEn || entry.id}).`,
      };
    }
    if (entry.endDate < entry.startDate) {
      return {
        ok: false,
        messageAr: `تاريخ نهاية العطلة يجب أن يساوي أو يلي تاريخ البداية (${entry.nameAr || entry.id}).`,
        messageEn: `Holiday end date must be on or after start date (${entry.nameEn || entry.id}).`,
      };
    }
    const dates = enumerateOfficialHolidayDates(entry.startDate, entry.endDate);
    if (!dates.length) {
      return {
        ok: false,
        messageAr: `مدة العطلة الواحدة لا يمكن أن تتجاوز ${MAX_HOLIDAY_SPAN_DAYS} يومًا (${entry.nameAr || entry.id}).`,
        messageEn: `A single holiday entry cannot exceed ${MAX_HOLIDAY_SPAN_DAYS} days (${entry.nameEn || entry.id}).`,
      };
    }
    for (const date of dates) {
      const existing = usedDates.get(date);
      if (existing) {
        return {
          ok: false,
          messageAr: `تداخل في التاريخ ${date} بين «${existing.nameAr}» و«${entry.nameAr}».`,
          messageEn: `Date overlap on ${date} between "${existing.nameEn}" and "${entry.nameEn}".`,
        };
      }
      usedDates.set(date, entry);
    }
  }
  return { ok: true, expandedCount: usedDates.size };
}
