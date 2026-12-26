import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export type ErpAccount = { account_key: number; name: string; canonical_guid: string | null; is_active: boolean };
export type ErpTransaction = {
  account_key: number; source_database: string | null; transaction_date: string; transaction_type: string | null;
  voucher_no: string | null; description: string | null; opposite_account: string | null; tax_number: string | null;
  debit: string; credit: string; is_opening: boolean;
};

export class ErpFileError extends Error {
  status = 400;
  constructor(message: string, public message_en: string) { super(message); }
}

const value = (raw: string | undefined) => {
  const text = (raw ?? "").trim();
  return text && text !== "NULL" ? text : null;
};
const amount = /^-?\d{1,14}(\.\d{1,4})?$/;

function read(text: string, required: string[], label: string): Record<string, string>[] {
  const parsed = require("papaparse").parse(text.replace(/^\uFEFF/, ""), { header: true, skipEmptyLines: "greedy" });
  if (parsed.errors.length || !required.every(column => parsed.meta.fields?.includes(column)))
    throw new ErpFileError(`ملف ${label} غير صالح أو تنقصه أعمدة`, `The ${label} file is invalid or has missing columns`);
  if (!parsed.data.length) throw new ErpFileError(`ملف ${label} فارغ`, `The ${label} file is empty`);
  return parsed.data;
}
const badRow = (label: string, index: number) =>
  new ErpFileError(`قيمة غير صالحة في ملف ${label}، السطر ${index + 2}`, `Invalid value in the ${label} file, row ${index + 2}`);

export function parseErpAccounts(text: string): ErpAccount[] {
  const seen = new Set<number>();
  return read(text, ["AccountKey", "AccountName", "CanonicalGUID", "IsActive"], "DimAccount").map((row, index) => {
    const key = Number(row.AccountKey);
    const guid = value(row.CanonicalGUID);
    if (!Number.isSafeInteger(key) || key <= 0 || key > 2147483647 || seen.has(key) || !value(row.AccountName) ||
      (guid && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(guid))) throw badRow("DimAccount", index);
    seen.add(key);
    return { account_key: key, name: value(row.AccountName)!, canonical_guid: guid, is_active: row.IsActive !== "0" };
  });
}

/** Movements the ERP exported without an account key get a stable negative key,
 *  which can never collide with a real one, unless the name matches exactly. */
export function parseErpTransactions(text: string, accounts: ErpAccount[] = []):
  { rows: ErpTransaction[]; names: Map<number, string> } {
  const names = new Map<number, string>();
  const byName = new Map(accounts.map(a => [a.name, a.account_key]));
  let unkeyed = 0;
  const rows = read(text, ["AccountKey", "TransactionDate", "AccountName", "Debit", "Credit", "رقم السند", "IsOpeningBalance"], "AllAccountsStatement")
    .map((row, index) => {
      let key = Number(row.AccountKey);
      const name = value(row.AccountName);
      if (!value(row.AccountKey) && name) {
        key = byName.get(name) ?? -(++unkeyed);
        byName.set(name, key);
      }
      const date = row.TransactionDate?.slice(0, 10) ?? "";
      if (!Number.isSafeInteger(key) || key === 0 || key < -2147483647 || key > 2147483647 || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date ||
        !amount.test(row.Debit) || !amount.test(row.Credit)) throw badRow("AllAccountsStatement", index);
      names.set(key, name ?? `#${key}`);
      return {
        account_key: key, source_database: value(row.SourceDatabase), transaction_date: date,
        transaction_type: value(row.TransactionType), voucher_no: value(row["رقم السند"]), description: value(row.Description),
        opposite_account: value(row.OppositeAccountName), tax_number: value(row.TaxNumber),
        debit: row.Debit, credit: row.Credit, is_opening: row.IsOpeningBalance === "1",
      };
    });
  return { rows, names };
}
