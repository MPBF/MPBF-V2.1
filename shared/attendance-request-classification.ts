export type AdminRequestType = "leave" | "permission" | "correction" | "other";

export type AttendanceCorrectionReason = "gps_accuracy" | "missing_checkout" | "general";

export type AttendanceCorrectionClassification = {
  isCorrection: boolean;
  isLegacyOther: boolean;
  reason: AttendanceCorrectionReason | null;
};

export type AdminRequestFilterType =
  | "all"
  | "attendance_correction"
  | "leave"
  | "permission"
  | "other";

export type AdminRequestStatusFilter = "all" | "pending" | "approved" | "rejected";

export type ClassifiableAdminRequest = {
  type: AdminRequestType;
  title?: string | null;
  details?: string | null;
};

const GPS_REASON_PATTERNS: readonly RegExp[] = [
  /ضعف\s+دقة\s+gps/i,
  /دقة\s+gps/i,
  /low\s+gps\s+accuracy/i,
  /gps\s+accuracy/i,
];

const MISSING_CHECKOUT_REASON_PATTERNS: readonly RegExp[] = [
  /الانصراف\s+المفقود/,
  /انصراف\s+مفقود/,
  /missing[\s-]+checkout/i,
];

const LEGACY_GPS_TITLE_PATTERNS: readonly RegExp[] = [
  /طلب\s+تصحيح\s+إداري/,
  /hr\s+attendance\s+correction/i,
];

const LEGACY_GPS_DETAILS_PATTERNS: readonly RegExp[] = [
  /بسبب\s+ضعف\s+دقة\s+gps/i,
  /due\s+to\s+low\s+gps\s+accuracy/i,
];

const LEGACY_MISSING_CHECKOUT_TITLE_PATTERNS: readonly RegExp[] = [
  /^طلب\s+تصحيح\s+جلسة\s+حضور/,
  /^attendance\s+session\s+correction/i,
];

const LEGACY_MISSING_CHECKOUT_DETAILS_PATTERNS: readonly RegExp[] = [
  /جلسة\s+الحضور\s+ذات\s+الانصراف\s+المفقود/,
  /missing[\s-]+checkout\s+attendance\s+session/i,
];

const LEGACY_GENERAL_CORRECTION_TITLE_PATTERNS: readonly RegExp[] = [
  /^طلب\s+تصحيح\s+حضور/,
  /^hr\s+attendance\s+correction/i,
  /^attendance\s+correction/i,
];

function detectCorrectionReason(title: string, details: string): AttendanceCorrectionReason | null {
  const combined = `${title}\n${details}`;
  if (GPS_REASON_PATTERNS.some((pattern) => pattern.test(combined))) {
    return "gps_accuracy";
  }
  if (MISSING_CHECKOUT_REASON_PATTERNS.some((pattern) => pattern.test(combined))) {
    return "missing_checkout";
  }
  return null;
}

export function classifyAttendanceCorrectionRequest(
  request: ClassifiableAdminRequest,
): AttendanceCorrectionClassification {
  if (request.type === "leave" || request.type === "permission") {
    return { isCorrection: false, isLegacyOther: false, reason: null };
  }

  const title = (request.title ?? "").trim();
  const details = (request.details ?? "").trim();
  const detectedReason = detectCorrectionReason(title, details);

  if (request.type === "correction") {
    return {
      isCorrection: true,
      isLegacyOther: false,
      reason: detectedReason ?? "general",
    };
  }

  // Legacy attendance correction requests saved under type="other"
  if (
    LEGACY_GPS_DETAILS_PATTERNS.some((pattern) => pattern.test(details))
    || (LEGACY_GPS_TITLE_PATTERNS.some((pattern) => pattern.test(title)) && detectedReason === "gps_accuracy")
  ) {
    return { isCorrection: true, isLegacyOther: true, reason: "gps_accuracy" };
  }

  if (
    LEGACY_MISSING_CHECKOUT_TITLE_PATTERNS.some((pattern) => pattern.test(title))
    || LEGACY_MISSING_CHECKOUT_DETAILS_PATTERNS.some((pattern) => pattern.test(details))
  ) {
    return { isCorrection: true, isLegacyOther: true, reason: "missing_checkout" };
  }

  if (LEGACY_GENERAL_CORRECTION_TITLE_PATTERNS.some((pattern) => pattern.test(title))) {
    return {
      isCorrection: true,
      isLegacyOther: true,
      reason: detectedReason ?? "general",
    };
  }

  return { isCorrection: false, isLegacyOther: false, reason: null };
}

export function isAttendanceCorrectionRequest(request: ClassifiableAdminRequest): boolean {
  return classifyAttendanceCorrectionRequest(request).isCorrection;
}

export function countAdminRequestsByFilter<T extends ClassifiableAdminRequest>(
  requests: readonly T[],
): Record<AdminRequestFilterType, number> {
  const counts: Record<AdminRequestFilterType, number> = {
    all: requests.length,
    attendance_correction: 0,
    leave: 0,
    permission: 0,
    other: 0,
  };
  for (const request of requests) {
    if (isAttendanceCorrectionRequest(request)) {
      counts.attendance_correction += 1;
    } else if (request.type === "leave") {
      counts.leave += 1;
    } else if (request.type === "permission") {
      counts.permission += 1;
    } else {
      counts.other += 1;
    }
  }
  return counts;
}

export function filterAdminRequests<
  T extends ClassifiableAdminRequest & {
    status: "pending" | "approved" | "rejected";
    user_name?: string | null;
  },
>(
  requests: readonly T[],
  filters: {
    type: AdminRequestFilterType;
    status?: AdminRequestStatusFilter;
    search?: string;
  },
): T[] {
  const statusFilter = filters.status ?? "all";
  const query = (filters.search ?? "").trim().toLowerCase();

  return requests.filter((request) => {
    if (filters.type !== "all") {
      const correction = isAttendanceCorrectionRequest(request);
      if (filters.type === "attendance_correction") {
        if (!correction) return false;
      } else if (filters.type === "other") {
        if (request.type !== "other" || correction) return false;
      } else if (request.type !== filters.type) {
        return false;
      }
    }

    if (statusFilter !== "all" && request.status !== statusFilter) {
      return false;
    }

    if (query) {
      const haystack = `${request.user_name ?? ""}\n${request.title ?? ""}\n${request.details ?? ""}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });
}
