"""Capture or verify the source and deployed container identity of one run."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import platform
import subprocess

from src.scripts.common.deployment import ROOT, running_containers
from src.scripts.capture.source import source_paths
from src.scripts.dev.images import resolve_image


def source_identity(repo):
    return {str(path.relative_to(repo)): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in source_paths(repo)}


def release_identity(repo):
    commit = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()
    dirty = bool(subprocess.check_output(["git", "-C", str(repo), "status", "--porcelain"], text=True).strip())
    return {"commit": commit, "dirty": dirty}


def container_identity(row):
    # Keep the complete environment private. These public workload parameters
    # let an operator check the exported deployment against the running service.
    public = {"RUN_ID", "SCENARIO_ID", "SCENARIO_SEED", "SIMULATION_SEED", "DOMAIN_START_AT",
              "SAMPLING_MODE", "TOPOLOGY_VERSION", "WORKLOAD_VERSION", "OFFER_MODE",
              "OFFER_ACCEPT_RATE", "OFFER_DECLINE_RATE", "OFFER_TIMEOUT_RATE", "OTEL_SEMCONV_STABILITY_OPT_IN"}
    entries = row["Config"]["Env"]
    environment = json.dumps(sorted(entries)).encode()
    workload = dict(item.split("=", 1) for item in entries if "=" in item and item.split("=", 1)[0] in public)
    return {"id": row["Id"], "image": row["Image"], "startedAt": row["State"]["StartedAt"],
            "restartCount": row["RestartCount"], "memoryLimit": row["HostConfig"]["Memory"],
            "environmentHash": hashlib.sha256(environment).hexdigest(), "runEnvironment": workload}


def capture(repo):
    containers = {row["Name"].lstrip("/"): container_identity(row) for row in running_containers()}
    sources = source_identity(repo)
    image = subprocess.check_output(["docker", "image", "inspect", resolve_image("k6"), "--format", "{{.Id}}"],
                                    text=True, timeout=30).strip()
    return {"release": release_identity(repo), "loadGeneratorImage": image, "sourceFiles": sources,
            "sourceHash": hashlib.sha256(json.dumps(sources, sort_keys=True).encode()).hexdigest(),
            "containers": containers}


def verify(previous, current):
    for key in ("sourceHash", "containers", "loadGeneratorImage", "release"):
        if key == "release" and key not in previous:
            continue  # Older evidence predates release identity.
        if current[key] != previous[key]:
            raise ValueError("executed provenance changed: " + key)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["capture", "verify"])
    parser.add_argument("output", type=Path)
    parser.add_argument("--repo", type=Path, default=ROOT)
    args = parser.parse_args()
    state = capture(args.repo)
    if args.action == "verify":
        try:
            verify(json.loads(args.output.read_text()), state)
        except ValueError as error:
            raise SystemExit(str(error))
        print("provenance unchanged")
        return
    info = json.loads(subprocess.check_output(["docker", "info", "--format", "{{json .}}"], text=True, timeout=30))
    state.update(capturedAt=datetime.now(timezone.utc).isoformat(), host=platform.platform(),
                 docker={key: info.get(key) for key in
                         ("ServerVersion", "NCPU", "MemTotal", "Architecture", "OperatingSystem")})
    with args.output.open("x") as stream:
        json.dump(state, stream, indent=2)
        stream.write("\n")
    print("sha256:" + state["sourceHash"])


if __name__ == "__main__":
    main()
