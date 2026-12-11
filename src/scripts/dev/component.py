"""Build, test or launch one independently buildable service or UI."""
import argparse
import os
import shutil
import subprocess

from src.scripts.common.deployment import ROOT, components, configuration, native_environment


def select_component(service, ui):
    if bool(service) == bool(ui):
        raise ValueError("Specify exactly one of SVC=<service> or UI=<ui>")
    group, name = ("services", service) if service else ("uis", ui)
    if name not in components(group):
        raise ValueError(f"Unknown {group} component: {name}")
    return ROOT / "src" / group / name


def language(path):
    if (path / "go.mod").is_file():
        return "go"
    if list(path.glob("*.csproj")):
        return "dotnet"
    if (path / "package.json").is_file():
        return "node"
    raise ValueError(f"No supported toolchain for {path.name}")


def native_tools(path):
    kind = language(path)
    if kind == "go":
        return ["go", "protoc", "protoc-gen-go", "protoc-gen-go-grpc"]
    return ["node", "npm"] if kind == "node" else ["dotnet"]


def native_command(path, action, config=None):
    kind = language(path)
    if action == "test":
        if path.parent.name == "uis":
            return ["npm", "test"]
        if kind == "go":
            return ["go", "test", "./..."]
        if kind == "dotnet":
            return ["dotnet", "run", "--project", "test/SmokeTest/SmokeTest.csproj", "-c", "Release"]
        return ["node", "--test"]
    if path.parent.name == "uis":
        port = config["services"][path.name]["ports"][0]["published"]
        return ["npx", "nuxt", "dev", "--port", str(port), "--host", "127.0.0.1"]
    if kind == "go":
        return ["go", "run", "./cmd/server"]
    if kind == "dotnet":
        return ["dotnet", "run", "--project", path.name + ".csproj"]
    return ["node", "src/main.js"]


def prepare_native(path):
    if language(path) == "go":
        for proto in sorted(path.glob("*.proto")):
            package = proto.stem + "pb"
            (path / package).mkdir(exist_ok=True)
            subprocess.run(["protoc", "--go_out=" + package, "--go_opt=paths=source_relative",
                            "--go-grpc_out=" + package, "--go-grpc_opt=paths=source_relative", proto.name],
                           cwd=path, check=True)
    dependency_root = path.parent if path.parent.name == "uis" else path
    lock = dependency_root / "package-lock.json"
    installed = dependency_root / "node_modules/.package-lock.json"
    if lock.is_file() and (not installed.is_file() or lock.stat().st_mtime > installed.stat().st_mtime):
        subprocess.run(["npm", "ci"], cwd=dependency_root, check=True)


def image_command(path, target):
    args = ["docker", "build", "--target", target]
    if path.parent.name == "uis":
        args += ["-f", str(path.parent / "Dockerfile"), "--build-context", f"ui-common={path.parent}"]
        if target == "runtime":
            args += ["--build-arg", "NUXT_PUBLIC_GATEWAY_URL", "--build-arg", "NUXT_PUBLIC_POLL_MS"]
    if target == "test" and os.environ.get("TEST_NO_CACHE") == "1":
        args.append("--no-cache")
    image = os.environ.get("IMAGE") or f"refmsbench/{path.name}:{'test' if target == 'test' else 'dev'}"
    return [*args, "-t", image, str(path)]


def execute(path, action, backend):
    if action == "build":
        subprocess.run(image_command(path, "runtime"), check=True)
        return
    available = all(shutil.which(tool) for tool in native_tools(path))
    if action == "test" and (backend == "docker" or not available):
        subprocess.run(image_command(path, "test"), check=True)
        return
    env = dict(os.environ)
    if path.name == "promo-service":
        env.update(TOPOLOGY="v2", TOPOLOGY_VERSION="v2")
    if action == "run-docker" or not available:
        env.update(PROFILE="uis", SVC=path.name, UI="")
        subprocess.run(["bash", "src/scripts/deploy/compose.sh", "up"], cwd=ROOT, env=env, check=True)
        return
    prepare_native(path)
    if action == "test":
        subprocess.run(native_command(path, action), cwd=path, check=True)
        return
    config = configuration(env)
    env = native_environment(config, path.name, env)
    if path.parent.name == "uis":
        env.setdefault("NUXT_PUBLIC_GATEWAY_URL", "http://localhost:8080")
        env.setdefault("NUXT_PUBLIC_POLL_MS", "2000")
    command = native_command(path, action, config)
    os.chdir(path)
    os.execvpe(command[0], command, env)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["build", "test", "run-local", "run-docker"])
    parser.add_argument("--all-services", action="store_true")
    args = parser.parse_args()
    backend = os.environ.get("TEST_BACKEND", "docker")
    if backend not in ("docker", "auto"):
        parser.error("TEST_BACKEND must be docker or auto")
    try:
        if args.all_services:
            if args.action != "test":
                parser.error("--all-services requires test")
            paths = [ROOT / "src/services" / name for name in components()]
        else:
            paths = [select_component(os.environ.get("SVC"), os.environ.get("UI"))]
        for path in paths:
            print(f"{args.action} {path.name}", flush=True)
            execute(path, args.action, backend)
    except (ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, str(error) + "\n")


if __name__ == "__main__":
    main()
