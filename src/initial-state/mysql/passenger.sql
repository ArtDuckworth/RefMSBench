START TRANSACTION;
DELETE FROM passenger.profiles;
INSERT INTO passenger.profiles (passenger_id, display_name, phone_number, status, default_payment_method_id) VALUES
  ('psg_1001', 'Rider One', '+15555550101', 'active', 'pm_1001');
COMMIT;
