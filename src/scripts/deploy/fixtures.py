"""Verify versioned fixtures and generate/reset backend-independent seed data."""
import argparse
import base64
from datetime import datetime
import json
import os
import sys
import urllib.parse
import urllib.request

from src.scripts.common.deployment import ROOT
from src.scripts.common.checksums import file_digest, verify_files


FIXTURES = ROOT / "src/initial-state"
SEED_FILES = (
    "geography-kyiv.json", "mongodb/reset.js", "mysql/driver.sql", "mysql/passenger.sql",
    "postgres/fare.sql", "postgres/identity.sql", "postgres/payment.sql", "postgres/ride.sql",
)


def verify(directory):
    return verify_files(directory, directory / "checksums.sha256", required=SEED_FILES)


def refresh_checksums(directory):
    lines = [f"{file_digest(directory / name)}  {name}\n" for name in SEED_FILES]
    (directory / "checksums.sha256").write_text("".join(lines))


def reporter_sql(owner, count):
    """Seed each scripted position reporter in its two owning stores before traffic."""
    if owner not in ("identity", "driver") or not str(count).isascii() or not str(count).isdigit() or int(count) < 1:
        raise ValueError("Expected an identity or driver store and a positive reporter count")
    # Only generated integer suffixes enter these statements. No login secret is exported.
    slots = [f"{n:04d}" for n in range(1, int(count) + 1)]
    if owner == "identity":
        rows = ",\n".join(f"('drv_reporter{i}', 'reporter-{i}@refmsbench.local')" for i in slots)
        return ("INSERT INTO identity.accounts (user_id, email, password_hash, role, status)\n"
                "SELECT r.id, r.email, d.password_hash, d.role, d.status FROM identity.accounts AS d\n"
                f"CROSS JOIN (VALUES {rows}) AS r(id,email)\n"
                "WHERE d.user_id='drv_1001' AND d.role='driver' AND d.status='active';")
    rows = ",\n".join(f"('drv_reporter{i}', 'available')" for i in slots)
    return f"INSERT INTO driver.drivers (driver_id, status) VALUES\n{rows};"


def resp(*args):
    parts = [f"*{len(args)}\r\n".encode()]
    for value in args:
        data = str(value).encode()
        parts.extend([f"${len(data)}\r\n".encode(), data, b"\r\n"])
    return b"".join(parts)


def redis_payload(geography, domain_start):
    observed = datetime.fromisoformat(domain_start.replace("Z", "+00:00"))
    if observed.tzinfo is None:
        raise ValueError("DOMAIN_START_AT must include a time zone")
    timestamp = str(int(observed.timestamp() * 1000))
    box, grid = geography["bbox"], geography["driverGrid"]
    ids = ["drv_1001"] + [f"drv_{number:04d}" for number in range(1, 401)]
    parts = []
    for index, driver in enumerate(ids):
        row, column = (index // grid["cols"]) % grid["rows"], index % grid["cols"]
        latitude = box["minLatitude"] + (row + 0.5) / grid["rows"] * (box["maxLatitude"] - box["minLatitude"])
        longitude = box["minLongitude"] + (column + 0.5) / grid["cols"] * (box["maxLongitude"] - box["minLongitude"])
        parts.append(resp("GEOADD", "geo:drivers:active", f"{longitude:.6f}", f"{latitude:.6f}", driver))
        parts.append(resp("ZADD", "zset:drivers:last-seen", timestamp, driver))
    return b"".join(parts)


def broker_request(url, method="GET", body=None):
    token = base64.b64encode(b"refmsbench:refmsbench").decode()
    request = urllib.request.Request(url, method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": "Basic " + token, "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=10) as response:
        data = response.read()
    return json.loads(data) if data else None


def reset_broker(url):
    for name in ("refmsbench.topic", "refmsbench.dlx"):
        broker_request(f"{url}/exchanges/%2F/{name}", "PUT", {"type": "topic", "durable": True})
    for queue in broker_request(url + "/queues/%2F"):
        name = urllib.parse.quote(queue["name"], safe="")
        broker_request(f"{url}/queues/%2F/{name}", "DELETE")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    check = sub.add_parser("verify")
    check.add_argument("topology", choices=["v1", "v2"])
    sub.add_parser("checksums", help="refresh the shared fixture digests")
    sub.add_parser("redis")
    reporters = sub.add_parser("reporters", help="generate the S03–S07 position reporter fixtures")
    reporters.add_argument("owner", choices=["identity", "driver"])
    broker = sub.add_parser("broker")
    broker.add_argument("url")
    args = parser.parse_args()
    if args.action == "verify":
        print(f"Verified {verify(FIXTURES)} seed files for {args.topology}")
    elif args.action == "checksums":
        refresh_checksums(FIXTURES)
    elif args.action == "reporters":
        print(reporter_sql(args.owner, os.environ.get("COHORT_DRIVERS") or "4"))
    elif args.action == "redis":
        geography = json.loads((FIXTURES / "geography-kyiv.json").read_text())
        sys.stdout.buffer.write(redis_payload(geography, os.environ.get("DOMAIN_START_AT") or "2026-01-01T00:00:00Z"))
    else:
        reset_broker(args.url)


if __name__ == "__main__":
    main()
