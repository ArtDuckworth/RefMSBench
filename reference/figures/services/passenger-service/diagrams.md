# passenger-service Diagrams

[Notation](../../diagrams/legend.md) · [Data ownership](data-ownership.md)

## C4 Level 2 — container and neighbours

```mermaid
flowchart LR
  gw["api-gateway<br/>Container: Node.js"]
  ride["ride-service<br/>Container: .NET"]
  pax["passenger-service<br/>Container: Node.js"]
  mysql[("mysql-passenger<br/>Container: MySQL")]

  gw -->|REST| pax
  ride -->|REST ride-context| pax
  pax --o mysql
```

**Caption.** C4 Level 2. Gateway reads and updates profiles. Ride requests eligibility. Passenger owns MySQL.

## C4 Level 3 — components

```mermaid
flowchart TB
  subgraph passenger-service
    pub["Profile API<br/>Component: profile read, write, and ride-context"]
    store["Profile store<br/>Component: MySQL repository (mysqlStore)"]
    policy["Profile policy<br/>Component: default status and list limit"]
    pub --> store
    pub --> policy
    store --> policy
  end
  gw["api-gateway<br/>Container: Node.js"] --> pub
  ride["ride-service<br/>Container: .NET"] --> pub
  store --o mysql[("mysql-passenger<br/>Container: MySQL")]
```

**Caption.** C4 Level 3. Both callers use the profile API. MySQL merges profile updates in one statement. The memory adapter serves tests.

## Domain contract

`mysqlStore` persists `passengerId`, `displayName`, `phoneNumber`, `status`, `defaultPaymentMethodId` and `preferences`. Upsert requires name and phone. Eligibility is derived from active status.

## Profile read

```mermaid
sequenceDiagram
  participant Gw as api-gateway
  participant Pub as Profile API
  participant Store as Profile store

  Gw->>Pub: get profile
  Pub->>Store: get
  alt missing
    Pub-->>Gw: not found
  else
    Pub-->>Gw: Passenger
  end
```

**Caption.** UML profile read. The gateway supplies the passenger ID from the JWT subject. Writes are outside this flow.

## Ride-context

```mermaid
sequenceDiagram
  participant Ride as ride-service
  participant Pub as Profile API
  participant Store as Profile store

  Ride->>Pub: ride-context
  Pub->>Store: get
  alt missing
    Pub-->>Ride: not found
  else
    Pub-->>Ride: status and allowedToRequestRide
  end
```

**Caption.** UML ride context. An active profile grants ride eligibility. Missing profiles, disallowed profiles and transport failures prevent creation.
