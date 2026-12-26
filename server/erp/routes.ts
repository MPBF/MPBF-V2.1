import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { pool } from "../db";
import { requirePermission } from "../auth";
import { logSafeError } from "../utils/safe-error-log";
import { ErpFileError, parseErpAccounts, parseErpTransactions } from "./import";

const router = Router();
router.use(requirePermission("admin"));
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });

const handle = (work: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { work(req, res).catch(error => {
    if (error instanceof ErpFileError) return res.status(400).json({ message: error.message, message_en: error.message_en });
    if (error instanceof z.ZodError) return res.status(400).json({ message: "البيانات المدخلة غير صالحة", message_en: "Invalid input" });
    logSafeError(error);
    next(error);
  }); };

router.get("/accounts", handle(async (_req, res) => {
  const { rows } = await pool.query(`
    SELECT a.account_key, a.name, a.is_active, COALESCE(t.movements,0)::int movements,
      COALESCE(t.debit,0)::float8 debit, COALESCE(t.credit,0)::float8 credit,
      COALESCE(t.debit-t.credit,0)::float8 balance, t.last_date::text last_date
    FROM erp_accounts a LEFT JOIN (
      SELECT account_key, count(*) movements, sum(debit) debit, sum(credit) credit, max(transaction_date) last_date
      FROM erp_transactions GROUP BY account_key) t USING (account_key)
    ORDER BY a.name, a.account_key`);
  res.json(rows);
}));

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(text => !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().slice(0, 10) === text);

router.get("/statement", handle(async (req, res) => {
  const { account, from, to } = z.object({
    account: z.coerce.number().int().min(-2147483647).max(2147483647), from: day.optional(), to: day.optional(),
  }).refine(q => !q.from || !q.to || q.from <= q.to).parse(req.query);
  const found = (await pool.query("SELECT account_key, name FROM erp_accounts WHERE account_key=$1", [account])).rows[0];
  if (!found) return res.status(404).json({ message: "الحساب غير موجود", message_en: "Account not found" });
  const params = [account, from ?? null, to ?? null];
  // One statement so opening balance, movements and totals share a snapshot.
  const { rows: [result] } = await pool.query(`
    WITH opening AS (
      SELECT COALESCE(sum(debit-credit),0) balance FROM erp_transactions
      WHERE account_key=$1 AND $2::date IS NOT NULL AND transaction_date < $2::date
    ), moves AS (
      SELECT id, transaction_date, transaction_type, voucher_no, description, opposite_account, debit, credit,
        sum(debit-credit) OVER (ORDER BY transaction_date, id) running
      FROM erp_transactions WHERE account_key=$1
        AND ($2::date IS NULL OR transaction_date >= $2::date) AND ($3::date IS NULL OR transaction_date <= $3::date)
    )
    SELECT o.balance::float8 opening,
      (SELECT COALESCE(sum(debit),0)::float8 FROM moves) debit,
      (SELECT COALESCE(sum(credit),0)::float8 FROM moves) credit,
      (o.balance + COALESCE((SELECT sum(debit-credit) FROM moves),0))::float8 closing,
      COALESCE((SELECT json_agg(json_build_object('id',m.id,'date',m.transaction_date,'type',m.transaction_type,
        'voucher',m.voucher_no,'description',m.description,'opposite',m.opposite_account,
        'debit',m.debit::float8,'credit',m.credit::float8,'balance',(o.balance+m.running)::float8)
        ORDER BY m.transaction_date, m.id) FROM moves m),'[]'::json) rows
    FROM opening o`, params);
  res.json({ account: found, ...result });
}));

// The browser gzips both files so large exports stay under the hosting request limit.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 2, fields: 0 } })
  .fields([{ name: "accounts", maxCount: 1 }, { name: "transactions", maxCount: 1 }]);

const unzip = (file: Express.Multer.File) => {
  try { return gunzipSync(file.buffer, { maxOutputLength: 150 * 1024 * 1024 }).toString("utf8"); }
  catch { throw new ErpFileError("تعذر قراءة الملف أو أنه أكبر من الحد المسموح", "The file cannot be read or is too large"); }
};

let importing = false;
router.post("/import", (req, res, next) => upload(req, res, error => {
  if (error) return res.status(400).json({ message: "حجم الملف أو عدد الملفات غير مسموح", message_en: "File size or count not allowed" });
  next();
}), handle(async (req, res) => {
  const commit = req.query.commit === "1";
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  if (!files?.accounts?.[0] || !files.transactions?.[0])
    throw new ErpFileError("اختر ملف الحسابات وملف الحركات", "Choose both the accounts and transactions files");
  if (importing) return res.status(409).json({ message: "يوجد استيراد قيد التنفيذ", message_en: "Another import is running" });
  importing = true;
  try {
    const accounts = parseErpAccounts(unzip(files.accounts[0]));
    const { rows: moves, names } = parseErpTransactions(unzip(files.transactions[0]), accounts);
    // Keep movements whose account is absent from the dimension file visible.
    const known = new Set(accounts.map(a => a.account_key));
    let added = 0;
    for (const [key, name] of names) if (!known.has(key)) {
      accounts.push({ account_key: key, name, canonical_guid: null, is_active: true }); added++;
    }
    let from = moves[0].transaction_date, to = from;
    for (const m of moves) { if (m.transaction_date < from) from = m.transaction_date; if (m.transaction_date > to) to = m.transaction_date; }
    const summary = { accounts: accounts.length, transactions: moves.length, addedAccounts: added, from, to };
    if (!commit) {
      const { rows: [current] } = await pool.query(`SELECT (SELECT count(*)::int FROM erp_accounts) accounts,
        (SELECT count(*)::int FROM erp_transactions) transactions`);
      return res.json({ ...summary, current });
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('erp-import',0))");
      await client.query("DELETE FROM erp_transactions");
      await client.query("DELETE FROM erp_accounts");
      for (let i = 0; i < accounts.length; i += 2000)
        await client.query(`INSERT INTO erp_accounts(account_key,name,canonical_guid,is_active)
          SELECT * FROM jsonb_to_recordset($1::jsonb) x(account_key int,name text,canonical_guid uuid,is_active boolean)`,
        [JSON.stringify(accounts.slice(i, i + 2000))]);
      for (let i = 0; i < moves.length; i += 5000)
        await client.query(`INSERT INTO erp_transactions(account_key,source_database,transaction_date,transaction_type,
            voucher_no,description,opposite_account,tax_number,debit,credit,is_opening)
          SELECT * FROM jsonb_to_recordset($1::jsonb) x(account_key int,source_database text,transaction_date date,
            transaction_type text,voucher_no text,description text,opposite_account text,tax_number text,
            debit numeric,credit numeric,is_opening boolean)`,
        [JSON.stringify(moves.slice(i, i + 5000))]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
    res.json(summary);
  } finally { importing = false; }
}));

export default router;
