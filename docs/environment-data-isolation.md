# Development and production data isolation

## Connection audit

The app and session pools both use the runtime `DATABASE_URL` in `server/db.ts`.
All ordinary modules obtain the shared ORM/pool rather than an alternate
production or legacy connection. Notification workers receive that pool from
the server entrypoint. Table transfer and database backup services receive the
same local pool from their routers. Those tools do not select another environment
or connect to an alternate database. Manual file transfer/restore remains an
explicit administrator workflow, not automatic synchronization.

Production no longer loads a repository `.env` as a credential fallback. It
requires its runtime-provided `DATABASE_URL`; missing production credentials
stop startup instead of falling back to a development file. Local dotenv
loading retains its existing development-only, non-overriding behavior.

Replit's managed connection uses the same variable name in both environments,
not the same connection value. Do not invent `DEV_DATABASE_URL` or
`PROD_DATABASE_URL`, copy credentials, replace providers, or infer shared storage
from matching historical records. Publishing schema updates is distinct from
copying application rows. Never select a production data-overwrite option as
part of this isolation work.

## WhatsApp archive isolation

`WHATSAPP_ARCHIVE_SYNC_ENABLED` is explicitly set to `false`; an absent value is
also disabled. Retaining the primary origin, old cursors, or the shared bridge
key cannot enable replication. The worker and manual sync return before any
archive network call, both event bridge directions are blocked, and development
cannot retrieve production attachment files. Existing archive messages and
sync cursors are preserved, not deleted or reset.

Keep the primary origin/key for independent authenticated attendance
deduplication when that feature is used. This control carries only fixed-purpose
claims, does not replicate conversations, and must fail closed if unavailable;
it is not permission to enable automatic sending. Meta's primary signed webhook,
local archives, consent rules, outbound activation and existing authorizations
are unchanged.

## Evidence and limits

- The preceding authenticated planning check classified `DATABASE_URL` as
  Replit-managed development in the editor. The application audit found no
  alternate business-data connection in server runtime modules.
- During execution, a development-only metadata query succeeded. A fresh
  managed-connection classification attempt was denied with “Production
  database access requires an authenticated user.” No raw connection, alternate
  credential, proxy route, or application endpoint was used to bypass this.
- Consequently, the currently serving production connection and any
  publishing-only credential override were **not freshly verified**. An
  authenticated owner must review them in the publishing database/settings
  before treating deployed target isolation as independently confirmed.
- Source fixes apply to the primary only after the owner publishes. No publish,
  production schema mutation, data movement, test message or business-row write
  was performed for this task. The configuration flag does not prove an older
  deployed build already honors it.

## Verification

Run `npx tsx scripts/test-environment-isolation.ts` for synthetic HTTP/database
checks covering blocked event export/import, blocked production media reads,
disabled sync with stale peer configuration, retained signed local reception,
and independent fail-closed attendance authority. It never connects to an
application database or sends a real message.

Run `npx tsx scripts/test-database-runtime-config.ts` to evaluate the actual
database module with fake filesystem, environment and pool objects: production
must use its runtime credentials or stop; development may use a local fallback
but cannot override runtime credentials. No credential files are read.
