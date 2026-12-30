"""Admit an exact CI-tested revision, then validate one signed Sotto IPA."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
from pathlib import Path

REPO = 'affromero/Sotto'
TEAM = '2HVQQ4W769'
BUNDLE = 'fm.sotto.app'
DOMAINS = 'com.apple.developer.associated-domains'


def github(path: str) -> dict:
    return json.loads(subprocess.check_output(['gh', 'api', f'repos/{REPO}/{path}']))


def check_revision(sha: str) -> None:
    if not re.fullmatch('[0-9a-f]{40}', sha) or github('commits/main')['sha'] != sha:
        raise SystemExit('Expected the current main commit')
    for workflow, job in (
        ('ci.yml', 'ci / Lint, Type Check, Test & Build'),
        ('release-surfaces-ci.yml', 'ios'),
    ):
        runs = github(
            f'actions/workflows/{workflow}/runs?branch=main&head_sha={sha}&per_page=100'
        )['workflow_runs']
        run = next((r for r in runs if (
            r['head_sha'] == sha and r['head_branch'] == 'main'
            and r['head_repository']['full_name'] == REPO
            and r['path'] == f'.github/workflows/{workflow}'
            and r['event'] in ('push', 'workflow_dispatch')
        )), None)
        if not run or run['status'] != 'completed' or run['conclusion'] != 'success':
            raise SystemExit(f'Missing successful {workflow} at {sha}')
        jobs = github(f"actions/runs/{run['id']}/jobs?per_page=100")['jobs']
        if not any(row['name'] == job and row['head_sha'] == sha
                   and row['conclusion'] == 'success' for row in jobs):
            raise SystemExit(f'Missing successful {job} at {sha}')
        print(f"Verified {job} in run {run['id']}")


def check_app(app: Path, version: str, build: str) -> None:
    info = plistlib.loads((app / 'Info.plist').read_bytes())
    if (info['CFBundleIdentifier'], info['CFBundleShortVersionString'],
            info['CFBundleVersion']) != (BUNDLE, version, build):
        raise SystemExit('Wrong app identifier, marketing version or build')
    if sorted(info['UIDeviceFamily']) != [1, 2] or info['ITSAppUsesNonExemptEncryption'] is not False:
        raise SystemExit('Check device families and encryption declaration')


def check_signing(entitlements: dict, domains: list[str]) -> None:
    if (entitlements.get('application-identifier') != f'{TEAM}.{BUNDLE}'
            or entitlements.get('com.apple.developer.team-identifier') != TEAM
            or entitlements.get('get-task-allow', False) is not False
            or entitlements.get('beta-reports-active') is not True
            or not domains or sorted(entitlements.get(DOMAINS, [])) != sorted(domains)):
        raise SystemExit('Unexpected App Store signing entitlements')


def apple_tool(directory: Path, command: list[str]) -> None:
    # Do not send Xcode distribution logs, request headers or key paths to CI.
    result = subprocess.run(command, cwd=directory, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True)
    if result.returncode:
        for line in result.stdout.splitlines():
            if re.search(r'error:|ITMS-\d+|^ERROR|^error ', line, re.I):
                if not re.search(r'authkey|bearer|token|private key|password|issuer', line, re.I):
                    print(line[:350])
        raise SystemExit(f'{command[0]} failed with exit code {result.returncode}')


def distribute(directory: Path, archive: Path, upload: bool) -> None:
    version, build = os.environ['RELEASE_VERSION'], os.environ['RELEASE_BUILD']
    check_app(archive / 'Products/Applications/Sotto.app', version, build)
    domains = plistlib.loads(Path('apps/ios/Sotto.entitlements').read_bytes())[DOMAINS]
    key_id = os.environ.pop('ASC_API_KEY_ID')
    issuer = os.environ.pop('ASC_ISSUER_ID')
    key = os.environ.pop('ASC_API_KEY_P8').strip().replace('\\n', '\n').encode()
    if not re.fullmatch('[A-Z0-9]{10}', key_id) or not re.fullmatch('[a-fA-F0-9-]{36}', issuer):
        raise SystemExit('Missing or malformed App Store Connect credentials')
    if not key.startswith(b'-----BEGIN'):
        key = base64.b64decode(b''.join(key.split()), validate=True)
    private = directory / 'private_keys'
    private.mkdir(mode=0o700)
    path = private / f'AuthKey_{key_id}.p8'
    path.write_bytes(key.strip() + b'\n')
    options = directory / 'ExportOptions.plist'
    options.write_bytes(plistlib.dumps({
        'method': 'app-store-connect', 'destination': 'export',
        'teamID': TEAM, 'signingStyle': 'automatic',
        'manageAppVersionAndBuildNumber': False,
    }))
    export = directory / 'export'
    apple_tool(directory, [
        'xcodebuild', '-exportArchive', '-archivePath', str(archive),
        '-exportOptionsPlist', str(options), '-exportPath', str(export),
        '-allowProvisioningUpdates', '-authenticationKeyIssuerID', issuer,
        '-authenticationKeyID', key_id, '-authenticationKeyPath', str(path),
    ])
    ipa, = export.glob('*.ipa')
    unpacked = directory / 'unpacked'
    subprocess.run(['ditto', '-x', '-k', ipa, unpacked], check=True)
    app, = (unpacked / 'Payload').glob('*.app')
    check_app(app, version, build)
    subprocess.run(['codesign', '--verify', '--deep', '--strict', app], check=True)
    identity = subprocess.check_output(
        ['codesign', '-dv', '--verbose=4', app], stderr=subprocess.STDOUT)
    if b'Authority=Apple Distribution:' not in identity:
        raise SystemExit('Expected an Apple Distribution signature')
    signed = subprocess.check_output(['codesign', '-d', '--entitlements', '-', '--xml', app])
    check_signing(plistlib.loads(signed), domains)
    print(f'Verified {BUNDLE} {version} ({build}), SHA-256 {hashlib.sha256(ipa.read_bytes()).hexdigest()}')
    args = ['-f', str(ipa), '-t', 'ios', '--apiKey', key_id, '--apiIssuer', issuer]
    apple_tool(directory, ['xcrun', 'altool', '--validate-app', *args])
    print('App Store validation passed')
    if upload:
        apple_tool(directory, ['xcrun', 'altool', '--upload-app', *args])
        print('Uploaded to App Store Connect')


if __name__ == '__main__':
    if sys.argv[1:] == ['check']:
        check_revision(os.environ['GITHUB_SHA'])
    elif sys.argv[1:] == ['distribute']:
        os.umask(0o077)
        root = Path(os.environ['RUNNER_TEMP'])
        work = root / 'Sotto-distribution'
        work.mkdir(mode=0o700)
        try:
            distribute(work, root / 'Sotto.xcarchive', os.environ['UPLOAD'] == 'true')
        finally:
            shutil.rmtree(work)
    else:
        raise SystemExit('Expected check or distribute')
