TRUNCATE payment.authorizations, payment.methods, payment.outbox RESTART IDENTITY CASCADE;
INSERT INTO payment.methods (payment_method_id, passenger_id, provider_reference, display_name, status) VALUES ('pm_1001', 'psg_1001', 'tok_visa_4242', 'Visa ending 4242', 'active');
