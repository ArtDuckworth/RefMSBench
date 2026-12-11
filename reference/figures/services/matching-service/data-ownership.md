# Matching data ownership

Redis instance `redis-matching`. All keys expire.

| Key | Value | TTL |
|---|---|---|
| `lock:driver:{driverId}` | Ride-owned driver hold | 60 s |
| `match:ride:{rideId}` | Workflow ownership | 300 s |
| `match:ride:{rideId}:phase` | Search, reservation or offer phase, tried candidates, pending offer ID, expiry and publication flag | 300 s |
| `match:ride:{rideId}:result` | Replayable final result | 300 s |
| `inbox:matching:{messageId}` | Delivery deduplication claim | 300 s |
| `match:offer:outcome:{offerId}` | First accepted, declined or timeout outcome | 60 s |
| `match:offer:result:{offerId}` | List waking the waiting workflow | 60 s |

The phase retains offer identity across interrupted publication. Broker confirmation precedes the publication flag. Candidate ranking runs in memory.
