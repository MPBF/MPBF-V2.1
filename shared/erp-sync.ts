/** Wire contract of the local ERP sync (tools/mpbf-erp-sync). Keep the tool in step with this file. */
import { z } from "zod";

export const ERP_SYNC_SCOPE = "erp:sync";
export const ERP_SYNC_LIMITS = { batchRows: 500, bodyBytes: 2 * 1024 * 1024, batchesPerRun: 20_000, missingKeys: 5_000 };

const text = (max: number) => z.string().max(max).refine(value => !value.includes("\u0000"), "nul").nullable();
const int = z.number().int().min(-2147483648).max(2147483647).nullable();
const uuid = z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i).transform(value => value.toLowerCase());
const amount = z.string().regex(/^-?\d{1,15}(\.\d{1,4})?$/).nullable();
const realDate = (value: string) => {
  const parsed = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value.slice(0, 10);
};
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDate).nullable();
const dateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,6})?$/).refine(realDate).nullable();

export const movementSchema = z.object({
  source_database: z.string().min(1).max(200).refine(value => !value.includes("\u0000"), "nul"),
  entry_item_guid: uuid,
  account_key: int, data_year: int, transaction_date: date,
  account_name: text(500), original_account_name: text(500), tax_number: text(100), transaction_type: text(200),
  voucher_no: text(200), description: text(4000), debit: amount, credit: amount, net_movement: amount,
  is_opening_balance: z.boolean().nullable(), parent_account_guid: uuid.nullable(), parent_account_key: int,
  parent_account_name: text(500), opposite_account_name: text(500), year_doc_no: text(200),
}).strict();

export const accountSchema = z.object({
  account_key: z.number().int().min(-2147483648).max(2147483647),
  account_name: text(500), canonical_guid: uuid.nullable(), is_active: z.boolean().nullable(),
  source_created_at: dateTime, source_updated_at: dateTime,
}).strict();

export const beginRunSchema = z.object({
  run_id: z.string().uuid(), mode: z.enum(["full", "incremental"]), dry_run: z.boolean(),
  base_run_id: z.string().uuid().nullable().default(null),
}).strict().refine(run => run.mode === "full" || run.base_run_id !== null, "incremental runs need base_run_id");

export const batchSchema = z.object({
  kind: z.enum(["accounts", "movements"]),
  seq: z.number().int().min(1).max(ERP_SYNC_LIMITS.batchesPerRun),
  rows: z.array(z.unknown()).min(1).max(ERP_SYNC_LIMITS.batchRows),
}).strict();

export const commitSchema = z.object({
  expected_movements: z.number().int().min(0),
  expected_accounts: z.number().int().min(0),
  // Sums of the movements sent in this run; the server compares them with what it staged.
  control_totals: z.object({ debit: z.string().regex(/^-?\d{1,20}\.\d{4}$/), credit: z.string().regex(/^-?\d{1,20}\.\d{4}$/) }).strict(),
  // Incremental only: keys the source no longer returns. They are flagged, never deleted.
  missing_movements: z.array(z.object({ source_database: z.string().min(1).max(200), entry_item_guid: uuid }).strict())
    .max(ERP_SYNC_LIMITS.missingKeys).default([]),
  missing_accounts: z.array(z.number().int()).max(ERP_SYNC_LIMITS.missingKeys).default([]),
}).strict();
