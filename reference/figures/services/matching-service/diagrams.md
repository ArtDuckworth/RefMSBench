# matching-service Diagrams

[Notation](../../diagrams/legend.md) · [Data ownership](data-ownership.md)

## C4 Level 2 — container and neighbours

```mermaid
flowchart LR
  ride["ride-service<br/>Container: .NET"]
  match["matching-service<br/>Container: Go"]
  loc["location-service<br/>Container: Go"]
  drv["driver-service<br/>Container: Go"]
  ntf["notification-service<br/>Container: Node.js"]
  redis[("redis-matching<br/>Container: Redis workflow state")]

  ride -->|async match.request.command| match
  match -.->|async match.result reply| ride
  ride -->|event ride.lifecycle| match
  match -->|gRPC FindNearbyDrivers| loc
  match -->|gRPC Reserve Start Release| drv
  match -->|async driver.offer.command| ntf
  ntf -.->|async driver.offer.result reply| match
  match -->|event driver.assignment| ntf
  match --o redis
```

**Caption.** C4 Level 2. Four broker-mediated dependencies and two gRPC calls. Dotted arrows identify command replies.

## C4 Level 3 — components

```mermaid
flowchart TB
  subgraph matching-service
    cons["Consumers<br/>Component: match.request, offer.result, ride.lifecycle"]
    eng["Matching workflow<br/>Component: candidate selection and offer loop (engine)"]
    locks["Lock and phase store<br/>Component: driver locks, workflow claim, matchPhase cursor"]
    cons --> eng
    eng --> locks
  end
  ride["ride-service<br/>Container: .NET"] -->|async command and lifecycle event| cons
  ntf["notification-service<br/>Container: Node.js"] -.->|async offer result reply| cons
  eng -->|gRPC| loc["location-service<br/>Container: Go"]
  eng -->|gRPC| drv["driver-service<br/>Container: Go"]
  eng -->|async offer and assignment event| ntf
  eng -.->|async match result reply| ride
  locks --o redis[("redis-matching<br/>Container: Redis workflow state")]
```

**Caption.** C4 Level 3. Redis holds workflow claims, phases and outcomes. Process-local channels coordinate duplicate attempts.

## UML class diagram

Types under `src/services/matching-service/cmd/server/`. Domain structs use their exact unexported Go names (`matchCmd`, `offerResult`, `lifecycle`, `matchPhase`, `engine`).

```mermaid
classDiagram
  direction LR
  class matchCmd {
    +CommandID string
    +RideID string
    +PassengerID string
    +PickupLatitude float64
    +PickupLongitude float64
    +SearchRadiusMeters float64
  }
  class matchPhase {
    +CommandID string
    +RideID string
    +Phase Phase
    +DriverID string
    +ResID string
    +OfferID string
    +OfferExpiresAt string
    +OfferPublished bool
    -offering(id, expires) matchPhase
  }
  class engine {
    +handleMatch(delivery) error
    +handleOfferResult(delivery) error
    +handleLifecycle(delivery) error
    +runClaimedMatch(command, ...) error
    +recoverPhase(ctx, command, ...) (matchPhase, bool, error)
    +searchCandidates(ctx, command, phase, deadline, ...) error
    +tryCandidates(ctx, command, phase, candidates, ...) error
    +publishPendingOffer(phase, ...) error
  }
  class Phase {
    <<enumeration>>
    searching
    reserving
    offering
  }
  class offerResult {
    +CommandID string
    +RideID string
    +DriverID string
    +Result OfferResult
  }
  class OfferResult {
    <<enumeration>>
    accepted
    declined
  }
  class lifecycle {
    +EventID string
    +RideID string
    +DriverID string
    +ReservationID string
    +EventType string
  }

  matchCmd "1" --> matchPhase : current cursor for ride (0..1)
  engine "1" --> "0..*" matchPhase : persists by ride ID
  matchPhase --> Phase
  engine ..> offerResult : consumes
  offerResult --> OfferResult
  engine ..> lifecycle : handles
```

**Caption.** UML Go types and two conceptual string value sets. Timeout is local. Lifecycle handling uses event identifiers independently of the match phase.

## match.request and workflow claim

```mermaid
sequenceDiagram
  participant Ride as ride-service
  participant E as Matching workflow
  participant Locks as Lock and phase store
  Ride->>E: match.request.command
  E->>Locks: load final result
  break result already stored
    E-->>Ride: republish match.result
  end
  opt same-process workflow is active
    Note over E: await completion, then replay or retry entry
  end
  E->>Locks: claim or re-own workflow for ride
  alt another command owns the claim
    Note over E: bounded wait for result, then retry if absent
  else claim granted
    E->>Locks: load matchPhase
    Note over E: recover held reservation or pending offer, then continue
  end
```

**Caption.** UML workflow entry. Replay a stored result, await local work, or claim the workflow in Redis. Recovery uses the persisted reservation or offer.

## Candidate search and reserve

```mermaid
sequenceDiagram
  participant E as Matching workflow
  participant Loc as location-service
  participant Locks as Lock and phase store
  participant Drv as driver-service
  participant Ride as ride-service
  E->>Loc: FindNearbyDrivers
  Loc-->>E: candidates or gRPC error
  break lookup failed
    Note over E: retry command, do not produce no_match
  end
  break no candidates
    E-->>Ride: match.result no_match, no_candidates
  end
  E->>Locks: acquire or re-own candidate driver lock
  break lock failed or is held by another ride
    Note over E: retry on error, skip candidate if held
  end
  E->>Locks: persist reserving phase with driver and reservation IDs
  break phase write failed
    Note over E: retry command
  end
  E->>Drv: ReserveDriver
  Drv-->>E: reservation outcome
  alt Reserved true
    E->>Locks: persist offering phase
    Note over E: publish offer, then wait for outcome
  else gRPC transport or persistence error
    Note over E: retain recoverable state and retry command
  else NotFound or Reserved false
    E->>Locks: release driver lock
    Note over E: try next candidate
  end
```

**Caption.** UML candidate reservation. Persist reservation identity before the RPC. Recovery releases an uncertain reservation before another search.

## Offer result

```mermaid
sequenceDiagram
  participant Ntf as notification-service
  participant Hor as offer-result consumer
  participant E as Matching workflow
  participant Locks as Lock and phase store
  participant Drv as driver-service
  participant Ride as ride-service
  alt accepted or declined reply arrives
    Ntf-->>Hor: driver.offer.result, reply to driver.offer.command
    Hor->>Locks: persist first outcome
    break outcome persistence failed
      Note over Hor: nack for retry
    end
    opt first outcome stored
      Hor->>E: wake offer wait
    end
  else offer wait expires
    E->>Locks: persist timeout outcome
  end
  E->>Locks: read settled outcome
  alt accepted
    E->>Locks: persist final match result
    E->>Ntf: driver.assignment event
    E-->>Ride: match.result matched
  else declined or timeout
    E->>Drv: ReleaseDriver
    Drv-->>E: release outcome
    Note over E: next candidate or no_match only after release succeeds
  end
```

**Caption.** UML offer settlement. Accept or decline arrives by message. Timeout expires locally. Decline and timeout require release before another attempt.

## Lifecycle release

```mermaid
sequenceDiagram
  participant Ride as ride-service
  participant E as Matching workflow
  participant Drv as driver-service
  participant Locks as Lock and phase store
  Ride->>E: ride.lifecycle
  Note over E: Record event ID and type in the consumer span
  break ride.started without driverId
    Note over E: nack without calling driver
  end
  alt ride.started
    E->>Drv: StartDriverRide
    Drv-->>E: Started or gRPC error
    Note over E: ack success, nack error or Started false
  else cancel or complete without driverId or reservationId
    Note over E: ack without ReleaseDriver
  else cancel or complete with both identifiers
    E->>Drv: ReleaseDriver
    Drv-->>E: Released or gRPC error
    alt Released true
      E->>Locks: release driver lock
    else error or Released false
      Note over E: nack and retain Redis lock
    end
  else ride.accepted or ride.rated
    Note over E: ack, no state change
  end
```

**Caption.** UML lifecycle consumer. Start requires a driver ID. Release requires both reservation identifiers and precedes lock removal.

## Appendix: duplicate match.request

```mermaid
sequenceDiagram
  participant Ride as ride-service
  participant E as Matching workflow
  Ride->>E: duplicate match.request.command for active ride
  Note over E: wait for same-process workflow completion
  alt final result is stored
    E-->>Ride: republish match.result
  else no result after bounded wait
    Note over E: retry claim or nack delivery
  end
```

**Caption.** UML duplicate delivery within one process. The waiting attempt republishes a completed result or returns to claim and retry.


## Pending offer recovery

```mermaid
sequenceDiagram
  participant Engine as Matching workflow
  participant Redis as Lock and phase store
  participant Broker as RabbitMQ
  participant Notification as notification-service
  Engine->>Redis: save offering phase, stable ID, original expiry
  Engine->>Broker: publish driver.offer.command
  par accepted publication is confirmed
    Broker-->>Engine: publisher confirmation
    Engine->>Redis: save OfferPublished
  and independent delivery
    Broker->>Notification: driver.offer.command
  end
  Note over Engine,Redis: Replay retains offer ID and expiry
```

**Caption.** UML offer recovery. Replay preserves offer ID and expiry. Delivery can precede publisher confirmation and the `OfferPublished` update.

## Runtime notes

[Redis key lifetimes](data-ownership.md) bound workflow recovery.
