# Factory identity, attendance sites and policy

## Ownership and compatibility

Factory identity and attendance have independent save paths. Identity saves only
names, contact details, default language and logo. It does not send attendance
hours, rest days or overtime settings. Existing values are not migrated on load.

| Value | Current consumer | Editing surface |
| --- | --- | --- |
| Company names/contact/language/logo | Branding, reports and identity consumers | Factory identity |
| `company_profile.working_hours_per_day` | No active attendance calculation consumer | Retained, not shown or written by identity |
| `factory_timezone` | No active attendance calculation consumer; attendance dates use Riyadh | Retained, not shown as an effective option |
| `attendance_session_policy.sites` | Factory geofence (sole location source for all shifts & daily sessions); new attendance-session snapshots | Map-first sites editor |
| Legacy center coordinates | Read compatibility when there is no explicit sites list | Converted to an explicit site only on intentional attendance save |
| `dailyBasicHours` | Scheduled-shift snapshot basic window | Advanced attendance policy |
| `weeklyRestDay` | Scheduled attendance, HR summaries, explicit attendance import | Advanced attendance policy |
| `overtimeMultiplier` | Scheduled-shift snapshot default | Advanced attendance policy |
| `maxDailyOvertimeHours` | Scheduled-shift overtime cap default | Advanced attendance policy |
| `shiftOverridePriority` | Shift-specific sites, breaks and overtime defaults | Advanced attendance policy |
| `gpsAccuracyThresholdMeters` | Scheduled shifts and new geofenced daily sessions (frozen per session snapshot) | Advanced attendance policy |
| `weekly_holiday_day`, `overtime_factor` | Compatibility; overtime factor is also read by explicit payroll attendance import | Transactional mirrors, not separate factory form fields |
| `restDayOvertimeEnabled` / `enable_holiday_overtime` | No active calculation consumer | Read-only legacy value, retained unchanged |

The open daily-session basis and saved financial calculations are unchanged.
For the reviewed GPS accuracy difference, synthetic examples, employee impact
and the approval-gated proposal, see
[Attendance GPS accuracy review](attendance-gps-accuracy-review.md).
Saving factory settings does not recalculate stored payroll, rewrite attendance
movements, update frozen session snapshots or change company-profile legacy
hours. Policy labels distinguish scheduled-shift options from daily sessions.

## Sites and safe saves

- Add and Edit share one lazily loaded OpenStreetMap/Leaflet editor. A new site
  needs a point and a name; radius defaults to 300 m inside advanced options.
  No coordinates or technical identifiers are displayed.
- Device location is optional within that editor. Permission failure retains
  the draft and leaves map selection available. Cancel discards only the local
  editor draft. Staging a point/site is not server approval.
- Site rows compare against the last server response. Modified/new rows remain
  visibly unapproved until a successful save.
- Removal requires explicit draft confirmation. Locations are managed centrally
  in Factory Settings rather than per shift; removing a site clears any legacy
  shift-level site references while open sessions keep their frozen snapshot.
- New site identities are independent UUIDs, retained in client save/retry
  payloads. Missing IDs from older clients receive new server-generated
  identities, never array-position identities; duplicate explicit IDs are
  rejected. Removing then adding a site cannot redirect a linked shift.
- Factory saves, HR policy writes and shift-site writes share a transaction
  lock. The factory endpoint accepts an optional revision token. A stale edit
  returns `409 SETTINGS_CONFLICT`, except an exact replay of an already applied
  save, which acknowledges the current result without rewriting anything.
- Legacy center coordinates are cleared when intentionally saving an explicit
  sites list, preventing removed points from reappearing as a fallback. Removing
  the last site cannot implicitly switch off geofencing.
- Automatic page refresh preserves dirty drafts. Explicit reload fetches first,
  then asks before replacing drafts; failure or cancellation retains them.
  Attendance saves refresh mounted HR/self-service views through
  `attendance:updated`. Navigation also loads the current server policy.
- Identity saves remain separate requests for profile and logo. Partial/network
  failure retains the complete draft for retry and does not report success.

## Verification

Run only synthetic/disposable tests:

```sh
npm run check
npm run build
bash scripts/test-daily-attendance.sh
node scripts/check-factory-settings-ui.cjs
```

The database suite creates its own local PostgreSQL cluster and never reads
application credentials. Browser checks bundle the real components and mock
HTTP at the browser boundary, covering Arabic/English, phone/desktop, keyboard
map selection, denied/device GPS, late reloads, error/retry, conflict recovery,
site cancellation, linked removal and identity-policy separation. Unavailable
map tiles are simulated without bypassing server geofence checks. Screenshots
go to ignored `generated-artifacts/factory-settings/`.
