/**
 * Receiver for the local ERP sync tool. Batches land in staging; a commit applies one whole run to the
 * reporting tables in a single transaction. It never deletes, and never touches any business table.
 * Disabled unless ERP_SYNC_ENABLED=true.
 */
import { createHash } from "node:crypto";

import express, { Router, type ErrorRequestHandler, type Request, type Response } from "express";
import { z } from "zod";

import { ERP_SYNC_LIMITS, ERP_SYNC_SCOPE, accountSchema, batchSchema, beginRunSchema, commitSchema, movementSchema } from "../../shared/erp-sync";
import { endpoint, transaction, type Database, type Queryable } from "../integrations/common";
import { authenticateIntegrationBearer } from "../integrations/mcp-server";

const fail = (status: number, code: string, message: string) => Object.assign(new Error(message), { status, syncCode: code });
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const KINDS = {
  movements: {
    schema: movementSchema, table: "erp_sync_movements", staging: "erp_sync_staging_movements",
    keys: ["source_database", "entry_item_guid"],
    columns: {
      source_database: "text", entry_item_guid: "uuid", account_key: "integer", data_year: "integer", transaction_date: "date",
      account_name: "text", original_account_name: "text", tax_number: "text", transaction_type: "text", voucher_no: "text",
      description: "text", debit: "numeric", credit: "numeric", net_movement: "numeric", is_opening_balance: "boolean",
      parent_account_guid: "uuid", parent_account_key: "integer", parent_account_name: "text", opposite_account_name: "text", year_doc_no: "text",
    } as Record<string, string>,
  },
  accounts: {
    schema: accountSchema, table: "erp_sync_accounts", staging: "erp_sync_staging_accounts",
    keys: ["account_key"],
    columns: {
      account_key: "integer", account_name: "text", canonical_guid: "uuid", is_active: "boolean",
      source_created_at: "timestamp", source_updated_at: "timestamp",
    } as Record<string, string>,
  },
} as const;
type Kind = keyof typeof KINDS;

/** "12.5" and "12.5000" are the same value and must hash the same. */
const money = (value: unknown) => {
  if (typeof value !== "string") return value;
  const [whole, fraction = ""] = value.split(".");
  const result = `${whole.replace(/^(-?)0+(?=\d)/, "$1")}.${fraction.padEnd(4, "0")}`;
  return result === "-0.0000" ? "0.0000" : result;
};
const rowRef = (kind: Kind, value: unknown): string | null => {
  const row = value as Record<string, unknown> | null;
  const safe = (value: unknown) => (typeof value === "number" || typeof value === "string") ? String(value).slice(0, 80) : "?";
  if (!row || typeof row !== "object") return null;
  return kind === "movements" ? `${safe(row.source_database)}/${safe(row.entry_item_guid)}` : safe(row.account_key);
};

async function lockRun(tx: Queryable, id: string, keyId: number) {
  const { rows: [run] } = await tx.query("SELECT * FROM erp_sync_runs WHERE id=$1 AND key_id=$2 FOR UPDATE", [id, keyId]);
  if (!run) throw fail(404, "run_not_found", "عملية المزامنة غير موجودة");
  return run;
}
const lastCommitted = async (db: Queryable): Promise<string | null> =>
  (await db.query("SELECT id FROM erp_sync_runs WHERE status='committed' AND NOT dry_run ORDER BY finished_at DESC LIMIT 1")).rows[0]?.id ?? null;
const serialise = (tx: Queryable) => tx.query("SELECT pg_advisory_xact_lock(hashtext('mpbf_erp_sync'))");

async function stage(db: Database, runId: string, keyId: number, body: z.infer<typeof batchSchema>) {
  const { kind, seq, rows } = body, spec = KINDS[kind], payloadHash = sha(rows);
  return transaction(db, async tx => {
    const run = await lockRun(tx, runId, keyId);
    const { rows: [known] } = await tx.query("SELECT payload_hash,received,staged,rejected FROM erp_sync_batches WHERE run_id=$1 AND kind=$2 AND seq=$3", [runId, kind, seq]);
    if (known) {
      // A retry after a lost response returns the first answer without counting twice.
      if (known.payload_hash !== payloadHash) throw fail(409, "batch_conflict", "رقم الدفعة استُخدم لمحتوى مختلف");
      return { received: known.received, staged: known.staged, rejected: known.rejected, replayed: true };
    }
    if (run.status !== "open") throw fail(409, "run_closed", "عملية المزامنة مغلقة");

    const errors: { row_number: number; row_ref: string | null; code: string; field: string | null }[] = [];
    const valid = new Map<string, Record<string, unknown> & { row_number: number }>();
    rows.forEach((raw, index) => {
      const parsed = spec.schema.safeParse(raw);
      if (!parsed.success) {
        errors.push({ row_number: index + 1, row_ref: rowRef(kind, raw), code: "invalid_value", field: String(parsed.error.issues[0]?.path[0] ?? "") || null });
        return;
      }
      const data = parsed.data as Record<string, unknown>;
      const record = Object.fromEntries(Object.entries(spec.columns).map(([column, type]) => [column, type === "numeric" ? money(data[column]) : data[column]]));
      const key = JSON.stringify(spec.keys.map(column => record[column]));
      if (valid.has(key)) errors.push({ row_number: index + 1, row_ref: rowRef(kind, record), code: "duplicate_key", field: null });
      else valid.set(key, { ...record, row_hash: sha(record), row_number: index + 1 });
    });

    const columns = Object.entries(spec.columns);
    const definition = [...columns.map(([name, type]) => `${name} ${type}`), "row_hash char(64)", "row_number integer"].join(",");
    const join = spec.keys.map(column => `s.${column}=i.${column}`).join(" AND ");
    if (valid.size) {
      const { rows: repeated } = await tx.query(
        `SELECT i.row_number FROM jsonb_to_recordset($1::jsonb) i(${definition}) JOIN ${spec.staging} s ON ${join} WHERE s.run_id=$2`,
        [JSON.stringify([...valid.values()]), runId]);
      const numbers = new Set(repeated.map(row => row.row_number));
      for (const [key, record] of valid) if (numbers.has(record.row_number)) {
        errors.push({ row_number: record.row_number, row_ref: rowRef(kind, record), code: "duplicate_key", field: null });
        valid.delete(key);
      }
    }
    if (valid.size) {
      const names = [...columns.map(([name]) => name), "row_hash"];
      await tx.query(
        `INSERT INTO ${spec.staging}(${names.join(",")},run_id)
         SELECT ${names.join(",")},$2::uuid FROM jsonb_to_recordset($1::jsonb) i(${definition})
         ON CONFLICT (${spec.keys.join(",")}) DO UPDATE SET ${[...names, "run_id"].map(name => `${name}=excluded.${name}`).join(",")}`,
        [JSON.stringify([...valid.values()]), runId]);
    }
    if (errors.length) await tx.query(
      `INSERT INTO erp_sync_errors(run_id,kind,seq,row_number,row_ref,code,field)
       SELECT $1,$2,$3,e.row_number,e.row_ref,e.code,e.field FROM jsonb_to_recordset($4::jsonb) e(row_number int,row_ref text,code text,field text)`,
      [runId, kind, seq, JSON.stringify(errors)]);
    await tx.query("INSERT INTO erp_sync_batches(run_id,kind,seq,payload_hash,received,staged,rejected) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [runId, kind, seq, payloadHash, rows.length, valid.size, errors.length]);
    await tx.query("UPDATE erp_sync_runs SET received=received+$2, rejected=rejected+$3 WHERE id=$1", [runId, rows.length, errors.length]);
    return { received: rows.length, staged: valid.size, rejected: errors.length, replayed: false };
  });
}

/** Counts what the run changes and, unless it is a dry run, applies it. */
async function apply(tx: Queryable, kind: Kind, run: { id: string; mode: string; dry_run: boolean }, missing: unknown[]) {
  const spec = KINDS[kind];
  const join = spec.keys.map(column => `r.${column}=s.${column}`).join(" AND ");
  const { rows: [counts] } = await tx.query(
    `SELECT count(*) FILTER (WHERE r.row_hash IS NULL)::int inserted,
       count(*) FILTER (WHERE r.row_hash<>s.row_hash)::int updated,
       count(*) FILTER (WHERE r.row_hash=s.row_hash)::int unchanged,
       count(*) FILTER (WHERE r.missing_since IS NOT NULL)::int restored
     FROM ${spec.staging} s LEFT JOIN ${spec.table} r ON ${join} WHERE s.run_id=$1`, [run.id]);
  // Full runs: everything not received. Incremental runs: only the keys the tool reports as gone.
  const listed = run.mode === "incremental"
    ? `AND EXISTS (SELECT 1 FROM jsonb_to_recordset($2::jsonb) m(${spec.keys.map(c => `${c} ${spec.columns[c as keyof typeof spec.columns]}`).join(",")})
         WHERE ${spec.keys.map(column => `m.${column}=r.${column}`).join(" AND ")})` : "";
  const gone = `r.missing_since IS NULL AND NOT EXISTS (SELECT 1 FROM ${spec.staging} s WHERE s.run_id=$1 AND ${join}) ${listed}`;
  const values = run.mode === "incremental" ? [run.id, JSON.stringify(missing)] : [run.id];
  const { rows: [{ n }] } = await tx.query(`SELECT count(*)::int n FROM ${spec.table} r WHERE ${gone}`, values);
  if (!run.dry_run) {
    await tx.query(`UPDATE ${spec.table} r SET missing_since=clock_timestamp() WHERE ${gone}`, values);
    const names = [...Object.keys(spec.columns), "row_hash"];
    await tx.query(
      `INSERT INTO ${spec.table} AS r (${names.join(",")},last_run_id)
       SELECT ${names.join(",")},run_id FROM ${spec.staging} WHERE run_id=$1
       ON CONFLICT (${spec.keys.join(",")}) DO UPDATE SET
         ${names.filter(name => !(spec.keys as readonly string[]).includes(name)).map(name => `${name}=excluded.${name}`).join(",")},
         updated_at=CASE WHEN r.row_hash<>excluded.row_hash THEN clock_timestamp() ELSE r.updated_at END,
         last_seen_at=clock_timestamp(), missing_since=NULL, last_run_id=excluded.last_run_id`, [run.id]);
  }
  return { ...counts, missing: n };
}

async function commit(db: Database, runId: string, keyId: number, input: z.infer<typeof commitSchema>) {
  return transaction(db, async tx => {
    await serialise(tx);
    const run = await lockRun(tx, runId, keyId);
    // Idempotent: a retried commit returns the stored result.
    if (run.status === "committed" || run.status === "failed") return { status: run.status, ...run.summary };
    if (run.status !== "open") throw fail(409, "run_closed", "عملية المزامنة مغلقة");
    const close = async (status: "committed" | "failed", summary: object) => {
      await tx.query("UPDATE erp_sync_runs SET status=$2, summary=$3, finished_at=clock_timestamp() WHERE id=$1", [runId, status, JSON.stringify(summary)]);
      return { status, ...summary };
    };
    const { rows: [staged] } = await tx.query(
      `SELECT (SELECT count(*)::int FROM erp_sync_staging_movements WHERE run_id=$1) movements,
        (SELECT count(*)::int FROM erp_sync_staging_accounts WHERE run_id=$1) accounts,
        (SELECT COALESCE(sum(debit),0)::numeric(30,4)::text FROM erp_sync_staging_movements WHERE run_id=$1) debit,
        (SELECT COALESCE(sum(credit),0)::numeric(30,4)::text FROM erp_sync_staging_movements WHERE run_id=$1) credit,
        EXISTS (SELECT 1 FROM erp_sync_movements) has_movements, EXISTS (SELECT 1 FROM erp_sync_accounts) has_accounts`, [runId]);
    // All or nothing: a partial or faulty run never reaches the reporting tables.
    if (run.rejected) return close("failed", { reason: "rows_rejected", rejected: run.rejected });
    if (staged.movements !== input.expected_movements || staged.accounts !== input.expected_accounts)
      return close("failed", { reason: "count_mismatch", staged: { movements: staged.movements, accounts: staged.accounts } });
    if (staged.debit !== input.control_totals.debit || staged.credit !== input.control_totals.credit) return close("failed", { reason: "totals_mismatch" });
    if (run.mode === "full" && ((!staged.movements && staged.has_movements) || (!staged.accounts && staged.has_accounts)))
      return close("failed", { reason: "empty_source" });
    if (run.mode === "incremental" && run.base_run_id !== await lastCommitted(tx)) return close("failed", { reason: "full_required" });
    return close("committed", {
      dry_run: run.dry_run, mode: run.mode,
      movements: await apply(tx, "movements", run, input.missing_movements),
      accounts: await apply(tx, "accounts", run, input.missing_accounts.map(account_key => ({ account_key }))),
    });
  });
}

export function createErpSyncRouter(db: Database) {
  const router = Router();
  const keyId = (res: Response) => res.locals.syncKey as number;
  const runId = (req: Request) => z.string().uuid().parse(req.params.id);

  // Every check happens before the body is read.
  router.use((req, res, next) => {
    void (async () => {
      res.set("Cache-Control", "no-store");
      if (!req.secure) throw fail(403, "https_required", "يلزم اتصال HTTPS");
      const key = await authenticateIntegrationBearer(db, req, res, ERP_SYNC_SCOPE);
      if (key.scopes.length !== 1) throw fail(403, "dedicated_key_required", "يلزم مفتاح مخصص للمزامنة فقط");
      if (process.env.ERP_SYNC_ENABLED !== "true") throw fail(503, "sync_disabled", "المزامنة غير مفعلة في هذه البيئة");
      if (!(await db.query("SELECT to_regclass('erp_sync_runs') IS NOT NULL AS ready")).rows[0].ready)
        throw fail(503, "schema_missing", "جداول المزامنة غير مهيأة");
      res.locals.syncKey = key.id;
    })().then(() => next()).catch(next);
  });
  router.use(express.json({ limit: ERP_SYNC_LIMITS.bodyBytes }));

  router.get("/status", endpoint(async (_req, res) => {
    const { rows: [totals] } = await db.query(
      `SELECT (SELECT count(*)::int FROM erp_sync_movements) movements, (SELECT count(*)::int FROM erp_sync_movements WHERE missing_since IS NOT NULL) missing_movements,
        (SELECT count(*)::int FROM erp_sync_accounts) accounts, (SELECT count(*)::int FROM erp_sync_accounts WHERE missing_since IS NOT NULL) missing_accounts`);
    res.json({ last_committed_run_id: await lastCommitted(db), ...totals });
  }));

  router.post("/runs", endpoint(async (req, res) => {
    const input = beginRunSchema.parse(req.body);
    await transaction(db, async tx => {
      await serialise(tx);
      const { rows: [existing] } = await tx.query("SELECT key_id,mode,dry_run FROM erp_sync_runs WHERE id=$1", [input.run_id]);
      if (existing) {
        if (existing.key_id !== keyId(res) || existing.mode !== input.mode || existing.dry_run !== input.dry_run) throw fail(409, "run_conflict", "معرف العملية مستخدم");
        return;
      }
      if (input.mode === "incremental" && input.base_run_id !== await lastCommitted(tx)) throw fail(409, "full_required", "يلزم تنفيذ مزامنة كاملة");
      await tx.query("UPDATE erp_sync_runs SET status='abandoned', finished_at=clock_timestamp() WHERE status='open'");
      await tx.query("INSERT INTO erp_sync_runs(id,key_id,mode,dry_run,base_run_id) VALUES($1,$2,$3,$4,$5)",
        [input.run_id, keyId(res), input.mode, input.dry_run, input.base_run_id]);
    });
    res.status(201).json({ run_id: input.run_id });
  }));

  router.post("/runs/:id/batches", endpoint(async (req, res) => {
    res.json(await stage(db, runId(req), keyId(res), batchSchema.parse(req.body)));
  }));

  router.post("/runs/:id/commit", endpoint(async (req, res) => {
    res.json(await commit(db, runId(req), keyId(res), commitSchema.parse(req.body)));
  }));

  router.get("/runs/:id/errors", endpoint(async (req, res) => {
    const id = runId(req);
    const { rows } = await db.query(
      `SELECT e.kind,e.seq,e.row_number,e.row_ref,e.code,e.field FROM erp_sync_errors e JOIN erp_sync_runs r ON r.id=e.run_id
       WHERE e.run_id=$1 AND r.key_id=$2 ORDER BY e.id LIMIT 100`, [id, keyId(res)]);
    res.json({ rows });
  }));

  // Fixed answers only, so parser messages can never echo submitted data.
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error?.syncCode) return res.status(error.status).json({ code: error.syncCode, message: error.message });
    if (error?.name === "ZodError") return res.status(400).json({ code: "invalid_request", message: "طلب غير صالح" });
    if (error?.type === "entity.too.large") return res.status(413).json({ code: "batch_too_large", message: "حجم الدفعة أكبر من المسموح" });
    if (error?.type) return res.status(400).json({ code: "invalid_json", message: "تعذر قراءة الطلب" });
    next(error);
  };
  router.use(errors);
  return router;
}
