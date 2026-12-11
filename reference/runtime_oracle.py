#!/usr/bin/env python3
"""Scenario oracle: operation counts, typed edges, and seeded offer outcomes.

Every assertion is scoped to the run under test. Jaeger retains traces from
earlier runs, so an unscoped query lets a broken run pass on a previous run's
telemetry; spans are therefore filtered by the `refmsbench.run.id` resource
attribute before any edge is credited.
"""
import argparse, hashlib, json, os, sys, time
from pathlib import Path
import yaml

if Path(__file__).with_name("jaeger.py").is_file():
    from jaeger import fetch_traces  # standalone reference package
else:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "RefMSBench"))
    from src.scripts.capture.jaeger import fetch_traces

EDGES = {
    "S01": [
        ("api-gateway", "identity-service", "rest"),
        ("api-gateway", "fare-service", "rest"),
        ("fare-service", "notification-service", "event"),
    ],
    "S02": [
        ("api-gateway", "identity-service", "rest"),
        ("api-gateway", "payment-service", "rest"),
        ("payment-service", "fare-service", "grpc"),
        ("payment-service", "notification-service", "event"),
    ],
    "S03": [
        ("api-gateway", "identity-service", "rest"),
        ("api-gateway", "location-service", "rest"),
    ],
    "S04": [
        ("api-gateway", "identity-service", "rest"),
        ("api-gateway", "location-service", "rest"),
        ("api-gateway", "fare-service", "rest"),
        ("api-gateway", "ride-service", "rest"),
        ("fare-service", "notification-service", "event"),
        ("ride-service", "passenger-service", "rest"),
        ("ride-service", "fare-service", "grpc"),
        ("ride-service", "matching-service", "async-command-response"),
        ("matching-service", "location-service", "grpc"),
        ("matching-service", "driver-service", "grpc"),
        ("matching-service", "notification-service", "async-command-response"),
        ("matching-service", "notification-service", "event"),
        ("ride-service", "notification-service", "event"),
        ("ride-service", "matching-service", "event"),
    ],
}
EDGES["S05"] = list(EDGES["S04"])
EDGES["S06"] = list(EDGES["S04"])
EDGES["S07"] = EDGES["S04"] + [
    ("ride-service", "payment-service", "rest"),
    ("ride-service", "payment-service", "async-command-response"),
    ("payment-service", "notification-service", "event"),
]
EDGES["S08"] = EDGES["S07"] + [
    ("api-gateway", "passenger-service", "rest"),
    ("api-gateway", "driver-service", "rest"),
    ("api-gateway", "payment-service", "rest"),
    ("payment-service", "fare-service", "grpc"),
]

if os.environ.get("TOPOLOGY_VERSION", "v1") == "v2":
    _PROMO = ("fare-service", "promo-service", "rest")
    for _sid in ("S01", "S04", "S05", "S06", "S07", "S08"):
        EDGES[_sid] = list(EDGES[_sid]) + [_PROMO]

FORBIDDEN = {
    "S04": [
        ("ride-service", "payment-service", "rest"),
        ("ride-service", "payment-service", "async-command-response"),
        ("api-gateway", "driver-service", "rest"),
    ],
}
FORBIDDEN["S05"] = FORBIDDEN["S04"]
FORBIDDEN["S06"] = FORBIDDEN["S04"]
FORBIDDEN["S07"] = [
    ("api-gateway", "driver-service", "rest"),
]
FORBIDDEN["S08"] = []

# S04–S07 share a 2/s location stream, independent of the ride rate.
# "exact" permits one additional iteration at the end of a timed stream.
OPS = {
    "S01": [("fare_estimate", 5, "exact", 120)],
    "S02": [("payment_authorize_estimate", 2, "exact", 120)],
    "S03": [("location_update", 20, "exact", 120)],
    "S04": [
        ("fare_estimate", 1, "exact", 300),
        ("ride_create", 1, "exact", 300),
        ("matching_result", 1, "exact", 300),
        ("location_update", 2, "exact", 300),
    ],
}
OPS["S05"] = OPS["S04"]
OPS["S06"] = [
    ("fare_estimate", 0.5, "exact", 300),
    ("ride_lifecycle_primary", 0.5, "exact", 300),
    ("location_update", 2, "exact", 300),
]
OPS["S07"] = [
    ("fare_estimate", 0.5, "exact", 600),
    ("ride_lifecycle_full", 0.5, "exact", 600),
    ("payment_authorize_final", 0.5, "exact", 600),
    ("ride_rating", 0.5, "exact", 600),
    ("location_update", 2, "exact", 600),
]

# Offer accept/decline rates per plan/reference-model/workloads-v1.yaml. The
# remainder of the probability space is the timeout outcome.
OFFER_RATES = {"S04": (1.0, 0.0), "S05": (0.5, 0.3), "S06": (1.0, 0.0), "S07": (1.0, 0.0), "S08": (0.8, 0.1)}

# Async channel -> declared topology edges carried by that channel.
ROUTING = {
    "match.request.command": [("ride-service", "matching-service", "async-command-response")],
    "match.result": [("ride-service", "matching-service", "async-command-response")],
    "driver.offer.command": [("matching-service", "notification-service", "async-command-response")],
    "driver.offer.result": [("matching-service", "notification-service", "async-command-response")],
    "payment.confirm.command": [("ride-service", "payment-service", "async-command-response")],
    "payment.result": [("ride-service", "payment-service", "async-command-response")],
    "fare.estimated": [("fare-service", "notification-service", "event")],
    "payment.events": [("payment-service", "notification-service", "event")],
    "driver.assignment": [("matching-service", "notification-service", "event")],
    "ride.lifecycle": [
        ("ride-service", "notification-service", "event"),
        ("ride-service", "matching-service", "event"),
    ],
}

TRACE_SOURCES = [
    "api-gateway",
    "fare-service",
    "location-service",
    "payment-service",
    "notification-service",
    "identity-service",
    "ride-service",
    "matching-service",
    "passenger-service",
    "driver-service",
    "promo-service",
]


def tag_map(tags):
    return {t.get("key"): t.get("value") for t in (tags or [])}


def tag(tags, *keys):
    """First key that carries a value.

    Services emit either vintage of the OpenTelemetry semantic conventions
    depending on SEMCONV, so the oracle must accept the stable name and the
    pre-stable one it replaced.
    """
    for key in keys:
        value = tags.get(key)
        if value not in (None, ""):
            return value
    return None


def run_processes(trace, run_id):
    """Map processID -> serviceName for processes belonging to this run only."""
    out = {}
    for pid, proc in (trace.get("processes") or {}).items():
        if tag_map(proc.get("tags")).get("refmsbench.run.id") == run_id:
            out[pid] = proc.get("serviceName")
    return out


def collect(run_id):
    edges = set()
    offers = {}
    lifecycle = {}
    emitting = set()
    traces = []
    seen_ids = set()
    for svc in TRACE_SOURCES:
        for trace in fetch_traces(svc):
            tid = trace.get("traceID")
            if tid in seen_ids:
                continue
            seen_ids.add(tid)
            traces.append(trace)
    for trace in traces:
        procs = run_processes(trace, run_id)
        if not procs:
            continue
        for span in trace.get("spans") or []:
            svc = procs.get(span.get("processID"))
            if not svc:
                continue
            emitting.add(svc)
            tags = tag_map(span.get("tags"))
            name = span.get("operationName") or ""
            addr = tags.get("server.address") or tags.get("net.peer.name")
            if addr:
                edges.add((svc, addr, "grpc" if name.startswith("gRPC") else "rest"))
            dest = tag(tags, "messaging.destination.name", "messaging.destination") or ""
            declared = ROUTING.get(dest) or []
            if declared:
                # Credit the edge from the endpoint that proves its own role: a
                # consumer proves the target, a publisher proves the source. A
                # fan-out channel is only credited from the consuming side, so a
                # single publish cannot vouch for every subscriber.
                if "RabbitMQ consume" in name:
                    edges.update(e for e in declared if e[1] == svc)
                elif "RabbitMQ publish" in name and len(declared) == 1:
                    edges.update(e for e in declared if e[0] == svc)
            cmd = tags.get("refmsbench.offer.command_id")
            outcome = tags.get("refmsbench.offer.outcome")
            if cmd and outcome:
                offers[cmd] = outcome
            action = tags.get("refmsbench.lifecycle.action")
            corr = tags.get("refmsbench.correlation_id")
            status = str(tag(tags, "http.response.status_code", "http.status_code") or "")
            if action and corr and status == "200":
                prev = lifecycle.get(corr)
                if prev and prev != action:
                    fail(f"correlation {corr} observed both {prev} and {action}")
                lifecycle[corr] = action
    return edges, offers, lifecycle, emitting


def metric_count(metrics, name):
    if name not in metrics:
        return 0
    m = metrics[name]
    return int(m.get("values", {}).get("count") or m.get("count") or 0)


def expected_outcome(seed, command_id, accept, decline):
    digest = hashlib.sha256(f"{seed}:{command_id}".encode()).digest()
    h = int.from_bytes(digest[:4], "big") / 2**32
    if h < accept:
        return "accepted"
    if h < accept + decline:
        return "declined"
    return "timeout"


def shortfall_diagnosis(metrics):
    """Why an operation count came in under the offered load.

    A short count has two very different causes and the same symptom. Either the
    system under test refused the requests, which is the regression the oracle
    exists to catch, or k6 never issued them, which says nothing about the system
    and invalidates the run for comparison. `dropped_iterations` separates them:
    a constant-arrival-rate scenario records one for every iteration it could not
    start because no VU was free, so a non-zero value means the generator was the
    bottleneck. Without this, a starved run reports as `count=565 expected=600`
    and reads like a fare-service fault.
    """
    dropped = metric_count(metrics, "dropped_iterations")
    failed = metrics.get("http_req_failed", {}).get("values", {})
    duration = metrics.get("http_req_duration", {}).get("values", {})
    detail = [f"dropped_iterations={dropped}", f"http_req_failed={failed.get('passes', 0)}"]
    for key in ("p(95)", "max"):
        if key in duration:
            detail.append(f"http_req_duration {key}={duration[key]:.0f}ms")
    cause = (
        "k6 could not start every iteration, so the offered load was never delivered; "
        "the run is not comparable. Re-run on an idle host, or raise preAllocatedVUs "
        "for this scenario if the shortfall persists"
        if dropped
        else "every iteration started, so the missing operations were refused or timed out downstream"
    )
    return f"{', '.join(detail)}. {cause}."


def check_ops(args, metrics):
    if args.id == "S08":
        check_mixed_ops(args, metrics)
        return
    for name, rate, mode, full_dur in OPS[args.id]:
        expected = rate * (10 if args.quick else full_dur)
        observed = metric_count(metrics, name)
        if observed < expected:
            comparator = ">=" if mode == "minimum" else "="
            fail(f"{name} count={observed} expected{comparator}{expected}. {shortfall_diagnosis(metrics)}")
        if mode != "minimum" and observed > expected + 1:
            fail(f"{name} count={observed} expected={expected}")
        print(f"ok  ops {name}={observed}")
    if args.id in ("S04", "S05"):
        # S04 requires an assignment for each request. S05 has a mixed
        # decision policy and can legitimately settle without a driver.
        outcomes = []
        for name in ("matching_assigned", "matching_unassigned"):
            metric = metrics.get(name, {})
            n = metric.get("values", {}).get("count", metric.get("count"))
            if type(n) not in (int, float) or n < 0 or (isinstance(n, float) and not n.is_integer()):
                fail(f"invalid or missing {name} count")
            outcomes.append(int(n))
        if sum(outcomes) != metric_count(metrics, "matching_result"):
            fail("assigned and unassigned requests do not sum to matching_result")
        if sum(outcomes) != metric_count(metrics, "ride_create"):
            fail("each created ride must have one matching result")
        if args.id == "S04" and outcomes[1]:
            fail("S04 requires a driver assignment for every request")
        print(f"ok  matching assigned={outcomes[0]} unassigned={outcomes[1]}")


# Mirrors FLOW_MIX in src/workloads/k6/s08-flows.js, including its order: the
# cumulative walk in pick_flow must reproduce the script's flow assignment
# exactly. Weights are also published in plan/reference-model/workloads-v1.yaml.
FLOW_MIX = [
    ("fareEstimate", 0.283),
    ("paymentAuthorization", 0.011),
    ("passengerProfile", 0.006),
    ("driverAvailability", 0.021),
    ("rideRequest", 0.212),
    ("lifecycleTransition", 0.408),
    ("rideRating", 0.059),
]
FLOW_COUNTERS = {
    "fareEstimate": "fare_estimate",
    "paymentAuthorization": "payment_authorize_estimate",
    "passengerProfile": "passenger_profile",
    "driverAvailability": "driver_availability",
    "rideRequest": "ride_create",
    "lifecycleTransition": "ride_lifecycle_transition",
    "rideRating": "ride_rating",
}
INDEPENDENT_FLOWS = {
    "fareEstimate",
    "paymentAuthorization",
    "passengerProfile",
    "driverAvailability",
}
S08_RATE = 5
S08_DURATION = 900
# Driver location runs as its own arrival-rate scenario in s08.js rather than
# competing for mix iterations, so its count is asserted separately.
S08_LOCATION_RATE = 25
# Mirrors CANCEL_RATE / CANCEL_SALT in s08-flows.js. The salt is what makes the
# cancel draw independent of flow selection, which also hashes seed:corr.
S08_CANCEL_RATE = 0.08
S08_CANCEL_SALT = "cancel:"


def pick_flow(seed, corr):
    digest = hashlib.sha256(f"{seed}:{corr}".encode()).digest()
    h = int.from_bytes(digest[:4], "big") / 2**32
    acc = 0.0
    for name, weight in FLOW_MIX:
        acc += weight
        if h < acc:
            return name
    return FLOW_MIX[-1][0]


def check_mixed_ops(args, metrics):
    """S08 mix is seed-derived; lifecycle/rating may fall back to rideRequest."""
    scored_seconds = 10 if args.quick else S08_DURATION
    expected_loc = S08_LOCATION_RATE * scored_seconds
    observed_loc = metric_count(metrics, "location_update")
    if observed_loc < expected_loc:
        fail(f"location_update count={observed_loc} expected={expected_loc}. {shortfall_diagnosis(metrics)}")
    if observed_loc > expected_loc + 1:
        fail(f"location_update count={observed_loc} expected={expected_loc}")
    print(f"ok  ops location_update={observed_loc}")
    expected_n = S08_RATE * scored_seconds
    executed = {name: metric_count(metrics, counter) for name, counter in FLOW_COUNTERS.items()}
    fallbacks = metric_count(metrics, "ride_request_fallback")
    n = sum(executed.values())
    if n < expected_n:
        fail(f"mixed iterations count={n} expected={expected_n}. {shortfall_diagnosis(metrics)}")
    if n > expected_n + 1:
        fail(f"mixed iterations count={n} expected={expected_n}")
    assigned = {}
    for i in range(n):
        flow = pick_flow(args.seed, f"corr-s08-scored_mix-{i}")
        assigned[flow] = assigned.get(flow, 0) + 1
    for name in INDEPENDENT_FLOWS:
        got = executed[name]
        want = assigned.get(name, 0)
        if got != want:
            fail(f"{name} executed={got} assigned={want}")
        print(f"ok  ops {FLOW_COUNTERS[name]}={got}")
    want_ride = assigned.get("rideRequest", 0)
    want_life = assigned.get("lifecycleTransition", 0)
    want_rate = assigned.get("rideRating", 0)
    got_ride = executed["rideRequest"]
    got_life = executed["lifecycleTransition"]
    got_rate = executed["rideRating"]
    if got_life > want_life:
        fail(f"lifecycleTransition executed={got_life} assigned={want_life}")
    if got_rate > want_rate:
        fail(f"rideRating executed={got_rate} assigned={want_rate}")
    implied_fallback = (want_life - got_life) + (want_rate - got_rate)
    if fallbacks != implied_fallback:
        fail(f"ride_request_fallback count={fallbacks} implied={implied_fallback} from assigned lifecycle/rating")
    if got_ride != want_ride + fallbacks:
        fail(f"rideRequest executed={got_ride} assigned={want_ride} fallbacks={fallbacks}")
    print(f"ok  ops ride_create={got_ride} lifecycle={got_life} rating={got_rate} fallbacks={fallbacks}")


def check_offers(args, offers):
    """Confirm the offer simulation is still a pure function of (seed, commandId).

    This is the assertion that catches a regression to wall-clock or arrival-order
    derived offer identifiers, which would silently destroy seeded replay.
    """
    if args.id not in OFFER_RATES:
        return
    accept, decline = OFFER_RATES[args.id]
    if not offers:
        fail(f"no driver offer outcomes observed for run {args.run_id}")
    mismatched = [
        (cmd, got, expected_outcome(args.seed, cmd, accept, decline))
        for cmd, got in sorted(offers.items())
        if got != expected_outcome(args.seed, cmd, accept, decline)
    ]
    if mismatched:
        for cmd, got, want in mismatched[:5]:
            print(f"  offer {cmd}: observed={got} seed-derived={want}", file=sys.stderr)
        fail(f"{len(mismatched)}/{len(offers)} offer outcomes are not seed-derived")
    tally = {}
    for outcome in offers.values():
        tally[outcome] = tally.get(outcome, 0) + 1
    print(f"ok  offers seed-derived n={len(offers)} {tally}")


def check_cancel_reachable(args, lifecycle):
    """Confirm S08 still cancels some rides.

    pickFlow and the cancel draw both hash the scenario seed with the
    correlation id. Without the CANCEL_SALT the second draw is trapped inside
    the lifecycleTransition slice of the first, so no ride is ever cancelled and
    the ride.cancelled path silently drops out of the full-topology scenario.
    Short QUICK runs may legitimately see none, so only assert full duration.
    """
    if args.id != "S08" or args.quick:
        return
    cancels = sum(1 for action in lifecycle.values() if action == "cancel")
    if cancels == 0:
        fail(
            f"no ride cancellations observed for run {args.run_id}: the "
            f"{S08_CANCEL_RATE} cancel branch is unreachable"
        )
    print(f"ok  lifecycle cancellations observed n={cancels}")


def check_lifecycle(args, lifecycle):
    """Confirm S06 start/cancel branches are sha256(seed:corr) < 0.5 → cancel."""
    if args.id != "S06":
        return
    if not lifecycle:
        fail(f"no ride start/cancel outcomes observed for run {args.run_id}")
    mismatched = []
    for corr, got in sorted(lifecycle.items()):
        digest = hashlib.sha256(f"{args.seed}:{corr}".encode()).digest()
        want = "cancel" if int.from_bytes(digest[:4], "big") / 2**32 < 0.5 else "start"
        if got != want:
            mismatched.append((corr, got, want))
    if mismatched:
        for corr, got, want in mismatched[:5]:
            print(f"  lifecycle {corr}: observed={got} seed-derived={want}", file=sys.stderr)
        fail(f"{len(mismatched)}/{len(lifecycle)} start/cancel outcomes are not seed-derived")
    tally = {}
    for outcome in lifecycle.values():
        tally[outcome] = tally.get(outcome, 0) + 1
    print(f"ok  lifecycle seed-derived n={len(lifecycle)} {tally}")


def check_spans(args, needed, emitting):
    """Every service this scenario touches must appear as a span-emitting process.

    An edge can be credited from one endpoint alone: a caller's client span
    names its target, and a consumer's span proves the publisher's channel. So
    a service can stop exporting spans entirely while every edge still passes.
    That happened between two recorded runs, and it went unnoticed because the
    edge set was unaffected while a trace-derived reconstruction lost four of
    the ten services. Silence from a service that took part in the run is
    therefore a failure in its own right.
    """
    expected = {endpoint for edge in needed for endpoint in edge[:2]}
    silent = sorted(expected - emitting)
    if silent:
        print(f"emitting {sorted(emitting)}", file=sys.stderr)
        fail(
            f"no spans from {silent} for run {args.run_id}: these services took "
            "part in the scenario but exported nothing of their own"
        )
    for name in sorted(expected):
        print(f"ok  spans {name}")


def fail(message):
    print(f"oracle FAIL: {message}", file=sys.stderr)
    sys.exit(1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--id", required=True)
    ap.add_argument("--seed", required=True)
    ap.add_argument("--run-id", required=True)
    ap.add_argument("--summary", required=True)
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--traces", required=True)
    ap.add_argument("--report", required=True)
    args = ap.parse_args()

    topology = os.environ.get("TOPOLOGY_VERSION", "v1")
    spec = yaml.safe_load((Path(__file__).parent / f"scenarios-{topology}.yaml").read_text())
    for scenario in spec["scenarios"]:
        EDGES[scenario["id"]] = [(e["source"],e["target"],e["type"]) for e in scenario["expectedEdges"]]
    payload = json.loads(Path(args.traces).read_text())
    if payload.get("runId") != args.run_id: fail("snapshot run ID mismatch")
    global fetch_traces
    fetch_traces = lambda svc: payload["traces"] if svc == TRACE_SOURCES[0] else []
    if args.id not in EDGES:
        fail(f"no oracle defined for scenario {args.id}")

    with open(args.summary) as fh:
        summary = json.load(fh)
    check_ops(args, summary.get("metrics") or {})

    needed = set(EDGES[args.id])
    edges, offers, lifecycle, emitting = set(), {}, {}, set()
    deadline = time.time() # Frozen snapshot: never consult a later execution.
    while True:
        found, seen_offers, seen_life, seen_emitting = collect(args.run_id)
        edges |= found
        offers.update(seen_offers)
        lifecycle.update(seen_life)
        emitting |= seen_emitting
        if needed <= edges or time.time() >= deadline:
            break
        time.sleep(2)

    Path(args.report).write_text(json.dumps({"runId": args.run_id, "expectedEdges": sorted(needed), "observedEdges": sorted(edges), "offers": offers, "lifecycle": lifecycle, "emittingServices": sorted(emitting), "scope": "whole-run including setup, warm-up and drain"}, indent=2)+"\n")
    missing = needed - edges
    if missing:
        print(f"found {sorted(edges)}", file=sys.stderr)
        fail(f"missing edges {sorted(missing)} for run {args.run_id}")
    for e in sorted(needed):
        print(f"ok  edge {e[0]} -> {e[1]} ({e[2]})")

    check_spans(args, needed, emitting)

    banned = sorted(e for e in FORBIDDEN.get(args.id, []) if e in edges)
    if banned:
        fail(f"forbidden edges {banned}")
    for e in FORBIDDEN.get(args.id, []):
        print(f"ok  forbidden absent {e[0]} -> {e[1]} ({e[2]})")

    check_offers(args, offers)
    check_lifecycle(args, lifecycle)
    check_cancel_reachable(args, lifecycle)
    print(f"oracle OK (run {args.run_id})")


if __name__ == "__main__":
    main()
