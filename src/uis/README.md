# Product UIs

| App | Local URL | Fixture email | Password |
|---|---|---|---|
| Passenger (`user-ui`) | http://localhost:3101 | `passenger@refmsbench.local` | `correct-horse-battery` |
| Driver (`driver-ui`) | http://localhost:3102 | `driver@refmsbench.local` | `correct-horse-battery` |
| Admin (`admin-ui`) | http://localhost:3103 | `admin@refmsbench.local` | `refmsbench-admin` |

Run from the repository root.

```sh
OFFER_MODE=client make uis
make down

make test UI=user-ui
make build UI=user-ui
make run-local UI=user-ui
```

Each image bundles one role page and the [shared Nuxt layer](shared/). Set `NUXT_PUBLIC_GATEWAY_URL` at build time to override `http://localhost:8080`.
