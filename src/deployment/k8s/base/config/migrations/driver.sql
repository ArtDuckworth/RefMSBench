-- One-shot schema for driver-service (NFR-06).
-- Applied by the compose migrate-mysql job against mysql-driver.

CREATE TABLE IF NOT EXISTS driver.drivers (
  driver_id VARCHAR(64) NOT NULL PRIMARY KEY,
  status VARCHAR(32) NOT NULL,
  desired VARCHAR(32) NOT NULL DEFAULT 'available',
  ride_id VARCHAR(64) NOT NULL DEFAULT '',
  reservation_id VARCHAR(64) NOT NULL DEFAULT ''
);
