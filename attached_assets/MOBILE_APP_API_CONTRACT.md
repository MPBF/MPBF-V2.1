# Attendance session API compatibility

## Authentication and recording

The existing authenticated endpoints remain `GET /api/self/attendance` and
`POST /api/self/attendance`. Session and mobile-token authentication remain
unchanged. Recording still requires the actual device latitude, longitude and
accuracy; the request body is `{ action, latitude, longitude, accuracy }`.
The four existing action names remain `check_in`, `break_start`, `break_end`,
and `check_out`. A queued mobile action is not permission to alter an expired
session or backdate a timestamp.

## GET attendance

Existing fields and their types are retained: `events`, `status`, `month`,
`daysPresent`, `activeShift`, `withinShiftWindow`, `serverNow`, `workedSeconds`,
`sessionStartedAt`, `actionTimes`, `currentSession`,
`unresolvedIncompleteSession`, `dayStatuses`, and
`absenceAssessmentBlocked`.

New optional fields:

- `allowedActions: string[]`: server-authoritative allowed action names.
  An empty array means no action is currently available.
- `policy`: `{ maxSessionMinutes: number, basicWindowMinutes: number,
  basicBreakMinutes: number, geofenceEnabled: boolean, centerLat: number|null,
  centerLng: number|null, radiusMeters: number, configured: boolean }`.
- `currentSession.sessionStatus`: `"open" | "completed" | "missing_checkout"`.
- `currentSession.windowEndAt`: ISO timestamp of the inclusive checkout deadline.

`withinShiftWindow` is a compatibility flag meaning **an action is available**,
not eligibility according to an assigned shift. New clients must use
`allowedActions`; shift assignment and fixed shift times no longer control
recording. `activeShift` remains an object with its previous field types; its
compatibility ID is `daily-session`, with empty `startTime`/`endTime`. Never
reconstruct an access window from these empty strings.

`workedSeconds` is an operational elapsed-work display, not finalized payable
time. A missing checkout receives no finalized basic/overtime entitlement.
Use the reviewed HR/payroll endpoints for financial totals.

The `events` history belongs to the returned Riyadh `month`. An active session
from the previous month remains available through `currentSession`,
`status`, `actionTimes`, and `allowedActions`; it is not reassigned to the new
month's history.

## Session invariants

One session per employee per Asia/Riyadh check-in date, including after early
checkout. No overlapping active sessions. One break per session. The default
maximum duration is 900 minutes: checkout exactly at the deadline is accepted;
after it, the session becomes `missing_checkout` without a fabricated checkout.
The next accounting day may start a new session while the expired one awaits
authorized HR correction.

Saturday–Thursday are ordinary workdays; Friday is weekly rest. Ordinary
complete days use seven basic work hours within the first eight elapsed hours
and a one-hour reserved break. Friday credits actual work entirely as overtime,
deducting only actual breaks. Overnight sessions keep their check-in date,
including across month/year boundaries.

## HR administration

Existing HR administration permissions guard the following endpoints:

- `GET /api/hr/attendance-policy`: returns the policy above.
- `PUT /api/hr/attendance-policy`: accepts the seven policy fields except
  `configured`. Existing session timing snapshots do not change automatically.
- `GET /api/hr/attendance-exceptions?month=YYYY-MM`: returns administrative
  absence exemptions.
- `POST /api/hr/attendance-exceptions`: `{ user_id, accounting_date, reason }`.
- `DELETE /api/hr/attendance-exceptions/:id`: removes an exemption.
- Existing attendance correction and workbook preview/commit endpoints remain
  unchanged in request shape. They now enforce the central session calculator,
  daily uniqueness, overlap prevention and optimistic revision checks.

Validation/eligibility failures remain explicit HTTP errors. Clients must not
silently retry a rejected punch as a new action or substitute a checkout for
an expired session. Financial refresh remains explicit: attendance corrections
never automatically rewrite saved or approved payroll.

## Factory attendance settings compatibility

`GET /api/factory-attendance` and `PUT /api/factory-attendance` retain their
existing field names/types and require `manage_settings` or `admin`, not ordinary
employee or HR-only permission. Responses add:

- `configured: boolean`: whether a valid policy has been saved; defaults alone
  must not be presented as an approved factory location.
- `revision: string`: opaque policy revision token.

Clients may include `revision` in a factory-settings PUT to reject stale edits.
`409 SETTINGS_CONFLICT` retains the client's draft and requires explicit review
of the latest server version. An identical replay of a previously applied save
returns its current result without another write. The token remains optional
for compatibility with existing clients. New factory editors should send it.
`409 SITE_IN_USE` means a shift still references a removed site; update that
shift's allowed sites in HR before attempting removal. The server does not
silently clear the reference or expand the shift's permitted locations.

These additions do not change employee attendance-punch payloads, location
requirements or saved session/payroll snapshots.
