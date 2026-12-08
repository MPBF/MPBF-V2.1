# Daily attendance sessions

## Factory shifts

Apply migrations 0032, 0033 and 0034 in that order to an isolated development
database before previewing. Migration 0034 adds optional break windows and
inserts the two default shift definitions when absent.

In Administration → Factory settings, add the approved attendance sites and
enable shift-based attendance. Unassigned employees start with the day shift.
Use HR → Shifts to assign the night shift or a custom shift. The day shift is
07:00–15:00, with check-in 06:00–09:00, break 09:00–14:00 and checkout
15:00–21:00. The night shift follows the same windows twelve hours later.

Check-in before the official start is recorded. Credited hours begin at the
official start or actual check-in, whichever is later. Up to 60 minutes of
break can count toward the eight basic hours; excess break time does not
count. Late break returns can be recorded so that the excess is measured.
The configured weekly rest day credits net time as overtime. Sessions are
allocated to the Riyadh date of check-in.

New sessions freeze the rule used to calculate their time. Existing sessions
keep their recorded accounting rules. Monthly payroll can import attendance
as a reviewable draft. Draft previews use existing financial formulas and
approval requires the factory's legal payroll policy to be confirmed.

## Historical daily session policy

- One employee session per Riyadh check-in date, with at most one break.
- Workdays are Saturday–Thursday; Friday is weekly rest.
- Check-in is independent of shift assignment and scheduled shift clocks.
- The default inclusive checkout deadline is check-in + 15 hours.
- After the deadline, expiry records `missing_checkout` and `closed_at`, not
  `check_out_at`. No completed hours are invented. A new accounting day can
  proceed without editing the old session.
- Ordinary days: before eight elapsed hours, subtract actual breaks and cap
  basic time at seven hours. At/after eight elapsed hours, subtract the greater
  of the actual break and one reserved hour; allocate up to seven basic hours,
  then overtime. The unused reserved break never becomes overtime.
- Friday: no basic hours, no reserved deduction, no minimum; all actual net work
  is overtime.
- Full ordinary attendance means seven net basic hours and zero salary
  shortfall. Partial-day shortfall is prorated against that seven-hour basic
  entitlement. The existing monetary overtime rate remains
  `basic monthly salary / 30 / 8 * overtime hours * 1.5`.
- All hours belong to the session check-in date, including across midnight,
  month and year boundaries.
- Leave and administrative exemptions prevent automatic absence; an exemption
  does not create work or overtime. Approved leave remains subject to explicit
  paid/unpaid payroll review.

## Structure and compatibility

`shared/attendance-calculation.ts` is the common engine for server reports,
payroll extraction and client HR audit totals. New sessions freeze their timing
policy. Unverified/malformed/overlapping historical attendance is pending review,
not a zero-hour finalized shift.

The additive `migrations/0032_daily_attendance_sessions.sql` adds session status,
administrative closure time, policy snapshots, conditional uniqueness indexes,
and `attendance_day_exceptions`. Existing closed attendance gets a consistent
completed status; event timestamps, checkout values and financial snapshots
are preserved. No business tables are reset.

Migration `0033_attendance_policy_effective_date.sql` records the first Riyadh
accounting date for the new absence policy. It uses the first employee check-in
with a daily policy snapshot if daily sessions already exist, or the Riyadh date
of the migration for a new rollout. Reruns preserve the recorded date. Historical
sessions use the shift recorded on the session. Payroll refresh keeps the older
assignment rules and leaves uncertain or conflicting attendance pending.

### Release checks

1. Rehearse migrations `0032` and `0033` in order on an isolated copy of the
   previous schema. Confirm that the effective Riyadh date matches the agreed
   rollout and that historical attendance and payroll snapshots are preserved.
   Apply the reviewed SQL separately from application startup.
2. Approve the central location policy before starting the release. Migration
   `0032` copies the configuration only when all active shift definitions agree.
   If the scope is ambiguous, prepare the approved `attendance_session_policy`
   setting as part of the database rollout. Confirm the configuration in a staging
   instance through the HR audit screen.
3. Production startup checks the schema, indexes, effective date and location
   policy before listening. It performs no migrations. Keep the previous
   application version available until staging has verified check-in, checkout,
   the audit report and a payroll preview.
4. Revoke the exposed Meta app secret and WhatsApp token at the provider.
   Configure the replacements using the documented secret and connector settings.
   [Notification operations](notifications-operations.md).

The development runner `npx tsx scripts/apply-daily-attendance-migration.ts`
applies both migrations to the configured development database. The expiry worker
runs every minute and reconciles on attendance interaction under the same
per-user lock used for punches and corrections.

Only confirmations for actual new attendance punches continue under the
existing notification settings. Fixed-shift start/end reminders are not generated
for the daily-session model. No notification feature or provider is activated by
the migration.

See `attached_assets/MOBILE_APP_API_CONTRACT.md` for compatibility fields and
the cross-month active-session response.

## Verification

- `npx tsx scripts/test-attendance-calculation.ts`: approved worked examples,
  Friday, overnight/year boundaries, maximum duration and missing checkout.
- `bash scripts/test-daily-attendance.sh`: fresh disposable PostgreSQL,
  authenticated routes, geographic/inclusion guards, concurrency, expiry,
  corrections, financial preservation, exemptions, cross-month actions, and
  notification candidate eligibility without sending.
- `bash scripts/test-attendance-workbook.sh`: real Excel preview/commit and
  source-record protection in disposable PostgreSQL.
- `bash scripts/test-payroll.sh`: monetary calculation, financial revisions,
  approval protections and Excel compatibility in disposable PostgreSQL.
- `node scripts/check-hr-audit-hours.cjs`: actual HR component, synthetic APIs,
  Arabic/English at 390/768/1280 pixels, corrections and policy saving.
- `node scripts/check-self-network-recovery.cjs --daily-sessions`: actual employee
  route with browser-only intercepted APIs; no real sign-in or business writes.
- `npm run check` and `npm run build`.
