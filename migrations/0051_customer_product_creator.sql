-- Who added each customer product. Older products stay NULL: it was never recorded.
ALTER TABLE customer_products ADD COLUMN IF NOT EXISTS created_by integer
  CONSTRAINT customer_products_created_by_users_id_fk REFERENCES users(id) ON DELETE SET NULL;
