-- Additive and idempotent. Read-only mirror fed by the local ERP sync tool (tools/mpbf-erp-sync).
-- Separate from erp_accounts/erp_transactions and from every business table. Nothing here is ever deleted by the sync.

-- A dedicated write-to-staging scope for the sync key. Existing keys are unaffected.
ALTER TABLE integration_api_keys DROP CONSTRAINT IF EXISTS integration_api_keys_scopes_check;
ALTER TABLE integration_api_keys ADD CONSTRAINT integration_api_keys_scopes_check CHECK (
  cardinality(scopes) > 0 AND scopes <@ ARRAY['users:read','orders:read','production:read','customers:read',
    'warehouse:read','machines:read','attendance:read','products:read','erp:read','erp:sync','mcp:access']::text[]
);

CREATE TABLE IF NOT EXISTS erp_sync_runs (
  id uuid PRIMARY KEY,
  key_id integer NOT NULL,
  mode text NOT NULL CHECK (mode IN ('full','incremental')),
  dry_run boolean NOT NULL,
  base_run_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','committed','failed','abandoned')),
  received integer NOT NULL DEFAULT 0,
  rejected integer NOT NULL DEFAULT 0,
  summary jsonb,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz
);

CREATE TABLE IF NOT EXISTS erp_sync_batches (
  run_id uuid NOT NULL REFERENCES erp_sync_runs(id),
  kind text NOT NULL CHECK (kind IN ('accounts','movements')),
  seq integer NOT NULL,
  payload_hash char(64) NOT NULL,
  received integer NOT NULL,
  staged integer NOT NULL,
  rejected integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (run_id, kind, seq)
);

-- Codes and row identifiers only: never names, amounts, descriptions or credentials.
CREATE TABLE IF NOT EXISTS erp_sync_errors (
  id bigserial PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES erp_sync_runs(id),
  kind text NOT NULL,
  seq integer NOT NULL,
  row_number integer NOT NULL,
  row_ref text,
  code text NOT NULL,
  field text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS erp_sync_errors_run_idx ON erp_sync_errors (run_id, id);

CREATE TABLE IF NOT EXISTS erp_sync_movements (
  source_database text NOT NULL,
  entry_item_guid uuid NOT NULL,
  account_key integer,
  data_year integer,
  transaction_date date,
  account_name text,
  original_account_name text,
  tax_number text,
  transaction_type text,
  voucher_no text,
  description text,
  debit numeric(19,4),
  credit numeric(19,4),
  net_movement numeric(19,4),
  is_opening_balance boolean,
  parent_account_guid uuid,
  parent_account_key integer,
  parent_account_name text,
  opposite_account_name text,
  year_doc_no text,
  row_hash char(64) NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Set when the source no longer returns the row. The row itself is kept.
  missing_since timestamptz,
  last_run_id uuid NOT NULL,
  PRIMARY KEY (source_database, entry_item_guid)
);
CREATE INDEX IF NOT EXISTS erp_sync_movements_account_idx ON erp_sync_movements (account_key, transaction_date);

CREATE TABLE IF NOT EXISTS erp_sync_accounts (
  account_key integer PRIMARY KEY,
  account_name text,
  canonical_guid uuid,
  is_active boolean,
  source_created_at timestamp,
  source_updated_at timestamp,
  row_hash char(64) NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  missing_since timestamptz,
  last_run_id uuid NOT NULL
);

-- Staging keeps one row per source key (the latest received), so it never needs to be emptied.
CREATE TABLE IF NOT EXISTS erp_sync_staging_movements (
  source_database text NOT NULL,
  entry_item_guid uuid NOT NULL,
  account_key integer,
  data_year integer,
  transaction_date date,
  account_name text,
  original_account_name text,
  tax_number text,
  transaction_type text,
  voucher_no text,
  description text,
  debit numeric(19,4),
  credit numeric(19,4),
  net_movement numeric(19,4),
  is_opening_balance boolean,
  parent_account_guid uuid,
  parent_account_key integer,
  parent_account_name text,
  opposite_account_name text,
  year_doc_no text,
  row_hash char(64) NOT NULL,
  run_id uuid NOT NULL,
  PRIMARY KEY (source_database, entry_item_guid)
);
CREATE INDEX IF NOT EXISTS erp_sync_staging_movements_run_idx ON erp_sync_staging_movements (run_id);

CREATE TABLE IF NOT EXISTS erp_sync_staging_accounts (
  account_key integer PRIMARY KEY,
  account_name text,
  canonical_guid uuid,
  is_active boolean,
  source_created_at timestamp,
  source_updated_at timestamp,
  row_hash char(64) NOT NULL,
  run_id uuid NOT NULL
);
CREATE INDEX IF NOT EXISTS erp_sync_staging_accounts_run_idx ON erp_sync_staging_accounts (run_id);
