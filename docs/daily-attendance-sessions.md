# Daily attendance sessions

## Approved business policy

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

`npx tsx scripts/apply-daily-attendance-migration.ts` is development-only.
Apply the reviewed SQL explicitly to other environments only after the required
approval. There is no startup DDL. The expiry worker starts once with the server,
runs every minute and reconciles again on attendance interaction, under the
same per-user lock used for punches and corrections.

Central location policy must be explicitly reviewed and saved under HR audit.
Migration copies an existing site only when all active shift definitions agree
on a valid geofence configuration. Otherwise employee recording fails closed;
the system never guesses coordinates or disables location protection.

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
