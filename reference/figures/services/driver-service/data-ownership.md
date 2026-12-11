# driver-service Data Ownership

Dedicated MySQL instance `mysql-driver`, database `driver`.

| Table | Owned data |
|---|---|
| `driver.drivers` | Current/desired availability, ride ID, reservation ID |

A process-local cache serves reads. Driver and vehicle profiles project availability and fixed display defaults.
