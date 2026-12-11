"""Check tools, effective Compose configuration, capacity and optional host ports."""
import argparse
import json
import os
import shutil
import socket
import subprocess
import sys

from src.scripts.common.deployment import ROOT, configuration, published_ports, running_containers


def version(command):
    if not shutil.which(command[0]):
        return "not installed (optional)"
    result = subprocess.run(command, text=True, capture_output=True, timeout=15)
    return result.stdout.strip().splitlines()[0] if result.stdout.strip() else "unavailable"


def check_capacity(config, info):
    required = sum(int(service.get("mem_limit", 0)) for service in config["services"].values()) + 512 * 1024 * 1024
    if info["MemTotal"] < required:
        raise ValueError(f"Docker needs {required // 1048576} MiB for declared limits and generator headroom")
    print(f'Docker: {info["NCPU"]} CPUs, {info["MemTotal"] // 1048576} MiB; required {required // 1048576} MiB')


def running_capacity(info):
    rows = running_containers()
    if any(row["HostConfig"]["Memory"] <= 0 for row in rows):
        raise ValueError("A running benchmark container has no memory limit")
    check_capacity({"services": {row["Id"]: {"mem_limit": row["HostConfig"]["Memory"]} for row in rows}}, info)


def check_ports(config):
    checked = set()
    for service in config["services"].values():
        for port in service.get("ports", []):
            if port.get("protocol", "tcp") != "tcp":
                continue
            for number in published_ports(port):
                if number in checked:
                    continue
                with socket.socket() as probe:
                    try:
                        probe.bind(("127.0.0.1", number))
                    except OSError as error:
                        raise ValueError(f"Published port {number} is unavailable") from error
                checked.add(number)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ports", action="store_true")
    parser.add_argument("--running", action="store_true", help="Check the running project's memory limits only")
    args = parser.parse_args()
    try:
        missing = [tool for tool in ("python3", "make", "bash", "curl", "tar", "git", "docker") if not shutil.which(tool)]
        if missing:
            raise ValueError("Missing required tools: " + ", ".join(missing))
        info = json.loads(subprocess.check_output(["docker", "info", "--format", "{{json .}}"], text=True))
        if args.running:
            running_capacity(info)
            return
        pins = json.loads((ROOT / "src/benchmark/toolchains.json").read_text())["toolchains"]
        for key, command in (("node", ["node", "--version"]), ("dotnetSdk", ["dotnet", "--version"]),
                             ("go", ["go", "version"]), ("k6", ["k6", "version"])):
            print(f'{key}: {version(command)}; pinned {pins[key]["version"]}')
        print("Native toolchains are optional; Docker test/build stages use the pinned images.")
        subprocess.run([sys.executable, "-m", "venv", "--help"], check=True, stdout=subprocess.DEVNULL)
        config = configuration(profiles=None)
        configuration({**os.environ, "TOPOLOGY": "v2", "REPLICAS": "2"})
        check_capacity(config, info)
        if args.ports:
            check_ports(config)
        print("doctor OK")
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as error:
        parser.exit(1, str(error) + "\n")


if __name__ == "__main__":
    main()
