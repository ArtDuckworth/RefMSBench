# Operator commands

From the repository root, run `make help` for commands and options. Service tests default to Docker. `TEST_BACKEND=auto` uses an available native toolchain. `VENV` selects the validator environment.

## Capture

Use a published seed. Run IDs start with a letter or digit and may also contain dots, underscores and hyphens. Scored and live generators share a project lock. Capture before a reset, `make smoke` or other gateway traffic.

Capture checks container identity, source hashes, zero clock-skew adjustment and gateway ingress coverage. Jaeger pagination preserves warnings and conflicting spans. Run `make test-capture` for replay checks.

`make run-bundle CAPTURE_ONLY=1` accepts a completed capture pending admission. Otherwise pending admission exits 3 from `capture/export.sh` and 2 through Make. Read the validation report. A source change requires a rebuild and a new output directory.

After v2 S08, inspect metric samples, attributed spans and correlated logs.

```sh
RUN_ID=your-run-id TOPOLOGY=v2 bash src/scripts/observability/telemetry.sh
```

## Interrupted runs

Inspect `verification.json`, `operator/run.env` and `docker ps -a`. Stop the interrupted run’s `refmsbench-k6`, then run `make down` from its checkout. Volumes persist. Remove locks listed in `lockPath` and `SCENARIO_LOCK` only after their owner exits. Cleanup failure invalidates the run.
