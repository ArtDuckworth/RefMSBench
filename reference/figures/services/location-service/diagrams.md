# location-service Diagrams

[Notation](../../diagrams/legend.md) · [Data ownership](data-ownership.md)

Search defaults: limit 20, radius 3000 m, freshness window 60 seconds. Samples with last-seen 0 are excluded. Ranking is distance, then driver ID.

## C4 Level 2 — container and neighbours

```mermaid
flowchart LR
  gw["api-gateway<br/>Container: Node.js"]
  match["matching-service<br/>Container: Go"]
  loc["location-service<br/>Container: Go"]
  redis[("redis-location<br/>Container: geospatial index")]

  gw -->|REST| loc
  match -->|gRPC FindNearbyDrivers| loc
  loc --o redis
```

**Caption.** C4 Level 2. Gateway writes driver positions over REST. Matching reads nearby candidates over gRPC.

## C4 Level 3 — components

```mermaid
flowchart TB
  subgraph location-service
    pub["Location API<br/>Component: position report REST API"]
    grpc["Nearby search API<br/>Component: candidate search gRPC API (grpcAPI)"]
    geo["Geo index<br/>Component: Redis geospatial and last-seen client"]
    rank["Candidate ranking<br/>Component: freshness, order and limit (nearby.Rank)"]
    grpc --> rank
    pub --> geo
    grpc --> geo
  end
  gw["api-gateway<br/>Container: Node.js"] --> pub
  match["matching-service<br/>Container: Go"] --> grpc
  geo --o redis[("redis-location<br/>Container: geospatial index")]
```

**Caption.** C4 Level 3. REST and gRPC share one Redis index. A Lua script updates coordinates and observation time atomically.

## Domain contract

`grpcAPI.FindNearbyDrivers` ranks a copy of `nearby.Candidate` values by distance and driver ID. Fields: `ID`, `Latitude`, `Longitude`, `Distance` (metres), `Seen` (epoch milliseconds).

## Position report

```mermaid
sequenceDiagram
  participant Gw as api-gateway
  participant Pub as Location API
  participant Geo as Geo index
  Gw->>Pub: update location
  break invalid body, timestamp, or coordinates
    Pub-->>Gw: 400 rejected
  end
  Pub->>Geo: atomically write position and last-seen
  Geo-->>Pub: stored, older observation, or failure
  alt store failed
    Pub-->>Gw: 503 unavailable
  else stored or older observation ignored
    Note over Pub: Record applied or ignored_older in span and counter
    Pub-->>Gw: 202 accepted
  end
```

**Caption.** UML position report. Older observations return 202 and preserve the newer position. Store failure returns 503.

## Candidate search

```mermaid
sequenceDiagram
  participant Match as matching-service
  participant G as Nearby search API
  participant Geo as Geo index
  participant Rank as Candidate ranking
  Match->>G: FindNearbyDrivers
  break invalid query
    G-->>Match: InvalidArgument
  end
  G->>Geo: read domain cutoff and prune stale members
  break freshness or cleanup failed
    G-->>Match: Unavailable
  end
  G->>Geo: geospatial search and last-seen lookup
  Geo-->>G: samples or failure
  alt query failed
    G-->>Match: Unavailable
  else query succeeded
    G->>Rank: Rank candidates with cutoff and limit
    Rank-->>G: fresh candidates ordered by distance and ID
    G-->>Match: nearby list
  end
```

**Caption.** UML nearby search. The newest observation sets the clock. Pruning precedes the result limit. Candidates sort by distance, then driver ID.
