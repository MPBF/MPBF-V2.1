-- Opening balances (stock that existed before recording started), direct warehouse
-- receipts for unrecorded production, and warehouse closure of production orders.
BEGIN;
-- An opening balance has no production order.
ALTER TABLE factory_inventory ALTER COLUMN production_order_id DROP NOT NULL;
ALTER TABLE factory_delivery_items ALTER COLUMN production_order_id DROP NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='factory_inventory_customer_product_id_customer_products_id_fk') THEN
    ALTER TABLE factory_inventory ADD CONSTRAINT factory_inventory_customer_product_id_customer_products_id_fk
      FOREIGN KEY (customer_product_id) REFERENCES customer_products(id) ON DELETE RESTRICT;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS factory_opening_balances (
  id serial PRIMARY KEY,
  voucher_number varchar(50) NOT NULL UNIQUE,
  inventory_id integer NOT NULL UNIQUE REFERENCES factory_inventory(id) ON DELETE RESTRICT,
  quantity_kg numeric(14,2) NOT NULL CHECK (quantity_kg > 0),
  notes text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  voided_at timestamptz,
  voided_by integer REFERENCES users(id) ON DELETE SET NULL
);
ALTER TABLE factory_receipts ADD COLUMN IF NOT EXISTS is_direct boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS factory_order_closures (
  production_order_id integer PRIMARY KEY REFERENCES factory_execution(production_order_id) ON DELETE CASCADE,
  basis varchar(20) NOT NULL CHECK (basis IN ('cutting','printing','film','required')),
  basis_kg numeric(14,2) NOT NULL CHECK (basis_kg >= 0),
  received_kg numeric(14,2) NOT NULL CHECK (received_kg >= 0),
  waste_kg numeric(14,2) NOT NULL CHECK (waste_kg >= 0),
  reason text NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_by integer REFERENCES users(id) ON DELETE SET NULL
);
COMMIT;
