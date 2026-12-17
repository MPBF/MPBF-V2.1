-- Additive migration: allow multi-select punching types per category
-- Preserves all existing category rows untouched; applied to development DB only.

ALTER TABLE categories
  ADD COLUMN IF NOT EXISTS punching_types text[] NOT NULL DEFAULT ARRAY[]::text[];
