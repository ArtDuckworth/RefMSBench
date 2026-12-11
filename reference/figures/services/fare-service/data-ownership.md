# fare-service Data Ownership

Dedicated PostgreSQL instance `postgres-fare`, database/schema `fare`.

| Table | Owned data |
|---|---|
| `fare.estimates` | Passenger reference, requested coordinates, amount/currency, ETA, creation time, expiry |

Quote inputs belong to each estimate. Final fares are calculated on demand.
