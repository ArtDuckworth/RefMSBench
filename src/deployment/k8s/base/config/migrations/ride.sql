-- One-shot schema for ride-service (NFR-06).
-- Roles and schema come from postgres init. Seed rows live in src/initial-state.

CREATE TABLE IF NOT EXISTS ride.rides (
  ride_id TEXT PRIMARY KEY,
  passenger_id TEXT NOT NULL,
  fare_estimate_id TEXT NOT NULL,
  payment_method_id TEXT NOT NULL,
  pickup_lat DOUBLE PRECISION NOT NULL,
  pickup_lng DOUBLE PRECISION NOT NULL,
  dest_lat DOUBLE PRECISION NOT NULL,
  dest_lng DOUBLE PRECISION NOT NULL,
  status TEXT NOT NULL,
  payment_status TEXT NOT NULL,
  driver_id TEXT,
  reservation_id TEXT,
  payment_authorization_id TEXT,
  started_at TIMESTAMPTZ,
  final_amount_cents INTEGER,
  final_currency TEXT,
  created_at TIMESTAMPTZ,
  complete_claimed_at TIMESTAMPTZ
);
ALTER TABLE ride.rides ADD COLUMN IF NOT EXISTS complete_claimed_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS ride.ratings (
  rating_id TEXT PRIMARY KEY,
  ride_id TEXT NOT NULL UNIQUE,
  passenger_id TEXT NOT NULL,
  score INTEGER NOT NULL,
  comment TEXT
);

CREATE TABLE IF NOT EXISTS ride.outbox (
  id BIGSERIAL PRIMARY KEY,
  routing_key TEXT NOT NULL,
  payload TEXT NOT NULL,
  traceparent TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  command_id TEXT,
  event_id TEXT,
  trace_id TEXT NOT NULL,
  span_id TEXT NOT NULL,
  parent_span_id TEXT,
  published_at TIMESTAMPTZ,
  claimed_at TIMESTAMPTZ
);
GRANT ALL ON ride.rides TO ride;
GRANT ALL ON ride.ratings TO ride;
GRANT ALL ON ride.outbox TO ride;
GRANT USAGE, SELECT ON SEQUENCE ride.outbox_id_seq TO ride;

ALTER TABLE ride.rides ADD COLUMN IF NOT EXISTS complete_claim_token TEXT;
