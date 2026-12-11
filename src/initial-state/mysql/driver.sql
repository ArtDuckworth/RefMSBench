START TRANSACTION;
DELETE FROM driver.drivers;
INSERT INTO driver.drivers (driver_id, status)
WITH RECURSIVE cohort (n) AS (
  SELECT 1 UNION ALL SELECT n + 1 FROM cohort WHERE n < 400
)
SELECT 'drv_1001', 'available'
UNION ALL
SELECT CONCAT('drv_', LPAD(n, 4, '0')), 'available' FROM cohort;
COMMIT;
