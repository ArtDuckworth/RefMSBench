#!/usr/bin/env python3
"""Validate service-owned public schemas and matching event payloads; no oracle data."""
from __future__ import annotations
import copy
import re
import sys
from collections import defaultdict
from pathlib import Path
import yaml
import jsonschema
ROOT = Path(__file__).resolve().parents[3]
HTTP_METHODS = {"get", "post", "put", "patch", "delete"}
REQUIRED_HEADERS = {"traceparent", "run_id", "correlation_id", "message_id"}
errors: list[str] = []

def fail(message: str) -> None:
    errors.append(message)


def resolve(document: dict, value: object) -> object:
    seen: set[str] = set()
    while isinstance(value, dict) and "$ref" in value:
        pointer = value["$ref"]
        if not pointer.startswith("#/"):
            fail(f"unsupported external reference {pointer!r}")
            return value
        if pointer in seen:
            fail(f"cyclic reference {pointer!r}")
            return value
        seen.add(pointer)
        try:
            current: object = document
            for token in pointer[2:].split("/"):
                token = token.replace("~1", "/").replace("~0", "~")
                current = current[token]  # type: ignore[index]
            value = current
        except (KeyError, TypeError):
            fail(f"unresolved reference {pointer!r}")
            return value
    return value


def deep_resolve(document: dict, value: object, references: frozenset[str] = frozenset()) -> object:
    if isinstance(value, dict) and "$ref" in value:
        pointer = value["$ref"]
        if pointer in references:
            fail(f"cyclic reference {pointer!r}")
            return {}
        resolved = resolve(document, value)
        if resolved is value:
            return {}
        return deep_resolve(document, resolved, references | {pointer})
    if isinstance(value, dict):
        return {key: deep_resolve(document, child, references) for key, child in value.items()}
    if isinstance(value, list):
        return [deep_resolve(document, child, references) for child in value]
    return value


def canonical_schema(value: object) -> object:
    value = copy.deepcopy(value)
    if isinstance(value, dict):
        return {
            key: canonical_schema(child)
            for key, child in sorted(value.items())
            if key not in {"examples", "example", "name", "title", "description"}
        }
    if isinstance(value, list):
        return [canonical_schema(child) for child in value]
    return value


def check_openapi(path: Path, document: dict) -> None:
    if document.get("openapi") != "3.1.0":
        fail(f"{path}: expected OpenAPI 3.1.0")
    operation_ids: set[str] = set()
    for route, path_item in document.get("paths", {}).items():
        for method, operation in path_item.items():
            if method not in HTTP_METHODS:
                continue
            label = f"{path}:{method.upper()} {route}"
            operation_id = operation.get("operationId")
            if not operation_id:
                fail(f"{label}: missing operationId")
            elif operation_id in operation_ids:
                fail(f"{label}: duplicate operationId {operation_id!r}")
            operation_ids.add(operation_id)
            if method in {"post", "put", "patch"} and "requestBody" not in operation:
                fail(f"{label}: write operation missing requestBody")
            request_body = operation.get("requestBody", {}).get("content", {}).get(
                "application/json", {}
            )
            if request_body:
                check_json_examples(label + " request", document, request_body)
            responses = operation.get("responses", {})
            successes = [
                response for code, response in responses.items() if str(code).startswith("2")
            ]
            if not successes:
                fail(f"{label}: missing success response")
            for raw_response in successes:
                response = resolve(document, raw_response)
                body = response.get("content", {}).get("application/json", {})
                if "schema" not in body:
                    fail(f"{label}: JSON success response missing schema")
                if "example" not in body and "examples" not in body:
                    fail(f"{label}: primary success response missing example")
                check_json_examples(label + " response", document, body)
            if not any(
                str(code).startswith(("4", "5")) or code == "default" for code in responses
            ):
                fail(f"{label}: missing error response")
    deep_resolve(document, document)


def check_json_examples(label: str, document: dict, media_type: dict) -> None:
    if "schema" not in media_type:
        return
    schema = deep_resolve(document, media_type["schema"])
    examples: list[object] = []
    if "example" in media_type:
        examples.append(media_type["example"])
    for named in media_type.get("examples", {}).values():
        if isinstance(named, dict) and "value" in named:
            examples.append(named["value"])
    try:
        jsonschema.Draft202012Validator.check_schema(schema)
    except jsonschema.SchemaError as error:
        fail(f"{label}: invalid schema: {error.message}")
        return
    validator = jsonschema.Draft202012Validator(schema)
    for index, example in enumerate(examples):
        for error in validator.iter_errors(example):
            fail(f"{label}: example {index}: {error.message}")


def check_asyncapi(path: Path, document: dict, channels: dict[str, list[tuple[Path, object]]]) -> None:
    if document.get("asyncapi") != "3.0.0":
        fail(f"{path}: expected AsyncAPI 3.0.0")
    servers = document.get("servers", {})
    if not any(server.get("protocol") == "amqp" for server in servers.values()):
        fail(f"{path}: missing AMQP server declaration")
    declared_channels = document.get("channels", {})
    for operation_id, operation in document.get("operations", {}).items():
        if operation.get("action") not in {"send", "receive"}:
            fail(f"{path}:{operation_id}: action must be send or receive")
        channel = resolve(document, operation.get("channel", {}))
        if channel not in declared_channels.values():
            fail(f"{path}:{operation_id}: operation does not reference a declared channel")
    for channel_name, channel in declared_channels.items():
        if channel.get("address") != channel_name:
            fail(f"{path}:{channel_name}: channel address must equal canonical channel name")
        for message in channel.get("messages", {}).values():
            resolved = deep_resolve(document, message)
            header_schema = resolved.get("headers", {})
            required = set(header_schema.get("required", []))
            if not REQUIRED_HEADERS <= required:
                fail(
                    f"{path}:{channel_name}: missing required headers "
                    f"{sorted(REQUIRED_HEADERS - required)}"
                )
            if not ({"command_id", "event_id"} & required):
                fail(f"{path}:{channel_name}: requires neither command_id nor event_id")
            channels[channel_name].append((path, canonical_schema(resolved)))
    deep_resolve(document, document)


def check_proto(path: Path) -> None:
    text = path.read_text()
    package = re.search(r"^package\s+(refmsbench\.[a-z]+\.v1);", text, re.MULTILINE)
    if not package:
        fail(f"{path}: missing final refmsbench.<domain>.v1 package")
    if not re.search(r"^service\s+\w+\s*{", text, re.MULTILINE):
        fail(f"{path}: missing service declaration")
    if not re.search(r"\brpc\s+\w+\s*\(", text):
        fail(f"{path}: no RPC methods")


def main() -> int:
    errors.clear()
    channels: dict[str, list[tuple[Path, object]]] = defaultdict(list)
    for service in sorted((ROOT / "src/services").iterdir()):
        if service.is_dir() and not any((service / "schemas").glob("*")):
            fail(f"{service.name}: missing owned schemas")
    for path in sorted((ROOT / "src/services").glob("*/schemas/openapi.yaml")):
        document = yaml.safe_load(path.read_text())
        relative_path = path.relative_to(ROOT)
        check_openapi(relative_path, document)
    for path in sorted((ROOT / "src/services").glob("*/schemas/asyncapi.yaml")):
        check_asyncapi(
            path.relative_to(ROOT), yaml.safe_load(path.read_text()), channels
        )
    for path in sorted((ROOT / "src/services").glob("*/schemas/*.proto")):
        check_proto(path)

    for channel, declarations in channels.items():
        if len(declarations) < 2:
            fail(f"channel {channel!r}: requires at least a producer and consumer declaration")
            continue
        variants: dict[str, list[str]] = defaultdict(list)
        for path, schema in declarations:
            variants[repr(schema)].append(str(path))
        if len(variants) != 1:
            fail(
                f"channel {channel!r}: producer/consumer schemas differ across "
                f"{[str(path) for path, _ in declarations]}"
            )

    if errors:
        for error in errors:
            print(f"ERROR: {error}", file=sys.stderr)
        print(f"FAILED: {len(errors)} error(s)", file=sys.stderr)
        return 1
    print(f"OK: service schemas and event payloads are internally consistent; {len(channels)} channels checked")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
