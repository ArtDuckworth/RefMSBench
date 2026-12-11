# Whole-app UML sequences

AMQP labels identify routing keys or event types. After commit, HTTP response and outbox dispatch can overlap. [Flow contracts](../04-cross-service-interactions.md) · [Service diagrams](../services/) · [Notation](legend.md)

| Figure | Interaction classes exercised |
|---|---|
| Ride creation and matching (+ appendix) | REST, gRPC, async command-response, event |
| Ride start | REST, event, gRPC |
| Ride cancel | REST, event, gRPC |
| Completion and payment (+ appendix) | REST, gRPC, async command-response, event |
| Ride rating | REST, event |
| Offer outcomes (S05) | async command-response, gRPC, event |
| Payment authorization outcomes (FR-05) | REST, async command-response, event |
| Driver location update | REST |

S08 mix also runs estimate-only, S02 estimate authorize, profile reads, and availability updates. Rating does not wait for `payment.result`.

## Ride creation and matching

```mermaid
sequenceDiagram
  actor Passenger
  participant Gw as api-gateway
  participant Ride as ride-service
  participant Match as matching-service
  participant Drv as driver-service
  participant Ntf as notification-service

  Passenger->>Gw: create ride
  Gw->>Ride: create ride
  Ride-->>Gw: requested
  Gw-->>Passenger: requested
  Ride->>Match: match.request.command
  Match->>Drv: ReserveDriver
  Match->>Ntf: driver.offer.command
  Ntf-->>Match: driver.offer.result accepted
  Match-->>Ride: match.result matched
```

**Caption.** UML reduced creation and matching. One accepted offer. Response delivery and match dispatch can overlap after commit.

## Appendix: estimate, create, and match in full

```mermaid
sequenceDiagram
  actor Passenger
  participant Gw as api-gateway
  participant Fare as fare-service
  participant Ride as ride-service
  participant Pax as passenger-service
  participant Match as matching-service
  participant Loc as location-service
  participant Drv as driver-service
  participant Ntf as notification-service

  Passenger->>Gw: request fare estimate
  Gw->>Fare: create estimate
  Fare->>Ntf: fare.estimated
  Fare-->>Gw: FareEstimate
  Gw-->>Passenger: FareEstimate
  Passenger->>Gw: create ride
  Gw->>Ride: create ride
  Ride->>Pax: ride-context
  Ride->>Fare: ResolveFareEstimate
  Ride-->>Gw: requested
  Gw-->>Passenger: requested
  Ride->>Match: match.request.command
  Match->>Loc: FindNearbyDrivers
  Match->>Drv: ReserveDriver
  Match->>Ntf: driver.offer.command
  Ntf-->>Match: driver.offer.result accepted
  Match->>Ntf: driver.assignment
  Match-->>Ride: match.result matched
  Ride->>Ntf: ride.accepted
  Ride->>Match: ride.accepted
```

**Caption.** UML estimate, creation and matching. Fare waits for publisher confirmation. The accepted match produces assignment and result messages.

## Ride start

```mermaid
sequenceDiagram
  actor Driver
  participant Gw as api-gateway
  participant Ride as ride-service
  participant Match as matching-service
  participant Drv as driver-service
  participant Ntf as notification-service

  Driver->>Gw: start ride
  Gw->>Ride: start ride
  Ride-->>Gw: started
  Gw-->>Driver: started
  Ride->>Ntf: ride.started
  Ride->>Match: ride.started
  Match->>Drv: StartDriverRide
```

**Caption.** UML ride start. The state and event draft commit together. Matching starts the reserved driver after delivery.

## Ride cancel

```mermaid
sequenceDiagram
  actor Passenger
  participant Gw as api-gateway
  participant Ride as ride-service
  participant Match as matching-service
  participant Drv as driver-service
  participant Ntf as notification-service

  Passenger->>Gw: cancel ride
  Gw->>Ride: cancel ride
  Ride-->>Gw: cancelled
  Gw-->>Passenger: cancelled
  Ride->>Ntf: ride.cancelled
  Ride->>Match: ride.cancelled
  alt reservation present
    Match->>Drv: ReleaseDriver
  else no reservation
    Note over Match: no release required
  end
```

**Caption.** UML cancellation. Matching releases an identified reservation. A late match after cancellation can trigger compensating release.

## Completion and payment

```mermaid
sequenceDiagram
  actor Driver
  participant Gw as api-gateway
  participant Ride as ride-service
  participant Fare as fare-service
  participant Pay as payment-service

  Driver->>Gw: complete ride
  Gw->>Ride: complete ride
  Ride->>Fare: CalculateFinalFare
  Ride->>Pay: authorize-final
  Pay-->>Ride: authorized
  Ride-->>Gw: confirmation_pending
  Gw-->>Driver: confirmation_pending
  Ride->>Pay: payment.confirm.command
  Note over Ride,Pay: outbox dispatch can overlap the HTTP response
  Pay-->>Ride: payment.result
```

**Caption.** UML reduced completion. Final authorization precedes the `confirmation_pending` commit. An asynchronous result settles payment.

## Appendix: complete and confirm in full

```mermaid
sequenceDiagram
  actor Driver
  participant Gw as api-gateway
  participant Ride as ride-service
  participant Fare as fare-service
  participant Pay as payment-service
  participant Match as matching-service
  participant Drv as driver-service
  participant Ntf as notification-service

  Driver->>Gw: complete ride
  Gw->>Ride: complete ride
  Ride->>Fare: CalculateFinalFare
  Ride->>Pay: authorize-final
  Pay->>Ntf: payment.authorized
  Pay-->>Ride: authorized
  Ride-->>Gw: confirmation_pending
  Gw-->>Driver: confirmation_pending
  Ride->>Ntf: ride.completed
  Ride->>Match: ride.completed
  Match->>Drv: ReleaseDriver
  Ride->>Pay: payment.confirm.command
  Pay-->>Ride: payment.result
  Pay->>Ntf: payment.confirmed
```

**Caption.** UML completion and confirmation. Authorization reply and event dispatch can overlap. The confirmation result and notification event have separate consumers.

## Ride rating

```mermaid
sequenceDiagram
  actor Passenger
  participant Gw as api-gateway
  participant Ride as ride-service
  participant Ntf as notification-service

  Passenger->>Gw: rate ride
  Gw->>Ride: rate ride
  Ride-->>Gw: rating
  Gw-->>Passenger: rating
  Ride->>Ntf: ride.rated
```

**Caption.** UML rating. A completed, unrated ride can be rated while payment confirmation is pending.

## Offer outcomes (S05)

```mermaid
sequenceDiagram
  participant Ride as ride-service
  participant Match as matching-service
  participant Ntf as notification-service
  participant Drv as driver-service

  Ride->>Match: match.request.command
  Match->>Ntf: driver.offer.command
  alt accepted
    Ntf-->>Match: driver.offer.result accepted
    Match->>Ntf: driver.assignment
    Match-->>Ride: match.result matched
  else declined
    Ntf-->>Match: driver.offer.result declined
    Match->>Drv: ReleaseDriver
    Note over Match: next candidate or no_match
  else timeout
    Note over Ntf: no result published
    Note over Match: offer wait expires
    Match->>Drv: ReleaseDriver
  end
```

**Caption.** UML S05 simulated offers. Accept settles the match. Decline and local timeout release the reservation before retry.

## Payment authorization outcomes (FR-05)

```mermaid
sequenceDiagram
  participant Ride as ride-service
  participant Pay as payment-service
  participant Ntf as notification-service

  Ride->>Pay: authorize-final
  alt authorized
    Pay->>Ntf: payment.authorized
    Pay-->>Ride: authorized
    Ride->>Pay: payment.confirm.command
    Pay-->>Ride: payment.result
    Pay->>Ntf: payment.confirmed or payment.failed
  else client error or status not authorized
    Pay-->>Ride: rejected
    Note over Ride: completed, payment failed, no confirm command
  else server error
    Pay-->>Ride: 5xx response
    Note over Ride: completion aborted, ride stays started
  else transport failure or invalid response
    Note over Ride,Pay: no usable authorization response
    Note over Ride: completion aborted, ride stays started
  end
```

**Caption.** UML FR-05. Authorization rejection completes the ride with failed payment. Confirmation commands follow successful authorization.

## Driver location update

```mermaid
sequenceDiagram
  actor Driver
  participant Gw as api-gateway
  participant Loc as location-service

  Driver->>Gw: update location
  Gw->>Loc: update location
  Loc-->>Gw: accepted
  Gw-->>Driver: accepted
```

**Caption.** UML location update. The gateway supplies the authenticated driver ID. Redis updates position and last-seen atomically.
