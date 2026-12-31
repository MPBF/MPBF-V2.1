/**
 * Read-only operation views of the sync: status, preview and reconciliation. Mounted behind
 * requirePermission("admin"). Accounts, links and statements are served by server/erp from the same data.
 */
import { Router, type ErrorRequestHandler } from "express";
import { endpoint, type Database } from "../integrations/common";

const fail = (status: number, message: string, message_en: string) => Object.assign(new Error(message), { status, message_en });

export function createErpSyncAdminRouter(db: Database) {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
  const ready = async () => (await db.query("SELECT to_regclass('erp_sync_runs') IS NOT NULL AS ready")).rows[0].ready as boolean;
  router.use((req, res, next) => {
    void ready().then(ok => {
      if (ok) return next();
      if (req.path === "/status") return res.json({ schema_ready: false, enabled: process.env.ERP_SYNC_ENABLED === "true" });
      next(fail(503, "جداول المزامنة غير مهيأة في هذه البيئة", "Sync tables are not installed"));
    }).catch(next);
  });

  router.get("/status", endpoint(async (_req, res) => {
    const [keys, runs, totals, errors] = await Promise.all([
      db.query(`SELECT id,name,prefix,expires_at,revoked_at,last_used_at,allowed_ips IS NOT NULL ip_restricted
        FROM integration_api_keys WHERE 'erp:sync' = ANY(scopes) ORDER BY id DESC LIMIT 20`),
      db.query(`SELECT id,mode,dry_run,status,received,rejected,summary,started_at,finished_at FROM erp_sync_runs ORDER BY started_at DESC LIMIT 50`),
      db.query(`SELECT (SELECT count(*)::int FROM erp_sync_movements) movements, (SELECT count(*)::int FROM erp_sync_accounts) accounts,
        (SELECT count(*)::int FROM erp_sync_movements WHERE missing_since IS NOT NULL) missing_movements,
        (SELECT max(finished_at) FROM erp_sync_runs WHERE status='committed' AND NOT dry_run) last_applied_at`),
      db.query(`SELECT e.run_id,e.kind,e.row_ref,e.code,e.field,e.created_at FROM erp_sync_errors e ORDER BY e.id DESC LIMIT 100`),
    ]);
    res.json({ schema_ready: true, enabled: process.env.ERP_SYNC_ENABLED === "true",
      keys: keys.rows, runs: runs.rows, totals: totals.rows[0], errors: errors.rows });
  }));

  // Staging keeps only the latest received copy of each row, so only the newest dry run can be listed.
  router.get("/preview", endpoint(async (_req, res) => {
    const { rows: [run] } = await db.query(
      `SELECT id,mode,dry_run,status,summary,started_at FROM erp_sync_runs ORDER BY started_at DESC LIMIT 1`);
    if (!run?.dry_run || run.status !== "committed") return res.json({ run: null, rows: [] });
    const { rows } = await db.query(
      `SELECT CASE WHEN r.row_hash IS NULL THEN 'new' ELSE 'changed' END change, s.source_database, s.entry_item_guid,
         s.transaction_date::text date, s.account_name, s.voucher_no, s.debit::float8 debit, s.credit::float8 credit,
         r.debit::float8 old_debit, r.credit::float8 old_credit
       FROM erp_sync_staging_movements s LEFT JOIN erp_sync_movements r USING (source_database, entry_item_guid)
       WHERE s.run_id=$1 AND r.row_hash IS DISTINCT FROM s.row_hash
       ORDER BY s.transaction_date DESC NULLS LAST, s.entry_item_guid LIMIT 500`, [run.id]);
    res.json({ run, rows });
  }));

  router.get("/reconciliation", endpoint(async (_req, res) => {
    const { rows } = await db.query(
      `SELECT source_database, data_year, count(*) FILTER (WHERE missing_since IS NULL)::int movements,
         COALESCE(sum(debit) FILTER (WHERE missing_since IS NULL),0)::float8 debit,
         COALESCE(sum(credit) FILTER (WHERE missing_since IS NULL),0)::float8 credit,
         count(*) FILTER (WHERE missing_since IS NULL AND is_opening_balance)::int opening_rows,
         count(*) FILTER (WHERE missing_since IS NULL AND (account_key IS NULL OR transaction_date IS NULL))::int unkeyed,
         count(*) FILTER (WHERE missing_since IS NOT NULL)::int missing
       FROM erp_sync_movements GROUP BY source_database, data_year ORDER BY data_year, source_database`);
    res.json({ rows });
  }));

  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error?.message_en) return res.status(error.status).json({ message: error.message, message_en: error.message_en });
    next(error);
  };
  router.use(errors);
  return router;
}
