-- One-shot schema for fare-service (NFR-06).
-- Roles and schema come from postgres init. Seed rows live in src/initial-state.

CREATE TABLE IF NOT EXISTS fare.estimates (
  fare_estimate_id TEXT PRIMARY KEY,
  passenger_id TEXT NOT NULL,
  pickup_lat DOUBLE PRECISION NOT NULL,
  pickup_lng DOUBLE PRECISION NOT NULL,
  dest_lat DOUBLE PRECISION NOT NULL,
  dest_lng DOUBLE PRECISION NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  estimated_eta_seconds INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
GRANT ALL ON fare.estimates TO fare;
