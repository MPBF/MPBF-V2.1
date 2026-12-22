import { describe, expect, test } from "@jest/globals";
import { requestInput } from "../self-service-inputs";
import {
  buildHrAttendanceDeepLink,
  isHrAttendanceDeepLink,
  safeNotificationLink,
} from "../../shared/internal-notifications";
import {
  classifyAttendanceCorrectionRequest,
  countAdminRequestsByFilter,
  filterAdminRequests,
  isAttendanceCorrectionRequest,
} from "../../shared/attendance-request-classification";
import { buildGpsAccuracyCorrectionRequest } from "../../client/src/lib/self-attendance-gps";

describe("Structured attendance correction requests & notification deep links", () => {
  test("validates structured correction requests without requiring free-text title or details", () => {
    const parsed = requestInput.parse({
      type: "correction",
      correction_date: "2026-12-13",
      correction_action: "check_out",
      correction_time: "15:30",
    });
    expect(parsed.type).toBe("correction");
    expect(parsed.correction_date).toBe("2026-12-13");
    expect(parsed.correction_action).toBe("check_out");
    expect(parsed.correction_time).toBe("15:30");
    expect(parsed.title).toBe("");
    expect(parsed.details).toBe("");
  });

  test("rejects incomplete or malformed correction requests and rejects correction fields on other request types", () => {
    expect(() => requestInput.parse({
      type: "correction",
      correction_date: "2026-12-13",
      correction_action: "check_out",
    })).toThrow();

    expect(() => requestInput.parse({
      type: "correction",
      correction_date: "2026-12-13",
      correction_action: "check_out",
      correction_time: "25:99",
    })).toThrow();

    expect(() => requestInput.parse({
      type: "permission",
      title: "استئذان",
      details: "خروج مبكر",
      correction_date: "2026-12-13",
    })).toThrow();
  });

  test("builds and allowlists HR attendance record deep links strictly by permission and canonical parameters", () => {
    const link = buildHrAttendanceDeepLink({
      date: "2026-12-13",
      userId: 42,
      correct: true,
      requestId: 99,
    });
    expect(link).toBe("/hr?tab=audit&date=2026-12-13&user_id=42&correct=1&request_id=99");
    expect(isHrAttendanceDeepLink(link)).toBe(true);

    expect(safeNotificationLink(link, ["admin"])).toBe(link);
    expect(safeNotificationLink(link, ["manage_attendance"])).toBe(link);
    expect(safeNotificationLink(link, ["manage_hr"])).toBe(link);
    expect(safeNotificationLink(link, ["view_notifications"])).toBeNull();
    expect(safeNotificationLink(link, [])).toBeNull();

    // Rejects invalid dates, extra query params, encodings, or non-audit tabs
    expect(safeNotificationLink("/hr?tab=audit&date=2026-02-30&user_id=42", ["admin"])).toBeNull();
    expect(safeNotificationLink("/hr?tab=audit&date=2026-12-13&user_id=42&evil=1", ["admin"])).toBeNull();
    expect(safeNotificationLink("/hr?tab=payroll&date=2026-12-13&user_id=42", ["admin"])).toBeNull();
    expect(safeNotificationLink("/hr?tab=audit&date=2026-12-13&user_id=42%20", ["admin"])).toBeNull();
    expect(safeNotificationLink("https://evil.example/hr?tab=audit&date=2026-12-13&user_id=42", ["admin"])).toBeNull();
  });
});

describe("Attendance correction classification and HR review filtering", () => {
  const arLocalized = (ar: string, _en: string) => ar;
  const enLocalized = (_ar: string, en: string) => en;

  test("classifies structured correction requests with specific reason badges", () => {
    expect(classifyAttendanceCorrectionRequest({
      type: "correction",
      title: "طلب تصحيح حضور · 2026-12-13 · انصراف ← 15:30",
      details: "طلب تصحيح انصراف ليوم 2026-12-13 إلى الساعة 15:30",
    })).toEqual({ isCorrection: true, isLegacyOther: false, reason: "general" });

    expect(classifyAttendanceCorrectionRequest({
      type: "correction",
      title: "طلب تصحيح إداري — تعذر تسجيل الانصراف بسبب ضعف دقة GPS",
      details: "تعذر تسجيل الانصراف بسبب ضعف دقة GPS (قراءة الجهاز 260 متر، والحد المطلوب 200 متر أو أفضل)",
    })).toEqual({ isCorrection: true, isLegacyOther: false, reason: "gps_accuracy" });

    expect(classifyAttendanceCorrectionRequest({
      type: "correction",
      title: "طلب تصحيح حضور · 2026-12-12 · انصراف ← 16:00",
      details: "أرجو مراجعة جلسة الحضور ذات الانصراف المفقود وتصحيح وقت الانصراف.",
    })).toEqual({ isCorrection: true, isLegacyOther: false, reason: "missing_checkout" });
  });

  test("classifies legacy type='other' GPS accuracy and missing-checkout requests in Arabic and English", () => {
    const legacyArGps = buildGpsAccuracyCorrectionRequest({
      action: "check_in",
      accuracyThresholdMeters: 200,
      measuredAccuracyMeters: 340,
      formatMeters: String,
      localized: arLocalized,
    });
    expect(legacyArGps.type).toBe("other");
    expect(classifyAttendanceCorrectionRequest(legacyArGps)).toEqual({
      isCorrection: true,
      isLegacyOther: true,
      reason: "gps_accuracy",
    });

    const legacyEnGps = buildGpsAccuracyCorrectionRequest({
      action: "check_out",
      accuracyThresholdMeters: 150,
      formatMeters: String,
      localized: enLocalized,
    });
    expect(legacyEnGps.type).toBe("other");
    expect(classifyAttendanceCorrectionRequest(legacyEnGps)).toEqual({
      isCorrection: true,
      isLegacyOther: true,
      reason: "gps_accuracy",
    });

    expect(classifyAttendanceCorrectionRequest({
      type: "other",
      title: "طلب تصحيح جلسة حضور",
      details: "أرجو مراجعة جلسة الحضور ذات الانصراف المفقود وتصحيح وقت الانصراف.",
    })).toEqual({
      isCorrection: true,
      isLegacyOther: true,
      reason: "missing_checkout",
    });

    expect(classifyAttendanceCorrectionRequest({
      type: "other",
      title: "Attendance session correction",
      details: "Please review this missing-checkout attendance session and correct its checkout time.",
    })).toEqual({
      isCorrection: true,
      isLegacyOther: true,
      reason: "missing_checkout",
    });
  });

  test("does not misclassify ordinary other, leave, or permission requests", () => {
    expect(isAttendanceCorrectionRequest({
      type: "other",
      title: "طلب شهادة راتب",
      details: "أرجو إصدار شهادة تعريف بالراتب للبنك.",
    })).toBe(false);

    expect(isAttendanceCorrectionRequest({
      type: "other",
      title: "Equipment request",
      details: "Requesting a new safety helmet for line 2.",
    })).toBe(false);

    // Even if leave/permission text mentions GPS or attendance, never misclassify it.
    expect(isAttendanceCorrectionRequest({
      type: "leave",
      title: "إجازة سنوية",
      details: "لن أتمكن من استخدام GPS أثناء السفر",
    })).toBe(false);

    expect(isAttendanceCorrectionRequest({
      type: "permission",
      title: "استئذان مبكر",
      details: "مراجعة طبية قبل الانصراف المفقود",
    })).toBe(false);
  });

  test("counts and filters HR requests cleanly across structured and legacy attendance corrections", () => {
    const sample = [
      {
        id: 1,
        user_name: "أحمد علي",
        type: "correction" as const,
        status: "pending" as const,
        title: "طلب تصحيح حضور · 2026-12-13 · انصراف ← 15:30",
        details: "نسيان بصمة الانصراف",
      },
      {
        id: 2,
        user_name: "Sara Khalid",
        type: "other" as const,
        status: "pending" as const,
        title: "HR attendance correction — check-in rejected due to low GPS accuracy",
        details: "Unable to record check-in due to low GPS accuracy (required 200 m or better).",
      },
      {
        id: 3,
        user_name: "خالد عمر",
        type: "other" as const,
        status: "approved" as const,
        title: "طلب تصحيح جلسة حضور",
        details: "أرجو مراجعة جلسة الحضور ذات الانصراف المفقود وتصحيح وقت الانصراف.",
      },
      {
        id: 4,
        user_name: "منى حسن",
        type: "other" as const,
        status: "pending" as const,
        title: "طلب تعريف بالراتب",
        details: "موجه للبنك",
      },
      {
        id: 5,
        user_name: "Omar Fahad",
        type: "leave" as const,
        status: "approved" as const,
        title: "Annual leave",
        details: "Family travel",
      },
      {
        id: 6,
        user_name: "نورة سعد",
        type: "permission" as const,
        status: "rejected" as const,
        title: "استئذان ساعتين",
        details: "موعد شخصي",
      },
    ];

    expect(countAdminRequestsByFilter(sample)).toEqual({
      all: 6,
      attendance_correction: 3,
      leave: 1,
      permission: 1,
      other: 1,
    });

    expect(filterAdminRequests(sample, { type: "attendance_correction" }).map((r) => r.id)).toEqual([1, 2, 3]);
    expect(filterAdminRequests(sample, { type: "attendance_correction", status: "pending" }).map((r) => r.id)).toEqual([1, 2]);
    expect(filterAdminRequests(sample, { type: "other" }).map((r) => r.id)).toEqual([4]);
    expect(filterAdminRequests(sample, { type: "leave" }).map((r) => r.id)).toEqual([5]);
    expect(filterAdminRequests(sample, { type: "permission" }).map((r) => r.id)).toEqual([6]);
    expect(filterAdminRequests(sample, { type: "attendance_correction", search: "gps" }).map((r) => r.id)).toEqual([2]);
    expect(filterAdminRequests(sample, { type: "all", search: "خالد" }).map((r) => r.id)).toEqual([3]);
  });
});
