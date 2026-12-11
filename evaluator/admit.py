#!/usr/bin/env python3
"""Offline admission into a new directory. Reference data never enters the tool bundle."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

from validate_run_bundle import validate_bundle

PENDING = ['architectural oracle has not passed']
CONTEXT = ['runId', 'scenarioId', 'seed', 'topologyVersion', 'workloadVersion', 'benchmarkVersion', 'executionMode']


def hashes(root):
    files = {}
    for p in sorted(root.rglob('*')):
        if p.is_symlink():
            raise ValueError('symlink in admission inputs: '+str(p))
        if p.is_file() and '__pycache__' not in p.parts:
            files[str(p.relative_to(root))] = hashlib.sha256(p.read_bytes()).hexdigest()
    return files


def verify_receipt(directory):
    receipt = json.loads((directory/'admission.json').read_text())
    if receipt['admittedArtifacts'] != hashes(directory/'bundle'):
        raise ValueError('admitted bundle changed after oracle admission')
    errors = validate_bundle(directory/'bundle')
    if errors:
        raise ValueError('; '.join(errors))
    return receipt


def check_package(directory):
    version = json.loads((directory/'version.json').read_text())
    actual = hashes(directory)
    actual.pop('version.json')
    if version['files'] != actual:
        raise ValueError('package contents do not match version manifest: '+str(directory))


def source_contents(path):
    # Separate exports may have different gzip/tar timestamps. Compare actual
    # named source bytes; receipts still retain the exact archive checksums.
    with tarfile.open(path) as archive:
        contents = {}
        for member in archive.getmembers():
            if member.isfile():
                if member.name in contents:
                    raise ValueError('duplicate source archive member')
                contents[member.name] = hashlib.sha256(archive.extractfile(member).read()).hexdigest()
        return contents


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify', type=Path)
    parser.add_argument('--bundle', type=Path)
    parser.add_argument('--evidence', type=Path, help='Hybrid capture supplying traces for static admission')
    parser.add_argument('--operator', type=Path)
    parser.add_argument('--reference-pack', type=Path)
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    if args.verify:
        verify_receipt(args.verify)
        print('Admission receipt and bundle verified')
        return 0
    if any(x is None for x in [args.bundle, args.operator, args.reference_pack, args.out]):
        parser.error('--bundle, --operator, --reference-pack and --out are required')
    evidence = args.evidence or args.bundle
    check_package(args.reference_pack)
    check_package(Path(__file__).parent)
    for bundle in {args.bundle, evidence}:
        errors = validate_bundle(bundle)
        if errors:
            raise ValueError('; '.join(errors))
        manifest = json.loads((bundle/'manifest.json').read_text())
        if manifest['runStatus'] != 'invalid' or manifest['invalidReasons'] != PENDING:
            raise ValueError('only complete captures pending admission can be admitted')
    manifest = json.loads((args.bundle/'manifest.json').read_text())
    observed = json.loads((evidence/'manifest.json').read_text())
    if any(manifest.get(k) != observed.get(k) for k in CONTEXT):
        raise ValueError('oracle evidence belongs to a different run/source/configuration')
    # Static source/contracts must be identical to those accompanying runtime evidence.
    lookup = {a['path']: a['sha256'] for a in observed['artifacts']}
    for item in manifest['artifacts']:
        if item['kind'] == 'source' and source_contents(args.bundle/item['path']) != source_contents(evidence/item['path']):
            raise ValueError('source differs from oracle evidence')
        if item['kind'] == 'contracts' and lookup.get(item['path']) != item['sha256']:
            raise ValueError('source/contracts differ from oracle evidence')
    provenance = json.loads((args.operator/'provenance.json').read_text())
    if manifest['benchmarkVersion'] != 'sha256:'+provenance['sourceHash']:
        raise ValueError('operator source identity mismatch')
    context = dict(line.split('=', 1) for line in (args.operator/'run.env').read_text().splitlines() if '=' in line)
    expected_context = {'RUN_ID': manifest['runId'], 'SCENARIO_ID': manifest['scenarioId'],
                        'SEED': str(manifest['seed']), 'TOPOLOGY_VERSION': manifest['topologyVersion'],
                        'WORKLOAD_VERSION': manifest['workloadVersion'], 'SCENARIO_OK': '1'}
    if any(context.get(k) != v for k, v in expected_context.items()):
        raise ValueError('operator workload did not pass for this run')
    inputs = {'capture': hashes(args.bundle), 'evidence': hashes(evidence),
              'operator': hashes(args.operator), 'reference': hashes(args.reference_pack)}
    args.out.mkdir(parents=True, exist_ok=False)
    env = {**os.environ, 'TOPOLOGY_VERSION': manifest['topologyVersion'], 'PYTHONDONTWRITEBYTECODE': '1'}
    cmd = [sys.executable, str(args.reference_pack/'runtime_oracle.py'), '--id', manifest['scenarioId'],
           '--seed', str(manifest['seed']), '--run-id', manifest['runId'], '--summary', str(args.operator/'summary.json'),
           '--traces', str(evidence/'telemetry/traces.json'), '--report', str(args.out/'oracle.json')]
    if manifest.get('executionMode') == 'quick':
        cmd.append('--quick')
    with (args.out/'oracle.log').open('w') as log:
        subprocess.run(cmd, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)
    if inputs != {'capture': hashes(args.bundle), 'evidence': hashes(evidence),
                  'operator': hashes(args.operator), 'reference': hashes(args.reference_pack)}:
        raise ValueError('admission input changed during oracle execution')
    shutil.copytree(args.bundle, args.out/'bundle')
    manifest.update(runStatus='valid', invalidReasons=[])
    (args.out/'bundle/manifest.json').write_text(json.dumps(manifest, indent=2)+'\n')
    receipt = {'formatVersion': 1, 'runId': manifest['runId'], 'result': 'passed',
               'inputs': inputs, 'evaluatorFiles': hashes(Path(__file__).parent),
               'admittedArtifacts': hashes(args.out/'bundle')}
    (args.out/'admission.json').write_text(json.dumps(receipt, indent=2)+'\n')
    verify_receipt(args.out)
    print('Admitted bundle: '+str(args.out/'bundle'))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
