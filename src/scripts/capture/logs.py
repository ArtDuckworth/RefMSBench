#!/usr/bin/env python3
"""Convert Compose service logs to NDJSON; exclude infrastructure and foreign runs.

Keep unattributed service warnings and unwrap existing structured log records.
"""

from __future__ import annotations

import argparse
import json
import re
import sys

# `svc-1  | payload`, the compose prefix with its replica index.
PREFIX = re.compile(r"^(?P<container>[A-Za-z0-9._-]+?)-(?P<replica>\d+)\s*\|\s?(?P<rest>.*)$")
TIMESTAMP = re.compile(r"^(?P<stamp>\d{4}-\d\d-\d\dT[\d:.]+Z?)\s+(?P<rest>.*)$")


def structured_record(payload: str) -> dict | None:
    if payload.startswith("{"):
        try:
            record = json.loads(payload)
        except json.JSONDecodeError:
            return None
        if isinstance(record, dict):
            return record
    return None


def parse(line: str, keep: set[str], run_id: str | None = None) -> dict | None:
    """One NDJSON record for a reference-service line, or None to drop it."""
    match = PREFIX.match(line)
    if not match:
        return None
    service = match.group("container")
    if service not in keep:
        return None

    rest = match.group("rest")
    stamp = None
    if stamped := TIMESTAMP.match(rest):
        stamp, rest = stamped.group("stamp"), stamped.group("rest")

    rest = rest.strip()
    record = structured_record(rest)
    if record is not None:
        if run_id and record.get("run_id") not in (None, "", run_id):
            return None
        record.setdefault("service.name", service)
        return record

    if not rest:
        return None
    record = {"service.name": service, "message": rest}
    if stamp:
        record["timestamp"] = stamp
    return record


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--services",
        required=True,
        help="comma-separated reference services whose logs belong in the bundle",
    )
    parser.add_argument(
        "--run-id",
        help="drop records that name a different run",
    )
    args = parser.parse_args()
    keep = {name for name in args.services.split(",") if name}
    if not keep:
        print("bundle-logs: no services given", file=sys.stderr)
        return 1

    kept = dropped = 0
    for line in sys.stdin:
        record = parse(line.rstrip("\n"), keep, args.run_id)
        if record is None:
            dropped += 1
            continue
        print(json.dumps(record))
        kept += 1
    print(
        f"bundle-logs: kept {kept} reference-service records, "
        f"dropped {dropped} infrastructure and out-of-run lines",
        file=sys.stderr,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
