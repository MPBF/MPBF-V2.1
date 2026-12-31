/**
 * One ERP data set behind every ERP screen and tool: the CSV import until the first real sync is applied,
 * the synced mirror from then on. Both are exposed in the shape of erp_accounts / erp_transactions.
 * The fragments are fixed SQL used as "FROM ${source.accounts} a"; they never carry input.
 */
import type { Queryable } from "../integrations/common";

export type ErpSource = { kind: "csv" | "sync"; synced_at: string | null; accounts: string; transactions: string };

// Movements without an account or a date cannot appear on a statement; reconciliation counts them.
const USABLE = "missing_since IS NULL AND account_key IS NOT NULL AND transaction_date IS NOT NULL";

const SYNC_ACCOUNTS = `(
  SELECT account_key, COALESCE(NULLIF(btrim(account_name),''), '#' || account_key) AS name, canonical_guid,
    COALESCE(is_active,true) AS is_active
  FROM erp_sync_accounts WHERE missing_since IS NULL
  UNION ALL
  SELECT account_key, COALESCE(NULLIF(btrim(max(account_name)),''), '#' || account_key), NULL::uuid, true
  FROM erp_sync_movements m WHERE ${USABLE}
    AND NOT EXISTS (SELECT 1 FROM erp_sync_accounts d WHERE d.account_key=m.account_key AND d.missing_since IS NULL)
  GROUP BY account_key)`;

// Numbered per account, so a filter on account_key still reaches the index.
const SYNC_TRANSACTIONS = `(
  SELECT row_number() OVER (PARTITION BY account_key ORDER BY transaction_date, source_database, entry_item_guid)::int AS id,
    account_key, source_database, transaction_date, transaction_type, voucher_no, description,
    opposite_account_name AS opposite_account, tax_number, COALESCE(debit,0) AS debit, COALESCE(credit,0) AS credit,
    COALESCE(is_opening_balance,false) AS is_opening
  FROM erp_sync_movements WHERE ${USABLE})`;

export async function erpSource(db: Queryable): Promise<ErpSource> {
  const csv: ErpSource = { kind: "csv", synced_at: null, accounts: "erp_accounts", transactions: "erp_transactions" };
  if (!(await db.query("SELECT to_regclass('erp_sync_runs') IS NOT NULL AS ready")).rows[0].ready) return csv;
  const { rows: [run] } = await db.query(
    `SELECT finished_at FROM erp_sync_runs WHERE status='committed' AND NOT dry_run
       AND EXISTS (SELECT 1 FROM erp_sync_movements WHERE ${USABLE})
     ORDER BY finished_at DESC LIMIT 1`);
  if (!run) return csv;
  return { kind: "sync", synced_at: new Date(run.finished_at).toISOString(), accounts: SYNC_ACCOUNTS, transactions: SYNC_TRANSACTIONS };
}
