# payment-service Data Ownership

Dedicated PostgreSQL instance `postgres-payment`, database/schema `payment`.

| Table | Owned data |
|---|---|
| `payment.methods` | Passenger reference, provider reference, display name, status |
| `payment.authorizations` | Estimate or ride reference, method, amount/currency, authorization status, confirmation outcome |
| `payment.outbox` | Authorization-event envelope and publication claim/status |

Confirmation updates the authorization row. Creation commits with an event draft. Command replay republishes the stored outcome.
