import { describe, expect, test } from "@jest/globals";
import { requestInput } from "../self-service-inputs";
import {
  buildHrAttendanceDeepLink,
  isHrAttendanceDeepLink,
  safeNotificationLink,
} from "../../shared/internal-notifications";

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
