import { createHash, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { system_settings, users } from "../shared/schema";
import {
  EMPTY_OFFICIAL_HOLIDAY_CALENDAR,
  OFFICIAL_HOLIDAY_TYPE_META,
  OFFICIAL_HOLIDAY_TYPES,
  expandOfficialHolidayDates,
  isOfficialHolidayDate,
  validateOfficialHolidayEntries,
  type OfficialHolidayCalendarSnapshot,
  type OfficialHolidayEntry,
} from "../shared/official-holidays";
import { isAttendanceRestDay } from "../shared/attendance-calculation";
import { ATTENDANCE_SETTINGS_LOCK, WEEKLY_REST_DAYS, readAttendancePolicy } from "./attendance-policy";
import { db } from "./db";

export const OFFICIAL_HOLIDAYS_DRAFT_KEY = "official_holidays_draft";
export const OFFICIAL_HOLIDAYS_APPROVED_KEY = "official_holidays_approved";

export const officialHolidayEntryInput = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  type: z.enum(OFFICIAL_HOLIDAY_TYPES),
  nameAr: z.string().trim().min(1).max(120).optional(),
  nameEn: z.string().trim().min(1).max(120).optional(),
  startDate: z.string().trim().refine(isOfficialHolidayDate, "تاريخ البداية غير صالح"),
  endDate: z.string().trim().refine(isOfficialHolidayDate, "تاريخ النهاية غير صالح"),
  note: z.string().trim().max(300).optional(),
}).strict();

export const officialHolidaysDraftInput = z.object({
  holidays: z.array(officialHolidayEntryInput).max(100),
}).strict();

export type OfficialHolidayDraftState = {
  holidays: OfficialHolidayEntry[];
  updatedAt: string | null;
  updatedBy: number | null;
  draftHash: string;
};

export type OfficialHolidayPreviewDay = {
  date: string;
  weekday: number;
  holidayId: string;
  type: OfficialHolidayEntry["type"];
  nameAr: string;
  nameEn: string;
  overlapsWeeklyRest: boolean;
  change: "added" | "unchanged";
};

export type OfficialHolidayPreview = {
  draftHash: string;
  approvedRevision: number;
  holidayScope: "official_only";
  workedRule: "all_hours_overtime";
  weeklyRestDay: string;
  totalDays: number;
  overlappingRestDays: number;
  addedDates: string[];
  removedDates: string[];
  days: OfficialHolidayPreviewDay[];
  holidays: OfficialHolidayEntry[];
};

export function normalizeOfficialHolidayEntries(
  raw: ReadonlyArray<z.infer<typeof officialHolidayEntryInput>>,
): OfficialHolidayEntry[] {
  return raw
    .map((item) => {
      const meta = OFFICIAL_HOLIDAY_TYPE_META[item.type];
      return {
        id: item.id?.trim() || `holiday-${randomUUID()}`,
        type: item.type,
        nameAr: item.nameAr?.trim() || meta.ar,
        nameEn: item.nameEn?.trim() || meta.en,
        startDate: item.startDate,
        endDate: item.endDate,
        ...(item.note?.trim() ? { note: item.note.trim() } : {}),
      };
    })
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate) || a.id.localeCompare(b.id));
}

export function officialHolidayDraftHash(holidays: readonly OfficialHolidayEntry[]): string {
  const canonical = holidays
    .map((item) => ({
      id: item.id,
      type: item.type,
      nameAr: item.nameAr,
      nameEn: item.nameEn,
      startDate: item.startDate,
      endDate: item.endDate,
      note: item.note ?? "",
    }))
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate) || a.id.localeCompare(b.id));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function parseApprovedCalendar(raw: string | null | undefined): OfficialHolidayCalendarSnapshot {
  if (!raw) return { ...EMPTY_OFFICIAL_HOLIDAY_CALENDAR, holidays: [] };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ...EMPTY_OFFICIAL_HOLIDAY_CALENDAR, holidays: [] };
    const entriesResult = z.array(officialHolidayEntryInput.extend({ id: z.string().trim().min(1).max(80) }))
      .safeParse(parsed.holidays ?? []);
    const holidays = entriesResult.success ? normalizeOfficialHolidayEntries(entriesResult.data) : [];
    return {
      version: 1,
      holidayScope: "official_only",
      workedRule: "all_hours_overtime",
      holidays,
      approvedRevision: Number.isInteger(parsed.approvedRevision) && parsed.approvedRevision >= 0 ? parsed.approvedRevision : 0,
      approvedAt: typeof parsed.approvedAt === "string" ? parsed.approvedAt : null,
      approvedBy: typeof parsed.approvedBy === "number" ? parsed.approvedBy : null,
      approvedByName: typeof parsed.approvedByName === "string" ? parsed.approvedByName : null,
    };
  } catch {
    return { ...EMPTY_OFFICIAL_HOLIDAY_CALENDAR, holidays: [] };
  }
}

function parseDraftHolidays(raw: string | null | undefined): OfficialHolidayEntry[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.holidays) ? parsed.holidays : null;
    if (!list) return null;
    const result = z.array(officialHolidayEntryInput).safeParse(list);
    return result.success ? normalizeOfficialHolidayEntries(result.data) : null;
  } catch {
    return null;
  }
}

export async function readApprovedOfficialHolidays(
  reader: Pick<typeof db, "select"> = db,
): Promise<OfficialHolidayCalendarSnapshot> {
  const [row] = await reader
    .select({ value: system_settings.setting_value })
    .from(system_settings)
    .where(eq(system_settings.setting_key, OFFICIAL_HOLIDAYS_APPROVED_KEY))
    .limit(1);
  return parseApprovedCalendar(row?.value);
}

export async function readOfficialHolidaysState(
  reader: Pick<typeof db, "select"> = db,
): Promise<{ approved: OfficialHolidayCalendarSnapshot; draft: OfficialHolidayDraftState; hasPendingDraft: boolean }> {
  const rows = await reader
    .select({
      key: system_settings.setting_key,
      value: system_settings.setting_value,
      updatedAt: system_settings.updated_at,
      updatedBy: system_settings.updated_by,
    })
    .from(system_settings)
    .where(inArray(system_settings.setting_key, [OFFICIAL_HOLIDAYS_APPROVED_KEY, OFFICIAL_HOLIDAYS_DRAFT_KEY]));

  const approvedRow = rows.find((row) => row.key === OFFICIAL_HOLIDAYS_APPROVED_KEY);
  const draftRow = rows.find((row) => row.key === OFFICIAL_HOLIDAYS_DRAFT_KEY);

  const approved = parseApprovedCalendar(approvedRow?.value);
  const parsedDraft = parseDraftHolidays(draftRow?.value);
  const draftHolidays = parsedDraft ?? approved.holidays.map((item) => ({ ...item }));
  const draftHash = officialHolidayDraftHash(draftHolidays);
  const approvedHash = officialHolidayDraftHash(approved.holidays);

  return {
    approved,
    draft: {
      holidays: draftHolidays,
      updatedAt: draftRow?.updatedAt ? draftRow.updatedAt.toISOString() : approved.approvedAt,
      updatedBy: draftRow?.updatedBy ?? approved.approvedBy,
      draftHash,
    },
    hasPendingDraft: draftHash !== approvedHash,
  };
}

export async function saveOfficialHolidaysDraft(
  rawHolidays: ReadonlyArray<z.infer<typeof officialHolidayEntryInput>>,
  actorId: number,
) {
  const normalized = normalizeOfficialHolidayEntries(rawHolidays);
  const check = validateOfficialHolidayEntries(normalized);
  if (!check.ok) {
    throw Object.assign(new Error(check.messageAr), {
      status: 400,
      code: "INVALID_OFFICIAL_HOLIDAYS",
      message_en: check.messageEn,
    });
  }
  const now = new Date();
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${ATTENDANCE_SETTINGS_LOCK})`);
    const payload = JSON.stringify({ holidays: normalized });
    await tx.insert(system_settings).values({
      setting_key: OFFICIAL_HOLIDAYS_DRAFT_KEY,
      setting_value: payload,
      setting_type: "json",
      description: "مسودة تقويم العطل الرسمية للمصنع",
      updated_by: actorId,
      updated_at: now,
    }).onConflictDoUpdate({
      target: system_settings.setting_key,
      set: { setting_value: payload, updated_by: actorId, updated_at: now },
    });
    return readOfficialHolidaysState(tx);
  });
}

export async function previewOfficialHolidays(
  reader: Pick<typeof db, "select"> = db,
  overrideHolidays?: ReadonlyArray<z.infer<typeof officialHolidayEntryInput>>,
): Promise<OfficialHolidayPreview> {
  const [state, policy] = await Promise.all([
    readOfficialHolidaysState(reader),
    readAttendancePolicy(reader),
  ]);
  const holidays = overrideHolidays !== undefined
    ? normalizeOfficialHolidayEntries(overrideHolidays)
    : state.draft.holidays;

  const check = validateOfficialHolidayEntries(holidays);
  if (!check.ok) {
    throw Object.assign(new Error(check.messageAr), {
      status: 400,
      code: "INVALID_OFFICIAL_HOLIDAYS",
      message_en: check.messageEn,
    });
  }

  const restDayIndex = WEEKLY_REST_DAYS.indexOf(policy.weeklyRestDay);
  const restDay = restDayIndex < 0 ? 5 : restDayIndex;
  const approvedMap = expandOfficialHolidayDates(state.approved.holidays);
  const draftMap = expandOfficialHolidayDates(holidays);

  const sortedDates = [...draftMap.keys()].sort();
  const addedDates = sortedDates.filter((date) => !approvedMap.has(date));
  const removedDates = [...approvedMap.keys()].filter((date) => !draftMap.has(date)).sort();

  const days: OfficialHolidayPreviewDay[] = sortedDates.map((date) => {
    const info = draftMap.get(date)!;
    const weekday = new Date(`${date}T12:00:00+03:00`).getUTCDay();
    return {
      date,
      weekday,
      holidayId: info.id,
      type: info.type,
      nameAr: info.nameAr,
      nameEn: info.nameEn,
      overlapsWeeklyRest: isAttendanceRestDay(date, restDay),
      change: approvedMap.has(date) ? "unchanged" : "added",
    };
  });

  return {
    draftHash: officialHolidayDraftHash(holidays),
    approvedRevision: state.approved.approvedRevision,
    holidayScope: "official_only",
    workedRule: "all_hours_overtime",
    weeklyRestDay: policy.weeklyRestDay,
    totalDays: days.length,
    overlappingRestDays: days.filter((day) => day.overlapsWeeklyRest).length,
    addedDates,
    removedDates,
    days,
    holidays,
  };
}

export async function approveOfficialHolidays(draftHash: string, actorId: number) {
  const now = new Date();
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${ATTENDANCE_SETTINGS_LOCK})`);
    const state = await readOfficialHolidaysState(tx);
    if (state.draft.draftHash !== draftHash) {
      throw Object.assign(
        new Error("تغيّرت مسودة العطل الرسمية بعد المعاينة. أعد معاينة التواريخ قبل الاعتماد."),
        {
          status: 409,
          code: "HOLIDAY_PREVIEW_STALE",
          message_en: "Official holidays draft changed after preview. Preview the dates again before approving.",
        },
      );
    }
    const check = validateOfficialHolidayEntries(state.draft.holidays);
    if (!check.ok) {
      throw Object.assign(new Error(check.messageAr), {
        status: 400,
        code: "INVALID_OFFICIAL_HOLIDAYS",
        message_en: check.messageEn,
      });
    }
    const [actor] = await tx
      .select({ nameAr: users.display_name_ar, name: users.display_name, username: users.username })
      .from(users)
      .where(eq(users.id, actorId))
      .limit(1);
    const approvedByName = actor?.nameAr || actor?.name || actor?.username || null;
    const nextSnapshot: OfficialHolidayCalendarSnapshot = {
      version: 1,
      holidayScope: "official_only",
      workedRule: "all_hours_overtime",
      holidays: state.draft.holidays,
      approvedRevision: state.approved.approvedRevision + 1,
      approvedAt: now.toISOString(),
      approvedBy: actorId,
      approvedByName,
    };
    const approvedValue = JSON.stringify(nextSnapshot);
    await tx.insert(system_settings).values({
      setting_key: OFFICIAL_HOLIDAYS_APPROVED_KEY,
      setting_value: approvedValue,
      setting_type: "json",
      description: "تقويم العطل الرسمية المعتمد للمصنع",
      updated_by: actorId,
      updated_at: now,
    }).onConflictDoUpdate({
      target: system_settings.setting_key,
      set: { setting_value: approvedValue, updated_by: actorId, updated_at: now },
    });
    const draftValue = JSON.stringify({ holidays: state.draft.holidays });
    await tx.insert(system_settings).values({
      setting_key: OFFICIAL_HOLIDAYS_DRAFT_KEY,
      setting_value: draftValue,
      setting_type: "json",
      description: "مسودة تقويم العطل الرسمية للمصنع",
      updated_by: actorId,
      updated_at: now,
    }).onConflictDoUpdate({
      target: system_settings.setting_key,
      set: { setting_value: draftValue, updated_by: actorId, updated_at: now },
    });
    return readOfficialHolidaysState(tx);
  });
}
