# C4 Level 2 — containers

V1 has ten services and 22 typed edges. V2 adds promo and one REST edge. [Notation](legend.md)

## Interaction classes (paper body)

```mermaid
flowchart LR
  gw["api-gateway<br/>Container: Node.js"]
  ride["ride-service<br/>Container: .NET"]
  match["matching-service<br/>Container: Go"]
  loc["location-service<br/>Container: Go"]
  drv["driver-service<br/>Container: Go"]
  pay["payment-service<br/>Container: Node.js"]
  ntf["notification-service<br/>Container: Node.js"]
  fare["fare-service<br/>Container: .NET"]
  promo["promo-service<br/>Container: Node.js, v2 only"]

  gw -->|REST| ride
  ride -->|gRPC| fare
  ride -->|async match.request.command| match
  match -->|gRPC| loc
  match -->|gRPC| drv
  ride -->|async payment.confirm.command| pay
  pay -->|event payment.events| ntf
  gw -->|REST offers and notifications| ntf
  fare ==>|v2 REST lookup discountBps| promo

  classDef v2 stroke-dasharray: 5 3
  class promo v2
```

**Caption.** C4 Level 2. Eight representative v1 dependencies and the v2 promo addition. Full edge counts appear below.

## Appendix: synchronous edge census

```mermaid
flowchart LR
  gw["api-gateway<br/>Container: Node.js"]
  id["identity-service<br/>Container: .NET"]
  pax["passenger-service<br/>Container: Node.js"]
  drv["driver-service<br/>Container: Go"]
  loc["location-service<br/>Container: Go"]
  fare["fare-service<br/>Container: .NET"]
  ride["ride-service<br/>Container: .NET"]
  match["matching-service<br/>Container: Go"]
  pay["payment-service<br/>Container: Node.js"]
  ntf["notification-service<br/>Container: Node.js"]
  promo["promo-service<br/>Container: Node.js, v2 only"]

  gw -->|REST| id
  gw -->|REST| pax
  gw -->|REST| drv
  gw -->|REST| loc
  gw -->|REST| fare
  gw -->|REST| ride
  gw -->|REST| pay
  ride -->|REST ride-context| pax
  ride -->|gRPC Resolve CalculateFinal| fare
  ride -->|REST authorize-final| pay
  pay -->|gRPC ResolveFareEstimate| fare
  match -->|gRPC FindNearbyDrivers| loc
  match -->|gRPC Reserve Start Release| drv
  gw -->|REST offers and notifications| ntf
  fare ==>|v2 REST lookup discountBps| promo

  classDef v2 stroke-dasharray: 5 3
  class promo v2
```

**Caption.** C4 Level 2. V1 has ten REST and four gRPC dependencies. The thick arrow adds v2 promo.

## Appendix: asynchronous edge census

```mermaid
%%{init: {"flowchart": {"curve": "linear"}}}%%
flowchart LR
  ride["ride-service<br/>Container: .NET"]
  match["matching-service<br/>Container: Go"]
  pay["payment-service<br/>Container: Node.js"]
  fare["fare-service<br/>Container: .NET"]
  ntf["notification-service<br/>Container: Node.js"]

  ride -->|async match.request.command| match
  match -.->|reply match.result| ride
  ride -->|async payment.confirm.command| pay
  pay -.->|reply payment.result| ride
  match -->|async driver.offer.command| ntf
  ntf -.->|reply driver.offer.result| match
  fare -->|event fare.estimated| ntf
  ride -->|event ride.lifecycle| ntf
  ride -->|event ride.lifecycle| match
  match -->|event driver.assignment| ntf
  pay -->|event payment.events| ntf
```

**Caption.** C4 Level 2. Eight asynchronous v1 dependencies. Three command-response pairs each count as one edge.

## Data ownership

```mermaid
flowchart LR
  id["identity-service<br/>Container: .NET"]
  pax["passenger-service<br/>Container: Node.js"]
  drv["driver-service<br/>Container: Go"]
  fare["fare-service<br/>Container: .NET"]
  ride["ride-service<br/>Container: .NET"]
  pay["payment-service<br/>Container: Node.js"]
  loc["location-service<br/>Container: Go"]
  match["matching-service<br/>Container: Go"]
  ntf["notification-service<br/>Container: Node.js"]
  pgId[("postgres-identity<br/>Container: PostgreSQL")]
  mysqlPax[("mysql-passenger<br/>Container: MySQL")]
  mysqlDrv[("mysql-driver<br/>Container: MySQL")]
  pgFare[("postgres-fare<br/>Container: PostgreSQL")]
  pgRide[("postgres-ride<br/>Container: PostgreSQL")]
  pgPay[("postgres-payment<br/>Container: PostgreSQL")]
  redisGeo[("redis-location<br/>Container: Redis geospatial index")]
  redisLock[("redis-matching<br/>Container: Redis workflow state and locks")]
  mongo[("MongoDB<br/>Container: MongoDB")]

  id --o pgId
  pax --o mysqlPax
  drv --o mysqlDrv
  fare --o pgFare
  ride --o pgRide
  pay --o pgPay
  loc --o redisGeo
  match --o redisLock
  ntf --o mongo
```

**Caption.** C4 Level 2. Nine service-owned stores. Ownership and shared broker transport are excluded from scoring.
