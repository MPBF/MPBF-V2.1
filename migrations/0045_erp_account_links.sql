CREATE TABLE IF NOT EXISTS erp_account_links (
  account_key integer PRIMARY KEY,
  account_name text NOT NULL,
  customer_id varchar(20) NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  linked_by integer REFERENCES users(id) ON DELETE SET NULL,
  linked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS erp_account_links_customer_idx ON erp_account_links (customer_id);
