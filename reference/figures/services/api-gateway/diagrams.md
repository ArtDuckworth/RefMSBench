# api-gateway Diagrams

[Notation](../../diagrams/legend.md) · [Data ownership](data-ownership.md)

## C4 Level 2 — container and neighbours

```mermaid
flowchart LR
  gw["api-gateway<br/>Container: Node.js"]
  id["identity-service<br/>Container: .NET"]
  pax["passenger-service<br/>Container: Node.js"]
  drv["driver-service<br/>Container: Go"]
  loc["location-service<br/>Container: Go"]
  fare["fare-service<br/>Container: .NET"]
  ride["ride-service<br/>Container: .NET"]
  pay["payment-service<br/>Container: Node.js"]
  ntf["notification-service<br/>Container: Node.js"]

  gw -->|REST| id
  gw -->|REST| pax
  gw -->|REST| drv
  gw -->|REST| loc
  gw -->|REST| fare
  gw -->|REST| ride
  gw -->|REST| pay
  gw -->|REST| ntf
```

**Caption.** C4 Level 2. Eight outbound REST dependencies. Gateway owns no datastore.

## C4 Level 3 — components

```mermaid
flowchart TB
  subgraph api-gateway["api-gateway"]
    router["Route dispatcher<br/>Component: route matching and dispatch (createPublicServer)"]
    jwt["Bearer verifier<br/>Component: JWT verification against JWKS (verifyBearer)"]
    proxy["Upstream forwarder<br/>Component: HTTP forwarding and connection policy (forward, agentFor)"]
    router --> jwt
    router --> proxy
  end
  jwt --> id["identity-service<br/>Container: .NET"]
  proxy --> up["eight upstream services<br/>Container: .NET, Node.js, Go"]
```

**Caption.** C4 Level 3. Dispatch verifies the bearer token against cached identity keys and selects the upstream HTTP agent by hostname.

## UML class diagram — analysis level

Analysis names below describe objects exchanged by `ROUTES`, `verifyBearer`, and `forward`; they are not JavaScript class declarations.

```mermaid
classDiagram
  class Route {
    +match function
    +metricRoute string?
    +path stringOrFunction
    +target function
    +auth bool
    +role string?
    +roles stringArray?
  }
  class BearerResult {
    +payload JwtClaims
    +error BearerError
  }
  class BearerError {
    <<enumeration>>
    missing
    malformed
    alg
    nokey
    badsig
    nbf
    expired
    iss
    aud
    claims
  }
  class JwtClaims {
    +sub string
    +role string
    +iss string
    +aud string
    +exp number
    +nbf number?
  }
  class UpstreamResponse {
    +status number
    +body string
  }

  BearerResult "1" --> "0..1" JwtClaims : payload on success
  BearerResult "1" --> "0..1" BearerError : error on failure
  Route ..> JwtClaims : subject in path or body callbacks
  Route ..> UpstreamResponse : forward yields
```

**Caption.** UML analysis model of JavaScript objects. Bearer verification returns claims or an error. Token failure yields 401, role failure 403.

## Request dispatch

```mermaid
sequenceDiagram
  participant Client as UI or k6 client
  participant Pub as Route dispatcher
  participant Jwt as Bearer verifier
  participant Up as upstream service
  Client->>Pub: request
  Note over Pub: Use the route template for metrics and preserve the trace path
  break no matching route
    Pub-->>Client: 404 not found
  end
  opt route requires auth
    Pub->>Jwt: verifyBearer
    Jwt-->>Pub: claims or error
    break invalid token or insufficient role
      Pub-->>Client: 401 or 403
    end
  end
  alt local admin health handler
    Pub-->>Client: diagnostic response
  else forwarded business route
    break invalid JSON object or body over 1 MiB
      Pub-->>Client: 400 or 413
    end
    Pub->>Up: forward with injected actor fields
    alt timeout, reset, truncated or oversized response
      Pub-->>Client: 503 unavailable
    else complete response
      Up-->>Pub: response
      Pub-->>Client: optional projection of body
    end
  end
```

**Caption.** UML dispatch. One upstream per business request. Bodies are limited to 1 MiB. Upstream timeout, reset, truncation or overflow yields 503.

## Runtime notes

`UPSTREAM_TIMEOUT_MS` defaults to 10 seconds. `NO_KEEPALIVE_HOSTS` defaults to `fare-service` for replica discovery.
