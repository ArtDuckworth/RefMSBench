#!/usr/bin/env python3
"""Generate the shared Grafana dashboards used by Compose and Kubernetes."""
import json
from pathlib import Path

PROM = {"type": "prometheus", "uid": "prometheus"}
ROOT = Path(__file__).resolve().parents[3]
OUTPUT = ROOT / "src/deployment/observability/grafana/dashboards"
LINE = {
    "drawStyle": "line",
    "fillOpacity": 15,
    "lineWidth": 1,
    "showPoints": "never",
    "spanNulls": False,
    "stacking": {"mode": "none"},
}

SERVICE_DASHBOARDS = [
    {
        "name": "api-gateway",
        "business": [
            (
                "Gateway routes",
                [
                    (
                        'sum by (method, route, status_code) (rate(refmsbench_http_server_requests_total{service="api-gateway"}[1m]))',
                        "{{method}} {{route}} {{status_code}}",
                    )
                ],
            )
        ],
    },
    {
        "name": "identity-service",
        "business": [
            (
                "Logins",
                [
                    (
                        'sum by (result, role) (rate(refmsbench_identity_logins_total{service="identity-service"}[1m]))',
                        "{{result}} {{role}}",
                    )
                ],
            )
        ],
    },
    {
        "name": "passenger-service",
        "business": [
            (
                "Profile operations",
                [
                    (
                        'sum by (operation, result) (rate(refmsbench_passenger_profile_operations_total{service="passenger-service"}[1m]))',
                        "{{operation}} {{result}}",
                    )
                ],
            )
        ],
    },
    {
        "name": "driver-service",
        "business": [
            (
                "Reservations",
                [
                    (
                        'sum by (result, reason) (rate(refmsbench_driver_reservations_total{service="driver-service"}[1m]))',
                        "{{result}} {{reason}}",
                    )
                ],
            ),
            (
                "Availability",
                [
                    (
                        'sum by (availability, result) (rate(refmsbench_driver_availability_updates_total{service="driver-service"}[1m]))',
                        "{{availability}} {{result}}",
                    )
                ],
            ),
        ],
    },
    {
        "name": "location-service",
        "business": [
            (
                "Location updates",
                [
                    (
                        'sum by (result) (rate(refmsbench_location_updates_total{service="location-service"}[1m]))',
                        "update {{result}}",
                    )
                ],
            ),
            (
                "Nearby queries",
                [
                    (
                        'sum by (result) (rate(refmsbench_location_nearby_queries_total{service="location-service"}[1m]))',
                        "nearby {{result}}",
                    )
                ],
            ),
        ],
    },
    {
        "name": "fare-service",
        "business": [
            (
                "Estimates",
                [
                    (
                        'sum by (result) (rate(refmsbench_fare_estimates_total{service="fare-service"}[1m]))',
                        "estimate {{result}}",
                    )
                ],
            ),
            (
                "Final fares",
                [
                    (
                        'sum by (result) (rate(refmsbench_final_fares_total{service="fare-service"}[1m]))',
                        "final {{result}}",
                    )
                ],
            ),
        ],
    },
    {
        "name": "ride-service",
        "business": [
            (
                "Rides created",
                [
                    (
                        'sum by (result) (rate(refmsbench_rides_created_total{service="ride-service"}[1m]))',
                        "create {{result}}",
                    )
                ],
            ),
            (
                "Transitions",
                [
                    (
                        'sum by (from_status, to_status, result) (rate(refmsbench_ride_transitions_total{service="ride-service"}[1m]))',
                        "{{from_status}}→{{to_status}} {{result}}",
                    )
                ],
            ),
            (
                "Ratings",
                [
                    (
                        'sum by (score, result) (rate(refmsbench_ride_ratings_total{service="ride-service"}[1m]))',
                        "rate {{score}} {{result}}",
                    )
                ],
            ),
        ],
    },
    {
        "name": "matching-service",
        "business": [
            (
                "Matching attempts",
                [
                    (
                        'sum by (result) (rate(refmsbench_matching_attempts_total{service="matching-service"}[1m]))',
                        "{{result}}",
                    )
                ],
            ),
            (
                "Candidate count p50/p99",
                [
                    (
                        'histogram_quantile(0.50, sum by (le) (rate(refmsbench_matching_candidate_count_bucket{service="matching-service"}[5m])))',
                        "p50",
                    ),
                    (
                        'histogram_quantile(0.99, sum by (le) (rate(refmsbench_matching_candidate_count_bucket{service="matching-service"}[5m])))',
                        "p99",
                    ),
                ],
                "short",
            ),
        ],
    },
    {
        "name": "payment-service",
        "business": [
            (
                "Payment authorizations",
                [
                    (
                        'sum by (kind, result) (rate(refmsbench_payment_authorizations_total{service="payment-service"}[1m]))',
                        "{{kind}} {{result}}",
                    )
                ],
            ),
            (
                "Payment confirmations",
                [
                    (
                        'sum by (result) (rate(refmsbench_payment_confirmations_total{service="payment-service"}[1m]))',
                        "{{result}}",
                    )
                ],
            ),
        ],
    },
    {
        "name": "notification-service",
        "business": [
            (
                "Notifications dispatched",
                [
                    (
                        'sum by (notification_type, result) (rate(refmsbench_notifications_dispatched_total{service="notification-service"}[1m]))',
                        "{{notification_type}} {{result}}",
                    )
                ],
            ),
            (
                "Driver offer results",
                [
                    (
                        'sum by (result) (rate(refmsbench_driver_offer_results_total{service="notification-service"}[1m]))',
                        "{{result}}",
                    )
                ],
            ),
        ],
    },
    {
        "name": "promo-service",
        "business": [
            (
                "Promo HTTP",
                [
                    (
                        'sum by (method, route, status_code) (rate(refmsbench_http_server_requests_total{service="promo-service"}[1m]))',
                        "{{method}} {{route}} {{status_code}}",
                    )
                ],
            )
        ],
    },
]
SERVICES = ",".join(spec["name"] for spec in SERVICE_DASHBOARDS)

BUSINESS = (
    "refmsbench_(identity_logins|passenger_profile_operations|driver_reservations|"
    "driver_availability_updates|location_updates|location_nearby_queries|fare_estimates|final_fares|"
    "rides_created|ride_transitions|ride_ratings|matching_attempts|payment_authorizations|"
    "payment_confirmations|notifications_dispatched|driver_offer_results)_total"
)

def rate_or(left, right, window="1m", selector="", by=None):
    filt = f"{{{selector}}}" if selector else ""
    expr = f"rate({left}{filt}[{window}]) or rate({right}{filt}[{window}])"
    if by:
        return f"sum by ({by}) ({expr})"
    return f"sum({expr})"


def grpc_rps(selector="", window="1m", by=None):
    return rate_or(
        "refmsbench_grpc_server_requests_total",
        "refmsbench_grpc_client_requests_total",
        window=window,
        selector=selector,
        by=by,
    )


def broker_rps(selector="", window="1m", by=None):
    return rate_or(
        "refmsbench_broker_messages_published_total",
        "refmsbench_broker_messages_consumed_total",
        window=window,
        selector=selector,
        by=by,
    )


DASH_LINKS = [
    {
        "asDropdown": True,
        "icon": "dashboard",
        "includeVars": False,
        "keepTime": True,
        "tags": ["refmsbench"],
        "title": "RefMSBench",
        "type": "dashboards",
    }
]


def custom_field(draw="line", unit="reqps", fill=15):
    return {
        "defaults": {
            "custom": {
                "drawStyle": draw,
                "fillOpacity": fill,
                "lineWidth": 1,
                "showPoints": "never",
                "spanNulls": False,
                "stacking": {"mode": "none"},
            },
            "unit": unit,
        },
        "overrides": [],
    }


def stat(pid, title, x, y, expr, w=4, unit="short", no_value=True):
    return {
        "datasource": PROM,
        "fieldConfig": {"defaults": {**{"unit": unit}, **({"noValue": "—"} if no_value else {})}, "overrides": []},
        "gridPos": {"h": 4, "w": w, "x": x, "y": y},
        "id": pid,
        "options": {
            "colorMode": "background",
            "graphMode": "area",
            "reduceOptions": {"calcs": ["lastNotNull"]},
        },
        "targets": [{"datasource": PROM, "expr": expr, "instant": True, "refId": "A"}],
        "title": title,
        "type": "stat",
    }


def timeseries(pid, title, x, y, targets, w=12, h=8, unit="reqps", field_defaults=None):
    ts_targets = []
    for i, (expr, legend) in enumerate(targets):
        ts_targets.append(
            {
                "datasource": PROM,
                "editorMode": "code",
                "expr": expr,
                "legendFormat": legend,
                "range": True,
                "refId": chr(65 + i),
            }
        )
    return {
        "datasource": PROM,
        "fieldConfig": {"defaults": field_defaults, "overrides": []} if field_defaults is not None else custom_field(unit=unit),
        "gridPos": {"h": h, "w": w, "x": x, "y": y},
        "id": pid,
        "options": {
            "legend": {"displayMode": "list", "placement": "bottom", "showLegend": True},
            "tooltip": {"mode": "multi", "sort": "desc"},
        },
        "targets": ts_targets,
        "title": title,
        "type": "timeseries",
    }


def row(pid, title, y):
    return {
        "collapsed": False,
        "gridPos": {"h": 1, "w": 24, "x": 0, "y": y},
        "id": pid,
        "title": title,
        "type": "row",
    }


def dash(title, uid, panels, templating=None, tags=None, links=None):
    return {
        "annotations": {"list": []},
        "editable": True,
        "fiscalYearStartMonth": 0,
        "graphTooltip": 1,
        "links": DASH_LINKS if links is None else links,
        "liveNow": False,
        "panels": panels,
        "refresh": "10s",
        "schemaVersion": 39,
        "tags": tags or ["refmsbench"],
        "templating": {"list": templating or []},
        "time": {"from": "now-30m", "to": "now"},
        "timepicker": {},
        "timezone": "browser",
        "title": title,
        "uid": uid,
        "version": 1,
    }


def fleet():
    table = {
        "datasource": PROM,
        "fieldConfig": {
            "defaults": {"custom": {"align": "auto"}, "unit": "short"},
            "overrides": [
                {"matcher": {"id": "byName", "options": "up"}, "properties": [{"id": "unit", "value": "short"}]},
                {"matcher": {"id": "byName", "options": "http_rps"}, "properties": [{"id": "decimals", "value": 3}]},
            ],
        },
        "gridPos": {"h": 12, "w": 24, "x": 0, "y": 4},
        "id": 10,
        "options": {"showHeader": True, "footer": {"show": False}, "cellHeight": "sm"},
        "targets": [
            {"expr": "refmsbench_up", "format": "table", "instant": True, "refId": "A"},
            {
                "expr": "sum by (service) (rate(refmsbench_http_server_requests_total[5m]))",
                "format": "table",
                "instant": True,
                "refId": "B",
            },
            {
                "expr": "sum by (service) (rate(refmsbench_http_client_requests_total[5m]))",
                "format": "table",
                "instant": True,
                "refId": "C",
            },
            {
                "expr": grpc_rps(window="5m", by="service"),
                "format": "table",
                "instant": True,
                "refId": "D",
            },
            {
                "expr": "sum by (service) (rate(refmsbench_errors_total[5m]))",
                "format": "table",
                "instant": True,
                "refId": "E",
            },
            {
                "expr": "sum by (service) (rate(refmsbench_datastore_operations_total[5m]))",
                "format": "table",
                "instant": True,
                "refId": "F",
            },
            {
                "expr": broker_rps(window="5m", by="service"),
                "format": "table",
                "instant": True,
                "refId": "G",
            },
        ],
        "title": "Each service",
        "transformations": [
            {"id": "joinByField", "options": {"byField": "service", "mode": "outer"}},
            {
                "id": "organize",
                "options": {
                    "excludeByName": {
                        "Time": True,
                        "Time 1": True,
                        "Time 2": True,
                        "Time 3": True,
                        "Time 4": True,
                        "Time 5": True,
                        "Time 6": True,
                        "__name__": True,
                        "job": True,
                        "instance": True,
                    },
                    "renameByName": {
                        "Value": "up",
                        "Value #A": "up",
                        "Value #B": "http_server_rps",
                        "Value #C": "http_client_rps",
                        "Value #D": "grpc_rps",
                        "Value #E": "errors_rps",
                        "Value #F": "datastore_rps",
                        "Value #G": "broker_rps",
                    },
                },
            },
        ],
        "type": "table",
    }
    panels = [
        stat(1, "Services up", 0, 0, "sum(refmsbench_up)", w=4),
        stat(2, "HTTP server rps", 4, 0, "sum(rate(refmsbench_http_server_requests_total[1m]))", w=4),
        stat(3, "gRPC rps", 8, 0, grpc_rps(), w=4),
        stat(4, "Errors rps", 12, 0, "sum(rate(refmsbench_errors_total[5m]))", w=4),
        stat(5, "Datastore rps", 16, 0, "sum(rate(refmsbench_datastore_operations_total[1m]))", w=4),
        stat(6, "Broker rps", 20, 0, broker_rps(), w=4),
        table,
        timeseries(11, "HTTP server by service", 0, 16, [("sum by (service) (rate(refmsbench_http_server_requests_total[1m]))", "{{service}}")], w=12),
        timeseries(12, "HTTP client by service", 12, 16, [("sum by (service) (rate(refmsbench_http_client_requests_total[1m]))", "{{service}}")], w=12),
        timeseries(13, "gRPC by service", 0, 24, [
            ("sum by (service) (rate(refmsbench_grpc_server_requests_total[1m]))", "srv {{service}}"),
            ("sum by (service) (rate(refmsbench_grpc_client_requests_total[1m]))", "cli {{service}}"),
        ], w=12),
        timeseries(14, "Errors by service", 12, 24, [("sum by (service, operation) (rate(refmsbench_errors_total[5m]))", "{{service}} {{operation}}")], w=12),
        timeseries(15, "Datastore by service", 0, 32, [("sum by (service, datastore) (rate(refmsbench_datastore_operations_total[1m]))", "{{service}} {{datastore}}")], w=12, unit="ops"),
        timeseries(16, "Broker by service", 12, 32, [
            ("sum by (service) (rate(refmsbench_broker_messages_published_total[1m]))", "pub {{service}}"),
            ("sum by (service) (rate(refmsbench_broker_messages_consumed_total[1m]))", "con {{service}}"),
        ], w=12),
        timeseries(17, "Business counters by metric", 0, 40, [(f"sum by (__name__, service) ({{__name__=~\"{BUSINESS}\"}})", "{{service}} {{__name__}}")], w=24, h=10, unit="short"),
    ]
    return dash("RefMSBench fleet", "refmsbench-fleet", panels)


def service():
    s = 'service=~"$service"'
    templating = [
        {
            "allValue": ".*",
            "current": {"selected": True, "text": "ride-service", "value": "ride-service"},
            "hide": 0,
            "includeAll": True,
            "label": "service",
            "multi": False,
            "name": "service",
            "options": [],
            "query": SERVICES,
            "skipUrlSync": False,
            "type": "custom",
        }
    ]
    panels = [
        row(1, "Health — $service", 0),
        stat(2, "Up", 0, 1, f"sum(refmsbench_up{{{s}}})", w=4),
        stat(3, "HTTP server rps", 4, 1, f"sum(rate(refmsbench_http_server_requests_total{{{s}}}[1m]))", w=4),
        stat(4, "HTTP client rps", 8, 1, f"sum(rate(refmsbench_http_client_requests_total{{{s}}}[1m]))", w=4),
        stat(5, "gRPC rps", 12, 1, grpc_rps(s), w=4),
        stat(6, "Errors rps", 16, 1, f"sum(rate(refmsbench_errors_total{{{s}}}[5m]))", w=4),
        stat(7, "Uptime", 20, 1, f"max(refmsbench_uptime_seconds{{{s}}})", w=4, unit="s"),
        row(8, "HTTP", 5),
        timeseries(9, "HTTP server by route", 0, 6, [(f"sum by (method, route, status_code) (rate(refmsbench_http_server_requests_total{{{s}}}[1m]))", "{{method}} {{route}} {{status_code}}")], w=12),
        timeseries(10, "HTTP server p99", 12, 6, [(f"histogram_quantile(0.99, sum by (route, le) (rate(refmsbench_http_server_duration_seconds_bucket{{{s}}}[5m])))", "{{route}} p99")], w=12, unit="s"),
        timeseries(11, "HTTP client by target", 0, 14, [(f"sum by (method, server_address, status_code) (rate(refmsbench_http_client_requests_total{{{s}}}[1m]))", "{{method}} {{server_address}} {{status_code}}")], w=12),
        timeseries(12, "HTTP client p99", 12, 14, [(f"histogram_quantile(0.99, sum by (server_address, le) (rate(refmsbench_http_client_duration_seconds_bucket{{{s}}}[5m])))", "{{server_address}} p99")], w=12, unit="s"),
        row(13, "gRPC", 22),
        timeseries(14, "gRPC server", 0, 23, [(f"sum by (grpc_service, method, status_code) (rate(refmsbench_grpc_server_requests_total{{{s}}}[1m]))", "{{grpc_service}}/{{method}} {{status_code}}")], w=12),
        timeseries(15, "gRPC client", 12, 23, [(f"sum by (server_address, grpc_service, method, status_code) (rate(refmsbench_grpc_client_requests_total{{{s}}}[1m]))", "{{server_address}} {{grpc_service}}/{{method}} {{status_code}}")], w=12),
        row(16, "Broker and datastore", 31),
        timeseries(17, "Broker", 0, 32, [
            (f"sum by (routing_key, result) (rate(refmsbench_broker_messages_published_total{{{s}}}[1m]))", "pub {{routing_key}}"),
            (f"sum by (routing_key, result) (rate(refmsbench_broker_messages_consumed_total{{{s}}}[1m]))", "con {{routing_key}} {{result}}"),
        ], w=12),
        timeseries(18, "Datastore", 12, 32, [(f"sum by (datastore, operation, result) (rate(refmsbench_datastore_operations_total{{{s}}}[1m]))", "{{datastore}} {{operation}} {{result}}")], w=12, unit="ops"),
        row(19, "Business and errors", 40),
        timeseries(20, "Business counters", 0, 41, [(f"sum by (__name__) ({{__name__=~\"{BUSINESS}\", {s}}})", "{{__name__}}")], w=12, unit="short"),
        timeseries(21, "Errors", 12, 41, [(f"sum by (operation, error_type) (rate(refmsbench_errors_total{{{s}}}[5m]))", "{{operation}} {{error_type}}")], w=12),
    ]
    return dash("RefMSBench service", "refmsbench-service", panels, templating)


def markdown(pid, title, content, y, h=7):
    return {
        "gridPos": {"h": h, "w": 24, "x": 0, "y": y},
        "id": pid,
        "options": {"content": content, "mode": "markdown"},
        "title": title,
        "type": "text",
    }


def ratio_stat(pid, title, x, y, expr, w=4):
    panel = stat(pid, title, x, y, expr, w=w, unit="percentunit")
    panel["fieldConfig"]["defaults"]["decimals"] = 2
    panel["fieldConfig"]["defaults"]["max"] = 1
    panel["fieldConfig"]["defaults"]["min"] = 0
    panel["fieldConfig"]["defaults"]["noValue"] = "—"
    return panel


def business():
    panels = [
        stat(1, "Logins", 0, 0, "sum(refmsbench_identity_logins_total)", w=4),
        stat(2, "Rides created", 4, 0, "sum(refmsbench_rides_created_total)", w=4),
        stat(3, "Matching attempts", 8, 0, "sum(refmsbench_matching_attempts_total)", w=4),
        stat(4, "Payment authorizations", 12, 0, "sum(refmsbench_payment_authorizations_total)", w=4),
        stat(5, "Payment confirmations", 16, 0, "sum(refmsbench_payment_confirmations_total)", w=4),
        stat(6, "Offer results", 20, 0, "sum(refmsbench_driver_offer_results_total)", w=4),
        timeseries(7, "Identity logins", 0, 4, [("sum by (result, role) (rate(refmsbench_identity_logins_total[1m]))", "{{result}} {{role}}")]),
        timeseries(8, "Passenger profile operations", 12, 4, [("sum by (operation, result) (rate(refmsbench_passenger_profile_operations_total[1m]))", "{{operation}} {{result}}")]),
        timeseries(9, "Driver reservations", 0, 12, [("sum by (result, reason) (rate(refmsbench_driver_reservations_total[1m]))", "{{result}} {{reason}}")]),
        timeseries(10, "Driver availability", 12, 12, [("sum by (availability, result) (rate(refmsbench_driver_availability_updates_total[1m]))", "{{availability}} {{result}}")]),
        timeseries(11, "Location updates and nearby queries", 0, 20, [
            ("sum by (result) (rate(refmsbench_location_updates_total[1m]))", "update {{result}}"),
            ("sum by (result) (rate(refmsbench_location_nearby_queries_total[1m]))", "nearby {{result}}"),
        ]),
        timeseries(12, "Fare estimates and finals", 12, 20, [
            ("sum by (result) (rate(refmsbench_fare_estimates_total[1m]))", "estimate {{result}}"),
            ("sum by (result) (rate(refmsbench_final_fares_total[1m]))", "final {{result}}"),
        ]),
        timeseries(13, "Ride create, transition, rating", 0, 28, [
            ("sum by (result) (rate(refmsbench_rides_created_total[1m]))", "create {{result}}"),
            ("sum by (from_status, to_status, result) (rate(refmsbench_ride_transitions_total[1m]))", "{{from_status}}→{{to_status}} {{result}}"),
            ("sum by (score, result) (rate(refmsbench_ride_ratings_total[1m]))", "rate {{score}} {{result}}"),
        ]),
        timeseries(14, "Matching attempts", 12, 28, [("sum by (result) (rate(refmsbench_matching_attempts_total[1m]))", "{{result}}")]),
        timeseries(15, "Payment authorizations", 0, 36, [("sum by (kind, result) (rate(refmsbench_payment_authorizations_total[1m]))", "{{kind}} {{result}}")]),
        timeseries(16, "Payment confirmations", 12, 36, [("sum by (result) (rate(refmsbench_payment_confirmations_total[1m]))", "{{result}}")]),
        timeseries(17, "Notifications dispatched", 0, 44, [("sum by (notification_type, result) (rate(refmsbench_notifications_dispatched_total[1m]))", "{{notification_type}} {{result}}")]),
        timeseries(18, "Driver offer results", 12, 44, [("sum by (result) (rate(refmsbench_driver_offer_results_total[1m]))", "{{result}}")]),
        timeseries(19, "Matching candidate count p50/p99", 0, 52, [
            ("histogram_quantile(0.50, sum by (le) (rate(refmsbench_matching_candidate_count_bucket[5m])))", "p50"),
            ("histogram_quantile(0.99, sum by (le) (rate(refmsbench_matching_candidate_count_bucket[5m])))", "p99"),
        ], w=24, unit="short"),
    ]
    return dash("RefMSBench business", "refmsbench-business", panels)


def scenarios():
    guide = """**Fingerprint tiles are 15-minute totals** (not live rates), so a just-finished 2-minute S01 still reads as estimates-only. Timeseries below are rates — watch those while traffic is running. Counters reset when services restart (`make reset` / a scored run).

| If you see… | It is probably… |
|---|---|
| Fare estimates only; rides/matching/payment stay flat | **S01** fare-estimate |
| `estimate` authorizations, **no** confirmations | **S02** payment authorization |
| Location updates ~20/s; nearby queries idle | **S03** driver location |
| Rides + matching + offers all `accept`; no start/complete/pay | **S04** match-only |
| Offer results mix accept / decline / timeout | **S05** matching stress |
| Transitions `→started` and `→cancelled` ~50/50; no confirmations | **S06** start vs cancel |
| Complete + confirm + rating | **S07** full lifecycle |
| All of the above plus availability flips; location ~25/s | **S08** mixed topology |
| Same shape, wall-clock durations | **live** (unscored) |

S08 targets (mature marketplace): ~86% of creates complete, ~8% cancel, ~33% of completions rated. Location is a concurrent stream, so it dwarfs the ride mix on Overview/Fleet — read the funnel and ratios here instead. Empty ratios show as — (no creates in the window), not 0%.
"""
    inc = "15m"
    completed = f'sum(increase(refmsbench_ride_transitions_total{{to_status="completed",result="ok"}}[{inc}]))'
    cancelled = f'sum(increase(refmsbench_ride_transitions_total{{to_status="cancelled",result="ok"}}[{inc}]))'
    created = f'sum(increase(refmsbench_rides_created_total[{inc}]))'
    rated = f'sum(increase(refmsbench_ride_ratings_total[{inc}]))'
    estimates = f'sum(increase(refmsbench_fare_estimates_total[{inc}]))'
    panels = [
        markdown(1, "How to read a run", guide, 0, h=8),
        stat(2, "Estimates (15m)", 0, 8, f"sum(increase(refmsbench_fare_estimates_total[{inc}]))", w=3),
        stat(3, "Location (15m)", 3, 8, f"sum(increase(refmsbench_location_updates_total[{inc}]))", w=3),
        stat(4, "Rides (15m)", 6, 8, f"sum(increase(refmsbench_rides_created_total[{inc}]))", w=3),
        stat(5, "Matching (15m)", 9, 8, f"sum(increase(refmsbench_matching_attempts_total[{inc}]))", w=3),
        stat(6, "Authorize (15m)", 12, 8, f"sum(increase(refmsbench_payment_authorizations_total[{inc}]))", w=3),
        stat(7, "Confirm (15m)", 15, 8, f"sum(increase(refmsbench_payment_confirmations_total[{inc}]))", w=3),
        stat(8, "Offers (15m)", 18, 8, f"sum(increase(refmsbench_driver_offer_results_total[{inc}]))", w=3),
        stat(9, "Availability (15m)", 21, 8, f"sum(increase(refmsbench_driver_availability_updates_total[{inc}]))", w=3),
        row(10, "Funnel (15m increase ratios)", 12),
        ratio_stat(11, "Complete / created", 0, 13, f"{completed} / {created}"),
        ratio_stat(12, "Cancel / created", 4, 13, f"{cancelled} / {created}"),
        ratio_stat(13, "Rated / completed", 8, 13, f"{rated} / {completed}"),
        ratio_stat(14, "Create / estimate", 12, 13, f"{created} / {estimates}"),
        stat(15, "Nearby /s", 16, 13, "sum(rate(refmsbench_location_nearby_queries_total[1m]))", w=4),
        stat(16, "Profiles /s", 20, 13, "sum(rate(refmsbench_passenger_profile_operations_total[1m]))", w=4),
        row(17, "Ride mix", 17),
        timeseries(18, "Estimates, creates, matching", 0, 18, [
            ("sum(rate(refmsbench_fare_estimates_total[1m]))", "estimate"),
            ("sum(rate(refmsbench_rides_created_total[1m]))", "ride create"),
            ("sum by (result) (rate(refmsbench_matching_attempts_total[1m]))", "match {{result}}"),
        ]),
        timeseries(19, "Start / cancel / complete / rate", 12, 18, [
            ('sum by (to_status) (rate(refmsbench_ride_transitions_total{result="ok"}[1m]))', "{{to_status}}"),
            ("sum(rate(refmsbench_ride_ratings_total[1m]))", "rating"),
        ]),
        row(20, "Matching and offers (S04 vs S05)", 26),
        timeseries(21, "Driver offer results", 0, 27, [("sum by (result) (rate(refmsbench_driver_offer_results_total[1m]))", "{{result}}")]),
        timeseries(22, "Matching candidates p50/p99", 12, 27, [
            ("histogram_quantile(0.50, sum by (le) (rate(refmsbench_matching_candidate_count_bucket[5m])))", "p50"),
            ("histogram_quantile(0.99, sum by (le) (rate(refmsbench_matching_candidate_count_bucket[5m])))", "p99"),
        ], unit="short"),
        row(23, "Payment (S02 authorize vs S07 confirm)", 35),
        timeseries(24, "Authorizations by kind", 0, 36, [("sum by (kind, result) (rate(refmsbench_payment_authorizations_total[1m]))", "{{kind}} {{result}}")]),
        timeseries(25, "Confirmations", 12, 36, [("sum by (result) (rate(refmsbench_payment_confirmations_total[1m]))", "{{result}}")]),
        row(26, "S08-only REST and location stream", 44),
        timeseries(27, "Driver availability", 0, 45, [("sum by (availability, result) (rate(refmsbench_driver_availability_updates_total[1m]))", "{{availability}} {{result}}")]),
        timeseries(28, "Location update vs nearby", 12, 45, [
            ("sum(rate(refmsbench_location_updates_total[1m]))", "update"),
            ("sum(rate(refmsbench_location_nearby_queries_total[1m]))", "nearby"),
        ]),
        timeseries(29, "Gateway routes (client fingerprint)", 0, 53, [
            ("sum by (method, route, status_code) (rate(refmsbench_http_server_requests_total{service=\"api-gateway\"}[1m]))", "{{method}} {{route}} {{status_code}}"),
        ], w=12),
        timeseries(30, "Broker routing keys", 12, 53, [
            ("sum by (routing_key) (rate(refmsbench_broker_messages_published_total[1m]))", "pub {{routing_key}}"),
            ("sum by (routing_key) (rate(refmsbench_broker_messages_consumed_total[1m]))", "con {{routing_key}}"),
        ]),
        timeseries(31, "Passenger profiles (S08 passengerProfile)", 0, 61, [
            ("sum by (operation, result) (rate(refmsbench_passenger_profile_operations_total[1m]))", "{{operation}} {{result}}"),
        ], w=24),
    ]
    return dash("RefMSBench scenarios", "refmsbench-scenarios", panels, tags=["refmsbench", "refmsbench-scenario"])


def service_series(pid, title, targets, x, y, w=12, unit="reqps"):
    return timeseries(pid, title, x, y, targets, w=w, unit=unit,
                      field_defaults={"custom": LINE, "unit": unit})


def dashboard_for(spec: dict) -> dict:
    name = spec["name"]
    s = f'service="{name}"'
    stats = [
        ("Up", f"sum(refmsbench_up{{{s}}})", "short"),
        ("HTTP rps", f"sum(rate(refmsbench_http_server_requests_total{{{s}}}[1m]))", "short"),
        ("gRPC rps", grpc_rps(s), "short"),
        ("Errors rps", f"sum(rate(refmsbench_errors_total{{{s}}}[5m]))", "short"),
        ("Broker rps", broker_rps(s), "short"),
        ("Uptime", f"max(refmsbench_uptime_seconds{{{s}}})", "s"),
    ]
    panels = [
        row(1, f"Health — {name}", 0),
        *(stat(2 + i, title, i * 4, 1, expr, unit=unit, no_value=False)
          for i, (title, expr, unit) in enumerate(stats)),
        row(8, "HTTP", 5),
        service_series(
            9,
            "HTTP server by route",
            [(f"sum by (method, route, status_code) (rate(refmsbench_http_server_requests_total{{{s}}}[1m]))", "{{method}} {{route}} {{status_code}}")],
            0,
            6,
        ),
        service_series(
            10,
            "HTTP server p99",
            [(f"histogram_quantile(0.99, sum by (route, le) (rate(refmsbench_http_server_duration_seconds_bucket{{{s}}}[5m])))", "{{route}} p99")],
            12,
            6,
            unit="s",
        ),

        row(11, "Dependencies", 14),
        service_series(
            12,
            "HTTP / gRPC client",
            [
                (f"sum by (server_address, status_code) (rate(refmsbench_http_client_requests_total{{{s}}}[1m]))", "http {{server_address}} {{status_code}}"),
                (f"sum by (server_address, method, status_code) (rate(refmsbench_grpc_client_requests_total{{{s}}}[1m]))", "grpc {{server_address}} {{method}} {{status_code}}"),
                (f"sum by (grpc_service, method, status_code) (rate(refmsbench_grpc_server_requests_total{{{s}}}[1m]))", "grpc-srv {{method}} {{status_code}}"),
            ],
            0,
            15,
        ),
        service_series(
            13,
            "Broker and datastore",
            [
                (f"sum by (routing_key) (rate(refmsbench_broker_messages_published_total{{{s}}}[1m]))", "pub {{routing_key}}"),
                (f"sum by (routing_key, result) (rate(refmsbench_broker_messages_consumed_total{{{s}}}[1m]))", "con {{routing_key}} {{result}}"),
                (f"sum by (datastore, operation, result) (rate(refmsbench_datastore_operations_total{{{s}}}[1m]))", "{{datastore}} {{operation}} {{result}}"),
            ],
            12,
            15,
        ),

        row(14, "Errors", 23),
        service_series(
            15,
            "Errors",
            [(f"sum by (operation, error_type) (rate(refmsbench_errors_total{{{s}}}[5m]))", "{{operation}} {{error_type}}")],
            0,
            24,
        ),
        service_series(
            16,
            "OTLP export failures",
            [(f"sum by (reason) (rate(refmsbench_otlp_export_failures_total{{{s}}}[5m]))", "{{reason}}")],
            12,
            24,
        ),

        row(17, "Business", 32),
    ]

    business = spec["business"]
    columns = min(len(business), 3) or 1
    width = 24 // columns
    for i, (title, targets, *units) in enumerate(business):
        grid_row, column = divmod(i, columns)
        x = column * width
        w = 24 - x if i == len(business) - 1 else width
        panels.append(service_series(18 + i, title, targets, x, 33 + grid_row * 8,
                                     w=w, unit=units[0] if units else "reqps"))

    links = [{**DASH_LINKS[0], "tags": ["refmsbench-service"], "title": "Services"}]
    return dash(f"RefMSBench · {name}", f"refmsbench-svc-{name}", panels,
                tags=["refmsbench", "refmsbench-service", name], links=links)


def main():
    dashboards = [("fleet.json", fleet()), ("service.json", service()),
                  ("business.json", business()), ("scenarios.json", scenarios())]
    dashboards.extend(("svc-" + spec["name"] + ".json", dashboard_for(spec)) for spec in SERVICE_DASHBOARDS)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for name, dashboard in dashboards:
        text = json.dumps(dashboard, indent=2) + "\n"
        (OUTPUT / name).write_text(text)
        print("wrote", name)


if __name__ == "__main__":
    main()
