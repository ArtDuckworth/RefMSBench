# ride-service Diagrams

[Notation](../../diagrams/legend.md) · [Data ownership](data-ownership.md)

## C4 Level 2 — container and neighbours

```mermaid
flowchart LR
  gw["api-gateway<br/>Container: Node.js"]
  ride["ride-service<br/>Container: .NET"]
  pax["passenger-service<br/>Container: Node.js"]
  fare["fare-service<br/>Container: .NET"]
  pay["payment-service<br/>Container: Node.js"]
  match["matching-service<br/>Container: Go"]
  ntf["notification-service<br/>Container: Node.js"]
  pg[("postgres-ride<br/>Container: PostgreSQL")]

  gw -->|REST| ride
  ride -->|REST ride-context| pax
  ride -->|gRPC Resolve CalculateFinal| fare
  ride -->|REST authorize-final| pay
  ride -->|async match.request.command| match
  match -.->|reply match.result| ride
  ride -->|async payment.confirm.command| pay
  pay -.->|reply payment.result| ride
  ride -->|event ride.lifecycle| ntf
  ride -->|event ride.lifecycle| match
  ride --o pg
```

**Caption.** C4 Level 2. Eight typed dependencies. Lifecycle events fan out to matching and notification. Dotted arrows identify command replies.

## C4 Level 3 — components

```mermaid
flowchart TB
  subgraph ride-service
    httpq["Ride API<br/>Component: create and read REST API (RideQueries)"]
    life["Lifecycle API<br/>Component: start, cancel, complete, rate REST API (RideLifecycle)"]
    create["Creation operation<br/>Component: eligibility and atomic ride/draft creation (CreateRide)"]
    complete["Completion operation<br/>Component: owned lease and downstream orchestration (CompleteRide)"]
    access["Actor policy<br/>Component: passenger authorisation (RideAccess)"]
    down["Downstream clients<br/>Component: passenger REST, fare gRPC, payment REST (RideDownstream)"]
    cons["Result consumers<br/>Component: match.result and payment.result AMQP consumers"]
    outbox["Outbox dispatcher<br/>Component: exclusive claim and publish (OutboxDispatcher)"]
    store["Ride store<br/>Component: transactional ride persistence (PgRides)"]
    publication["Publication store<br/>Component: draft writes and claims (PgRideOutbox)"]
    httpq --> access
    httpq --> create
    create --> down
    create --> store
    httpq --> store
    life --> access
    life --> complete
    complete --> down
    complete --> store
    life --> store
    cons --> store
    outbox --> store
    store --> publication
  end
  store --o pg[("postgres-ride<br/>Container: PostgreSQL")]
  publication --o pg
  outbox -->|publishes| amqp[("RabbitMQ<br/>Container: message broker")]
  amqp -->|consumes| cons
```

**Caption.** C4 Level 3. HTTP handlers and consumers use the ride store. State transitions and outgoing drafts share a transaction. The dispatcher publishes drafts.

## UML classes — domain and persistence

Types under `RefMSBench/src/services/ride-service/` (excluding `test/`). Async results omit their `Task` wrappers; only the members needed to explain each figure are shown. An ellipsis abbreviates a parameter list, whose full call is shown in the sequence diagrams.

```mermaid
classDiagram
  direction TB
  class Ride {
    +RideId string
    +PassengerId string
    +Status string
    +PaymentStatus string
    +DriverId string?
    +CompleteClaimToken string?
  }
  class OutboxDraft {
    +RoutingKey string
    +MessageId string
  }
  class IRides {
    <<interface>>
    +Insert(ride, outbox) bool
    +Transition(rideId, from, patch, outbox) Ride?
    +ClaimUnpublished(limit) OutboxDraft[]
    +MarkPublished(messageId) void
  }
  class PgRides {
  }
  class PgRideOutbox {
    +Write(connection, transaction, outbox) Task
    +ClaimUnpublished(limit) OutboxDraft[]
    +MarkPublished(messageId) Task
  }
  class RideAccess {
    +CanCreateAsPassenger(passengerId, actor) bool
    +CanMutateAsPassenger(ride, actor, bodyPassengerId) bool
  }

  IRides <|.. PgRides
  PgRides "1" --> "1" PgRideOutbox
  IRides ..> Ride : reads and transitions
  IRides ..> OutboxDraft : writes and claims
  RideAccess ..> Ride : authorises
```

**Caption.** UML domain and persistence contracts. `CompleteClaimToken` fences completion workers. Ride state and associated drafts commit together.

## UML classes — creation operation

```mermaid
classDiagram
  direction LR
  class CreateRide {
    +Execute(request, context) CreationResult
  }
  class CreationRequest {
    +PassengerId string
    +FareEstimateId string
    +PaymentMethodId string
  }
  class CreationContext {
    +Trace TraceIds
    +CorrelationId string
    +RunId string
  }
  class CreationResult {
    +Ride Ride?
    +Failure CreationFailure
  }

  CreateRide ..> CreationRequest : parameter
  CreateRide ..> CreationContext : parameter
  CreateRide ..> CreationResult : result
```

**Caption.** UML creation types. `RideQueries` parses and authorizes. `CreateRide` checks eligibility and inserts the ride and match draft.

## UML classes — completion operation and message factory

```mermaid
classDiagram
  direction LR
  class CompleteRide {
    +Execute(...) CompletionResult
  }
  class CompletionContext {
    +Trace TraceIds
    +CorrelationId string
    +RunId string
  }
  class CompletionResult {
    +Ride Ride?
    +Failure CompletionFailure
  }
  class RideMessages {
    +LifecycleDraft(...) OutboxDraft
    +MatchDraft(...) OutboxDraft
    +PaymentConfirmDraft(...) OutboxDraft
  }

  CompleteRide ..> CompletionContext : parameter
  CompleteRide ..> CompletionResult : result
  CompleteRide ..> RideMessages : creates drafts
```

**Caption.** UML completion types. `CompleteRide` acquires the lease, calls downstream services and finalizes. `RideMessages` constructs outgoing drafts.

## Create and outbox

```mermaid
sequenceDiagram
  participant Gw as api-gateway
  participant Q as Ride API
  participant CreateWorkflow as CreateRide
  participant Down as Downstream clients
  participant Store as IRides
  participant Ob as Outbox dispatcher
  participant Match as matching-service

  Gw->>Q: create ride
  break missing required field or invalid coordinates
    Note over Q: Record HTTP 400 on the server span
    Q-->>Gw: 400 validation error
  end
  Q->>CreateWorkflow: Execute validated request and context
  CreateWorkflow->>Down: PassengerAllowed
  CreateWorkflow->>Down: FareValid
  CreateWorkflow->>Store: insert-if-absent requested with match.request draft
  CreateWorkflow-->>Q: CreationResult
  alt ride id already present
    Q-->>Gw: conflict
  else
    par return creation snapshot
      Q-->>Gw: requested
    and dispatch after commit
      Ob->>Store: ClaimUnpublished
      Ob->>Match: match.request.command
    end
  end
```

**Caption.** UML creation. The `requested` snapshot and match draft commit together. Response delivery and dispatch can overlap. Duplicate IDs return conflict.

## match.result

```mermaid
sequenceDiagram
  participant Match as matching-service
  participant App as Result consumers
  participant Store as IRides
  participant Ob as Outbox dispatcher
  participant Ntf as notification-service
  Match-->>App: match.result
  break invalid match result
    Note over App: nack without mutation
  end
  App->>Store: conditionally apply result
  alt matched while requested
    Store-->>App: assignment and ride.accepted draft committed
    Ob->>Ntf: ride.accepted
    Ob->>Match: ride.accepted
  else no_match while requested
    Store-->>App: matching_failed committed, no draft
  else late match with unrecorded held identifiers
    Store-->>App: held driver attached, ride.cancelled draft committed
    Ob->>Ntf: ride.cancelled
    Ob->>Match: ride.cancelled
  else apply missed and ride absent or still requested
    Note over App: nack for retry
  else already applied or no transition needed
    Note over App: acknowledge
  end
```

**Caption.** UML match result. A match commits assignment and a lifecycle draft. No-match records `matching_failed`. A late match can enqueue reservation release.

## Lifecycle transition: start, cancel, and rate

```mermaid
sequenceDiagram
  participant Gw as api-gateway
  participant L as Lifecycle API
  participant Store as IRides
  participant Ob as Outbox dispatcher
  participant Ntf as notification-service
  participant Match as matching-service

  Gw->>L: start, cancel, or rate ride
  alt invalid transition
    L-->>Gw: conflict
  else start or cancel
    L->>Store: transition with ride.lifecycle draft
    L-->>Gw: started or cancelled
    Ob->>Ntf: ride.started or ride.cancelled
    Ob->>Match: ride.started or ride.cancelled
  else rate
    L->>Store: record rating with ride.rated draft
    L-->>Gw: rating
    Ob->>Ntf: ride.rated
    Ob->>Match: ride.rated, ignored by matching
  end
```

**Caption.** UML start, cancellation and rating. Each successful transition commits its lifecycle draft before response or publication.

## Complete

```mermaid
sequenceDiagram
  participant Gw as api-gateway
  participant L as Lifecycle API
  participant C as CompleteRide
  participant Down as Downstream clients
  participant Store as IRides
  participant Fare as fare-service
  participant Pay as payment-service
  participant Ob as Outbox dispatcher
  participant Match as matching-service

  Gw->>L: complete ride
  L->>C: Execute
  C->>Store: ClaimComplete (new ownership token)
  C->>Down: FinalFare
  Down->>Fare: CalculateFinalFare
  Fare-->>Down: amountCents
  C->>Down: AuthorizeFinal
  Down->>Pay: authorize-final
  Pay-->>Down: authorized
  C->>Store: TransitionClaimed (token, completed and confirm drafts)
  C-->>L: CompletionResult
  par return completion snapshot
    L-->>Gw: confirmation_pending
  and dispatch after commit
    Ob->>Match: ride.completed
    Ob->>Pay: payment.confirm.command
  end
```

**Caption.** UML completion. The lease guards fare calculation, payment authorization and finalization. Confirmation proceeds after the completion commit.

## Exclusive outbox claim

```mermaid
sequenceDiagram
  participant Disp as Outbox dispatcher
  participant Store as IRides
  participant Broker as RabbitMQ

  loop on each dispatcher tick
    Disp->>Store: ClaimUnpublished, exclusive
    Store-->>Disp: unpublished drafts
    Disp->>Broker: publish draft
    alt publish confirmed
      Broker-->>Disp: confirmation
      Disp->>Store: MarkPublished
    else
      Note over Disp: leave unpublished until the claim expires
    end
  end
```

**Caption.** UML outbox dispatch. One draft per claim. Expired claims permit retry. Mark publication only after broker confirmation.

## Appendix: create rejection branches

```mermaid
sequenceDiagram
  participant Gw as api-gateway
  participant Q as Ride API
  participant Access as Actor policy
  participant Down as Downstream clients

  Gw->>Q: create ride
  Q->>Access: CanCreateAsPassenger
  alt actor mismatch
    Q-->>Gw: forbidden
  else passenger-service unavailable
    Q->>Down: PassengerAllowed
    Q-->>Gw: unavailable
  else passenger not allowed
    Q->>Down: PassengerAllowed
    Q-->>Gw: forbidden
  else fare-service unavailable
    Q->>Down: FareValid
    Q-->>Gw: unavailable
  else fare not valid
    Q->>Down: FareValid
    Q-->>Gw: rejected
  end
```

**Caption.** UML creation failures. Eligibility, estimate or downstream failures reject the request before a ride or draft is written.

## Appendix: complete failure branches

```mermaid
sequenceDiagram
  participant Gw as api-gateway
  participant L as Lifecycle API
  participant C as CompleteRide
  participant Store as IRides
  participant Down as Downstream clients
  participant Ob as Outbox dispatcher
  participant Match as matching-service

  Gw->>L: complete ride
  L->>C: Execute
  C->>Store: ClaimComplete (new ownership token)
  alt not started
    C-->>L: CompletionResult
    L-->>Gw: conflict or not found
  else fare estimate not found
    C->>Down: FinalFare
    C->>Store: UnclaimComplete (owned token)
    C-->>L: CompletionResult
    L-->>Gw: rejected
  else fare or payment unavailable
    C->>Down: FinalFare and AuthorizeFinal
    C->>Store: UnclaimComplete (owned token)
    C-->>L: CompletionResult
    L-->>Gw: unavailable
  else payment rejected
    C->>Down: AuthorizeFinal
    C->>Store: transition completed, paymentStatus failed, ride.completed draft only
    C-->>L: CompletionResult
    L-->>Gw: failed
    Ob->>Match: ride.completed
  end
```

**Caption.** UML completion failures. Downstream unavailability releases the claim. Payment rejection completes the ride with failed payment and no confirmation command.

## Runtime notes

PostgreSQL commits ride state and drafts together. The test adapter uses one lock.
