"""Admit an exact CI-tested revision, then validate one signed Sotto IPA."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import plistlib
import re
import secrets
import shlex
import shutil
import subprocess
import sys
from contextlib import ExitStack
from datetime import UTC, datetime
from pathlib import Path

REPO = 'affromero/Sotto'
TEAM = '2HVQQ4W769'
BUNDLE = 'fm.sotto.app'
DOMAINS = 'com.apple.developer.associated-domains'


def github(path: str) -> dict[str, object]:
    result = json.loads(
        subprocess.check_output(['gh', 'api', f'repos/{REPO}/{path}'])
    )
    if not isinstance(result, dict):
        raise SystemExit('Unexpected GitHub response')
    return result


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
        if not isinstance(runs, list):
            raise SystemExit('Expected a list of workflow runs')
        run = next((r for r in runs if (
            r['head_sha'] == sha and r['head_branch'] == 'main'
            and r['head_repository']['full_name'] == REPO
            and r['path'] == f'.github/workflows/{workflow}'
            and r['event'] in ('push', 'workflow_dispatch')
        )), None)
        if not run or run['status'] != 'completed' or run['conclusion'] != 'success':
            raise SystemExit(f'Missing successful {workflow} at {sha}')
        jobs = github(f"actions/runs/{run['id']}/jobs?per_page=100")['jobs']
        if not isinstance(jobs, list):
            raise SystemExit('Expected a list of workflow jobs')
        if not any(row['name'] == job and row['head_sha'] == sha
                   and row['conclusion'] == 'success' for row in jobs):
            raise SystemExit(f'Missing successful {job} at {sha}')
        print(f"Verified {job} in run {run['id']}")


def check_device_sdk(name: object) -> None:
    sdk = re.fullmatch(r'iphoneos([0-9]+)\.[0-9]+(?:\.[0-9]+)?', str(name))
    if sdk is None or int(sdk[1]) < 27:
        raise SystemExit(f'Expected the iOS 27 device SDK or later, got {name!r}')


def archive_app(archive: Path) -> None:
    subprocess.run(['xcodebuild', '-version'], check=True)
    sdk = subprocess.check_output(
        ['xcrun', '--sdk', 'iphoneos', '--show-sdk-version'], text=True
    ).strip()
    check_device_sdk(f'iphoneos{sdk}')
    subprocess.run(
        [
            'xcodebuild', '-quiet', 'archive',
            '-project', 'apps/ios/Sotto.xcodeproj',
            '-scheme', 'Sotto',
            '-configuration', 'Release',
            '-destination', 'generic/platform=iOS',
            '-archivePath', str(archive),
            'CODE_SIGNING_ALLOWED=NO',
        ],
        check=True,
    )
    app = archive / 'Products/Applications/Sotto.app'
    info = plistlib.loads((app / 'Info.plist').read_bytes())
    check_device_sdk(info.get('DTSDKName'))
    print(
        f"Release archive built with {info['DTSDKName']}, "
        f"minimum iOS {info['MinimumOSVersion']}"
    )


def check_app(app: Path, version: str, build: str) -> None:
    info = plistlib.loads((app / 'Info.plist').read_bytes())
    check_device_sdk(info.get('DTSDKName'))
    if (info['CFBundleIdentifier'], info['CFBundleShortVersionString'],
            info['CFBundleVersion']) != (BUNDLE, version, build):
        raise SystemExit('Wrong app identifier, marketing version or build')
    if sorted(info['UIDeviceFamily']) != [1, 2] or info['ITSAppUsesNonExemptEncryption'] is not False:
        raise SystemExit('Check device families and encryption declaration')


def check_signing(
    entitlements: dict[str, object],
    domains: list[str],
    *,
    profile: bool = False,
) -> None:
    # A profile can authorize any domain. The signed app must name each one.
    granted = entitlements.get(DOMAINS, [])
    wildcard = profile and granted in ('*', ['*'])
    exact = isinstance(granted, list) and sorted(granted) == sorted(domains)
    if (
        entitlements.get('application-identifier') != f'{TEAM}.{BUNDLE}'
        or entitlements.get('com.apple.developer.team-identifier') != TEAM
        or entitlements.get('get-task-allow', False) is not False
        or entitlements.get('beta-reports-active') is not True
        or not domains
        or not (wildcard or exact)
    ):
        raise SystemExit('Unexpected App Store signing entitlements')


def signing_tool(*args: str) -> bytes:
    # Keychain commands take sensitive arguments. Never include argv in errors.
    try:
        result = subprocess.run(
            args,
            capture_output=True,
            stdin=subprocess.DEVNULL,
            timeout=60,
            check=False,
        )
    except subprocess.TimeoutExpired:
        raise SystemExit(f'{args[0]} {args[1]} timed out') from None
    if result.returncode:
        raise SystemExit(
            f'{args[0]} {args[1]} failed with exit code {result.returncode}'
        )
    return result.stdout


def app_store_profile(
    directory: Path, profile: Path, domains: list[str]
) -> tuple[str, bytes]:
    roots = directory / 'Apple-roots.pem'
    roots.write_bytes(
        signing_tool(
            'security',
            'find-certificate',
            '-a',
            '-c',
            'Apple Root CA',
            '-p',
            '/System/Library/Keychains/SystemRootCertificates.keychain',
        )
    )
    data = plistlib.loads(
        signing_tool(
            '/usr/bin/openssl',
            'cms',
            '-verify',
            '-inform',
            'DER',
            '-purpose',
            'any',
            '-CAfile',
            str(roots),
            '-in',
            str(profile),
        )
    )
    check_signing(data['Entitlements'], domains, profile=True)
    now = datetime.now(UTC).replace(tzinfo=None)
    uuid = data['UUID']
    if (
        not re.fullmatch(
            r'[\da-fA-F]{8}(?:-[\da-fA-F]{4}){3}-[\da-fA-F]{12}', uuid
        )
        or data['TeamIdentifier'] != [TEAM]
        or data['ApplicationIdentifierPrefix'] != [TEAM]
        or 'iOS' not in data['Platform']
        or data['ExpirationDate'] <= now
        or 'ProvisionedDevices' in data
        or data.get('ProvisionsAllDevices')
        or len(data['DeveloperCertificates']) != 1
    ):
        raise SystemExit('Expected a current Sotto iOS App Store profile')
    return uuid, data['DeveloperCertificates'][0]


def manual_identity(
    directory: Path, domains: list[str], cleanup: ExitStack
) -> tuple[str, str, bytes]:
    package = os.environ.pop('SOTTO_IOS_P12_BASE64', '')
    password = os.environ.pop('SOTTO_IOS_P12_PASSWORD', '')
    provisioning = os.environ.pop('SOTTO_IOS_PROFILE_BASE64', '')
    if not (package and password and provisioning):
        raise SystemExit('Missing manual signing credentials')
    identity = directory / 'identity.p12'
    identity.write_bytes(base64.b64decode(package, validate=True))
    profile = directory / 'Sotto.mobileprovision'
    profile.write_bytes(base64.b64decode(provisioning, validate=True))
    uuid, certificate = app_store_profile(directory, profile, domains)

    keychain = str(directory / 'distribution.keychain-db')
    secret = secrets.token_hex(32)
    search = ('security', 'list-keychains', '-d', 'user')
    previous = shlex.split(signing_tool(*search).decode())
    signing_tool('security', 'create-keychain', '-p', secret, keychain)
    cleanup.callback(signing_tool, 'security', 'delete-keychain', keychain)
    cleanup.callback(signing_tool, *search, '-s', *previous)
    signing_tool('security', 'set-keychain-settings', '-lut', '3600', keychain)
    signing_tool('security', 'unlock-keychain', '-p', secret, keychain)
    signing_tool(
        'security',
        'import',
        str(identity),
        '-k',
        keychain,
        '-f',
        'pkcs12',
        '-P',
        password,
        '-T',
        '/usr/bin/codesign',
        '-T',
        '/usr/bin/security',
    )
    signing_tool(
        'security',
        'set-key-partition-list',
        '-S',
        'apple-tool:,apple:,codesign:',
        '-s',
        '-k',
        secret,
        keychain,
    )
    signing_tool(*search, '-s', keychain, *previous)
    # Xcode uses the certificate's SHA-1 fingerprint as its identity selector.
    selector = (
        hashlib.sha1(certificate, usedforsecurity=False).hexdigest().upper()
    )
    active = signing_tool(
        'security', 'find-identity', '-v', '-p', 'codesigning', keychain
    ).decode()
    if f'{selector} "Apple Distribution:' not in active:
        raise SystemExit(
            'Profile and Apple Distribution identity do not match'
        )

    profiles = (
        Path.home() / 'Library/Developer/Xcode/UserData/Provisioning Profiles'
    )
    profiles.mkdir(parents=True, exist_ok=True)
    installed = profiles / f'{uuid}.mobileprovision'
    with installed.open('xb') as output:
        cleanup.callback(installed.unlink)
        output.write(profile.read_bytes())
    return uuid, selector, certificate


def apple_tool(directory: Path, command: list[str]) -> None:
    # Do not send Xcode distribution logs, request headers or key paths to CI.
    result = subprocess.run(
        command,
        cwd=directory,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        check=False,
    )
    if result.returncode:
        for line in result.stdout.splitlines():
            if re.search(
                r'error:|ITMS-\d+|^ERROR|^error ', line, re.IGNORECASE
            ) and not re.search(
                r'authkey|bearer|token|private key|password|issuer|Apple Distribution:',
                line,
                re.IGNORECASE,
            ):
                print(line[:350])
        raise SystemExit(
            f'{command[0]} failed with exit code {result.returncode}'
        )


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
    export = directory / 'export'
    mode = os.environ.get('IOS_SIGNING', 'automatic')
    settings: dict[str, object] = {
        'method': 'app-store-connect',
        'destination': 'export',
        'teamID': TEAM,
        'signingStyle': mode,
        'manageAppVersionAndBuildNumber': False,
    }
    command = [
        'xcodebuild',
        '-exportArchive',
        '-archivePath',
        str(archive),
        '-exportOptionsPlist',
        str(options),
        '-exportPath',
        str(export),
    ]
    certificate = None
    with ExitStack() as cleanup:
        if mode == 'manual':
            uuid, selector, certificate = manual_identity(
                directory, domains, cleanup
            )
            settings.update(
                signingCertificate=selector,
                provisioningProfiles={BUNDLE: uuid},
            )
        elif mode == 'automatic':
            command.extend(
                [
                    '-allowProvisioningUpdates',
                    '-authenticationKeyIssuerID',
                    issuer,
                    '-authenticationKeyID',
                    key_id,
                    '-authenticationKeyPath',
                    str(path),
                ]
            )
        else:
            raise SystemExit('Unknown iOS signing mode')
        options.write_bytes(plistlib.dumps(settings))
        apple_tool(directory, command)
    (ipa,) = export.glob('*.ipa')
    unpacked = directory / 'unpacked'
    subprocess.run(['ditto', '-x', '-k', ipa, unpacked], check=True)
    (app,) = (unpacked / 'Payload').glob('*.app')
    check_app(app, version, build)
    subprocess.run(
        ['codesign', '--verify', '--deep', '--strict', app], check=True
    )
    identity = subprocess.check_output(
        ['codesign', '-dv', '--verbose=4', app], stderr=subprocess.STDOUT
    )
    if b'Authority=Apple Distribution:' not in identity:
        raise SystemExit('Expected an Apple Distribution signature')
    if certificate is not None:
        prefix = directory / 'leaf'
        signing_tool(
            'codesign', '-d', f'--extract-certificates={prefix}', str(app)
        )
        if (directory / 'leaf0').read_bytes() != certificate or (
            app / 'embedded.mobileprovision'
        ).read_bytes() != (directory / 'Sotto.mobileprovision').read_bytes():
            raise SystemExit(
                'Unexpected IPA certificate or provisioning profile'
            )
        print(
            'Verified manual signing identity and embedded App Store profile'
        )
    signed = subprocess.check_output(
        ['codesign', '-d', '--entitlements', '-', '--xml', app]
    )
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
    elif sys.argv[1:] == ['archive']:
        archive_app(Path(os.environ['RUNNER_TEMP']) / 'Sotto.xcarchive')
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
        raise SystemExit('Expected check, archive or distribute')
