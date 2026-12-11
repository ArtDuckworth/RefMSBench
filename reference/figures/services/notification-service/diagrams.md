# notification-service Diagrams

[Notation](../../diagrams/legend.md) · [Data ownership](data-ownership.md)

## C4 Level 2 — container and neighbours

```mermaid
flowchart LR
  match["matching-service<br/>Container: Go"]
  fare["fare-service<br/>Container: .NET"]
  ride["ride-service<br/>Container: .NET"]
  pay["payment-service<br/>Container: Node.js"]
  ntf["notification-service<br/>Container: Node.js"]
  gw["api-gateway<br/>Container: Node.js"]
  mongo[("MongoDB<br/>Container: MongoDB")]

  match -->|async driver.offer.command| ntf
  ntf -.->|reply driver.offer.result| match
  match -->|event driver.assignment| ntf
  fare -->|event fare.estimated| ntf
  ride -->|event ride.lifecycle| ntf
  pay -->|event payment.events| ntf
  gw -->|REST| ntf
  ntf --o mongo
```

**Caption.** C4 Level 2. Four event publishers, one matching offer exchange and gateway REST. Notification owns MongoDB.

## C4 Level 3 — components

```mermaid
flowchart TB
  subgraph notification-service
    pub["Notification API<br/>Component: offer and history REST API"]
    consume["Event consumer<br/>Component: AMQP consumers"]
    offers["Offer decider<br/>Component: simulated offers and client decision policy"]
    store["Inbox and outbox<br/>Component: deduplication and history"]
    consume --> offers
    consume --> store
    offers --> store
    dispatcher["Outbox dispatcher<br/>Component: confirmed result publication"]
    dispatcher --> store
    pub --> offers
    pub --> store
  end
  amqp[("RabbitMQ<br/>Container: message broker")] -->|consumes| consume
  dispatcher -->|publishes| amqp
  store --o mongo[("MongoDB<br/>Container: MongoDB")]
```

**Caption.** C4 Level 3. Inbox, history and offer drafts share a transaction. The dispatcher publishes retained results.

## UML class diagram — analysis level

Analysis names describe MongoDB records written under `src/services/notification-service/src/`; they are not declared JavaScript classes.

```mermaid
classDiagram
  class InboxEntry {
    +messageId string
    +routingKey string
    +at date
  }
  class Notification {
    +routingKey string
    +payload object
    +messageId string
    +eventId string?
    +at date
  }
  class OfferAttempt {
    +commandId string
    +rideId string
    +driverId string
    +decision OfferResult?
    +decidedAt date?
  }
  class OfferResult {
    <<enumeration>>
    accepted
    declined
  }

  InboxEntry "1" --> "1" Notification : committed history
  InboxEntry "0..*" --> "0..1" OfferAttempt
  OfferAttempt ..> OfferResult : decision type
```

**Caption.** UML analysis model of MongoDB documents. Message ID deduplicates delivery. Command ID identifies a client offer. Decision fields appear on settlement.

## Event consume and deduplicate

```mermaid
sequenceDiagram
  participant Source as Event publisher
  participant C as Event consumer
  participant Store as Inbox and outbox

  Source->>C: domain event
  Note over C: Trace ride.lifecycle with event ID and type
  break missing message identity
    Note over C: dead-letter without persistence
  end
  C->>Store: transaction: insert inbox and history
  alt duplicate committed messageId
    Store-->>C: transaction aborted, existing inbox verified
    Note over C: ack without recording
  else transaction committed
    Store-->>C: durable history and optional offer/outbox
    Note over C: ack
  else persistence failed
    Note over C: requeue once, then dead-letter
  end
```

**Caption.** UML delivery. A committed duplicate is acknowledged. Missing identity is dead-lettered. Persistence failure permits one retry.

## Simulated offer (default)

```mermaid
sequenceDiagram
  participant Match as matching-service
  participant C as Event consumer
  participant Offers as Offer decider
  participant Store as Inbox and outbox
  participant Dispatcher as Outbox dispatcher
  Match->>C: driver.offer.command
  C->>Offers: decide from seed
  Offers-->>C: accepted, declined, or timeout
  alt accepted or declined
    C->>Store: commit inbox, history, and result outbox
    Dispatcher->>Store: claim pending result
    Dispatcher-->>Match: driver.offer.result
    Dispatcher->>Store: mark after broker confirmation
  else timeout
    C->>Store: commit inbox and history
    Note over C: no result published
  end
```

**Caption.** UML simulated offers. Acceptance and decline enqueue stable result IDs. Timeout records history only.


## Client offer decision recovery

```mermaid
sequenceDiagram
  participant Gateway as api-gateway
  participant HTTP as Offer response handler
  participant Decision as recordOfferDecision
  participant Mongo as notification MongoDB
  participant Dispatcher as publishUnpublished
  participant Matching as matching-service
  Gateway->>HTTP: accept or decline
  HTTP->>Decision: commandId, driverId, decision
  Decision->>Mongo: transaction: retain decision and insert outbox
  Mongo-->>Decision: committed or stored identical decision
  Decision-->>HTTP: result
  par return decision
    HTTP-->>Gateway: stored result
  and dispatch after commit
    Dispatcher->>Mongo: exclusively claim outgoing result
    Dispatcher-->>Matching: driver.offer.result
    Dispatcher->>Mongo: mark published after confirmation
  end
```

**Caption.** UML client decision. Decision and result draft commit together. An identical retry reuses the decision. A contradictory retry returns 409.

## Runtime notes

Offer probabilities sum to one. Oversized decisions return 413 before a claim.
