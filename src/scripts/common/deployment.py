"""Public component inventory and effective Compose configuration."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[3]


def components(group="services"):
    pattern = "*-ui/package.json" if group == "uis" else "*/Dockerfile"
    return sorted(path.parent.name for path in (ROOT / "src" / group).glob(pattern) if path.is_file())


def domain_services(topology=None):
    topology = topology or os.environ.get("TOPOLOGY") or os.environ.get("TOPOLOGY_VERSION") or "v1"
    if topology not in ("v1", "v2"):
        raise ValueError("TOPOLOGY must be v1 or v2")
    return [name for name in components() if topology == "v2" or name != "promo-service"]


def compose_command(*args, active_profile=False):
    if active_profile:
        return ["bash", str(ROOT / "src/scripts/common/compose.sh"), *args]
    return ["bash", "-c", 'source "$1"; shift; compose "$@"', "compose",
            str(ROOT / "src/scripts/common/compose.sh"), *args]


def configuration(env=None, profiles=("infra", "full", "uis")):
    return json.loads(subprocess.check_output(compose_command(
        *[arg for profile in (profiles or ()) for arg in ("--profile", profile)],
        "config", "--format", "json", active_profile=profiles is None),
        cwd=ROOT, env=env, text=True))


def running_containers():
    project = os.environ.get("COMPOSE_PROJECT_NAME", "refmsbench")
    ids = subprocess.check_output(["docker", "ps", "-q", "--filter",
                                  "label=com.docker.compose.project=" + project], text=True, timeout=30).split()
    if not ids:
        raise RuntimeError("no running benchmark containers")
    return json.loads(subprocess.check_output(["docker", "inspect", *ids], text=True, timeout=30))


def published_ports(port):
    value = str(port["published"])
    if "-" in value:
        first, last = map(int, value.split("-", 1))
        return range(first, last + 1)
    return [int(value)]


def admin_endpoints(config, services):
    for name in services:
        service = config["services"][name]
        admin = int(service["environment"]["ADMIN_PORT"])
        for port in service.get("ports", []):
            if int(port["target"]) == admin:
                for published in published_ports(port):
                    yield name, published


def native_environment(config, name, overrides):
    """Translate container destinations and mounted files to their host equivalents."""
    service = config["services"][name]
    ports = {(host, int(port["target"])): next(iter(published_ports(port)))
             for host, item in config["services"].items() for port in item.get("ports", [])}
    mounts = {volume["target"]: volume["source"] for volume in service.get("volumes", [])
              if volume.get("type") == "bind"}

    def local_value(value):
        value = str(value)
        for (host, target), published in ports.items():
            value = re.sub(r"(?<![\w.-])" + re.escape(host) + ":" + str(target) + r"(?!\d)",
                           f"127.0.0.1:{published}", value)
        return mounts.get(value, value)

    values = {key: local_value(value) for key, value in service.get("environment", {}).items()
              if value is not None}
    for key in ("HTTP_PORT", "ADMIN_PORT", "GRPC_PORT"):
        if key in values:
            values[key] = str(ports.get((name, int(values[key])), int(values[key])))
    values["DEPLOYMENT_ENVIRONMENT"] = "local"
    return {**values, **overrides}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["services", "ports"])
    args = parser.parse_args()
    services = domain_services()
    if args.action == "services":
        print("\n".join(services))
    else:
        for name, port in admin_endpoints(configuration(), services):
            print(f"{name}:{port}")


if __name__ == "__main__":
    main()
