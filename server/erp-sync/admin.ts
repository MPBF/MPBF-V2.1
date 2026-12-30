/**
 * Administrator views over the synced mirror: status, preview, customer linking and reports.
 * Mounted behind requirePermission("admin"). The only writes are new rows in erp_account_links
 * (shared with the manual ERP import) and their audit entry; existing links are never changed here.
 */
import { Router, type ErrorRequestHandler } from "express";
import { z } from "zod";

import { buildMatcher } from "../erp/match";
import { audit, endpoint, transaction, type Database } from "../integrations/common";

const fail = (status: number, message: string, message_en: string) => Object.assign(new Error(message), { status, message_en });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(text => !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().slice(0, 10) === text);
const period = { from: day.optional(), to: day.optional() };
const ordered = (q: { from?: string; to?: string }) => !q.from || !q.to || q.from <= q.to;

/** A link saved for this account number under another name may belong to a different ERP account. */
const CONFLICT = `(l.account_key IS NOT NULL AND btrim(l.account_name) <> btrim(COALESCE(a.account_name,''))
  OR e.account_key IS NOT NULL AND btrim(e.name) <> btrim(COALESCE(a.account_name,''))
     AND (e.canonical_guid IS NULL OR a.canonical_guid IS NULL OR e.canonical_guid <> a.canonical_guid))`;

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

  router.get("/accounts", endpoint(async (req, res) => {
    const { from, to } = z.object(period).refine(ordered).parse(req.query);
    const [accounts, customers, profile, unkeyed] = await Promise.all([
      db.query(`
        SELECT a.account_key, a.account_name name, COALESCE(a.is_active,true) is_active, a.missing_since IS NOT NULL missing,
          COALESCE(t.opening,0)::float8 opening, COALESCE(t.debit,0)::float8 debit, COALESCE(t.credit,0)::float8 credit,
          (COALESCE(t.opening,0)+COALESCE(t.debit,0)-COALESCE(t.credit,0))::float8 balance, COALESCE(t.movements,0)::int movements,
          COALESCE(t.tax_numbers,'{}') tax_numbers, l.customer_id, l.account_name linked_name, ${CONFLICT} conflict,
          c.balance::float8 imported_balance, m.balance::float8 synced_total
        FROM erp_sync_accounts a
        LEFT JOIN (SELECT account_key,
            sum(COALESCE(debit,0)-COALESCE(credit,0)) FILTER (WHERE $1::date IS NOT NULL AND transaction_date < $1::date) opening,
            sum(debit) FILTER (WHERE $1::date IS NULL OR transaction_date >= $1::date) debit,
            sum(credit) FILTER (WHERE $1::date IS NULL OR transaction_date >= $1::date) credit,
            count(*) FILTER (WHERE $1::date IS NULL OR transaction_date >= $1::date) movements,
            array_agg(DISTINCT tax_number) FILTER (WHERE tax_number IS NOT NULL) tax_numbers
          FROM erp_sync_movements WHERE missing_since IS NULL AND ($2::date IS NULL OR transaction_date <= $2::date)
          GROUP BY account_key) t USING (account_key)
        LEFT JOIN (SELECT account_key, sum(COALESCE(debit,0)-COALESCE(credit,0)) balance FROM erp_sync_movements
          WHERE missing_since IS NULL GROUP BY account_key) m USING (account_key)
        LEFT JOIN (SELECT account_key, sum(debit-credit) balance FROM erp_transactions GROUP BY account_key) c USING (account_key)
        LEFT JOIN erp_accounts e USING (account_key)
        LEFT JOIN erp_account_links l USING (account_key)
        ORDER BY a.account_name, a.account_key`, [from ?? null, to ?? null]),
      db.query("SELECT id,name,name_ar,commercial_name,tax_number FROM customers ORDER BY id"),
      db.query("SELECT tax_number FROM company_profile ORDER BY id LIMIT 1"),
      db.query("SELECT count(*)::int n FROM erp_sync_movements WHERE account_key IS NULL AND missing_since IS NULL"),
    ]);
    // Suggestions are only listed; nothing is linked without an administrator choosing it.
    const suggest = buildMatcher(customers.rows, profile.rows[0]?.tax_number?.trim() || null);
    res.json({
      unkeyed_movements: unkeyed.rows[0].n,
      customers: customers.rows.map(c => ({ id: c.id, name: c.name, name_ar: c.name_ar })),
      accounts: accounts.rows.map(({ tax_numbers, ...a }) => ({
        ...a, suggestions: a.customer_id || a.account_key <= 0 ? [] : suggest({ name: a.name ?? "", tax_numbers }),
      })),
    });
  }));

  router.post("/links", endpoint(async (req, res) => {
    const { account_key, customer_id } = z.object({
      account_key: z.number().int().positive().max(2147483647), customer_id: z.string().min(1).max(20),
    }).strict().parse(req.body);
    await transaction(db, async tx => {
      const { rows: [account] } = await tx.query(
        `SELECT COALESCE(btrim(e.name), btrim(a.account_name)) name, ${CONFLICT} conflict FROM erp_sync_accounts a
         LEFT JOIN erp_accounts e USING (account_key) LEFT JOIN erp_account_links l USING (account_key)
         WHERE a.account_key=$1`, [account_key]);
      if (!account?.name) throw fail(404, "الحساب غير موجود", "Account not found");
      if (account.conflict) throw fail(409, "رقم الحساب مسجل باسم مختلف؛ راجعه في صفحة العملاء", "This account number has another name; review it on the Customers page");
      if (!(await tx.query("SELECT 1 FROM customers WHERE id=$1", [customer_id])).rows.length)
        throw fail(404, "العميل غير موجود", "Customer not found");
      const { rows } = await tx.query(
        `INSERT INTO erp_account_links(account_key,account_name,customer_id,linked_by) VALUES($1,$2,$3,$4)
         ON CONFLICT (account_key) DO NOTHING RETURNING account_key`, [account_key, account.name, customer_id, req.user!.id]);
      if (!rows.length) throw fail(409, "الحساب مرتبط مسبقاً ولن يُستبدل", "Already linked; existing links are not replaced");
      await audit(tx, req.user!.id, "erp_sync.account_linked", `erp_account:${account_key}->customer:${customer_id}`);
    });
    res.status(201).json({ success: true });
  }));

  router.get("/reconciliation", endpoint(async (_req, res) => {
    const { rows } = await db.query(
      `SELECT source_database, data_year, count(*) FILTER (WHERE missing_since IS NULL)::int movements,
         COALESCE(sum(debit) FILTER (WHERE missing_since IS NULL),0)::float8 debit,
         COALESCE(sum(credit) FILTER (WHERE missing_since IS NULL),0)::float8 credit,
         count(*) FILTER (WHERE missing_since IS NULL AND is_opening_balance)::int opening_rows,
         count(*) FILTER (WHERE missing_since IS NULL AND account_key IS NULL)::int unkeyed,
         count(*) FILTER (WHERE missing_since IS NOT NULL)::int missing
       FROM erp_sync_movements GROUP BY source_database, data_year ORDER BY data_year, source_database`);
    res.json({ rows });
  }));

  router.get("/statement", endpoint(async (req, res) => {
    const q = z.object({ account: z.coerce.number().int().min(-2147483648).max(2147483647).optional(),
      customer: z.string().min(1).max(20).optional(), ...period })
      .refine(v => (v.account === undefined) !== (v.customer === undefined)).refine(ordered).parse(req.query);
    const { rows: accounts } = q.account !== undefined
      ? await db.query("SELECT account_key, account_name name FROM erp_sync_accounts WHERE account_key=$1", [q.account])
      : await db.query(`SELECT a.account_key, a.account_name name FROM erp_account_links l
          JOIN erp_sync_accounts a USING (account_key) LEFT JOIN erp_accounts e USING (account_key)
          WHERE l.customer_id=$1 AND NOT ${CONFLICT} ORDER BY a.account_key`, [q.customer]);
    if (!accounts.length) throw fail(404, "لا توجد حسابات مزامنة لهذا الاختيار", "No synced account for this selection");
    // One statement so opening balance, movements and totals share a snapshot.
    const { rows: [result] } = await db.query(`
      WITH base AS (SELECT * FROM erp_sync_movements WHERE account_key = ANY($1::int[]) AND missing_since IS NULL),
      opening AS (SELECT COALESCE(sum(COALESCE(debit,0)-COALESCE(credit,0)),0) balance FROM base WHERE $2::date IS NOT NULL AND transaction_date < $2::date),
      moves AS (SELECT *, sum(COALESCE(debit,0)-COALESCE(credit,0)) OVER w running, row_number() OVER w id FROM base
        WHERE ($2::date IS NULL OR transaction_date >= $2::date) AND ($3::date IS NULL OR transaction_date <= $3::date)
        WINDOW w AS (ORDER BY transaction_date, source_database, entry_item_guid))
      SELECT o.balance::float8 opening,
        (SELECT COALESCE(sum(debit),0)::float8 FROM moves) debit, (SELECT COALESCE(sum(credit),0)::float8 FROM moves) credit,
        (o.balance + COALESCE((SELECT sum(COALESCE(debit,0)-COALESCE(credit,0)) FROM moves),0))::float8 closing,
        COALESCE((SELECT json_agg(json_build_object('id',m.id,'date',m.transaction_date,'type',m.transaction_type,'voucher',m.voucher_no,
          'description',m.description,'opposite',m.opposite_account_name,'debit',COALESCE(m.debit,0)::float8,'credit',COALESCE(m.credit,0)::float8,
          'balance',(o.balance+m.running)::float8) ORDER BY m.id) FROM moves m),'[]'::json) rows
      FROM opening o`, [accounts.map(a => a.account_key), q.from ?? null, q.to ?? null]);
    res.json({ accounts, ...result });
  }));

  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error?.name === "ZodError") return res.status(400).json({ message: "البيانات المدخلة غير صالحة", message_en: "Invalid input" });
    if (error?.message_en) return res.status(error.status).json({ message: error.message, message_en: error.message_en });
    next(error);
  };
  router.use(errors);
  return router;
}
