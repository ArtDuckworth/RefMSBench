# ride-service Data Ownership

Dedicated PostgreSQL instance `postgres-ride`, database/schema `ride`.

| Table | Owned data |
|---|---|
| `ride.rides` | Lifecycle, assignment references, completion claim/token, final amount, payment coordination state |
| `ride.ratings` | One passenger rating per ride |
| `ride.outbox` | Pending/published lifecycle events and commands, message identity, trace context, claim state |

Assignment, lifecycle and payment status belong to the ride row. State changes commit with outgoing drafts.
