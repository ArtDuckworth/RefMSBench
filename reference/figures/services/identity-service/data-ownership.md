# identity-service Data Ownership

Dedicated PostgreSQL instance `postgres-identity`, database/schema `identity`.

| Table | Owned data |
|---|---|
| `identity.accounts` | User ID, email, password hash, role, account status |

Identity signs access tokens and exposes public JWKS.
