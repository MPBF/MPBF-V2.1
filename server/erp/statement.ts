import { erpSource } from "./source";

import type { Queryable } from "../integrations/common";

/** Ledger of one ERP account. One statement so opening balance, movements and totals share a snapshot. */
export async function readErpStatement(db: Queryable, account: number, from?: string, to?: string) {
  const source = await erpSource(db);
  const found = (await db.query(`SELECT account_key, name FROM ${source.accounts} a WHERE account_key=$1`, [account])).rows[0];
  if (!found) return null;
  const { rows: [result] } = await db.query(`
    WITH tx AS (SELECT * FROM ${source.transactions} t WHERE account_key=$1),
    opening AS (
      SELECT COALESCE(sum(debit-credit),0) balance FROM tx
      WHERE $2::date IS NOT NULL AND transaction_date < $2::date
    ), moves AS (
      SELECT id, transaction_date, transaction_type, voucher_no, description, opposite_account, debit, credit,
        sum(debit-credit) OVER (ORDER BY transaction_date, id) running
      FROM tx WHERE ($2::date IS NULL OR transaction_date >= $2::date) AND ($3::date IS NULL OR transaction_date <= $3::date)
    )
    SELECT o.balance::float8 opening,
      (SELECT COALESCE(sum(debit),0)::float8 FROM moves) debit,
      (SELECT COALESCE(sum(credit),0)::float8 FROM moves) credit,
      (o.balance + COALESCE((SELECT sum(debit-credit) FROM moves),0))::float8 closing,
      COALESCE((SELECT json_agg(json_build_object('id',m.id,'date',m.transaction_date,'type',m.transaction_type,
        'voucher',m.voucher_no,'description',m.description,'opposite',m.opposite_account,
        'debit',m.debit::float8,'credit',m.credit::float8,'balance',(o.balance+m.running)::float8)
        ORDER BY m.transaction_date, m.id) FROM moves m),'[]'::json) rows
    FROM opening o`, [account, from ?? null, to ?? null]);
  return { account: found, ...result };
}
