CREATE TABLE IF NOT EXISTS availability_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 0,
  operation_id TEXT NOT NULL DEFAULT 'initial'
);

INSERT OR IGNORE INTO availability_meta (id, revision, operation_id)
VALUES (1, 0, 'initial');

CREATE TABLE IF NOT EXISTS vehicle_unavailable_dates (
  vehicle_id TEXT NOT NULL CHECK (vehicle_id IN ('ertiga', 'swift')),
  unavailable_date TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  PRIMARY KEY (vehicle_id, unavailable_date),
  CHECK (length(unavailable_date) = 10)
);

CREATE INDEX IF NOT EXISTS idx_unavailable_dates_date
ON vehicle_unavailable_dates (unavailable_date);
