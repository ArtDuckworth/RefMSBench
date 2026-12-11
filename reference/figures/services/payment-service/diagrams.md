# payment-service Diagrams

[Notation](../../diagrams/legend.md) · [Data ownership](data-ownership.md)

## C4 Level 2 — container and neighbours

```mermaid
flowchart LR
  gw["api-gateway<br/>Container: Node.js"]
  ride["ride-service<br/>Container: .NET"]
  pay["payment-service<br/>Container: Node.js"]
  fare["fare-service<br/>Container: .NET"]
  notify["notification-service<br/>Container: Node.js"]
  pg[("postgres-payment<br/>Container: PostgreSQL")]

  gw -->|REST authorize and savePaymentMethod| pay
  ride -->|REST authorize-final| pay
  ride -->|async payment.confirm.command| pay
  pay -.->|reply payment.result| ride
  pay -->|gRPC ResolveFareEstimate| fare
  pay -->|event payment.events| notify
  pay --o pg
```

**Caption.** C4 Level 2. Ride authorization uses REST. Confirmation uses a command and `payment.result` reply. Payment owns PostgreSQL.

## C4 Level 3 — components

```mermaid
flowchart TB
  subgraph payment-service
    pub["Payment API<br/>Component: authorize, authorize-final, and savePaymentMethod REST API"]
    estimate["Estimate authorization<br/>Component: fare/method validation and persistence (authorizeEstimate)"]
    conf["Confirm consumer<br/>Component: payment.confirm AMQP consumer"]
    farec["Fare client<br/>Component: estimate resolution gRPC client"]
    brk["Event publisher and authorization dispatcher<br/>Component: confirmed AMQP publication"]
    store["Authorization store<br/>Component: methods, authorizations, outbox"]
    pub --> estimate
    estimate --> farec
    estimate --> store
    brk --> store
    pub --> store
    conf --> brk
    conf --> store
  end
  farec --> fare["fare-service<br/>Container: .NET"]
  brk -->|publishes| amqp[("RabbitMQ<br/>Container: message broker")]
  amqp -->|consumes| conf
  store --o pg[("postgres-payment<br/>Container: PostgreSQL")]
```

**Caption.** C4 Level 3. Estimate authorization calls fare gRPC. The outbox dispatches authorization events. The confirmation consumer publishes stored outcomes.

## UML class diagram — analysis level

Analysis names describe the tables in `src/services/payment-service/migrations/001-initial.sql` and provider configuration; only `EstimateRejected` is a declared JavaScript class. `authorizationFromRow` in `src/broker.js` projects a subset into HTTP responses.

```mermaid
classDiagram
  class EstimateRejected {
    +reason string
    +method object?
  }
  class PaymentMethod {
    +paymentMethodId string
    +passengerId string
  }
  class Authorization {
    +authorizationId string
    +passengerId string
    +rideId string?
    +fareEstimateId string?
    +amountCents int
    +currency string
    +status string
    +confirmation string
  }
  class ProviderFixture {
    +version string
    +defaultAuthorize string
    +defaultConfirm string
  }
  class AuthorizationPublication {
    +event_id string
    +envelope JSON
    +claim_token string?
    +published_at timestamp?
  }
  Authorization "1" --> "1" AuthorizationPublication : atomic first write
  class ConfirmationStatus {
    <<enumeration>>
    confirmed
    failed
  }

  PaymentMethod "1" --> "0..*" Authorization : authorizes
  Authorization ..> ConfirmationStatus : nonempty value
  ProviderFixture ..> Authorization : first-write outcome
```

**Caption.** UML analysis model of payment records and provider configuration. Each authorization refers to an estimate or ride. Confirmation updates that authorization.

## Estimate authorize (S02)

```mermaid
sequenceDiagram
  participant Gw as api-gateway
  participant H as Payment API
  participant Fare as fare-service
  participant Store as Authorization store
  participant Dispatcher as Authorization outbox dispatcher
  participant Notify as notification-service

  Gw->>H: authorize
  H->>Fare: ResolveFareEstimate
  Fare-->>H: fare details and validity, or NotFound
  alt invalid or missing fare
    H-->>Gw: payment_required
  else method missing or not owned
    H-->>Gw: rejected
  else stored authorization
    H->>Store: read existing authorization
    Store-->>H: stored amount, currency and identity
    H-->>Gw: authorization
  else fixture rejected
    H-->>Gw: payment_required
  else first authorization
    H->>Store: atomically insert authorization and outgoing event
    H->>Store: read authorization by ID
    Store-->>H: persisted authorization
    H-->>Gw: authorization
  end
  opt committed authorization event is pending
    Note over Dispatcher: dispatch may precede HTTP response
    Dispatcher->>Store: exclusively claim pending event
    Dispatcher->>Notify: payment.authorized via RabbitMQ
    Dispatcher->>Store: mark after broker confirmation
  end
```

**Caption.** UML estimate authorization. Validate fare and payment method. A new authorization and event commit together. Replay returns the stored authorization.

## Authorize-final (FR-05)

```mermaid
sequenceDiagram
  participant Ride as ride-service
  participant H as Payment API
  participant Store as Authorization store
  participant Dispatcher as Authorization outbox dispatcher
  participant Notify as notification-service

  Ride->>H: authorize-final
  H->>Store: find authorization by ride ID
  Store-->>H: existing authorization or empty
  alt existing row for ride
    H-->>Ride: existing authorization
  else method missing or not owned
    H-->>Ride: rejected
  else fixture rejected
    H-->>Ride: rejected
  else first authorization
    H->>Store: atomically insert authorization and outgoing event
    H->>Store: read authorization by ride ID
    Store-->>H: persisted authorization
    H-->>Ride: authorized
  end
  opt committed authorization event is pending
    Note over Dispatcher: dispatch may precede HTTP response
    Dispatcher->>Store: exclusively claim pending event
    Dispatcher->>Notify: payment.authorized via RabbitMQ
    Dispatcher->>Store: mark after broker confirmation
  end
```

**Caption.** UML final authorization. Ride supplies the amount. Replay reuses the authorization. Provider rejection returns 402 without an event.

## Confirm command and result

```mermaid
sequenceDiagram
  participant Ride as ride-service
  participant C as Confirm consumer
  participant Store as Authorization store
  participant Notify as notification-service

  Ride->>C: payment.confirm.command
  C->>Store: read authorization
  alt missing fields, unknown authorization, or mismatched identity/amount/currency
    C-->>Ride: payment.result failed
    C->>Notify: payment.failed
  else stored confirmation exists
    C-->>Ride: payment.result with stored outcome
    C->>Notify: payment.confirmed or payment.failed
  else matching authorization
    C->>Store: claim confirmation from provider outcome
    C-->>Ride: payment.result with committed outcome
    C->>Notify: payment.confirmed or payment.failed
  end
```

**Caption.** UML confirmation. Validate authorization, ride, passenger, amount and currency. Redelivery republishes the saved result and event before acknowledgement.

## Runtime notes

Fixture method `pm_1001` accepts any passenger. Invalid method fields return 400 and oversized bodies return 413.
