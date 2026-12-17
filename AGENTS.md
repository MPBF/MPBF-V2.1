# AGENTS.md — MPBF Development & Safety Reference

> **دليل مرجعي لأي وكيل تطوير (AI Agent / Developer):**
> يوضّح هذا الملف بنية نظام **MPBF (نظام تخطيط التصنيع لمصنع الأكياس البلاستيكية)**، وقواعد حماية البيانات، والقيود المعمارية والتجارية الحساسة، وأوامر التحقق الإلزامية. **اقرأه بالكامل قبل تعديل أي ملف أو قاعدة بيانات.**

---

## 1. Project Overview & Tech Stack

- **Domain:** Manufacturing Planning & ERP for a Plastic Bag Factory (MPBF) — orders, multi-stage production (film, printing, cutting), raw mixing, warehouse & finished deliveries, HR/attendance/payroll, WhatsApp/SMS notifications, API/MCP/Webhooks hub, and admin engineering tools.
- **Language & Locale:** Arabic-first (**RTL**) with English fallback. Timezone is fixed to `Asia/Riyadh`.
- **Runtime:** Node.js `>=24 <25` (ESM), TypeScript.
- **Frontend:** React 18, Vite 6, Wouter, TanStack Query v5, Tailwind CSS, Lucide Icons, `i18next`.
- **Backend:** Express.js, Drizzle ORM, Zod validation, `pg` / Neon PostgreSQL.
- **Entry Points:**
  - Server: `server/index.ts` → `server/routes.ts`
  - Client: `client/src/main.tsx` → `client/src/App.tsx`
  - Shared Schema & Domain Rules: `shared/schema.ts` and `shared/*.ts`

---

## 2. Non-Negotiable Safety & Data Protection Rules

Violating any rule below can corrupt business data or break production:

1. **Four Preserved Datasets — NEVER Delete, Reset, or Overwrite:**
   - `customers`, `customer_products`, `categories`, `items`
   - Any schema change touching these tables **must be strictly additive** (`ADD COLUMN IF NOT EXISTS` with safe defaults) and retain 100% of existing records.
2. **Strict Development vs. Production Isolation:**
   - Never run schema migrations, `drizzle-kit push`, or write queries against the **production** database without explicit project-owner approval.
   - `WHATSAPP_ARCHIVE_SYNC_ENABLED=false` isolates development and production WhatsApp archives. Never re-enable cross-environment sync or use a retained peer URL/secret to copy data between environments.
   - Never run test suites against the live application database; DB test scripts use disposable local PostgreSQL instances.
3. **Database Migrations — Additive SQL Only (No Startup DDL, No Blind `db:push`):**
   - Add new schema changes as numbered, idempotent SQL files under `migrations/00XX_<name>.sql` (latest: `migrations/0043_notification_template_rejected_reason.sql`).
   - Do **not** add `CREATE TABLE` / `ALTER TABLE` startup DDL to server boot paths.
   - Do **not** force `drizzle-kit push` over unrelated schema drift.
   - **Pending Production Rollout Note:** Additive dev migrations `0039_sms_notifications.sql`, `0040_integrations_hub.sql`, `0041_tools_tables.sql`, `0042_category_punching_types.sql`, and `0043_notification_template_rejected_reason.sql` have been applied to **development only**; production rollout requires separate explicit approval.
4. **PostgreSQL Transaction Integrity (`25P02` Trap):**
   - Inside `transaction(db, async tx => ...)`, **never** wrap an optional query in `.catch(() => {})`. In PostgreSQL, any failed statement aborts the entire transaction block (`25P02`) regardless of JS catch handlers. Always check `SELECT to_regclass('table_name') IS NOT NULL` before querying optional tables inside a transaction.
5. **Do Not Manually Edit Core Build/Tooling Files:**
   - Avoid hand-editing `vite.config.ts`, `server/vite.ts`, `drizzle.config.ts`, or `package.json` directly (use Replit package-management tooling for dependencies).
6. **Secrets & Privacy:**
   - Never read, print, log, or commit secret values, tokens, passwords, or `.env` contents.
   - Application error logs must use fixed-field diagnostic codes + server-generated trace IDs (never raw user data, messages, or credentials).
7. **Mobile API Contract:**
   - Do not rename, remove, or change types of mobile API fields without updating `attached_assets/MOBILE_APP_API_CONTRACT.md`.

---

## 3. Repository Structure & Subsystems

### `server/` (Backend)
- `server/index.ts` — Express bootstrap, middleware, error handling, static/Vite serving.
- `server/routes.ts` — Core entity CRUD (`/api/customers`, `/api/categories`, `/api/items`, `/api/customer-products`, `/api/orders`, `/api/machines`, etc.) and subsystem router mounting.
- `server/auth.ts` & `server/role-preview.ts` — Session/Bearer auth, permission guards, administrator role-preview mode.
- `server/db.ts` — PostgreSQL pool configuration.
- `server/production/` — Roll-based manufacturing execution (`film` → `printing` → `cutting` → warehouse hall → finished deliveries), raw mixing (`A/B` screw tracking), and production monitoring.
- `server/notifications/` — Meta WhatsApp Cloud API (`provider.ts`, `service.ts`, `routes.ts`), templates sync (`rejected_reason` + Meta/local deletion), variable mapping, internal inbox (`internal.ts`), Taqnyat SMS (`sms.ts`), archive & isolated bridge (`archive.ts`, `bridge.ts`, `media.ts`).
- `server/integrations/` — Unified API, MCP & Webhooks Hub: stateless Streamable HTTP MCP server (`/api/mcp`), external MCP client discovery, HMAC-signed outbound webhooks, and scoped REST API v1 (`/api/integration/v1/*`).
- `server/tools/` — Admin-only Tools backend (`/api/tools/*`) for saved calculations, film/bag recipes, and barcode/label studio presets.
- `server/data-transfer/` & `server/database-backups/` — Admin-only table import/export and encrypted full backups/restore.
- `server/hr*.ts`, `server/attendance*.ts`, `server/factory-attendance.ts`, `server/payroll*.ts`, `server/salaries.ts`, `server/official-holidays.ts` — HR, geofenced daily attendance sessions, attendance workbook, Article 107 monthly payroll, and official holidays.

### `shared/` (Shared Contracts & Formulas)
- `shared/schema.ts` — Drizzle table definitions & Zod insert schemas.
- `shared/customer-product-fields.ts` — Product calculation formulas, `PRINTING_CYLINDERS`, `PUNCHING_TYPE_OPTIONS`, `punchingOptions()`, `defaultPunching()`, and `deriveCustomerProductFields()`.
- `shared/production.ts` & `shared/production-schema.ts` — Production stage rules and schemas.
- `shared/notifications.ts`, `shared/internal-notifications.ts`, `shared/whatsapp-archive.ts`, `shared/whatsapp-media.ts` — Notification and WhatsApp types/permissions.
- `shared/payroll.ts`, `shared/attendance-calculation.ts`, `shared/official-holidays.ts` — HR & payroll shared logic.
- `shared/integration-schema.ts`, `shared/data-transfer.ts`, `shared/database-backups.ts` — Admin subsystem contracts.

### `client/src/` (Frontend)
- `client/src/App.tsx` — Routes, navigation, `configs` for core entity tables/modals (`customers`, `products`, `categories`, `items`, `colors`, `orders`, `production`, `machines`), `EntityPage`, `EntityModal`, and `CustomerDetailPage`.
- `client/src/pages/` — Feature pages (`admin/`, `production/`, `warehouse/`, `notifications/`, `tools/`, `HumanResources.tsx`, `MonthlyPayroll.tsx`, `UserDashboard.tsx`, `OrderPrintPage.tsx`, etc.).
- `client/src/components/` — Reusable UI (`CustomerProductModal.tsx`, `OrderCreateModal.tsx`, `OrderPrintSheet.tsx`, `PunchingIcon.tsx`, `MasterBatchSwatch.tsx`, `PageHero.tsx`, etc.).
- `client/src/lib/` — API client (`app-api.ts`), number formatting (`format-number.ts`), factory branding (`report-branding.ts`), listing helpers.
- `client/src/i18n.ts` & `client/src/i18n-en*.ts` — Arabic/English translations.

### `docs/` & `scripts/`
- `docs/` — Authoritative design and operational specs for attendance, factory settings, data transfer, backups, notifications, and environment isolation. **Read the relevant doc before modifying its subsystem.**
- `scripts/` — Isolated DB tests, UI verification scripts, i18n coverage check, and security checks.

---

## 4. Critical Domain & Architectural Invariants

Read these before changing business logic — they reflect explicit project-owner decisions:

### Security & Permissions
- **Admin identity:** Always check `permissions.includes("admin")` (never `role_id === 1` or `10`; `role_id=1` is Management, not Admin). Keep frontend and backend permission checks identical.
- **Permission tree:** Parent cascades and "select all" must never auto-grant `admin`.
- **Warehouse keeper scope:** Warehouse-only accounts may access only the User Dashboard and Warehouse pages (including direct URLs and role preview).
- **Server-authoritative derived fields:** Computed DB columns must be recalculated on the server; never trust client-submitted derived totals.
- **Route/lookup permissions:** Selector dropdowns must read from lookups authorized under the owning module's read permission (test with minimum-permission roles, not just Admin).

### Customers, Categories & Products
- **Thickness policy:** UI displays **original thickness** only. **Universal (computed/hidden) thickness** is stored automatically and used for `bag_weight_grams` (`flatWidth × length × 2 × universal_thickness × density`). Machine min/max thickness eligibility uses **original thickness**.
- **Category punching types:** `categories.punching_types` (`text[]`, multi-select) governs allowed punching options in `CustomerProductModal`. If a legacy category has `[]`, `punchingOptions()` falls back to category-name detection.
- **Punching display in tables:** Customer product tables render `PunchingIcon` (`client/src/components/PunchingIcon.tsx`) matching `OrderPrintSheet`, showing an `X` icon for no punching, with hover tooltips.
- **Master batch colors:** Transparent colors render as white circles with black stripes (`MasterBatchSwatch`); ordinary white stays solid.
- **Customer drawer code:** Format `A–Z` + `1–100` (e.g. `C-24`). Never rewrite historical drawer codes during unrelated edits.
- **Category overrun %:** Applied for new production orders only; never retroactively overwrite saved percentages on existing orders.

### Orders & Production
- **Stage transitions & locking:** Roll creation routes must force `stage='film'` and strip client transition fields. Share one transaction and consistent lock ordering (advisory lock before row lock) to prevent deadlocks.
- **Plastic-roll products:** Skip cutting (`film → [printing] → done → hall`).
- **Machine types:** `machines.type` contains mixed casing/variants (`Printer`/`printing`, `Cutter`/`cutting`, `extruder`). Always normalize/lowercase when matching machine types.
- **Finished-goods warehouse:** Receiving is **kg-only** (unit/count receipt modes are retired). Customer deliveries are deducted separately from finished stock.
- **Raw mixing:** Machine-wide FIFO accounting with actual kilograms; raw stock is deducted only when recording mixes, never again in film/printing/cutting/receiving.
- **Order numbering & deletion:** `O`/`JO` numbering applies to new orders only (preserve historical numbers). Bulk order deletion is all-or-nothing.

### HR, Attendance & Payroll
- **Factory Settings ownership:** Work locations and geofences are managed exclusively in Factory Settings (`docs/factory-settings.md`), never per shift.
- **Daily attendance sessions:** Start-date accounting, serialized per-user punches, no synthesized checkouts on expiry. Unverified/incomplete shifts are non-payable until corrected.
- **Monthly payroll:** Uses Saudi Labor Law Article 107 for new payroll, preserves frozen historical snapshots, and keeps official holidays under a separate approval permission.

### Frontend, i18n & Printing
- **Relative imports:** Use relative imports inside `client/src/` (avoid `@/` alias issues during Vite dep re-optimization).
- **Strict English fallback:** When `i18n.language === "en"`, never leak raw Arabic labels or error messages. Add new UI strings to `client/src/i18n-en.ts` and verify with `npm run i18n:check`.
- **Gregorian calendar in `ar-SA`:** Always pass `calendar: "gregory"` to `Intl.DateTimeFormat("ar-SA-u-nu-latn", ...)` when Gregorian dates are intended (otherwise `ar-SA` defaults to Hijri).
- **Number formatting:** Use centralized formatters (`formatNumber` / `formatNumberAr`); never format GPS coordinates, CSS values, or API payloads, and never re-parse grouped strings.
- **Printable documents & reports:** Every printable document/report must include the factory logo and name from Factory Settings (`client/src/lib/report-branding.ts`) and fit cleanly on A4.
- **SSE endpoints:** Any Server-Sent Events endpoint must be excluded from `compression()` middleware or browsers buffer events indefinitely.

---

## 5. Development & Verification Commands

Run these commands before considering any change complete:

| Purpose | Command |
|---|---|
| Start dev server (port 5000) | `npm run dev` (managed via `Start application` workflow) |
| TypeScript typecheck | `npm run check` |
| Production build (Vite + esbuild) | `npm run build` |
| ESLint (zero warnings) | `npm run lint` |
| Translation coverage audit | `npm run i18n:check` |
| Environment isolation checks | `npm run test:environment-isolation` |
| Notification secrets & env checks | `npm run test:replit-userenv` |
| Disposable-DB HR/Attendance/Payroll tests | `npm run test:db` |
| General modal UI checks | `npm run test:general-modals` |
| Self-GPS accuracy UI checks | `npm run test:self-gps-accuracy-ui` |
| Live language switch checks | `npm run test:live-language` |

### Standard Pre-Delivery Checklist for Any Agent
1. Read relevant `docs/*.md` and `replit.md` before modifying a subsystem.
2. Make minimal, well-scoped edits following existing conventions and file structure.
3. For DB changes: write an additive `migrations/00XX_*.sql`, apply to **development only**, and note that production requires separate approval.
4. Run `npm run check && npm run build` (and any relevant test scripts above).
5. Restart the `Start application` workflow and verify server logs show zero startup/runtime errors.
