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
WhatsApp archive migration. It does not erase records or enable sending.
Do not run a broad schema push or install DDL at application startup.
Published schema changes require approval and the deployment's proper migration
process. Runtime initialization of the single archive-state row is data only.

Incoming messages are retained with text and original message metadata, including
media IDs, captions, MIME types, interactive choices and unknown message types.
Media **binary files are not downloaded or permanently archived**. The interface
states this explicitly; a media ID alone does not guarantee future retrieval.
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

The default operating model is production as the primary archive, development
as its mirror. If development sleeps, production still persists received events.
When development returns, it resumes after the durable cursor. Autoscale wakes
for incoming HTTP requests; this is not a guarantee of external provider uptime.
No changes to Meta configuration, public domains, or actual test sends are made
by the migration or synchronization code.

## Configure replication after publishing

Set the same dedicated random **`WHATSAPP_SYNC_SECRET`** in the appropriate
Secrets environments (32–500 characters). Do not reuse the Meta access token,
app secret, verification token, or a user's password.

Set **`WHATSAPP_PRIMARY_URL`** to the verified HTTPS production origin only
(no path/query/credentials). Production runs with `NODE_ENV=production`;
development runs with `NODE_ENV=development`. Restart/re-publish after changes.

Only when configured, the development worker pushes its locally-created archive
events and pulls the production journal every 15 seconds. Production imports
development outbound history, not executable send requests. The worker also
archives local outgoing records independently of synchronization configuration.
No automatic forwarding into development's public URL is required.

Endpoints `/api/notifications/bridge/events` (GET/POST) require the dedicated
secret in a Bearer header, have fixed archive-only capabilities, restrict events
to the configured WABA and phone ID, and return no-store responses. Mirror
requests use HTTPS with redirects prohibited. Never expose this secret in chat.
Rotate it in both environments when needed. Disabling/removing it stops only
replication, not the local signed webhook or regular sending.

Journal imports are transactional and deduplicated by a stable canonical hash.
Writers hold one transaction-scoped advisory lock before allocating journal IDs;
otherwise a reader could advance past an earlier ID whose writer commits late.
Local identity is partitioned by environment even if a DB was cloned. Durable
pull/push cursors prevent loops; retries after lost responses are safe.
Sync origin changes fail explicitly rather than reusing the wrong cursor.

The settings runtime panel distinguishes schema readiness, last received event,
configured replication, last successful sync and sanitized error categories.
Configured is not equivalent to verified success.

## Verification

`bash scripts/test-notifications-isolated.sh` uses disposable local PostgreSQL
only and strips real Meta/sync secrets from its test process. Tests cover
inbound/outbound archive, duplicate webhooks, account isolation, signature
rejection, early statuses, restart cursors, sync downtime/recovery, safe secrets,
permissions and no provider sends.

For live verification, use a GET challenge without printing its token and
read-only Meta phone/account queries. A real incoming-message or outgoing-send
test, production migration and Meta configuration update need user approval.
