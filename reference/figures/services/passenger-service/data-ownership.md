# passenger-service Data Ownership

Dedicated MySQL instance `mysql-passenger`, database `passenger`.

| Table | Owned data |
|---|---|
| `passenger.profiles` | Profile, preferences, status, default payment-method ID |

Payment method IDs are opaque references. Active profile status grants ride eligibility.
