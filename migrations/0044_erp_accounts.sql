CREATE TABLE IF NOT EXISTS erp_accounts (
  account_key integer PRIMARY KEY,
  name text NOT NULL,
  canonical_guid uuid,
  is_active boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS erp_transactions (
  id serial PRIMARY KEY,
  account_key integer NOT NULL,
  source_database text,
  transaction_date date NOT NULL,
  transaction_type text,
  voucher_no text,
  description text,
  opposite_account text,
  tax_number text,
  debit numeric(18,4) NOT NULL,
  credit numeric(18,4) NOT NULL,
  is_opening boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS erp_transactions_account_date_idx ON erp_transactions (account_key, transaction_date, id);
