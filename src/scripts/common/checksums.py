"""Verify a SHA-256 file list relative to a supplied directory."""
import argparse
import hashlib
from pathlib import Path


def file_digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_files(root, manifest, required=()):
    root = root.resolve()
    entries = manifest.read_text().splitlines()
    if not entries:
        raise ValueError(f"Empty checksum manifest {manifest}")
    names = set()
    for entry in entries:
        digest, name = entry.split(None, 1)
        if name in names:
            raise ValueError(f"Duplicate checksum entry: {name}")
        names.add(name)
        path = (root / name).resolve()
        if root not in path.parents:
            raise ValueError(f"Path escapes checksum directory: {name}")
        if file_digest(path) != digest:
            raise ValueError(f"File checksum mismatch: {name}")
    if missing := set(required) - names:
        raise ValueError("Missing checksum entries: " + ", ".join(sorted(missing)))
    return len(entries)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    try:
        print(f"Verified {verify_files(args.directory, args.manifest)} files")
    except (OSError, ValueError) as error:
        parser.exit(1, str(error) + "\n")
