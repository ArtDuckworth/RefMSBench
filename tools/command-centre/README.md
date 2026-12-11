# Command centre

Run `make command-centre`. Open `http://127.0.0.1:3999` or set `COMMAND_CENTRE_PORT`. Requires Bash, Python 3 and either Node.js 20+ with npm or Docker with a local Unix socket and same-path directory mounts. On Windows, use WSL2.

| View | Tasks |
|---|---|
| Stack | Launch or stop Compose, select optional dashboards and apps, inspect containers and job logs. |
| Traffic | Start live traffic or select a scenario, published seed, duration and evidence profile. |
| City | Inspect drivers, passengers and rides. Passenger and ride lists contain at most 100 rows. |
| Services | Inspect Prometheus activity and open service dashboards. |
| Links | Open product apps, dashboards and fixture logins. |

## Traffic

Scenarios require a running gateway and replace fixture data. QUICK shortens the scored window. Full duration requires confirmation. Hybrid captures source and telemetry, static captures source, dynamic captures telemetry, and workload-only skips capture. The completed job shows its output path. Admission uses the separate evaluator.

Live traffic uses wall-clock time. Demand sets the initial roster. Later increases are limited to registered accounts, and busy drivers finish their trip before going off shift. `LIVE_TIME_SCALE` defaults to 0.05. Offer outcomes are 80% accepted, 10% declined and 10% timeout. Starting live traffic can recreate notification-service.

## Job controls

Use one operator per stack. One command job runs at a time. Check job status after a request timeout. Cancellation waits for the owned process. Retry failed cleanup before starting another job. Stopping retains volumes. Deletion requires typing `wipe`. Closing the manager leaves the stack running.

**Pause updates** freezes displayed City, Services and log updates. Job status continues. City hides rides older than `STALE_RIDE_MINUTES` (default 60) in the Live filter.

## Tests

```bash
make command-centre-check
(cd tools/command-centre && npx playwright install chromium)
make command-centre-browser-test
```

Browser tests use mocked benchmark responses and cover keyboard navigation, dialogs, accessibility and 320-pixel layouts. Set `CC_BROWSER_CHANNEL=chrome` to use installed Chrome.
