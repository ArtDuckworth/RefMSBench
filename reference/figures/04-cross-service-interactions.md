# Cross-service interactions

| Flow | Diagram |
|---|---|
| Fare estimate | [Estimate, create and match](diagrams/sequences-index.md#appendix-estimate-create-and-match-in-full) · [fare publication and replay](services/fare-service/diagrams.md) |
| Ride request and matching | [Ride creation and matching](diagrams/sequences-index.md#ride-creation-and-matching) |
| Driver offer acceptance, decline and timeout | [Offer outcomes (S05)](diagrams/sequences-index.md#offer-outcomes-s05) |
| Ride start and cancel | [Ride start](diagrams/sequences-index.md#ride-start) · [ride cancel](diagrams/sequences-index.md#ride-cancel) |
| Ride completion and payment | [Completion and payment](diagrams/sequences-index.md#completion-and-payment) |
| Payment authorization | [Authorization outcomes (FR-05)](diagrams/sequences-index.md#payment-authorization-outcomes-fr-05) |
| Ride rating | [Ride rating](diagrams/sequences-index.md#ride-rating) |
| Driver location update | [Location update](diagrams/sequences-index.md#driver-location-update) |
| Fare-to-promo lookup (v2) | [Promo lookup](services/promo-service/diagrams.md) |

## Fare estimate

Persist the estimate, then confirm publication of `fare.estimated`. Failed confirmation returns 503. Replay reuses the stored estimate and event ID. A failed v2 promo lookup applies zero discount.

## Ride request and matching

Passenger eligibility and fare validation precede the atomic ride and match-draft insert. Acceptance publishes assignment and match result. No-match sets `matching_failed`.

## Driver offer outcomes

Acceptance settles the offer. Decline and local timeout require reservation release before retry. Simulated timeout publishes no reply. Client offers use gateway-to-notification REST. Scored scenarios use simulated offers.

## Ride start and cancel

A valid transition commits state and a lifecycle draft together. Matching starts the driver on `ride.started` and releases an identified reservation on cancellation or completion. Successful release restores desired availability and clears the Redis hold.

## Payment authorization and ride completion

| Authorization outcome | Ride completion |
|---|---|
| Authorized with an authorization ID | Commit `completed` with `paymentStatus=confirmation_pending`, a `ride.completed` event and a `payment.confirm.command` outbox row |
| Client error or response not authorized | Commit `completed` with `paymentStatus=failed` and `ride.completed`, without a confirm command |
| Transport failure, invalid response body or server error | Return 503 without committing completion; the ride remains `started` |

Payment stores an authorization and its event draft atomically. Confirmation validates identity, amount and currency. A replay republishes the recorded result and event before acknowledgement. Estimate authorization in S02 is independent of ride creation.

## Ride rating

Completed, unrated rides accept one rating and event draft. Payment confirmation can still be pending.

## Driver location update

JWT subject identifies the driver. Redis updates coordinates and last-seen together. Search excludes missing, zero and stale observations.

## Delivery and recovery

Outboxes publish at least once. Stable message identities support deduplication. HTTP response delivery and post-commit dispatch can overlap. Matching persists reservation intent before the RPC and offer identity before publication. [Service transactions and retries](services/)
