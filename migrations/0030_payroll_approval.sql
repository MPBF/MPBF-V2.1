-- Additive only: existing entries, monetary amounts and revisions remain untouched.
BEGIN;
ALTER TABLE payroll_months ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'draft';
CREATE TABLE IF NOT EXISTS payroll_reviews (
  id serial PRIMARY KEY,
  month varchar(7) NOT NULL REFERENCES payroll_months(month),
  revision integer NOT NULL,
  action varchar(16) NOT NULL CHECK (action IN ('save','approve','reopen')),
  actor_id integer NOT NULL REFERENCES users(id),
  reason text NOT NULL DEFAULT '',
  entries jsonb NOT NULL,
  totals jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (action <> 'reopen' OR length(trim(reason)) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_reviews_revision ON payroll_reviews(month, revision);
COMMIT;
