# Notifications and API integration operations

## WhatsApp setup

Use the Notifications main page, then WhatsApp connection. Authorization comes
from `META_ACCESS_TOKEN` in project Secrets when configured; otherwise it uses
the configured WhatsApp Business connector. A rejected project token never
silently falls back to another credential. The token stays server-side, is sent
only to Meta as an Authorization header, and is not saved in settings.
Do not copy it into a general-purpose connection definition. Restart the app
after updating Secrets, and configure production Secrets before republishing.

Supply the WABA ID and sending phone-number ID. These are Meta resource IDs,
not the business's telephone number. Configure the app secret and an
unpredictable webhook verification token using the password fields.
Alternatively, configure `META_APP_SECRET` in Replit Secrets: when present it
takes precedence over the saved app secret and is read only on the server.
Its value is never copied to the settings table or returned to the browser.
The API reports only its presence and source. Leave the app-secret form field
blank in this mode; attempts to replace it through settings are rejected with
instructions to update project secrets. Restart the app after a secret change,
and ensure the appropriate production secret is configured before republishing.
If the environment secret is absent, the legacy encrypted setting still works.
The webhook verification token and Cloud API access token remain separate.
For a project-managed verification token, set `META_VERIFY_TOKEN` in Replit
Secrets (16–500 characters). It overrides the encrypted saved token without
copying its value to the database. Leave the verification-token form field
blank; the API rejects manual replacements while this secret is configured.
Use exactly the same value in Meta's Verify Token field. The API exposes only
`has_verify_token` and `verify_token_source`, never the token. Restart after
changing it and configure the production secret before republishing.
Configure `/api/notifications/webhook` in Meta against the actual deployed
origin and subscribe to the messages webhook field. Do not use a development
origin for a permanent production webhook.

Test account connectivity (read-only), synchronize templates, record each
recipient's actual WhatsApp consent, then enable sending explicitly.
Submission of a template is not approval; Meta controls template approval.
Only supported approved text-body templates can be sent.

Preview and final confirmation enqueue a durable batch. An acceptance response
is not proof of delivery. Signed webhooks move messages to sent/delivered/read.
Unknown network outcomes and interrupted sends are not automatically retried,
because doing so could send duplicate messages. Review them with the provider.
Cancellation only applies to queued messages. The worker sends at most one
message per 6.5-second tick; this intentionally favors operational safety over
bulk throughput.

Consent is tied to the normalized current telephone number; changing a user's
phone requires fresh consent. Password delivery is not active.

## Attendance confirmations and shift reminders

The Attendance messages tab prepares automation, **disabled by default**.
The owner approved confirmations after check-in/checkout commits, reminders
30 minutes before start and 15 minutes before end, and explicitly chose to
leave sending off. No real test recipient has been approved.

Choose approved supported UTILITY templates with exactly three positional
parameters: employee name, Riyadh shift-start date (`YYYY-MM-DD`), and time
(`HH:mm`). Confirmation time is the actual attendance timestamp; reminder
time is the scheduled boundary. Overnight checkout retains the shift start
date. Templates are selected independently for all four message kinds.

Both WhatsApp sending and attendance automation must be enabled explicitly.
Activation requires management authority, valid templates, configured webhook
credentials, and a UI acknowledgement of actual messages and possible fees.
Each save invalidates previously queued automation and establishes a new
activation time; historical punches and preactivation reminder times are not
backfilled. Changing configuration never duplicates an already queued shift
occurrence, even if its earlier message was cancelled.

Self-service punches request enqueueing immediately after commit. A 30-second
recovery scanner also reads committed sessions; a notification failure never
rolls back attendance. Batches use deterministic employee/assignment/shift/kind
keys and serialize against settings changes. Delivery still uses the shared
6.5-second queue, so provider submission is not instantaneous.

Only active assigned employees with phone-bound recorded consent are eligible.
Dated approved leave is excluded; undated legacy leave is not guessed.
Start reminders require no attendance session; end reminders require an open
session. New reminder batches are collected within two minutes of their due
time, never caught up later. Once queued they can dispatch until the shift
boundary; expired reminders are cancelled rather than sent late. Eligibility,
template approval, issuing manager authority and current settings are rechecked
before dispatch. Unknown outcomes are never retried automatically.

The scanner runs only while the application process is running. It is not an
external always-on scheduler. Before later activation, review hosting uptime
and queue capacity for the employee count; no deployment settings were changed.

Apply `migrations/0025_attendance_notifications.sql` after the base notification
migration through the approved schema process. Development-only runner:
`npx tsx scripts/apply-attendance-notifications-migration.ts`. No production
schema changes or real WhatsApp sends are part of this preparation.

Run `bash scripts/test-attendance-notifications-isolated.sh` for disposable
database regressions. Its focused transpilation tests runtime behavior;
`npm run check` separately checks application types.

## Attendance readiness consistency contract

`readAttendanceReadiness` is an advisory, read-only evaluation, not an atomic
snapshot or permission to send. In the current route it uses independent
READ COMMITTED statements, without a request-wide transaction. Each statement
sees committed data, but settings, users/consent, templates, assignments,
sessions, eligibility and message statuses can come from different instants.
`evaluated_at` is the fixed clock supplied to the attendance rules, **not** a
database snapshot timestamp or settings revision. Refreshing is necessary after
an edit, but another concurrent edit can affect that refresh too. Separate
pages/requests have no common snapshot.

The isolated concurrency cases in
`tests/attendance-notifications.integration.test.ts` characterize three
deterministic interleavings. A separate PostgreSQL backend commits two edits
atomically after one read batch and before the next. For the start-reminder row:

| Read completed before commit | Atomic edits | Mixed result with current reads |
| --- | --- | --- |
| Automation settings | Disable automation and approve dated leave | `approved_leave`, missing `automation_disabled` |
| Assignment/shift bounds | Move the shift an hour later and disable automation | `assignment_ineligible` for old bounds, missing `automation_disabled` |
| Attendance sessions | Record check-in and approve dated leave | `approved_leave`, missing `already_checked_in` |

Each mixed result differs from **both** the complete before and after results;
it cannot represent a committed intermediate state because both writes commit
together. All cases use the same evaluation clock. A test-only read-only
REPEATABLE READ transaction on one dedicated connection returns the complete
before result under the same edits. This establishes that shared eligibility
rules are not the cause: the boundary between statement snapshots is.

For a future coherent-preview requirement, the proposed acceptance contract is
one committed database snapshot for **all facts and the count within a single
response**, with unchanged attendance rules and one evaluation clock. It would
still not promise freshness at response arrival, cross-page consistency,
reservation of eligibility, or equality with a later send. A possible
implementation is a short read-only REPEATABLE READ transaction on one leased
connection; BEGIN on a pool or ordinary READ COMMITTED alone is insufficient.
This is a proposal, **not implemented or approved as a runtime change here**;
connection occupancy and concurrent-request cost need evaluation before adoption.

Scheduling and dispatch must continue using `server/notifications/attendance.ts`
and dispatch-time revalidation; never use preview rows as authorization or
replace a fresh send check with an old snapshot. The concurrency tests perform
only synthetic local fixture edits, assert no queue/claim/audit/provider side
effects from previewing, and do not enable any real sending or alter a live
schema. These are database interleaving tests, not live-use UI filter tests.

## API keys and outgoing connection definitions

The admin tab lists read-only integration scopes and dedicated endpoints.
Issued tokens are displayed once; store them in a password/secret manager.
They expire and can be revoked; deactivating or removing admin authority from
the issuer also disables access. The rate limit is 120 requests/minute per key.
Normal session-protected endpoints do not accept these credentials.

External connection definitions are configuration for future adapters. Enabling
a definition does not fetch its URL or synchronize data. Secrets cannot be
read back through the API. Edit with a blank secret to preserve the value,
replace it explicitly, or delete the definition to remove it.

Credential encryption is domain-separated AES-256-GCM using SESSION_SECRET.
During rotation retain the prior secret as SESSION_SECRET_PREVIOUS until saved
connections and WhatsApp webhook secrets have been re-saved with the new key.
Do not discard a previous key before encrypted values have been migrated.
No token values or credential contents belong in logs or screenshots.

## Schema and verification

The checked-in additive migration is
`migrations/0024_notifications_integrations.sql`.
The development-only runner is `npx tsx scripts/apply-notifications-migration.ts`.
It does not alter existing business records. Apply the migration to production
through the project's approved migration flow; this work does not run it there.

Unit tests: `tests/integration-security.test.ts`.
Isolated database tests: `tests/notifications-api.integration.test.ts`, opt-in
only with a disposable local socket named `/tmp/notifications-test-*`.
`node scripts/check-notifications-ui.cjs` runs a production-built UI against
in-memory HTTP fixtures, never live provider or application database writes.
