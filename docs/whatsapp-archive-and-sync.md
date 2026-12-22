# WhatsApp archive and same-number environments

## Data and safety

The public `/api/notifications/webhook` endpoint verifies GET challenges with
`META_VERIFY_TOKEN` and verifies POST signatures against exact request bytes with
`META_APP_SECRET`. Outbound provider authorization uses `META_ACCESS_TOKEN`.
These are different credentials. No credential values are returned to browsers,
included in archive payloads by the application, or written to audit logs.

The additive development installer is:

```
npx tsx scripts/apply-whatsapp-archive-migration.ts
```

It applies the existing notification/attendance/internal migrations and the new
WhatsApp archive and attendance-authority migrations. It does not erase records
or enable sending.
Do not run a broad schema push or install DDL at application startup.
Published schema changes require approval and the deployment's proper migration
process. Runtime initialization of the single archive-state row is data only.

Incoming messages are retained with text and original message metadata, including
media IDs, captions, MIME types, interactive choices and unknown message types.
By default, media **binary files are not downloaded**. The separately approved
private attachment implementation and disabled-by-default activation checklist
are documented in `docs/whatsapp-media-storage.md`. Only confirmed stored files
are labeled permanent; a media ID alone does not guarantee future retrieval.
There is no historical Cloud API chat-history backfill. Messages sent outside
this application are visible only if Meta supplies a matching supported echo
event (for example `smb_message_echoes` on eligible accounts).

Existing outbound queue records are archived in batches, including failed and
uncertain attempts. Accepted sends are not labelled delivered. Verified status
events advance delivery state without downgrading read/delivered. A failed or
uncertain replication operation never sends a WhatsApp message. Existing consent,
template and manual-confirmation rules remain unchanged.

## One permanent webhook

Meta should call **the published production origin** plus
`/api/notifications/webhook`. Development is not a permanent webhook host.
Keep Meta's `messages` subscription enabled; enabling any extra echo field
depends on account capabilities and requires separate provider configuration.
The receiving endpoint remains independent of the outbound enabled switch.

The approved operating model is isolated development and production archives:
cross-environment replication is **off**. Existing copied messages are retained.
The supported optional mirror model keeps production as the primary archive.
If development sleeps, production still persists received events.
When development returns, it resumes after the durable cursor. Autoscale wakes
for incoming HTTP requests; this is not a guarantee of external provider uptime.
No changes to Meta configuration, public domains, or actual test sends are made
by the migration or synchronization code.

## Configure replication after publishing

Replication now requires `WHATSAPP_ARCHIVE_SYNC_ENABLED=true` explicitly.
Its default is disabled; the current approved configuration is `false`.
Do not enable it without renewed owner approval to copy conversation content.
When disabled, background/manual synchronization makes no remote calls, archive
event GET/POST and bridge media routes reject access, and preview cannot fetch
production attachments. Local signed reception and local history remain active.
The runtime status reports synchronization unconfigured while disabled.

Set the same dedicated random **`WHATSAPP_SYNC_SECRET`** in the appropriate
Secrets environments (32–500 characters). Do not reuse the Meta access token,
app secret, verification token, or a user's password.

Set **`WHATSAPP_PRIMARY_URL`** to the verified HTTPS production origin only
(no path/query/credentials). Production runs with `NODE_ENV=production`;
development runs with `NODE_ENV=development`. Restart/re-publish after changes.

Only when explicitly enabled and configured, the development worker pushes its locally-created archive
events and pulls the production journal every 15 seconds. Production imports
development outbound history, not executable send requests. The worker also
archives local outgoing records independently of synchronization configuration.
No automatic forwarding into development's public URL is required.

Endpoints `/api/notifications/bridge/events` (GET/POST) require the dedicated
secret in a Bearer header, have fixed archive-only capabilities, restrict events
to the configured WABA and phone ID, and return no-store responses. Mirror
requests use HTTPS with redirects prohibited. Never expose this secret in chat.
Rotate it in both environments when needed. Use the archive-specific enabled
flag to stop replication: do not remove the shared key or primary origin merely
to disable archive copying. Those settings are also used by development's
attendance-authority checks, which must remain authenticated and fail closed.
Disabling the archive flag does not change local signed reception, production's
attendance authority, consent, or manually confirmed regular sending.

Journal imports are transactional and deduplicated by a stable canonical hash.
Writers hold one transaction-scoped advisory lock before allocating journal IDs;
otherwise a reader could advance past an earlier ID whose writer commits late.
Local identity is partitioned by environment even if a DB was cloned. Durable
pull/push cursors prevent loops; retries after lost responses are safe.
Sync origin changes fail explicitly rather than reusing the wrong cursor.

The settings runtime panel distinguishes schema readiness, last received event,
configured replication, last successful sync and sanitized error categories.
Configured is not equivalent to verified success.

## One automatic attendance sender, with a durable shared ledger

The user chose **production as the automatic attendance sender**, retaining the
same WhatsApp number in development. Archive synchronization alone does not
prevent duplicate attendance automations: its journal must never create sends.
Both local attendance settings may exist, but neither is permission to bypass
the production authority.

`0027_attendance_authority.sql` is an additive, separately applied migration.
It defaults `notification_attendance_authority.primary_environment` to
`production`; re-running it preserves an existing choice. No migration or worker
enables the channel or attendance automation. The migration is NOT executed on
startup. Before an approved rollout, apply it to both environments, with the
production instance remaining the only authoritative copy. Deploy the guarded
code to both and retire all older unguarded workers **before enabling either
automation**. This task does not migrate production, change secrets, switch the
primary there or activate automation. Do not interpret preparing code as approval
for those operations.

Before creating an automatic batch, reserve its occurrence in the production
ledger. Just before any provider call, dispatch must commit a **one-use attempt
permission** there. Identity is a SHA-256 hash of a version tag, sender phone ID,
normalized recipient phone, canonical shift-start instant and notification kind.
It intentionally ignores database user/assignment IDs, template, settings revision,
reactivation and corrected punch time: separate databases cannot evade protection
through different local IDs. A distinct shift or kind is a distinct occurrence.
Employees sharing a phone and shift receive at most one message of each kind.
The ledger contains hashes and attempt tokens, not employee names or message bodies.

Production uses its database locally. Development must call
`POST /api/notifications/bridge/attendance/claim` on `WHATSAPP_PRIMARY_URL`, with
the dedicated `WHATSAPP_SYNC_SECRET`, HTTPS, no redirects and a bounded timeout.
There is **no local fallback**, even when development has a cloned production
database. Missing migration, missing configuration, account mismatch or authority
outage stops automation. Unavailable dispatch stays queued for a later check.
Manual confirmed messages are prioritized so a blocked automation cannot prevent
them from sending.

This new bridge capability is separate from `/events`. It validates the configured
WABA and phone ID, accepts only `reserve`, `attempt` and token-matched `reject`,
and treats every remote caller as **development**. It cannot choose the primary,
claim as production, send messages or change consent/settings. Only a production
runtime serves this endpoint. The sync secret now grants both archival replication
and this narrow coordination capability; keep it private to the trusted two
environments. Archive imports still never alter the ledger or queue.

Reservations can move to a newly chosen primary only while no attempt has started.
An attempted occurrence is never automatically released by age, sleep, restart,
sync failure, primary change or missing provider acknowledgement. A lost permission
response can suppress an unsent message; this is intentional, since guessing could
produce a duplicate. Unknown provider outcomes remain blocked and non-retryable.
Only a definitive provider rejection releases its exact attempt token, allowing
the existing explicitly approved retry flow; it does not trigger an automatic
retry. If recording that rejection centrally fails, retry remains disabled.
Accepted/delivered/read outcomes never release the permission. Do not delete or
reset ledger entries to retry an uncertain message.

Only batches with server-generated `attendance_context` use this protection.
Manually confirmed messages (even those categorized `attendance`) keep their
normal permissions, consent, preview/confirmation and retry rules. Old queued
automatic batches are checked at dispatch too. This ledger does not reconstruct
attempts sent by older, unguarded code or another application. Review any earlier
automatic sends and pending/unknown messages before initial activation; do not
replay historical notifications as a migration/backfill.

### Controlled primary handover (not performed by this change)

After separate approval, an operator with production database access can change
the single production authority row:

```sql
BEGIN;
UPDATE notification_attendance_authority
SET primary_environment = 'development', updated_at = clock_timestamp()
WHERE id = 1;
COMMIT;
```

Use `'production'` to return. The change is centralized and transactional; changing
development's copy has no effect. Do not replace it with independent per-environment
flags, copy/delete the ledger or point development at a new empty authority.
There is deliberately no bridge endpoint for primary changes.

For a planned handover, pause local scheduling in both environments, review
queued/sending/unknown records, verify both guarded versions and the bridge, then
change the authority and separately enable scheduling only where approved.
Do not change the production webhook/archive primary: that remains production
even when the automatic sender temporarily becomes development. Previously
attempted occurrences remain suppressed in both directions. Old-primary queued
messages are cancelled with `ATTENDANCE_NOT_PRIMARY`; already-attempted duplicate
queues are cancelled with `ATTENDANCE_ALREADY_ATTEMPTED`. Cancellation is not
delivery. A new primary can reserve eligible, unattempted occurrences; expired
reminders are never caught up. When returning, cancelled local batches are not
silently recreated.

Keep the authority ledger durable in backups. Restoring it to a point before a
send can lose its protection; reconcile known sends and uncertain outcomes before
resuming automation after a restore or authority replacement. The system does
not promise exactly-once delivery from Meta or protection against an operator
deliberately resetting/deleting the ledger.

## Verification

The read-only production recheck and staged approval/rollback plan are recorded in
`docs/whatsapp-production-recovery-approval-2026-11-27.md`. Missing singleton
settings rows do not by themselves justify rerunning schema migrations. That
plan is not authorization to write production data, transfer archived content,
change Meta configuration, or publish.

`bash scripts/test-notifications-isolated.sh` uses disposable local PostgreSQL
only and strips real Meta/sync secrets from its test process. Tests cover
inbound/outbound archive, duplicate webhooks, account isolation, signature
rejection, early statuses, restart cursors, sync downtime/recovery, safe secrets,
permissions and no provider sends.

`tests/attendance-authority.integration.test.ts` creates **two separate disposable
PostgreSQL databases** (not application databases), uses only synthetic employees,
an in-process local bridge and a mocked provider. It covers simultaneous schedulers,
primary handover and return, in-flight sends, lost responses, unavailable authority
and recovery, one-use tokens, uncertain outcomes, definite-rejection retries,
cloned-database routing, missing migration, manual sending during outages and
bridge authorization/account checks. No production data or real messages are used.

For live verification, use a GET challenge without printing its token and
read-only Meta phone/account queries. A real incoming-message or outgoing-send
test, production migration and Meta configuration update need user approval.
