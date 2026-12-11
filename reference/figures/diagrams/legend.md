# Notation

## C4

| Symbol | Meaning |
|---|---|
| Oval | Person |
| Rectangle | System, container or component |
| Cylinder | Datastore or shared broker |
| Second label line | Container technology or component role |
| Dashed outline | V2-only service |
| Solid arrow `-->` | Directed relationship. Between domain services at Level 2, one typed dependency. |
| Dotted arrow `-.->` | Reply or explicitly labelled unscored relationship |
| Thick arrow `==>` | V2-only fare-to-promo REST call |
| Circle end `--o` | Datastore ownership |

Only typed domain-service dependencies count toward the topology. UIs, generators, infrastructure, ownership and admin probes are outside the graph. Level 3 may show RabbitMQ publish/consume operations.

## UML sequences

| Symbol | Meaning |
|---|---|
| `actor` / `participant` | Person / software participant |
| Solid `->>` | REST or gRPC request, asynchronous command or event publication |
| Dashed `-->>` | Synchronous response or command reply |
| `alt`, `opt`, `loop`, `par` | Alternative, optional, repeating or concurrent paths |
| `break`, `Note` | Early termination, constraint or outcome |

A command and its reply count as one dependency. A broker-mediated arrow identifies routing. Consumer completion, publisher confirmation and HTTP response delivery have independent timing unless the flow specifies an order. Broker transport is implicit except in broker-specific figures.

## UML classes

Members follow implementation casing. Attributes use `name type`, operations `name(args) return`, and `?` denotes an optional or nullable field. Association multiplicities are `1`, `0..1`, `0..*` or `*`. Supported stereotypes are `<<interface>>` and `<<enumeration>>`.

Analysis models describe object shapes, database records or validated string values. Implementation models name source types. Both omit telemetry and dependency injection. [Figure inventory and checks](README.md)
