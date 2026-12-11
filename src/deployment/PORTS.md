# Local ports

Base container and published service ports.

| Service | `HTTP_PORT` | `ADMIN_PORT` | `GRPC_PORT` |
|---|---|---|---|
| `api-gateway` | 8080 | 9080 | — |
| `identity-service` | 8081 | 9081 | — |
| `passenger-service` | 8082 | 9082 | — |
| `driver-service` | 8083 | 9083 | 9183 |
| `location-service` | 8084 | 9084 | 9184 |
| `fare-service` | 8085 | 9085 | 9185 |
| `ride-service` | 8086 | 9086 | — |
| `matching-service` | — | 9087 | — |
| `payment-service` | 8088 | 9088 | — |
| `notification-service` | 8089 | 9089 | — |
| `promo-service` (topology v2) | 8090 | 9091 | — |

With `REPLICAS=2`, Compose assigns each fare replica one host port per range. HTTP uses 18085–18086, admin 19085–19086 and gRPC 19185–19186. Service DNS and container ports stay fixed. Use `docker compose port` with the effective overlays to resolve a specific instance.

| Local interface | Host port |
|---|---|
| Passenger, driver, admin apps | 3101, 3102, 3103 |
| Command centre (loopback) | 3999 |
| Grafana, Kibana, Elasticsearch (Compose observability) | 3000, 5601, 9200 |
| Grafana, Kibana (Kubernetes forwards) | 30030, 30561 |
| Prometheus, Jaeger, RabbitMQ management | 9090, 16686, 15672 |
| PostgreSQL identity, fare, ride, payment | 5432, 5435, 5436, 5437 |
| MySQL passenger, driver | 3306, 3307 |
| Redis location, matching | 6379, 6380 |

The workload journal Redis instance is internal. Matching accepts admin HTTP only.
