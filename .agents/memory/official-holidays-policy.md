---
name: Official holidays policy
description: User-confirmed official holidays scope, overtime rule, and prospective-only approval boundary.
---

The factory official holidays calendar is independent of the weekly rest day and is restricted to official religious Eid and national holidays only (Eid Al-Fitr, Eid Al-Adha, National Day, Founding Day) — never internal/custom factory holidays and never auto-assumed dates.

**Why:** The user explicitly selected «الأعياد والعطل الوطنية الرسمية فقط» when choosing the calendar scope.

**How to apply:** All dates must be entered manually, previewed, and approved under the separate `approve_official_holidays` permission (distinct from `manage_settings`).

All actual worked hours on an approved official holiday count as standard Article 107 overtime (no absence for non-working staff, and no double-counting when a holiday coincides with the weekly rest day).

**Why:** The user explicitly selected «كامل الساعات إضافي قياسي».

**How to apply:** Freeze the official holiday flag and metadata inside each new attendance session's policy snapshot at check-in and inside new payroll drafts' rule snapshots. Never retroactively alter previously recorded sessions or approved payroll snapshots.
