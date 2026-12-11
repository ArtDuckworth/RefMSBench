# promo-service Diagrams

[Notation](../../diagrams/legend.md) · [Data ownership](data-ownership.md)

## C4 Level 2 — container and neighbours

```mermaid
flowchart LR
  fare["fare-service<br/>Container: .NET"]
  promo["promo-service<br/>Container: Node.js, v2 only"]

  fare ==>|v2 REST lookup discountBps| promo
```

**Caption.** C4 Level 2. V2 adds a single inbound REST edge from fare. Promo owns no datastore.

## C4 Level 3 — components

```mermaid
flowchart TB
  subgraph promo-service["promo-service"]
    pub["Discount API<br/>Component: REST routing (createPublicServer)"]
    policy["Discount policy<br/>Component: identifier validation and discount (lookupPromo)"]
    pub --> policy
  end
  fare["fare-service<br/>Container: .NET"] ==>|v2 REST| pub
```

**Caption.** C4 Level 3. The REST handler calls a pure discount function.

## Domain contract

`lookupPromo` returns `{ passengerId, discountBps }` with `DEFAULT_DISCOUNT_BPS=0`. Malformed encoding returns 400, an unknown route 404 and internal failure 503.

## Fare estimate promo lookup (topology v2)

```mermaid
sequenceDiagram
  participant Fare as fare-service
  participant Pub as Discount API

  Fare->>Pub: lookup discountBps
  alt valid passenger identifier
    Pub-->>Fare: 200 with discountBps = 0
  else malformed percent encoding
    Pub-->>Fare: 400 invalid
  end
  Note over Fare: zero discount on success or lookup failure
```

**Caption.** UML promo lookup. Valid requests return zero. Fare uses zero on timeout or failure and skips the call when the URL is unset.
