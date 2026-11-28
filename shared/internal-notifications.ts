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
/** Exact, query-free allowlist: no external URLs, redirects, encodings or arbitrary record IDs. */
export function safeNotificationLink(path: string | null, permissions: readonly string[]): string | null {
  const destination = notificationDestinations.find(d => d.path === path);
  return destination && (!destination.permissions.length || hasNotificationPermission(permissions, destination.permissions))
    ? destination.path : null;
}
export type InternalNotification = {
  id: number; title: string; body: string; deep_link: string | null;
  created_at: string; read_at: string | null;
};
