-- Additive development migration; no attendance or employee records are changed.
CREATE TABLE IF NOT EXISTS payroll_months (
  month varchar(7) PRIMARY KEY,
  revision integer NOT NULL DEFAULT 0,
  entries jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_commit_id varchar(36),
  updated_by integer REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS payroll_previews (
  id varchar(36) PRIMARY KEY,
  month varchar(7) NOT NULL,
  revision integer NOT NULL,
  actor_id integer NOT NULL REFERENCES users(id),
  entries jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  committed_revision integer
);
CREATE INDEX IF NOT EXISTS idx_payroll_previews_expiry ON payroll_previews(expires_at);
