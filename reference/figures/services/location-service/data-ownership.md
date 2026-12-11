# location-service Data Ownership

Dedicated Redis instance `redis-location`.

| Key | Owned data |
|---|---|
| `geo:drivers:active` | Current geospatial position by driver ID |
| `zset:drivers:last-seen` | Observation timestamp by driver ID |

Coordinates and last-seen update atomically.
