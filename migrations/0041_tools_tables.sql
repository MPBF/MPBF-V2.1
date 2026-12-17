-- Additive migration for Admin Plastic Production Tools (Bag Weight Records & Experimental Blends)
-- Applied to development DB only until production approval.

CREATE TABLE IF NOT EXISTS experimental_blends (
  id serial PRIMARY KEY NOT NULL,
  blend_number varchar(50) NOT NULL,
  machine_id varchar(20) NOT NULL REFERENCES machines(id) ON DELETE RESTRICT,
  screw_type varchar(10) NOT NULL DEFAULT 'A',
  notes text,
  motor_speed_a numeric(8, 2),
  heater1_a numeric(8, 2),
  heater2_a numeric(8, 2),
  heater3_a numeric(8, 2),
  motor_speed_b numeric(8, 2),
  heater1_b numeric(8, 2),
  heater2_b numeric(8, 2),
  heater3_b numeric(8, 2),
  heater_filter numeric(8, 2),
  heater_mold numeric(8, 2),
  heater_mold_head numeric(8, 2),
  film_size_cm numeric(8, 2),
  thickness_u numeric(8, 2),
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS experimental_blend_items (
  id serial PRIMARY KEY NOT NULL,
  blend_id integer NOT NULL REFERENCES experimental_blends(id) ON DELETE CASCADE,
  screw varchar(5) NOT NULL DEFAULT 'A',
  material_type varchar(50) NOT NULL,
  quantity numeric(10, 2) NOT NULL,
  percentage numeric(5, 2)
);

CREATE INDEX IF NOT EXISTS idx_experimental_blend_items_blend_id
  ON experimental_blend_items(blend_id);

CREATE TABLE IF NOT EXISTS bag_weight_records (
  id serial PRIMARY KEY NOT NULL,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bag_type varchar(30) NOT NULL,
  width_cm numeric(8, 2) NOT NULL,
  length_cm numeric(8, 2) NOT NULL,
  side_gusset_cm numeric(8, 2) NOT NULL DEFAULT 0,
  thickness_micron numeric(8, 2) NOT NULL,
  layers integer NOT NULL DEFAULT 1,
  density numeric(6, 3) NOT NULL,
  grams_per_bag numeric(12, 4) NOT NULL,
  bags_per_kg numeric(12, 2) NOT NULL,
  area_m2 numeric(12, 4) NOT NULL,
  notes varchar(200),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bag_weight_records_user_id
  ON bag_weight_records(user_id, created_at DESC);
