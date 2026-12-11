-- One-shot schema for payment-service (NFR-06).
-- Roles and schema come from postgres init. Seed rows live in src/initial-state.

CREATE TABLE IF NOT EXISTS payment.methods (
  payment_method_id TEXT PRIMARY KEY,
  passenger_id TEXT NOT NULL,
  provider_reference TEXT NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment.authorizations (
  authorization_id TEXT PRIMARY KEY,
  passenger_id TEXT NOT NULL,
  fare_estimate_id TEXT,
  ride_id TEXT,
  payment_method_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  confirmation TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_auth_ride ON payment.authorizations (ride_id) WHERE ride_id IS NOT NULL;
GRANT ALL ON payment.methods TO payment;
GRANT ALL ON payment.authorizations TO payment;

CREATE TABLE IF NOT EXISTS payment.outbox (
  event_id TEXT PRIMARY KEY,
  envelope JSONB NOT NULL,
  claimed_at TIMESTAMPTZ,
  claim_token TEXT,
  published_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS payment_outbox_pending ON payment.outbox (event_id) WHERE published_at IS NULL;
GRANT ALL ON payment.outbox TO payment;
