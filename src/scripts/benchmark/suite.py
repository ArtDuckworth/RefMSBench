"""Run published scenario/seed selections and capture each run before the next reset."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import shutil
import time

import yaml

from src.scripts.common.deployment import ROOT
from src.scripts.capture.manifest import capture_exit
from src.scripts.capture.provenance import source_identity


def select_runs(workload, ids, seed_mode):
    scenarios = {row["id"]: row for row in workload["scenarios"]}
    selected = ids or list(scenarios)
    if len(set(selected)) != len(selected) or any(name not in scenarios for name in selected):
        raise ValueError("Select unique scenario IDs S01–S08")
    return [(name, seed) for name in selected for seed in
            (scenarios[name]["seeds"][:1] if seed_mode == "primary" else scenarios[name]["seeds"])]


def scenario_settings(workload, scenario):
    row = next((row for row in workload["scenarios"] if row["id"] == scenario), None)
    if row is None:
        raise ValueError("Unknown scenario: " + scenario)
    profile = {"S01": "slice-s01", "S02": "slice-s02", "S03": "slice-s03",
               "S04": "slice-match", "S05": "slice-match", "S06": "slice-match",
               "S07": "slice-lifecycle", "S08": "full"}[scenario]
    rates = row.get("offerSimulation", {})
    return [profile, scenario.lower() + ".js", row["domainStartAt"],
            *[str(rates.get(key, "")) for key in ("accept", "decline", "timeout")]]


def capture_run(run_id, out, env):
    bundle = out / run_id / "hybrid"
    env = {**env, "LAST_RUN": str(ROOT / "artifacts" / ("k6-" + run_id) / "run.env"),
           "OUT": str(bundle), "INPUT_PROFILE": "hybrid"}
    result = subprocess.run(["bash", "src/scripts/capture/export.sh"], cwd=ROOT, env=env)
    capture_exit(result.returncode, json.loads((bundle / "manifest.json").read_text()))
    return str(bundle.relative_to(out))


def run_suite(runs, out, env):
    source = source_identity(ROOT)
    records = []
    try:
        for scenario, seed in runs:
            if source_identity(ROOT) != source:
                raise ValueError("Source changed during the suite")
            run_id = f"suite-{scenario.lower()}-{seed}-{time.time_ns()}"
            run_env = {**env, "ID": scenario, "SEED": str(seed), "RUN_ID": run_id}
            try:
                subprocess.run(["bash", "src/scripts/benchmark/scenario.sh"], cwd=ROOT, env=run_env, check=True)
            finally:
                operator = ROOT / "artifacts" / ("k6-" + run_id)
                if operator.is_dir():
                    shutil.copytree(operator, out / run_id / "operator")
            bundle = capture_run(run_id, out, run_env)
            records.append({"scenario": scenario, "seed": seed, "runId": run_id, "bundle": bundle})
    finally:
        (out / "suite.json").write_text(json.dumps({"admission": "pending", "requestedRuns": len(runs),
                                                   "capturedRuns": records}, indent=2) + "\n")
    return records


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ids", nargs="+")
    parser.add_argument("--settings", help="Print one scenario's profile, script, clock and offer rates")
    parser.add_argument("--seeds", choices=["primary", "published"], default="primary")
    parser.add_argument("--out", type=Path, default=os.environ.get("OUT") or None)
    args = parser.parse_args()
    topology = os.environ.get("TOPOLOGY") or os.environ.get("TOPOLOGY_VERSION") or "v1"
    try:
        if topology not in ("v1", "v2"):
            raise ValueError("TOPOLOGY must be v1 or v2")
        workload = yaml.safe_load((ROOT / f"src/benchmark/workloads/workloads-{topology}.yaml").read_text())
        if args.settings:
            print("|".join(scenario_settings(workload, args.settings)))
            return
        runs = select_runs(workload, args.ids, args.seeds)
        out = (args.out or ROOT / "artifacts" / f"suite-{time.time_ns()}").resolve()
        out.mkdir(parents=True, exist_ok=False)
        records = run_suite(runs, out, dict(os.environ))
        print(f"Captured {len(records)} runs in {out}; architectural admission is pending")
    except (ValueError, OSError, subprocess.SubprocessError, RuntimeError) as error:
        parser.exit(1, str(error) + "\n")


if __name__ == "__main__":
    main()
