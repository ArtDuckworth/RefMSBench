-- One-shot schema for passenger-service (NFR-06).
-- Applied by the compose/k8s migrate-mysql job against mysql-passenger.
-- Seed rows live in src/initial-state, not here.

CREATE TABLE IF NOT EXISTS passenger.profiles (
  passenger_id VARCHAR(64) NOT NULL PRIMARY KEY,
  display_name VARCHAR(255) NOT NULL,
  phone_number VARCHAR(32) NOT NULL,
  status VARCHAR(32) NOT NULL,
  default_payment_method_id VARCHAR(64) NULL,
  preferences JSON NULL
);

SET @has_prefs := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = 'passenger' AND table_name = 'profiles' AND column_name = 'preferences'
);
SET @sql := IF(@has_prefs = 0,
  'ALTER TABLE passenger.profiles ADD COLUMN preferences JSON NULL',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
