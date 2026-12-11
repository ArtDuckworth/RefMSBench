# UI diagrams

nginx serves the three static apps. [Notation](legend.md)

## C4 Level 2 — the three UIs

```mermaid
flowchart LR
  passenger(("Passenger<br/>Person"))
  driver(("Driver<br/>Person"))
  admin(("Admin<br/>Person"))
  userUi["user-ui<br/>Container: Nuxt static site on nginx"]
  driverUi["driver-ui<br/>Container: Nuxt static site on nginx"]
  adminUi["admin-ui<br/>Container: Nuxt static site on nginx"]
  gw["api-gateway<br/>Container: Node.js"]
  ntf["notification-service<br/>Container: Node.js"]

  passenger -->|HTTP| userUi
  driver -->|HTTP| driverUi
  admin -->|HTTP| adminUi
  userUi -->|REST| gw
  driverUi -->|REST| gw
  adminUi -->|REST| gw
  gw -->|REST offers and notifications| ntf
```

**Caption.** C4 Level 2. Three browser apps use the gateway. UI traffic is excluded from topology scoring.

## Gateway routes used by each UI

| UI | Gateway routes used, in typical order |
|---|---|
| `user-ui` | authenticate; get and update profile; save owned demo payment method and profile default; request fare estimate; create ride; poll get ride; cancel ride; rate ride |
| `driver-ui` | authenticate; read/set availability; update location; list and answer offers (client mode); read assigned ride; start/complete ride |
| `admin-ui` | authenticate; read health, rides, drivers, passengers and notifications |

## Client-mode driver offer

Scored scenarios use simulated offers.

```mermaid
sequenceDiagram
  actor Driver
  participant Gw as api-gateway
  participant Ntf as notification-service

  Driver->>Gw: list open offers
  Gw->>Ntf: list open offers
  Ntf-->>Gw: open offers
  Gw-->>Driver: open offers
  Driver->>Gw: accept or decline offer
  Gw->>Ntf: accept or decline offer
  Ntf->>Ntf: commit decision and result outbox atomically
  Ntf-->>Gw: recorded decision
  Gw-->>Driver: recorded decision
```

**Caption.** UML client-mode offer decision. Notification commits the decision and result draft together. Identical driver retries reuse the retained decision.

## Local request lifecycle

Sign-out aborts pending requests. Each poll waits for the previous response. A submission guard prevents duplicate mutations.

```mermaid
flowchart LR
  shell["App shell<br/>Component: sign-in, status and role page"]
  page["Role page<br/>Component: domain forms and views"]
  session["useGateway<br/>Component: role-checked session, commands and feedback"]
  scope["Request scope<br/>Component: deadline, cancellation and reply fencing"]
  poll["Poller<br/>Component: one refresh cycle at a time"]
  gateway["api-gateway<br/>Container: public REST boundary"]
  shell --> session
  shell --> page
  page --> session
  page --> poll
  poll --> session
  session --> scope
  scope -->|REST| gateway
```

**Caption.** C4 Level 3. Each static app bundles its role page and the shared shell, gateway client and poller.
