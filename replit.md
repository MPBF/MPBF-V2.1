# MPBF - Manufacturing Planning for Plastic Bag Factory

An MRP system for plastic bag manufacturing, managing the entire production lifecycle from orders to delivery, with an Arabic-first interface.

## Run & Operate

- **Run**: `npm run dev` (starts Express server on port 5000/8000, serving API and Vite frontend)
- **Environment Variables**:
    - `DATABASE_URL`: PostgreSQL connection string
    - `SESSION_SECRET`: Express session secret
    - `META_WHATSAPP_TOKEN`, `META_WHATSAPP_PHONE_ID`: WhatsApp API credentials
    - `TAQNYAT_API_KEY`, `TAQNYAT_SENDER_NAME`: SMS gateway
    - `ADOBE_CLIENT_ID`, `ADOBE_CLIENT_SECRET`: Adobe PDF service
    - `OPENAI_API_KEY`: AI integration key
    - `SESSION_SECRET_PREVIOUS` (optional): previous SESSION_SECRET, kept only during a rotation
    - `EXTERNAL_DB_KEY_VERSION` (optional): current external-DB credential key version (default 1; bump on rotation)

### Secrets rotation (external DB credentials)

External SQL Server passwords are encrypted at rest with a key derived from `SESSION_SECRET` (`server/external-db/crypto.ts`). Every ciphertext is tagged with the key version that produced it (`v<N>:iv:tag:ct`) and each row records its `key_version`, so a `SESSION_SECRET` change does not silently break stored connections. To rotate `SESSION_SECRET` safely:

1. Move the current `SESSION_SECRET` value into `SESSION_SECRET_PREVIOUS`.
2. Set `SESSION_SECRET` to the new value.
3. Increment `EXTERNAL_DB_KEY_VERSION` (e.g. `1` → `2`).
4. Restart the app, then (as a `manage_settings` user) call `POST /api/external-db/rotate-key` to re-encrypt all stored credentials with the new key. The response reports `migrated`, `alreadyCurrent`, and any `failed` connections.
5. Once migration reports no failures, remove `SESSION_SECRET_PREVIOUS`.

If a credential still can't be decrypted (e.g. the previous secret was lost), connection/test/query routes return a clear "re-enter the password" message; fix it by editing that connection and saving a new password.

## Stack

- **Frontend**: React 18, TypeScript, Vite, Wouter, Tailwind CSS, i18next, plain fetch helpers and feature CSS
- **Backend**: Node.js, Express.js, TypeScript (tsx)
- **Database**: PostgreSQL (Neon Serverless)
- **ORM**: Drizzle ORM
- **Authentication**: Server sessions (express-session) and mobile Bearer tokens
- **Validation**: Zod
- **Build Tool**: Vite

## Where things live

- **Frontend**: `client/`
    - Pages: `client/src/pages/`
    - Components: `client/src/components/`
    - API helpers: `client/src/lib/app-api.ts`, `client/src/lib/hr-api.ts`
    - Internationalization: `client/src/i18n.ts`, `client/src/i18n-en*.ts`
    - Routes: `client/src/App.tsx`
- **Backend**: `server/` (entry `server/index.ts`)
- **Shared Code (Frontend/Backend)**: `shared/` (DB schema: `shared/schema.ts`)
- **Migrations**: `migrations/`
- **Mobile App API Contract**: `attached_assets/MOBILE_APP_API_CONTRACT.md`

## Architecture decisions

- **Arabic-First RTL Design**: Primary interface is Arabic (RTL) with English fallback, ensuring culturally appropriate user experience.
- **Robust Authentication**: Implements a dual authentication system (session for web, token for mobile) with granular permission control and role-based access to ensure secure operations.
- **Offline-First Mobile Support**: The native Expo app includes mechanisms for offline attendance syncing and action queuing, enhancing usability in environments with intermittent connectivity.
- **Strict Data Integrity**: Enforces business rules at the database level and through transaction wrappers, coupled with sequential stage transitions for production orders, to maintain data consistency.

## Product

- **Manufacturing Lifecycle Management**: Handles customer orders, multi-stage production (film, printing, cutting), warehouse inventory, and quality control.
- **Real-time Monitoring**: Provides real-time factory monitoring, machine status, and production progress dashboards.
- **HR & Admin**: Manages HR functions (attendance, leaves, performance), machine maintenance, and system administration.
- **Multi-channel Notifications**: Integrates with Meta WhatsApp Business API, Taqnyat SMS, and Twilio WhatsApp for alerts and customer communication.

### Internal notification inbox
Development and production data must remain isolated. WhatsApp archive
replication is disabled by default and currently configured off through
`WHATSAPP_ARCHIVE_SYNC_ENABLED=false`; a retained peer URL or key must not
reenable it. Preserve copied history and the independent authenticated
attendance-authority checks. See `docs/environment-data-isolation.md` for the
connection audit, verification commands, and production verification limits.

WhatsApp archive and same-number development/production replication are documented
in `docs/whatsapp-archive-and-sync.md`. Apply the reviewed additive notification
installer in development only; never use startup DDL or broad schema pushes.
Signed webhook reception is independent of the outbound enabled switch.

- `/notifications` includes a private inbox independent of self-service employee messages. `view_notifications` grants personal inbox access, not global WhatsApp logs or recipient phone lists. Internal sending/target lookup requires `manage_alerts`, `send_notifications` or `admin`; WhatsApp access requires `view_alerts`, `manage_whatsapp`, `send_notifications` or `admin`.
- Internal deliveries target active eligible users and/or sections, deduplicate overlapping recipients, and save one delivery per user. Read operations are always scoped to the authenticated recipient, including administrator requests. The existing warehouse-only two-page policy remains unchanged; those accounts are excluded from internal targeting.
- Deep links are exact allowlisted module paths with recipient permission checks, never arbitrary URLs or record IDs. No schedules, SMS activation, permission grants or real test sends are authorized by this channel.
- Apply additive `migrations/0025_internal_notifications.sql` after the existing notification migration; `npx tsx scripts/apply-internal-notifications-migration.ts` is development-only. Published database changes require separate approval. No startup DDL or destructive backfill.
- `bash scripts/test-notifications-isolated.sh` tests APIs in disposable PostgreSQL. After `npm run build`, `node scripts/check-notifications-ui.cjs` tests personal inboxes, persisted reading, minimum permissions, safe links, targeting and mobile unread navigation using synthetic HTTP fixtures only.
- Manual WhatsApp template variable defaults are saved explicitly per template/language by `manage_whatsapp` or `admin`, with transactional audit. The three-field `/binding` compatibility endpoint only accepts employee name, username and phone, and shares those choices with the existing Templates editor when its variable schema is installed. The editor retains its existing approved catalog and preview-confirmation safeguards. Changed Meta structure, identity, approval status or sender account disables saved defaults until explicitly reviewed and saved; this never enables automation.
- Apply additive `migrations/0028_notification_template_bindings.sql` using `npx tsx scripts/apply-notification-template-bindings-migration.ts` in development only. Production migration needs separate approval. Before migration, ordinary manual selection, preview, queueing and Meta sync remain available; saved defaults report unavailable.
- **PWA & Mobile Apps**: Offers a Progressive Web App (PWA) and a native Expo mobile application for enhanced accessibility and offline capabilities.

## Development-stage data policy

- Until the project owner says development is complete, the system architecture and database schema may be changed as needed for development; existing structures are not a reason to avoid necessary improvements.
- Existing records are test data **except** records for **customers, customer products, categories, and items**. Preserve those four datasets through refactors and migrations: do not delete, reset, or overwrite them. Schema changes affecting them must retain their data.
- This policy is not a request to delete test records proactively. Scope any cleanup to the task at hand and confirm the target environment before a destructive database operation.

## User preferences

- Language: Arabic (RTL) primary, English fallback
- Error messages: Always in Arabic for end users
- Number formatting: Arabic numerals, 2 decimal places for weight, 1-2 for percentages
- Logging: Comprehensive server-side, never log sensitive data (passwords, tokens)

## Gotchas

- **Daily attendance sessions**: Follow `docs/daily-attendance-sessions.md` and the mobile contract. Recording no longer requires a shift assignment or a fixed shift-time window. Use the shared calculator, frozen session policy and per-user lock; never synthesize checkout/payable hours on expiry or automatically update saved payroll. Apply `0032_daily_attendance_sessions.sql` explicitly in the approved environment, never as startup DDL.

- **Factory settings**: Follow `docs/factory-settings.md` for setting ownership, effective consumers, site editing, revision compatibility and isolated verification commands.

- **Do Not Modify**: `vite.config.ts`, `server/vite.ts`, `drizzle.config.ts`, `package.json` should not be manually edited.
- **Mobile API Contract**: Do not change field names, data types, or remove fields without updating `attached_assets/MOBILE_APP_API_CONTRACT.md`.

## Pointers

- **Drizzle ORM**: [https://orm.drizzle.team/](https://orm.drizzle.team/)
- **Zod**: [https://zod.dev/](https://zod.dev/)
- **i18next**: [https://www.i18next.com/](https://www.i18next.com/)

## Factory production module

- Factory execution lives in `server/production/`, with authenticated views under `/production` and shared contracts in `shared/production.ts`.
- Apply the reviewed additive migration `migrations/0011_factory_roll_production.sql` before using these views. It does not backfill historical plans. Published database changes require separate approval; development verification is not a production migration.
- Production rights are explicit role-tree permissions. Never grant new permissions automatically or infer administrator access from a role number.
- Manufacturing completion and partial warehouse receipt are independent. QR records remain authenticated and permission-checked.
- `npx tsx scripts/test-factory-production.ts` verifies transactions in a disposable development schema. Never run it against production.
- `node scripts/check-factory-production.cjs` checks responsive views and permissions using browser-only API fixtures, without real sign-in or business writes.
- Raw mixing uses actual kilograms, not recipes or physical ABA layer ratios. Composition is based on the highest saved mix ID for each identified machine/screw; unlabeled historical mixes are never assigned a screw.
- Apply `migrations/0017_raw_mixing_screws.sql` additively in development only (also included in `scripts/apply-raw-mixing-migration.ts`). Do not backfill screw identities or apply published database changes without separate approval.
- `npx tsx scripts/test-raw-mixing.ts` requires a disposable local PostgreSQL on port 55439; `node scripts/check-raw-mixing-screws.cjs` exercises both languages at 390/768/1280 pixels, exact lost-response replay and preservation of newer drafts using synthetic browser fixtures.
- For the combined UI/server queue contract check, run the browser script first, then `npx tsx scripts/test-factory-production.ts --ui-requests=/tmp/factory-ui-requests.json`. The captured requests contain synthetic fixtures only.
- Production monitoring at `/production/monitoring` is restricted to the effective explicit `admin` permission (including role previews); management/mixing/wildcards and role IDs or names are not administrator authority.
- Finished-goods receiving and inventory are kg-only. Unit/count/factor receipt data is retired; catalogue/customer-product unit definitions remain independent. `npx tsx scripts/apply-kg-only-receiving.ts` applies the reviewed `migrations/0019_finished_receipts_kg_only.sql` in development only, verifying preserved vouchers and kg ledgers. Do not re-run the historical unit installer or change the published database without separate approval. Old unit-shaped requests are rejected explicitly.
- Finished-goods stock uses the production hall's compact order-card layout. The hall still receives goods; the finished-stock page issues customer delivery vouchers and atomically deducts the delivered kilograms. The recipient is derived from the production order's customer (one customer per voucher), never entered as a free-text recipient. Existing receipt totals, vouchers, and balances remain untouched except for actual delivery deductions. Development uses reviewed additive migrations `0020_data_transfer.sql` and `0021_finished_deliveries.sql`; never run test writes on the application database. Publishing these schema additions or changing the published database requires separate approval.
- Data administration requires effective `admin` permission. Separate persistent tabs provide table import/export and database backups. Table imports accept only valid new records; existing records are skipped, never updated/deleted. Only invalid/conflicting records appear individually for correction, with valid/excluded totals and explicit confirmation. Failed parents exclude their dependents, including logical references. An all-rejected save has a rejected terminal result and supports identical retry. Backup/restore tools keep their independent safety review, permissions and 30-day operation backup retention; full restore is distinct from table import. `node scripts/check-data-transfer-catalogue.cjs` verifies the real bilingual UI against synthetic HTTP fixtures. `npx tsx scripts/test-transfer-partial-import.ts` requires a disposable PostgreSQL at `127.0.0.1:55483` with synthetic role `fixture`, and never reads application credentials. No business-data writes or schema changes on the application database are needed for these tests.
- Ordinary JSON imports support string/null lists as exact serialized transport values; only ARRAY destinations convert them to PostgreSQL arrays. Nested objects/lists and non-text array elements remain unsupported. Numeric scalar tokens retain precision. Column mapping uses canonical names before unambiguous exact labels, never fuzzy matches; customer-product design images are skipped by default. Mapping and advanced controls are compact and expandable. `npx tsx scripts/test-transfer-json-lists.ts` and `npx tsx scripts/test-transfer-mapping.ts` run without database access; an optional JSON path on the list test verifies the uploaded product fixture read-only.
- Apply the narrow additive `migrations/0018_production_monitoring.sql` using `npx tsx scripts/apply-production-monitoring-migration.ts` in development only, after the existing production/mixing/screw migrations. It locks roll/mix writes long enough to freeze one permanent ID boundary; repeat execution does not reset activation. No startup DDL, historical consumption, opening balances or historical stock are created.
- Post-activation film saves allocate recorded mixes machine-wide, oldest registration then mix ID, with factual A/B metadata only (no physical screw dosing or ABA ratios). Allocation, uncovered quantity, transitions and request results commit together. Raw stock is deducted only when recording mixes, never again by film/printing/cutting/receiving. Shortages permit successful film save with an operator warning; later mixes never cover old deficits.
- The monitoring feed projects actual film/printing/cutting registrations into distinct durable events, not terminal states; cursors preserve microseconds and PostgreSQL snapshot membership, excluding later commits even when their IDs/timestamps are older. Cursor signatures expire on server restart; refresh begins a new snapshot.
- `bash scripts/test-production-monitoring-isolated.sh` validates accounting/migration/concurrency plus existing manufacturing flows in a disposable local PostgreSQL cluster. `node scripts/check-production-monitoring.cjs` checks bilingual responsive UI with synthetic intercepted API fixtures only. Published-database activation and deployment require separate approval.
- `node scripts/check-factory-production.cjs --monitoring-warning-only` verifies localized non-blocking shortage warnings on successful lost-response replay and preservation of newer operator drafts using synthetic fixtures.
## Order archive

- `orders.archived_at` (`migrations/0048_order_archive.sql`, applied to development only) hides an order, its production orders, rolls, stock and vouchers, and stops all work on them; status is left untouched so restoring is exact. Archiving removes its machine-queue entries. Any new query over orders, production orders or rolls must filter archived ones (`server/order-archive.ts`).
- `npx tsx scripts/test-order-archive.ts` runs inside a rolled-back development transaction.
## Sales representatives

- The `sales_representative` role permission decides who can be assigned to customers (`shared/sales-representative.ts`). Until some role has it ticked, the old role names still apply.
## Roles page

- Only permissions that something checks are offered; the rest are listed in `shared/retired-permissions.ts` (stored values are kept). `npx tsx scripts/test-retired-permissions.ts` fails if code starts checking a hidden key.
## ERP mirror

- `/customers` tabs "ERP customers" and "ERP statement" need `view_erp` or `admin`; importing and linking stay admin-only. Served by `server/erp/`. An import replaces both `erp_accounts` and `erp_transactions` (`migrations/0044_erp_accounts.sql`). They are excluded from in-app backups and data transfer because the source CSV files are the master copy.
- "Link ERP accounts" (same admin guard) stores `erp_account_links` (`migrations/0045_erp_account_links.sql`). Suggestions in `server/erp/match.ts` are never saved without approval. The customer add/edit form also links accounts optionally (admin only). Links are included in backups and have no FK to `erp_accounts`, so they survive re-imports.
## Local ERP sync (development only, not activated)

- `tools/mpbf-erp-sync/` (Windows, SELECT only) sends to `/api/integration/v1/erp-sync` (`server/erp-sync/`, contract in `shared/erp-sync.ts`). README there covers trial and activation.
- Off unless `ERP_SYNC_ENABLED=true`; needs a key holding only `erp:sync`. Writes only `erp_sync_*` (`migrations/0050_erp_sync.sql`, development only), never deletes, and is separate from the CSV mirror below.
- Sync and the CSV mirror are one tool (owner decision). `server/erp/source.ts` picks the data for the Customers ERP tabs and MCP tools: CSV until the first applied sync, then the synced rows (CSV import is refused, CSV rows are kept). Read ERP data only through it.
- Admin ← «مزامنة ERP» (`server/erp-sync/admin.ts`, effective `admin` only) is operation only: status, preview, reconciliation. Accounts, statements and linking stay on the Customers page.
- `npx tsx scripts/test-erp-sync-isolated.ts` runs receiver and client against a throwaway PostgreSQL.

## MCP data tools

- Extra read-only MCP tools live in `server/integrations/mcp-data-tools.ts`. Product tools need `products:read`, ERP tools need `erp:read`; keys keep the scopes they were created with. Scopes are also enforced by a DB check (`migrations/0046_integration_key_scopes.sql`, applied to development only).
## Modern Studio

- Touch-and-carry play (public `/design` only) lives in `client/src/pages/studio/bag-interaction.tsx` + `.css`: finger dents, holding hand, swing and synthesized sound; tuning values are in `TUNE`. `BagScene.tsx` only mounts it.
- Staff-only `/studio` (bag preview, print editor, contents, weight, versions, PDF proof, quote requests). Permissions: `view_studio`, `handle_studio_quotes`, `manage_studio`. Rules shared by browser and server live in `shared/studio.ts`; API in `server/studio/`.
- Manufacturing limits are never invented: until a manager sets them per bag type and resin, approval and quoting are blocked. Studio weight subtracts cut-outs and uses the entered single-layer thickness, independent of the customer-product formula. It never creates orders.
- `/design` is the anonymous customer page (virgin HDPE/LDPE only; the staff studio keeps recycled grades), with up to 10 bags per request. Sending requires the visitor's WhatsApp number, stores a quote request and emails it to AbuKhalid@mpbf.net through Twilio Email (`Twilio_ClientID`/`Twilio_Clientsecret`, sender noreply@mpbf.net); opening a WhatsApp chat with +966138500251 is optional afterwards. Both contacts are constants in `server/studio/public.ts`, chosen by the user.
- Public requests, the page event log and quotations live in `server/studio/requests.ts` (`migrations/0049_studio_requests_quotations.sql`, development only). Requests and quotations (phone numbers) need `handle_studio_quotes` or `admin`; quotation prices are always typed by staff. `npx tsx scripts/test-studio-requests.ts` rolls back.
- `migrations/0047_modern_studio.sql` is applied to development only. `npx tsx scripts/test-studio.ts` runs inside a rolled-back transaction on the development database.
- Stock intake (`server/production/intake.ts`, `migrations/0052_stock_intake.sql`, development only): opening balances have no production order (`factory_inventory.production_order_id` NULL, vouchers `SB-001` with several lines and a voucher date, `migrations/0053_opening_vouchers.sql`). Direct receipts need `receive_unrecorded_production`, never create rolls, and on closure record as waste the latest fully completed stage (cut, print, film, else requested) minus total received (owner rule).
- User deletion (`server/user-deletion.ts`) erases the person's attendance, shifts, violations and salary, and moves every other user reference to the inactive `__system__` account («النظام»), including tables added later. A new user column that is not `user_id`/`sender_id`/`recipient_id` is treated as authorship.
