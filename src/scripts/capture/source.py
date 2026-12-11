"""Select reproducible source inputs for provenance and service archives."""
import argparse
import os
from pathlib import Path
import tarfile


BUILD_PARTS = {'node_modules', 'bin', 'obj', '__pycache__', '.DS_Store', '.git'}
# These packages are regenerated from schemas by the service Dockerfiles.
# A same-named domain directory elsewhere remains a source input.
GENERATED_BINDINGS = (
    'src/services/driver-service/driverpb',
    'src/services/location-service/locationpb',
    'src/services/matching-service/driverpb',
    'src/services/matching-service/locationpb',
)


def source_paths(repo):
    selected = []
    for directory, children, files in os.walk(repo/'src'):
        root = Path(directory)
        relative = root.relative_to(repo)
        ignored = BUILD_PARTS
        if len(relative.parts) == 3 and relative.parts[:2] == ('src', 'uis'):
            ignored = ignored | {'.nuxt', '.output'}
        children[:] = [name for name in children if name not in ignored
                       and (relative/name).as_posix() not in GENERATED_BINDINGS]
        for name in files:
            path = root/name
            if name not in BUILD_PARTS and not name.endswith('.log') and path.is_file():
                selected.append(path)
    return iter(sorted(selected))


def write_service_archive(repo, services, output):
    selected = set(services)
    for service in selected:
        if Path(service).name != service or not (repo/'src/services'/service).is_dir():
            raise ValueError('Unknown service: '+service)
    with tarfile.open(output, 'w:gz') as archive:
        for path in source_paths(repo):
            relative = path.relative_to(repo/'src')
            if len(relative.parts) >= 3 and relative.parts[0] == 'services' and relative.parts[1] in selected:
                archive.add(path, arcname=relative.as_posix(), recursive=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('services', nargs='+')
    args = parser.parse_args()
    write_service_archive(args.repo, args.services, args.out)


if __name__ == '__main__':
    main()
