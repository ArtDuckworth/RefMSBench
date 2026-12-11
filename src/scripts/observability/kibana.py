#!/usr/bin/env python3
"""Emit Kibana saved objects (data view, searches, visualizations, dashboard)."""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
OUTPUT = ROOT / "src/deployment/observability/kibana"

DATA_VIEW_ID = "refmsbench-logs"
COLUMNS = [
    "service.name",
    "operation",
    "level",
    "scenario_id",
    "run_id",
    "correlation_id",
    "message",
]

SEARCHES = [
    ("all", "All catalog logs", ""),
    ("errors", "Errors", 'level: "error"'),
    ("live", "Live traffic", 'scenario_id: "live"'),
    ("s01", "S01 fare estimate", 'scenario_id: "S01" or operation: "/fares/estimate" or operation: "fare.estimate"'),
    ("s02", "S02 payment authorize", 'scenario_id: "S02" or operation: "/payments/authorize"'),
    ("s03", "S03 location update", 'scenario_id: "S03" or operation: "/drivers/location" or operation: "/locations/drivers/current"'),
    ("s04", "S04 ride create / match", 'scenario_id: "S04" or operation: "ride.create" or operation: "/rides" or operation: "matching.consume"'),
    ("s05", "S05 driver offers", 'scenario_id: "S05" or operation: "notification.consume.driver.offer.command" or operation: "/drivers/me/offers"'),
    ("s06", "S06 start / cancel", r'scenario_id: "S06" or operation: *\/start or operation: *\/cancel'),
    ("s07", "S07 complete / pay / rate", r'scenario_id: "S07" or operation: "payment.confirm" or operation: *\/rating or operation: *\/complete'),
    ("s08", "S08 mixed", 'scenario_id: "S08"'),
    ("run", "Filter by run_id (edit query)", "run_id: *"),
]


def dumps(obj: dict) -> str:
    return json.dumps(obj, separators=(",", ":"))


def index_ref() -> list[dict]:
    return [{"id": DATA_VIEW_ID, "name": "kibanaSavedObjectMeta.searchSourceJSON.index", "type": "index-pattern"}]


def search_source(query: str) -> str:
    return dumps(
        {
            "query": {"query": query, "language": "kuery"},
            "filter": [],
            "indexRefName": "kibanaSavedObjectMeta.searchSourceJSON.index",
        }
    )


def data_view() -> dict:
    return {
        "id": DATA_VIEW_ID,
        "type": "index-pattern",
        "attributes": {
            "title": "refmsbench-catalog*",
            "timeFieldName": "timestamp",
            "name": "RefMSBench logs",
            "fieldFormats": "{}",
        },
        "references": [],
    }


def search(sid: str, title: str, query: str) -> dict:
    return {
        "id": f"refmsbench-search-{sid}",
        "type": "search",
        "attributes": {
            "title": f"RefMSBench · {title}",
            "description": query or "All catalog JSON logs",
            "columns": COLUMNS,
            "sort": [["timestamp", "desc"]],
            "kibanaSavedObjectMeta": {"searchSourceJSON": search_source(query)},
        },
        "references": index_ref(),
    }


def vis_state(title: str, vis_type: str, aggs: list[dict]) -> str:
    return dumps({"title": title, "type": vis_type, "aggs": aggs, "params": {"addLegend": True, "addTooltip": True}})


def visualization(vid: str, title: str, vis_type: str, aggs: list[dict], query: str = "") -> dict:
    return {
        "id": f"refmsbench-vis-{vid}",
        "type": "visualization",
        "attributes": {
            "title": f"RefMSBench · {title}",
            "visState": vis_state(title, vis_type, aggs),
            "uiStateJSON": "{}",
            "description": "",
            "version": 1,
            "kibanaSavedObjectMeta": {"searchSourceJSON": search_source(query)},
        },
        "references": index_ref(),
    }


def count_metric() -> dict:
    return {"id": "1", "enabled": True, "type": "count", "schema": "metric", "params": {}}


def terms(field: str, agg_id: str = "2", schema: str = "segment", size: int = 15) -> dict:
    return {
        "id": agg_id,
        "enabled": True,
        "type": "terms",
        "schema": schema,
        "params": {"field": field, "size": size, "order": "desc", "orderBy": "1"},
    }


def date_hist(agg_id: str = "2") -> dict:
    return {
        "id": agg_id,
        "enabled": True,
        "type": "date_histogram",
        "schema": "segment",
        "params": {"field": "timestamp", "interval": "auto", "min_doc_count": 1},
    }


def dashboard(vis_ids: list[str], search_ids: list[str]) -> dict:
    panels = []
    refs = []
    x = 0
    y = 0
    for i, vid in enumerate(vis_ids):
        pid = f"v{i}"
        w = 24 if i == 0 else 16
        if i == 0:
            grid = {"x": 0, "y": 0, "w": 48, "h": 12, "i": pid}
            y = 12
            x = 0
        else:
            grid = {"x": x, "y": y, "w": w, "h": 12, "i": pid}
            x += w
            if x >= 48:
                x = 0
                y += 12
        panels.append(
            {
                "version": "8.15.3",
                "type": "visualization",
                "gridData": grid,
                "panelIndex": pid,
                "embeddableConfig": {"enhancements": {}},
                "panelRefName": f"panel_{pid}",
            }
        )
        refs.append({"id": f"refmsbench-vis-{vid}", "name": f"panel_{pid}", "type": "visualization"})
    if x != 0:
        y += 12
        x = 0
    for i, sid in enumerate(search_ids):
        pid = f"s{i}"
        grid = {"x": 0, "y": y, "w": 48, "h": 14, "i": pid}
        y += 14
        panels.append(
            {
                "version": "8.15.3",
                "type": "search",
                "gridData": grid,
                "panelIndex": pid,
                "embeddableConfig": {"enhancements": {}},
                "panelRefName": f"panel_{pid}",
            }
        )
        refs.append({"id": f"refmsbench-search-{sid}", "name": f"panel_{pid}", "type": "search"})
    return {
        "id": "refmsbench-logs",
        "type": "dashboard",
        "attributes": {
            "title": "RefMSBench logs",
            "description": "Catalog JSON logs for S01–S08 and live. Visuals plus all/errors. Scenario saved searches are in Discover (RefMSBench · S01 …).",
            "hits": 0,
            "timeRestore": False,
            "optionsJSON": dumps({"useMargins": True, "syncColors": False, "syncCursor": True, "syncTooltips": False}),
            "panelsJSON": dumps(panels),
            "kibanaSavedObjectMeta": {"searchSourceJSON": dumps({"query": {"query": "", "language": "kuery"}, "filter": []})},
        },
        "references": refs,
    }


def main() -> None:
    objects = [data_view()]
    for sid, title, query in SEARCHES:
        objects.append(search(sid, title, query))
    objects.extend(
        [
            visualization(
                "volume",
                "Log volume by service",
                "line",
                [count_metric(), date_hist(), terms("service.name", "3", "group")],
            ),
            visualization("by-service", "Logs by service", "histogram", [count_metric(), terms("service.name")]),
            visualization("by-scenario", "Logs by scenario", "histogram", [count_metric(), terms("scenario_id")]),
            visualization("by-operation", "Logs by operation", "histogram", [count_metric(), terms("operation", size=20)]),
            visualization(
                "errors",
                "Errors over time",
                "line",
                [count_metric(), date_hist(), terms("service.name", "3", "group")],
                'level: "error"',
            ),
            visualization("by-level", "Logs by level", "pie", [count_metric(), terms("level", size=8)]),
        ]
    )
    objects.append(
        dashboard(
            ["volume", "by-service", "by-scenario", "by-operation", "errors", "by-level"],
            ["all", "errors"],
        )
    )
    ndjson = "".join(json.dumps(obj) + "\n" for obj in objects)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    (OUTPUT / "saved-objects.ndjson").write_text(ndjson)
    print("wrote", OUTPUT.relative_to(ROOT) / "saved-objects.ndjson", f"({len(objects)} objects)")


if __name__ == "__main__":
    main()
