-- Additive salary defaults, independent of monthly snapshots and attendance.
CREATE TABLE IF NOT EXISTS employee_salaries (
  user_id integer PRIMARY KEY REFERENCES users(id),
  salary numeric(11,2) NOT NULL CHECK (salary > 0),
  food numeric(11,2) NOT NULL DEFAULT 0 CHECK (food >= 0),
  other numeric(11,2) NOT NULL DEFAULT 0 CHECK (other >= 0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  last_request_id varchar(36) NOT NULL,
  updated_by integer NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
