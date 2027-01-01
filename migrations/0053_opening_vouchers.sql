-- One opening-balance voucher (SB-001) holds several lines and carries its own date.
BEGIN;
ALTER TABLE factory_opening_balances ADD COLUMN IF NOT EXISTS line_number integer NOT NULL DEFAULT 1;
ALTER TABLE factory_opening_balances ADD COLUMN IF NOT EXISTS voucher_date date NOT NULL
  DEFAULT ((clock_timestamp() AT TIME ZONE 'Asia/Riyadh')::date);
ALTER TABLE factory_opening_balances DROP CONSTRAINT IF EXISTS factory_opening_balances_voucher_number_key;
CREATE UNIQUE INDEX IF NOT EXISTS factory_opening_balances_voucher_line ON factory_opening_balances(voucher_number,line_number);
COMMIT;
