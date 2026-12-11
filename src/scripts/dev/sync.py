"""Generate or check tracked copies of benchmark inputs."""
import argparse
import re

from src.scripts.common.deployment import ROOT


def render_proto(text, options):
    lines = [line for line in text.splitlines() if not line.startswith(("option go_package", "option csharp_namespace"))]
    index = next(i for i, line in enumerate(lines) if line.startswith("package "))
    lines[index + 1:index + 1] = options
    return "\n".join(lines) + "\n"


def render_template(text, tokens):
    for key, value in tokens.items():
        text = text.replace("__" + key + "__", value)
    if re.search(r"__(?:SERVICE_NAME|NAMESPACE)__", text):
        raise ValueError("unsubstituted telemetry token")
    return text


def proto_outputs():
    for owner, consumers in (("fare", ["fare", "ride", "payment"]),
                             ("driver", ["driver", "matching"]), ("location", ["location", "matching"])):
        source = ROOT / f"src/services/{owner}-service/schemas/{owner}.proto"
        for consumer in consumers:
            options = []
            if consumer in ("fare", "ride"):
                options = ['option csharp_namespace = "RefMSBench.Fare.V1";']
            elif consumer in ("driver", "location", "matching"):
                options = [f'option go_package = "github.com/refmsbench/{consumer}-service/{owner}pb";']
            yield ROOT / f"src/services/{consumer}-service/{owner}.proto", render_proto(source.read_text(), options)


def telemetry_specs():
    for name in ("api-gateway", "notification-service", "passenger-service", "payment-service", "promo-service"):
        for file in ("catalog.js", "otlp.js"):
            yield "node/" + file, f"src/services/{name}/src/{file}", {}
        emitter = "spans.js" if name in ("api-gateway", "notification-service") else "otel.js"
        yield "node/otel.js", f"src/services/{name}/src/{emitter}", {"SERVICE_NAME": name}
    for name in ("driver-service", "location-service", "matching-service"):
        if name != "matching-service":
            yield "go/incoming.go", f"src/services/{name}/cmd/server/incoming.go", {}
        for file in ("catalog.go", "otlp.go"):
            yield "go/" + file, f"src/services/{name}/cmd/server/{file}", {}
        yield "go/otel.go", f"src/services/{name}/cmd/server/otel.go", {"SERVICE_NAME": name}
    for name, namespace in (("fare", "FareService"), ("identity", "IdentityService"), ("ride", "RideService")):
        for file in ("OtlpExporter.cs", "Catalog.cs", "Otel.cs"):
            yield "dotnet/" + file, f"src/services/{name}-service/Telemetry/{file}", {
                "NAMESPACE": namespace, "SERVICE_NAME": name + "-service"}


def telemetry_outputs():
    for template, destination, tokens in telemetry_specs():
        source = ROOT / "src/shared/telemetry" / template
        yield ROOT / destination, render_template(source.read_text(), tokens)


def kubernetes_outputs():
    config = ROOT / "src/deployment/k8s/base/config"
    for migration in sorted((ROOT / "src/services").glob("*-service/migrations/001-initial.sql")):
        owner = migration.parents[1].name.removesuffix("-service")
        yield config / "migrations" / (owner + ".sql"), migration.read_text()


def workload_outputs():
    import yaml

    directory = ROOT / "src/benchmark/workloads"
    source = yaml.safe_load((directory / "workloads-v1.yaml").read_text())
    catalog = {**source, "version": "v2", "topologyVersion": "v2", "fixtureVersion": "fixtures-v2"}
    header = "# Generated from workloads-v1.yaml by make sync-workloads.\n"
    yield directory / "workloads-v2.yaml", header + yaml.safe_dump(
        catalog, sort_keys=False, default_flow_style=None, allow_unicode=True,
    )


def synchronize(outputs, check):
    stale = []
    for path, text in outputs:
        if path.is_file() and path.read_text() == text:
            continue
        if check:
            stale.append(str(path.relative_to(ROOT)))
        else:
            path.write_text(text)
    return stale


def main():
    generators = {"protos": proto_outputs, "telemetry": telemetry_outputs,
                  "kubernetes": kubernetes_outputs, "workloads": workload_outputs}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kind", choices=["all", *generators], default="all")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    stale = []
    for kind, outputs in generators.items():
        if args.kind in ("all", kind):
            stale.extend(synchronize(outputs(), args.check))
    if stale:
        parser.exit(1, "Generated copies differ:\n" + "\n".join(stale) + "\n")
    print("Generated copies " + ("verified" if args.check else "updated"))


if __name__ == "__main__":
    main()
