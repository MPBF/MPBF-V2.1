-- Archived orders keep their status and records; they are only hidden and frozen until restored.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS archived_at timestamp;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS archived_by integer REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_orders_archived ON orders(archived_at) WHERE archived_at IS NOT NULL;
