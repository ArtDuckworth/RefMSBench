TRUNCATE fare.estimates;
INSERT INTO fare.estimates (
  fare_estimate_id, passenger_id, pickup_lat, pickup_lng, dest_lat, dest_lng,
  amount_cents, currency, estimated_eta_seconds, created_at, expires_at
) VALUES (
  'fare_1001', 'psg_1001', 50.4501, 30.5234, 50.5126, 30.5853,
  2450, 'USD', 540, '2026-01-02T00:00:00Z', '2099-01-01T00:00:00Z'
);
