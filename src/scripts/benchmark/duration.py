#!/usr/bin/env python3
"""Check generator duration against its executed k6 schedule, without fixture time."""
from __future__ import annotations

import argparse
import json
import math
import os
import re
from datetime import datetime
from pathlib import Path

# k6 v1.7.1 internal/cmd/config.go applyDefault: setup/teardown default to 60s.
# internal/js/runner.go getTimeoutFor: handleSummary has a 120s timeout.
# The host wrapper has a combined 120s allowance for initialization, summary,
# and output after the bounded test lifecycle; it is not extra scored time.
HOST_OVERHEAD_MS = 120_000
DURATION_PART = re.compile(r"(\d+(?:\.\d+)?)(ms|s|m|h)")
UNIT_MS = {"ms": 1, "s": 1000, "m": 60_000, "h": 3_600_000}


def duration_ms(value: object) -> float:
    if not isinstance(value, str) or not value:
        raise ValueError(f"missing or invalid duration: {value!r}")
    parts = list(DURATION_PART.finditer(value))
    if not parts or "".join(p.group() for p in parts) != value:
        raise ValueError(f"unsupported duration: {value!r}")
    result = sum(float(p[1]) * UNIT_MS[p[2]] for p in parts)
    if not math.isfinite(result):
        raise ValueError("nonfinite duration")
    return result


def positive_number(value: object, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
        raise ValueError(f"{name} must be a finite positive number")
    return value


def epoch_ms(value: str) -> int:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("generator timestamps must include a time zone")
    return int(parsed.timestamp() * 1000)


def schedule_budget(options: dict, quick: bool) -> dict:
    if not isinstance(options, dict) or any(options.get(k) for k in ("paused", "noSetup", "noTeardown")):
        raise ValueError("execution options are missing or skip/pause the benchmark lifecycle")
    scenarios = options.get("scenarios")
    if (not isinstance(scenarios, dict) or not scenarios
            or not all(isinstance(k, str) for k in scenarios)
            or not any(k.startswith("scored") for k in scenarios)):
        raise ValueError("effective execution options have no scored scenario schedule")
    planned_end = maximum_end = 0.0
    for name, scenario in scenarios.items():
        if not isinstance(scenario, dict) or scenario.get("executor") != "constant-arrival-rate":
            raise ValueError(f"unsupported executor for {name}")
        start = duration_ms(scenario.get("startTime"))
        duration = duration_ms(scenario.get("duration"))
        grace = duration_ms(scenario.get("gracefulStop"))
        if duration <= 0:
            raise ValueError(f"scenario {name} duration must be positive")
        planned_end = max(planned_end, start + duration)
        maximum_end = max(maximum_end, start + duration + grace)
    setup = duration_ms(options.get("setupTimeout") or "60s")
    teardown = duration_ms(options.get("teardownTimeout") or "60s")
    if setup <= 0 or teardown <= 0:
        raise ValueError("setup and teardown timeouts must be positive")
    drain = (5 if quick else 30) * 1000
    return {"plannedExecutorEndMs": planned_end, "maximumExecutorEndMs": maximum_end,
            "setupTimeoutMs": setup, "teardownTimeoutMs": teardown, "drainMs": drain,
            "minimumTestDurationMs": planned_end + drain,
            "maximumTestDurationMs": setup + maximum_end + teardown,
            "hostOverheadBudgetMs": HOST_OVERHEAD_MS,
            "maximumGeneratorElapsedMs": setup + maximum_end + teardown + HOST_OVERHEAD_MS}


def duration_validation(effective: dict, last: dict[str, str]) -> dict:
    """Return an auditable result; absent or inconsistent evidence fails closed."""
    result = {"status": "failed", "runId": last.get("RUN_ID"),
              "benchmarkVersion": last.get("BENCHMARK_VERSION"), "reasons": []}
    problems = result["reasons"]
    try:
        if not isinstance(effective, dict):
            raise ValueError("effective workload must be an object")
        quick = last.get("QUICK") == "1"
        for key, expected in (("runId", last.get("RUN_ID")), ("scenarioId", last.get("SCENARIO_ID")),
                              ("seed", last.get("SEED")), ("executionMode", "quick" if quick else "full")):
            if expected is None or str(effective.get(key)) != str(expected):
                raise ValueError(f"effective workload {key} does not match the run")
        budget = schedule_budget(effective.get("options"), quick)
        result["budget"] = budget
        test_ms = positive_number(effective.get("testRunDurationMs"), "testRunDurationMs")
        start, end, elapsed = (int(last[k]) for k in ("K6_START_MS", "K6_END_MS", "K6_ELAPSED_MS"))
        if start <= 0 or end <= start or elapsed != end - start:
            raise ValueError("generator timestamps and elapsed milliseconds are inconsistent")
        # The shell's ISO timestamps are recorded at second precision.
        for iso, millis in (("K6_STARTED_AT", start), ("K6_ENDED_AT", end)):
            if abs(epoch_ms(last[iso]) - millis) >= 1000:
                raise ValueError(f"{iso} does not match its epoch milliseconds")
        result["observed"] = {"testRunDurationMs": test_ms, "generatorElapsedMs": elapsed,
                              "generatorStartedAt": last["K6_STARTED_AT"],
                              "generatorEndedAt": last["K6_ENDED_AT"],
                              "generatorStartMs": start, "generatorEndMs": end,
                              "k6ExitStatus": last.get("K6_EXIT_STATUS")}
        if last.get("K6_EXIT_STATUS") != "0":
            problems.append("generator did not exit successfully")
        if test_ms < budget["minimumTestDurationMs"]:
            problems.append("k6 duration is shorter than the scenario schedule and required drain")
        if test_ms > budget["maximumTestDurationMs"]:
            problems.append("k6 duration exceeds setup, executor, graceful-stop and teardown budgets")
        if elapsed > budget["maximumGeneratorElapsedMs"]:
            problems.append("host generator duration exceeds lifecycle and startup/summary/output budgets")
        if elapsed + 1 < test_ms:  # epoch milliseconds truncate sub-millisecond precision
            problems.append("host generator duration is shorter than k6 test duration")
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        problems.append(f"unusable generator duration evidence: {exc}")
    if not problems:
        result["status"] = "passed"
    return result


def read_run_env(path: Path) -> dict[str, str]:
    return dict(line.split("=", 1) for line in path.read_text().splitlines()
                if line and not line.startswith("#") and "=" in line)


def check_duration(effective_path: Path, last: dict[str, str]) -> dict:
    try:
        effective = json.loads(effective_path.read_text())
    except (OSError, ValueError) as exc:
        return {"status": "failed", "runId": last.get("RUN_ID"),
                "benchmarkVersion": last.get("BENCHMARK_VERSION"),
                "reasons": [f"cannot read effective workload duration evidence: {exc}"]}
    return duration_validation(effective, last)


def public_duration_receipt(result: dict, profile: str) -> dict:
    # Static tools receive run-validity status and configured limits, not
    # measured generator durations. The full receipt stays with the operator.
    return {key: value for key, value in result.items()
            if profile != "static" or key != "observed"}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--effective-workload", type=Path, required=True)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--last-run", type=Path)
    source.add_argument("--environment", action="store_true")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    last = dict(os.environ) if args.environment else read_run_env(args.last_run)
    result = check_duration(args.effective_workload, last)
    args.out.write_text(json.dumps(result, indent=2) + "\n")
    for problem in result["reasons"]:
        print(problem)
    return 0 if result["status"] == "passed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
