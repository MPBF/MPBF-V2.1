import { useEffect, useState } from "react";
import i18n from "../i18n";
import { api } from "../lib/app-api";
import { formatNumber } from "../lib/format-number";

export const unreadLabel = (count: number) => i18n.language === "en" ? `${formatNumber(count)} unread notifications` : `${formatNumber(count)} تنبيه غير مقروء`;
export function NotificationUnread({ count }: { count: number }) {
  return count > 0 ? <span role="status" aria-label={unreadLabel(count)}
    style={{ display: "inline-block", background: "#b42318", color: "#fff", borderRadius: 12, padding: "1px 6px", fontSize: 11, lineHeight: "18px", flexShrink: 0 }}>
    <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
  </span> : null;
}
export function useNotificationUnread(authorizationKey: string, enabled: boolean) {
  const [snapshot, setSnapshot] = useState({ key: "", count: 0 });
  useEffect(() => {
    if (!enabled) return;
    let active = true, sequence = 0;
    const load = async () => {
      const current = ++sequence;
      try {
        const result = await api("/notifications/internal/unread-count");
        if (active && sequence === current) setSnapshot({ key: authorizationKey, count: result.count });
      } catch {
        // Do not present a stale count after access is revoked or a request fails.
        if (active && sequence === current) setSnapshot({ key: authorizationKey, count: 0 });
      }
    };
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 30000);
    window.addEventListener("notifications-changed", load);
    window.addEventListener("focus", load);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener("notifications-changed", load); window.removeEventListener("focus", load); };
  }, [authorizationKey, enabled]);
  return enabled && snapshot.key === authorizationKey ? snapshot.count : 0;
}
