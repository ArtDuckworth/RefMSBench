# notification-service Data Ownership

MongoDB database `notification` on the local replica set.

| Collection | Owned data |
|---|---|
| `notification_history` | Received event/command payload and message identity |
| `driver_offer_attempts` | Client-mode offer, expiry, retained accept/decline decision |
| `message_inbox` | Committed delivery deduplication keys |
| `message_outbox` | Offer-result payload, trace context, and publication claim/status |

Inbox, history and related offer/outbox writes share a transaction. A client decision commits with its result draft. Simulated timeout records history only.
