"""Import the two exact images authorized for a fenced review replacement."""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path
from typing import cast

from scripts.deploy.images.measure_image import PLATFORMS
from scripts.deploy.images.metadata import (
    image_reference,
    measurement,
    record,
    source_sha,
)
from scripts.deploy.review.artifact import validate as validate_web_receipt
from scripts.deploy.review.runtime.operations import (
    CAPACITY,
    HOST_STATE,
    RETENTION,
    HostOperations,
)
from scripts.deploy.review.runtime.recovery.supersession import (
    admit_supersession,
    inspect_held_writers,
)
from scripts.deploy.review.state import (
    DeploymentLock,
    atomic_json,
    private_directory,
    private_json,
)


def check_inodes(root: Path, incoming: int) -> None:
    filesystem = os.statvfs(root)
    free = filesystem.f_favail - 2 * incoming
    if (filesystem.f_files <= 0 or free < 100_000
            or 100 * (filesystem.f_files - free) >= 85 * filesystem.f_files):
        raise ValueError('review-import-inode-capacity-exhausted')


def import_replacement_images(operations: HostOperations) -> None:
    operations.lock.validate()
    state = operations.attempt.state()
    if (state['phase'], state['status']) != ('PRECHECK', 'active'):
        raise ValueError('review-import-requires-precheck')
    operations.verify_tools()
    # The root-owned authorization binds the hashes of the full replacement
    # manifest and independent evidence before selecting either image receipt.
    held = admit_supersession(operations)
    if held is None:
        raise ValueError('review-import-requires-authorized-supersession')
    verify_import_fence(held)
    inspect_held_writers(held)
    if os.environ.get('DOCKER_HOST') and os.environ.get('DOCKER_CONTEXT'):
        raise ValueError('ambiguous-docker-endpoint')
    endpoint = os.environ.get('DOCKER_HOST') or operations.docker(
        'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}',
    ).decode().strip()
    if (not sys.platform.startswith('linux')
            or endpoint not in {'unix:///var/run/docker.sock', 'unix:///run/docker.sock'}
            or operations.docker('version', '--format', '{{.Server.Os}}/{{.Server.Arch}}')
            .decode().strip() != 'linux/amd64'):
        raise ValueError('local-linux-docker-daemon-required')
    root = Path(operations.docker('info', '--format', '{{.DockerRootDir}}').decode().strip())
    if not root.is_absolute() or root.resolve(strict=True) != root or not root.is_dir():
        raise ValueError('canonical-docker-root-required')
    private_directory(RETENTION)
    for receipt in replacement_receipts(operations.attempt.manifest()):
        reference = cast(str, receipt['reference'])
        image_id = cast(str, receipt['imageId'])
        sha = cast(str, receipt['sha'])
        size = measurement(receipt['measurement'])
        target = RETENTION / f'sotto-review-import-{sha}-{reference.rsplit(":", 1)[1]}.json'
        protection = {
            'protected_images': [image_id], 'release_sha': sha, 'image_ref': reference,
            'expanded_bytes': size['expanded_bytes'], 'compressed_bytes': size['compressed_bytes'],
            'layer_file_count': size['layer_file_count'],
        }
        retained = None
        if target.exists() or target.is_symlink():
            retained = private_json(target)
            if retained not in ({**protection, 'state': 'pending'},
                                {**protection, 'state': 'verified'}):
                raise ValueError('review-import-protection-conflict')
        existing = image_id in operations.docker(
            'image', 'ls', '--all', '--quiet', '--no-trunc',
        ).decode().splitlines()
        if not existing and retained == {**protection, 'state': 'verified'}:
            raise ValueError('verified-review-import-image-is-missing')
        if not existing:
            operations.command([
                sys.executable, CAPACITY, 'before-import', '--docker-root', str(root),
                '--image-bytes', str(size['expanded_bytes']),
                '--transfer-bytes', str(size['compressed_bytes']),
            ])
            check_inodes(root, size['layer_file_count'])
            verify_import_fence(held)
            atomic_json(target, {**protection, 'state': 'pending'})
            operations.docker('pull', '--platform', 'linux/amd64', reference, timeout=None)
        operations.verify_image(receipt, require_import=False)
        operations.command([sys.executable, CAPACITY, 'before-switch', '--docker-root', str(root)])
        check_inodes(root, 0)
        verify_import_fence(held)
        if retained != {**protection, 'state': 'verified'}:
            atomic_json(target, {**protection, 'state': 'verified'})


def verify_import_fence(held: HostOperations) -> None:
    held.verify_fence()
    other_marker = HOST_STATE.parent / 'sotto-deploy' / 'unresolved.json'
    if other_marker.exists() or other_marker.is_symlink():
        raise ValueError('existing-unresolved-production-deployment')


def replacement_receipts(
    manifest: dict[str, object], *, platform: str = PLATFORMS[0],
) -> tuple[dict[str, object], dict[str, object]]:
    """Validate both authorized pulls before creating any protection records."""
    identities = record(manifest['runIdentities'], 'image workflow identities')
    source = record(identities['source'], 'source workflow identity')
    worker = record(manifest['finalWorker'], 'replacement worker receipt')
    web = record(manifest['finalWeb'], 'replacement web receipt')
    sha = source_sha(worker['sha'])
    reference = image_reference('workers', str(worker['reference']))
    production = record(identities['production'], 'production workflow identity')
    review = record(identities['review'], 'review workflow identity')
    if (worker['imageId'] != reference.split('@', 1)[1]
            or worker['revision'] != sha
            or platform not in PLATFORMS or worker['platform'] != platform
            or worker['provenance'] != {**production, 'sourceRunId': source['runId']}):
        raise ValueError('worker-image-receipt-differs-from-admitted-build')
    measurement(worker['measurement'])
    validate_web_receipt(
        web, sha, cast(str, web['reference']),
        {**review, 'sourceRunId': source['runId']},
        platform=platform,
    )
    return worker, web


def main() -> None:
    from scripts.deploy.review.runtime.controller import (
        CANONICAL_LOCK,
        canonical_attempt,
    )

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--attempt', type=Path, required=True)
    arguments = parser.parse_args()
    os.umask(0o077)
    attempt = canonical_attempt(arguments.attempt, CANONICAL_LOCK)
    lock = DeploymentLock(CANONICAL_LOCK)
    try:
        import_replacement_images(HostOperations(attempt, lock))
        print('Replacement images verified')
    finally:
        lock.close()


if __name__ == '__main__':
    main()
