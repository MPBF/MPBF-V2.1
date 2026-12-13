/** Personal inbox access does not grant access to delivery logs or other inboxes. */
export const INTERNAL_SEND_PERMISSIONS = ["manage_alerts", "send_notifications", "admin"] as const;
export const WHATSAPP_PERMISSIONS = ["view_alerts", "manage_whatsapp", "send_notifications", "admin"] as const;
export const notificationDestinations = [
  { path: "/my-dashboard", ar: "لوحة المستخدم", en: "My dashboard", permissions: [] },
  { path: "/orders", ar: "الطلبات", en: "Orders", permissions: ["view_orders", "manage_orders", "admin"] },
  { path: "/hr", ar: "الموارد البشرية", en: "Human resources", permissions: ["manage_hr", "manage_attendance", "admin"] },
  { path: "/notifications", ar: "مركز الإشعارات", en: "Notifications", permissions: [] },
] as const;

export function hasNotificationPermission(permissions: readonly string[], grants: readonly string[]) {
  return grants.some(p => permissions.includes(p) || (p !== "admin" && permissions.includes("*")));
}

const HR_ATTENDANCE_PERMISSIONS = ["manage_hr", "manage_attendance", "admin"] as const;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const POSITIVE_INT_RE = /^[1-9]\d{0,9}$/;

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Build a canonical, allowlisted HR daily-attendance deep link for an attendance correction notification. */
export function buildHrAttendanceDeepLink(options: {
  date: string;
  userId: number;
  correct?: boolean;
  requestId?: number;
}): string {
  const params = new URLSearchParams({
    tab: "audit",
    date: options.date,
    user_id: String(options.userId),
  });
  if (options.correct) params.set("correct", "1");
  if (options.requestId) params.set("request_id", String(options.requestId));
  return `/hr?${params.toString()}`;
}

export function isHrAttendanceDeepLink(path: string | null): boolean {
  if (!path || !path.startsWith("/hr?")) return false;
  const queryString = path.slice(4);
  if (!queryString || queryString.includes("#") || queryString.includes("%")) return false;
  const params = new URLSearchParams(queryString);
  const allowedKeys = new Set(["tab", "date", "user_id", "correct", "request_id"]);
  for (const key of params.keys()) {
    if (!allowedKeys.has(key)) return false;
  }
  if (params.get("tab") !== "audit") return false;
  const date = params.get("date");
  const userId = params.get("user_id");
  const correct = params.get("correct");
  const requestId = params.get("request_id");
  if (!date || !isValidIsoDate(date)) return false;
  if (!userId || !POSITIVE_INT_RE.test(userId)) return false;
  if (correct !== null && correct !== "1") return false;
  if (requestId !== null && !POSITIVE_INT_RE.test(requestId)) return false;
  return true;
}

/**
 * Strict allowlist for internal notification deep links:
 * - Exact static paths in notificationDestinations
 * - Canonical HR daily-attendance record links (/hr?tab=audit&date=YYYY-MM-DD&user_id=N[&correct=1][&request_id=M])
 * No external URLs, redirects, encodings, or arbitrary query parameters.
 */
export function safeNotificationLink(path: string | null, permissions: readonly string[]): string | null {
  if (!path) return null;
  const destination = notificationDestinations.find(d => d.path === path);
  if (destination) {
    return !destination.permissions.length || hasNotificationPermission(permissions, destination.permissions)
      ? destination.path : null;
  }
  if (isHrAttendanceDeepLink(path) && hasNotificationPermission(permissions, HR_ATTENDANCE_PERMISSIONS)) {
    return path;
  }
  return null;
}

export type InternalNotification = {
  id: number; title: string; body: string; deep_link: string | null;
  created_at: string; read_at: string | null;
};
