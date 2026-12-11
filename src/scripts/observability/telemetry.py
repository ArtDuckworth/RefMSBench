"""Check service metrics, Jaeger span attribution and correlated application logs."""
import json
import os
import re
import subprocess
import sys
from urllib.parse import urlencode
from urllib.request import urlopen

from src.scripts.capture.jaeger import process_run_ids
from src.scripts.capture.logs import structured_record
from src.scripts.common.deployment import admin_endpoints, compose_command, configuration, domain_services

# Expected positive counter samples after v2 S08, grouped by service.
HTTP_SERVER = "http_server_requests"
HTTP_CLIENT = "http_client_requests"
GRPC_SERVER = "grpc_server_requests"
GRPC_CLIENT = "grpc_client_requests"
STORE = "datastore_operations"
PUBLISH = "broker_messages_published"
CONSUME = "broker_messages_consumed"

COMMON = {
    "api-gateway": (HTTP_SERVER, HTTP_CLIENT),
    "identity-service": (HTTP_SERVER, STORE),
    "passenger-service": (HTTP_SERVER, STORE),
    "driver-service": (GRPC_SERVER, STORE),
    "location-service": (HTTP_SERVER, GRPC_SERVER, STORE),
    "fare-service": (HTTP_SERVER, GRPC_SERVER, PUBLISH, STORE),
    "ride-service": (HTTP_SERVER, HTTP_CLIENT, GRPC_CLIENT, PUBLISH, STORE),
    "matching-service": (GRPC_CLIENT, CONSUME, STORE),
    "payment-service": (HTTP_SERVER, GRPC_CLIENT, CONSUME, STORE),
    "notification-service": (CONSUME, STORE),
    "promo-service": (HTTP_SERVER,),
}
BUSINESS = {
    "identity-service": ("identity_logins",),
    "passenger-service": ("passenger_profile_operations",),
    "driver-service": ("driver_reservations",),
    "location-service": ("location_updates", "location_nearby_queries"),
    "fare-service": ("fare_estimates",),
    "ride-service": ("rides_created",),
    "matching-service": ("matching_attempts",),
    "payment-service": ("payment_confirmations",),
    "notification-service": ("notifications_dispatched",),
}

LABEL = re.compile(r'([a-zA-Z_]\w*)="((?:[^"\\]|\\.)*)"')
COUNTER = re.compile(r'refmsbench_(\w+)_total(?:\{((?:[^}"]|"(?:[^"\\]|\\.)*")*)\})?\s+(\S+)')


def check_metrics(body, service):
    positive, attributed = set(), set()
    for line in body.splitlines():
        sample = COUNTER.match(line)
        if not sample:
            continue
        name, labels, value = sample.groups()
        if float(value) > 0:
            positive.add(name)
            if dict(LABEL.findall(labels or "")).get("service") == service:
                attributed.add(name)
    if "otlp_export_failures" in positive:
        raise ValueError(f"{service} reports OTLP export failures")
    for metrics, seen in ((BUSINESS.get(service, ()), positive), (COMMON[service], attributed)):
        for name in metrics:
            if name not in seen:
                raise ValueError(f"{service} lacks a positive sample for refmsbench_{name}_total")


def has_span(traces, service, run):
    for trace in traces:
        processes = trace.get("processes") or {}
        for span in trace.get("spans") or []:
            process = processes.get(span.get("processID"), {})
            if process.get("serviceName") == service and (not run or process_run_ids(process) == {run}):
                return True
    return False


def correlated(record, service, run):
    def valid_id(field, width):
        value = record.get(field)
        return isinstance(value, str) and re.fullmatch(f"[0-9a-f]{{{width}}}", value) and int(value, 16) != 0

    return (record.get("service.name") == service and record.get("operation") and record.get("correlation_id")
            and valid_id("trace_id", 32) and valid_id("span_id", 16) and (not run or record.get("run_id") == run))


def check_logs(service, run, env):
    command = compose_command("logs", "--no-color", "--no-log-prefix", "--since", "24h", service)
    with subprocess.Popen(command, env=env, stdout=subprocess.PIPE, text=True, errors="replace") as logs:
        found = False
        for line in logs.stdout:
            if not found and (record := structured_record(line.strip())):
                found = correlated(record, service, run)
        if logs.wait():
            raise ValueError(f"cannot read Compose logs for {service}")
        if not found:
            raise ValueError(f"{service} lacks a correlated log")


def jaeger_data(host, path, **params):
    url = f"http://{host}:16686/api/{path}"
    if params:
        url += "?" + urlencode(params)
    with urlopen(url, timeout=10) as response:
        return json.load(response)["data"]


def main():
    topology = os.getenv("TOPOLOGY") or os.getenv("TOPOLOGY_VERSION") or "v2"
    env = {**os.environ, "TOPOLOGY": topology}
    host = os.getenv("BENCH_HOST") or "127.0.0.1"
    run = os.getenv("RUN_ID")
    services = domain_services(topology)
    checked = set()
    for service, port in admin_endpoints(configuration(env), services):
        with urlopen(f"http://{host}:{port}/metrics", timeout=10) as response:
            check_metrics(response.read().decode(), service)
        checked.add(service)
        print(f"ok  metrics {service} :{port}")
    if missing := set(services) - checked:
        raise ValueError("no published metrics port for " + ", ".join(sorted(missing)))
    missing = set(services).difference(jaeger_data(host, "services"))
    if missing:
        raise ValueError("missing Jaeger services: " + ", ".join(sorted(missing)))
    tags = json.dumps({"refmsbench.run.id": run} if run else {})
    for service in services:
        if not has_span(jaeger_data(host, "traces", service=service, limit=20, tags=tags), service, run):
            raise ValueError(f"Jaeger has no attributed span for {service}")
        check_logs(service, run, env)
        print(f"ok  traces and logs {service}")
    print(f"telemetry-proof OK ({run or 'service presence only'})")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        sys.exit(f"telemetry-proof FAIL: {error}")
