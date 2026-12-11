# Shared telemetry

Node.js, Go and .NET templates supply span emission, metrics and OTLP/HTTP export to 11 service-local builds. Services own their domain instrumentation.

| Per-process limit | Value |
|---|---|
| Pending exports, including active requests | 256 |
| Concurrent requests | 8 |
| Attempt timeout | 2 seconds |
| Attempts | 3 for transport failures or HTTP 408, 429, 502, 503 and 504 |
| Collector response | 64 KiB |
| Shutdown | 2 seconds to drain, then up to 1 second to cancel |

Partial rejection, malformed success responses and permanent HTTP failures end the export. `refmsbench_otlp_export_failures_total` counts discarded requests by reason. Scrape before shutdown.

Run from the repository root.

```sh
make sync-shared       # Regenerate service copies
make test-telemetry    # Test all three exporters against local collectors
make validate          # Check generated copies
```

[Collector response cases](tests/responses.json) · [Capture checks](../../scripts/README.md#capture)
