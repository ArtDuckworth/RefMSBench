# driver-service Diagrams

[Notation](../../diagrams/legend.md) · [Data ownership](data-ownership.md)

## C4 Level 2 — container and neighbours

```mermaid
flowchart LR
  gw["api-gateway<br/>Container: Node.js"]
  match["matching-service<br/>Container: Go"]
  drv["driver-service<br/>Container: Go"]
  mysql[("mysql-driver<br/>Container: MySQL")]

  gw -->|REST| drv
  match -->|gRPC Reserve Start Release| drv
  drv --o mysql
```

**Caption.** C4 Level 2. Gateway uses REST. Matching controls reservations over gRPC. Driver owns MySQL.

## C4 Level 3 — components

```mermaid
flowchart TB
  subgraph driver-service
    pub["Driver API<br/>Component: profile and availability REST API"]
    grpc["Reservation API<br/>Component: reserve, start, release gRPC API (grpcAPI)"]
    store["Availability state<br/>Component: driver availability and reservations (Store)"]
    persist["Availability persister<br/>Component: MySQL persistence (mysqlPersister)"]
    pub --> store
    grpc --> store
    store --> persist
  end
  persist --o mysql[("mysql-driver<br/>Container: MySQL")]
  gw["api-gateway<br/>Container: Node.js"] --> pub
  match["matching-service<br/>Container: Go"] --> grpc
```

**Caption.** C4 Level 3. Both APIs use `Store`. Per-driver locks serialize writes within one process. Reads use its local cache.

## UML class diagram — analysis level

The store and persistence types are declared under `src/services/driver-service/cmd/server/`; `Availability` is an analysis name for string values.

```mermaid
classDiagram
  class Driver {
    +ID string
    +Status Availability
    +Desired Availability
    +RideID string
    +ReservationID string
    -reservedFor(rideID, reservationID) Driver
    -released() Driver
  }
  class Availability {
    <<enumeration>>
    available
    unavailable
    reserved
    on_ride
  }
  class Persister {
    <<interface>>
    +Save(ctx, d) error
    +Reserve(ctx, driverID, rideID, reservationID) (bool, string, error)
    +Start(ctx, driverID, rideID, reservationID) (bool, string, error)
    +Release(ctx, driverID, reservationID) (bool, error)
  }
  class mysqlPersister {
  }
  class Store {
    +Reserve(ctx, driverID, rideID, reservationID) (bool, string, bool)
    +Release(ctx, driverID, reservationID) (bool, bool, bool)
    +SetAvailability(ctx, driverID, availability) (string, int, string)
    +Start(ctx, driverID, rideID, reservationID) (bool, string, bool)
  }

  Persister <|.. mysqlPersister
  Store "1" --> "*" Driver
  Store --> Persister
  Driver --> Availability : Status and Desired
```

**Caption.** UML implementation types. `Availability` represents validated strings. `Status` records current availability and `Desired` the requested state.

## Availability change over REST

```mermaid
sequenceDiagram
  participant Gw as api-gateway
  participant Pub as Driver API
  participant Store as Availability state
  Gw->>Pub: set availability
  Pub->>Store: SetAvailability
  alt requested reserved or on_ride
    Store-->>Pub: conflict
    Pub-->>Gw: 409 conflict
  else currently reserved or on_ride
    Note over Store: persist Desired, retain current Status
    Store-->>Pub: current Status
    Pub-->>Gw: current Status
  else available or unavailable
    Note over Store: persist Desired and Status
    Store-->>Pub: new availability
    Pub-->>Gw: new availability
  end
```

**Caption.** UML availability update. A reserved or active driver retains the current state until release applies `Desired`.

## Reservation lifecycle over gRPC

```mermaid
sequenceDiagram
  participant Match as matching-service
  participant G as Reservation API
  participant Store as Availability state
  Match->>G: ReserveDriver
  G->>Store: Reserve
  alt driver missing
    G-->>Match: NotFound
  else persistence failed
    G-->>Match: Unavailable
  else unavailable or held by another reservation
    G-->>Match: Reserved false, DRIVER_UNAVAILABLE
  else reserved or same-reservation replay
    G-->>Match: Reserved true
    opt ride starts before release
      Match->>G: StartDriverRide
      G->>Store: Start
      G-->>Match: Started true
    end
    Match->>G: ReleaseDriver on cancel or complete
    G->>Store: Release
    Note over Store: restore Desired, clear ride and reservation
    G-->>Match: Released true
  end
```

**Caption.** UML reservation lifecycle. Matching reserves, starts on `ride.started`, and releases on cancellation or completion.

## Runtime notes

Write locks and the read cache are process-local.
