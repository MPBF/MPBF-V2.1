-- Additive: Modern Studio tables only.
CREATE TABLE IF NOT EXISTS studio_settings_versions (
  version serial PRIMARY KEY,
  config jsonb NOT NULL,
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS studio_projects (
  id serial PRIMARY KEY,
  name text NOT NULL,
  customer_id varchar(20) REFERENCES customers(id) ON DELETE SET NULL,
  current_version integer NOT NULL DEFAULT 1,
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS studio_versions (
  project_id integer NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
  version integer NOT NULL,
  design jsonb NOT NULL,
  weight_grams numeric NOT NULL,
  snapshot text,
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_by integer REFERENCES users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  PRIMARY KEY (project_id, version)
);
CREATE TABLE IF NOT EXISTS studio_quote_requests (
  id serial PRIMARY KEY,
  project_id integer NOT NULL,
  version integer NOT NULL,
  notes text,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','in_progress','done','cancelled')),
  requested_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, version) REFERENCES studio_versions(project_id, version) ON DELETE CASCADE,
  UNIQUE (project_id, version)
);
