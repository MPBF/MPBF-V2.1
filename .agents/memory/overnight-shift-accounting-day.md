---
name: Overnight shift accounting day
description: Start-date accounting and attendance UI preferences; later daily-session approval supersedes fixed shift windows.
---

The user's monthly attendance history must show one row per day, with every
operation's time in that row, including repeated breaks. Preserve actual event
timestamps when presenting an overnight session under its start day.

**Why:** the user requested daily rows instead of a separate row for each event.
**How to apply:** keep all recorded operations visible; grouping the display
must not change attendance calculations or infer missing checkout events.

The HR audit tab preserves historical per-session rows when multiple old
sessions exist. This historical display preference is not permission to create
multiple new sessions per accounting day.
Show the current month by default in descending accounting-date order and retain
every repeated break.

**Why:** the user explicitly approved the per-employee/per-shift organization
for the HR audit table.
**How to apply:** preserve separate shift sessions in this management audit
view; do not treat the employee dashboard's daily grouping as a universal rule.

In the HR audit tab, incomplete shifts belong in the audit table itself, marked
red with an inline correction action, not in a separate incomplete-shifts section.
Only overdue unclosed sessions are incomplete; ongoing shifts are not errors.

**Why:** the user requested removing the separate section and correcting the
red-marked rows within the audit log.
**How to apply:** retain the real break-end/checkout correction flow without
restoring a second table or changing attendance accounting.

The audit row's action is a clickable "مكتمل" / "غير مكتمل" status, not a
movement-details button. Correction includes all four movement types: check-in,
break start, break return, and checkout, including edits to completed records.

**Why:** the user explicitly requested four-movement correction and replacing
movement details with the record status.
**How to apply:** do not revert to checkout-only correction or restore the details
button. Apply the single-break correction rule below without deleting historical
events.

The owner clarified: "لايمكن ان يحتوي على اكثر من استراحة وغير ممسموح الا اخذ
استراحة مره واحد فيه اليوم". Only one break is allowed per accounting day,
including across separate shift sessions on that day. Correction displays employee
name, date and shift name above four time-only movement fields: check-in /
checkout, then break / break end. Each field has a separate hours dropdown and
minutes dropdown, as explicitly requested after the owner approved the form.
No date inputs or add-break action.

**Why:** the user explicitly corrected the previous repeated-break assumption.
**How to apply:** reject a second break in employee recording and HR correction
under the same employee lock. Keep historical repeated events visible without
silently dropping them; duplicate-action records require explicit review rather
than saving a four-field subset. Resolve overnight time selections into actual
dates while preserving the original shift accounting day.

The user requested a full-width biometric panel: remove its adjacent
attendance-days card, but retain the top monthly summary. Hide generic
location-permission and shift-accounting-date paragraphs. The later daily-session
approval supersedes the old request to hide incomplete-session notices: an
actionable missing-checkout correction warning is now required.

**Why:** the user requested removing those display elements to provide more
space for the biometric controls.
**How to apply:** preserve the compact full-width presentation, required
geolocation and actionable errors, without restoring fixed shift-time gating.

All worked hours for a session that crosses midnight belong to the local Riyadh date on which it starts. Preserve real event timestamps across day, month and year boundaries. Monetary payroll was subsequently approved as a separate feature and follows this same accounting date; the earlier no-payroll scope restriction no longer applies.

**Why:** The project owner explicitly chose start-date accounting over splitting hours at midnight. A configurable "next-day check-in" clock should not be used to rewrite event dates or determine payroll attribution.

**How to apply:** Associate actions with the start-date business key, fetch
boundary-crossing active events separately from monthly history, and avoid double
counting. The owner's final daily-session instructions explicitly supersede
earlier fixed shift access windows and assignment requirements; follow
`docs/daily-attendance-sessions.md` rather than reinstating those older rules.

Preserve the owner's explicitly selected daily-policy effective date of
2026-01-01 when restoring required settings after test-data cleanup.

**Why:** During publishing repair, the owner chose 2026-01-01 instead of the
proposed current-day start date.

**How to apply:** Do not derive a new effective date from an empty attendance
history or silently reset it to the day of a later migration or publish.