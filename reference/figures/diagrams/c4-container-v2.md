# C4 Level 2 — v1 to v2 delta

| Change | Element | Type |
|---|---|---|
| Added service | `promo-service` | stateless container, no owned store |
| Added edge | `fare-service → promo-service` | REST lookup `discountBps` |
| Removed | none | — |
| Retyped | none | — |

V2 configures the fare promo URL. An unset URL skips the lookup. [Topology diagrams](c4-container-v1.md) · [Notation](legend.md)
