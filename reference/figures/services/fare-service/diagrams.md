# fare-service Diagrams

[Notation](../../diagrams/legend.md) · [Data ownership](data-ownership.md)

## C4 Level 2 — container and neighbours

```mermaid
flowchart LR
  gw["api-gateway<br/>Container: Node.js"]
  ride["ride-service<br/>Container: .NET"]
  pay["payment-service<br/>Container: Node.js"]
  fare["fare-service<br/>Container: .NET"]
  notify["notification-service<br/>Container: Node.js"]
  promo["promo-service<br/>Container: Node.js, v2 only"]
  pg[("postgres-fare<br/>Container: PostgreSQL")]

  gw -->|REST| fare
  ride -->|gRPC Resolve CalculateFinal| fare
  pay -->|gRPC ResolveFareEstimate| fare
  fare -->|event fare.estimated| notify
  fare ==>|v2 REST lookup discountBps| promo
  fare --o pg

  classDef v2 stroke-dasharray: 5 3
  class promo v2
```

**Caption.** C4 Level 2. V1 has three inbound dependencies and one outbound event. V2 adds the promo lookup.

## C4 Level 3 — components

```mermaid
flowchart TB
  subgraph fare-service
    http["Estimate API<br/>Component: estimate REST API (FareHttp)"]
    grpc["Fare API<br/>Component: resolve and final-fare gRPC API (FareGrpc)"]
    quotes["Quote calculator<br/>Component: distance and time pricing (Quotes)"]
    promo["Promo client<br/>Component: discount lookup and arithmetic (Promo)"]
    store["Estimate store<br/>Component: estimate persistence (PgFares)"]
    broker["Event publisher<br/>Component: AMQP publisher with confirms (Broker)"]
    http --> quotes
    http --> promo
    quotes --> promo
    http --> store
    http --> broker
    grpc --> store
    grpc --> quotes
  end
  store --o pg[("postgres-fare<br/>Container: PostgreSQL")]
  broker -->|publishes| amqp[("RabbitMQ<br/>Container: message broker")]
  promo ==>|v2 REST| promoSvc["promo-service<br/>Container: Node.js, v2 only"]

  classDef v2 stroke-dasharray: 5 3
  class promoSvc v2
```

**Caption.** C4 Level 3. REST estimates persist and publish. The two gRPC operations read estimates and calculate fares.

## UML class diagram

Types under `src/services/fare-service/` (excluding `test/`).

```mermaid
classDiagram
  class FareEstimate {
    +FareEstimateId string
    +PassengerId string
    +AmountCents int
    +ExpiresAt DateTimeOffset
  }
  class IFares {
    <<interface>>
    +Insert(fare) bool
    +ById(id) FareEstimate?
    +Delete(id) Task
  }
  class PgFares {
  }
  class Quotes {
    +Create(id, passengerId, ...) FareEstimate
    +Estimate(plat, plng, dlat, dlng) tuple
    +Final(estimate, distance, started, completed) tuple
  }
  class Promo {
    +LookupBps(passengerId, ...) int
    +Apply(amountCents, discountBps) int
  }

  IFares <|.. PgFares
  IFares ..> FareEstimate : reads and writes
  Quotes ..> FareEstimate : constructs and prices
  Quotes ..> Promo : applies discount
```

**Caption.** UML implementation types. `Quotes.Create` applies the discount to a new estimate. Resolution checks passenger and expiry.

## Estimate and fare.estimated

```mermaid
sequenceDiagram
  participant Gw as api-gateway
  participant Http as Estimate API
  participant Promo as promo-service
  participant Quotes as Quote calculator
  participant Store as IFares
  participant Broker as Event publisher
  participant Notify as notification-service
  Gw->>Http: create estimate
  opt v2 promo URL configured
    Http->>Promo: lookup passenger discount
    Promo-->>Http: basis points, zero on failure
  end
  Http->>Quotes: Create with discount and domain time
  Http->>Store: Insert FareEstimate
  opt already inserted
    Http->>Store: ById, reuse persisted estimate
  end
  Http->>Broker: PublishFareEstimated
  par publication outcome
    alt publisher confirmation failed
      Broker-->>Http: failure
      Http-->>Gw: 503 unavailable
    else publisher confirmed
      Broker-->>Http: confirmed
      Http-->>Gw: FareEstimate
    end
  and independent broker delivery
    opt broker accepted publication
      Broker->>Notify: fare.estimated via RabbitMQ
    end
  end
```

**Caption.** UML estimate creation. An ID collision reuses the stored estimate. A failed publisher confirmation returns 503 and permits replay.

## Resolve an estimate

```mermaid
sequenceDiagram
  participant Ride as ride-service
  participant G as Fare API
  participant Store as IFares

  Ride->>G: ResolveFareEstimate
  G->>Store: ById
  alt missing estimate
    G-->>Ride: NotFound
  else expired or passenger mismatch
    G-->>Ride: AmountCents, Valid false
  else
    G-->>Ride: AmountCents, Valid true
  end
```

**Caption.** UML resolution. Ride and payment use the same gRPC contract. Missing estimates return `NotFound`. Expiry or passenger mismatch returns `Valid=false`.

## Calculate the final fare

```mermaid
sequenceDiagram
  participant Ride as ride-service
  participant G as Fare API
  participant Store as IFares
  participant Quotes as Quote calculator

  Ride->>G: CalculateFinalFare
  G->>Store: ById
  alt missing estimate
    G-->>Ride: NotFound
  else unsupported final amount
    G->>Quotes: Final
    G-->>Ride: InvalidArgument
  else
    G->>Quotes: Final
    G-->>Ride: AmountCents
  end
```

**Caption.** UML final fare. Distance and elapsed time determine the amount. Missing estimates return `NotFound`, arithmetic overflow `InvalidArgument`.

## Runtime notes

Coordinates must be finite and within the Kyiv service area. Pricing bounds the discount and checks arithmetic overflow.
