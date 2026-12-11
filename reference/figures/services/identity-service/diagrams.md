# identity-service Diagrams

[Notation](../../diagrams/legend.md) · [Data ownership](data-ownership.md)

## C4 Level 2 — container and neighbours

```mermaid
flowchart LR
  gw["api-gateway<br/>Container: Node.js"]
  id["identity-service<br/>Container: .NET"]
  pg[("postgres-identity<br/>Container: PostgreSQL")]

  gw -->|REST| id
  id --o pg
```

**Caption.** C4 Level 2. Gateway uses identity REST for registration, login and JWKS. Identity owns PostgreSQL.

## C4 Level 3 — components

```mermaid
flowchart TB
  subgraph identity-service
    http["Identity API<br/>Component: register, login, and identity read (IdentityHttp)"]
    jwt["Token signer<br/>Component: RS256 signing and JWKS publication (Jwt)"]
    pwd["Password hasher<br/>Component: credential hashing (Passwords)"]
    store["Account store<br/>Component: account persistence (PgAccounts)"]
    registration["Registration policy<br/>Component: input validation and email normalization (Registration)"]
    http --> registration
    http --> jwt
    http --> pwd
    http --> store
  end
  store --o pg[("postgres-identity<br/>Container: PostgreSQL")]
  gw["api-gateway<br/>Container: Node.js"] --> http
```

**Caption.** C4 Level 3. Handlers share account persistence, password hashing and the RS256 signer. Signing keys are required at startup.

## UML class diagram

Types under `src/services/identity-service/` (excluding `test/`).

```mermaid
classDiagram
  class Account {
    +UserId string
    +Email string
    +PasswordHash string
    +Role string
    +Status string
    +NewId(role) string
  }
  class Registration {
    +Parse(email, password, role, error) Registration?
    +NormalizeEmail(email) string
  }
  class IAccounts {
    <<interface>>
    +ByEmail(email) Account?
    +ById(id) Account?
    +Insert(account) bool
  }
  class PgAccounts {
  }
  class Jwt {
    +Sign(sub, role, email, expiresIn) string
    +Jwks() object
  }

  IAccounts <|.. PgAccounts
  IAccounts ..> Account : reads and writes
```

**Caption.** UML implementation types. Role and status are strings. PostgreSQL enforces account uniqueness.

## Register

```mermaid
sequenceDiagram
  participant Gw as api-gateway
  participant Http as Identity API
  participant Policy as Registration policy
  participant Store as IAccounts
  Gw->>Http: register
  Http->>Policy: Parse email, password and role
  Policy-->>Http: normalized registration or error
  break invalid request or email
    Http-->>Gw: 400 validation error
  end
  Http->>Store: Insert normalized account
  Store-->>Http: inserted or duplicate
  alt inserted
    Http-->>Gw: 201 created
  else duplicate email or user ID
    Http-->>Gw: 409 conflict
  end
```

**Caption.** UML registration. The insert determines success or conflict after email normalization and password hashing.

## Login and JWT issue

```mermaid
sequenceDiagram
  participant Gw as api-gateway
  participant Http as Identity API
  participant Store as IAccounts
  participant Jwt as Token signer

  Gw->>Http: login
  Http->>Store: ByEmail
  alt missing, bad password, or inactive
    Http-->>Gw: unauthorized
  else
    Http->>Jwt: Sign
    Http-->>Gw: access token
  end
```

**Caption.** UML login. Missing account, invalid password and inactive status return the same unauthorized response.

## Runtime notes

Local bootstrap inserts missing demo accounts. Public registration accepts passenger and driver roles.
