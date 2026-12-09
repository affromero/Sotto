"""Authorize a new runtime attempt against exact held App Review evidence."""

from __future__ import annotations

import json
import os
import re
import stat
from uuid import UUID
from hashlib import sha256
from pathlib import Path
from typing import TYPE_CHECKING

from scripts.deploy.images.metadata import digest, record, source_sha
from scripts.deploy.review.build_observer import bounded_bytes
from scripts.deploy.review.runtime.recovery.workload import RECOVERY_ROOT, file_sha
from scripts.deploy.review.runtime.release.migrations import (
    migration_inventory,
    validate_review_stage_change,
)
from scripts.deploy.review.state import (
    Attempt,
    atomic_json,
    checksum,
    private_json,
    runtime_only_successor,
    sync_directory,
)
from scripts.deploy.review.topology import PROJECT, rows

if TYPE_CHECKING:
    from scripts.deploy.review.runtime.operations import HostOperations


RETAINED_FILES = (
    'supervisor.json',
    'backups.json',
    'candidate-web.json',
    'candidate-workers.json',
    'retention-begin.json',
    'inherited-provider-checkpoint.json',
    'failed-class-retry-admission.json',
    'workload-checkpoint-before-reattempt.json',
    'workload-checkpoint.json',
    'settled-rejected-delivery-result.json',
)


def verify_recovery_marker(attempt: Attempt, marker: Path) -> None:
    """Reject a superseded attempt before starting or signaling an owner."""
    state = attempt.state()
    if state['status'] == 'complete' or state['phase'] in (
        'PRECHECK', 'ADMITTED', 'PREPARED',
    ):
        return
    try:
        attempt.verify_marker(marker)
    except FileNotFoundError as error:
        raise ValueError('fenced-review-recovery-marker-required') from error


def read_authorization(source: str) -> dict[str, object]:
    directory = RECOVERY_ROOT / source_sha(source)
    for path in (directory, *directory.parents):
        metadata = path.lstat()
        if (metadata.st_uid != 0 or not stat.S_ISDIR(metadata.st_mode)
                or metadata.st_mode & 0o022):
            raise ValueError('protected-supersession-authorization-required')
    path = directory / 'image-supersession.json'
    metadata = path.lstat()
    if (metadata.st_uid != 0 or not stat.S_ISREG(metadata.st_mode)
            or metadata.st_mode & 0o022):
        raise ValueError('protected-supersession-authorization-required')
    return record(json.loads(bounded_bytes(path)), 'authorized supersession')


def admit_supersession(operations: HostOperations) -> HostOperations | None:
    from scripts.deploy.review.runtime.operations import HostOperations

    manifest = operations.attempt.manifest()
    if 'supersedes' not in manifest:
        return None
    operations.lock.validate()
    attempt = operations.attempt
    held = attempt.superseded_attempt()
    previous = held.manifest()
    source = source_sha(manifest['source'])
    held_source = source_sha(manifest.get('supersessionHeldSource'))
    authorization = read_authorization(source)
    retained = record(authorization.get('retainedFiles'), 'retained files')
    if authorization != {
        'version': 1,
        'source': source,
        'attemptDirectory': str(attempt.directory),
        'manifestSha256': attempt.manifest_hash,
        'evidenceSha256': attempt.evidence_hash,
        'held': manifest['supersedes'],
        'heldSource': held_source,
        'retainedFiles': retained,
    } or type(authorization['version']) is not int:
        raise ValueError('supersession-authorization-binding-changed')
    if set(retained) != set(RETAINED_FILES):
        raise ValueError('exact-supersession-history-required')
    if checksum(retained) != digest(
        manifest.get('supersessionHistorySha256'), 'held history',
    ):
        raise ValueError('supersession-history-binding-changed')
    for name in RETAINED_FILES:
        path = held.directory / name
        private_json(path)
        if file_sha(path) != digest(retained[name], name):
            raise ValueError('retained-supersession-history-changed')
    if any(manifest[key] != previous[key] for key in (
        'initialStage', 'topology', 'runtimePolicy', 'runtimeUid', 'runtimeGid',
        'originalQueues', 'queueTransition',
    )):
        raise ValueError('supersession-runtime-policy-changed')
    verify_retained_failures(held, manifest, previous)
    old_worker = record(previous['finalWorker'], 'held worker')
    new_worker = record(manifest['finalWorker'], 'replacement worker')
    runtime_source = source_sha(new_worker['sha'])
    if runtime_source == source_sha(old_worker['sha']):
        raise ValueError('new-same-source-supersession-images-required')
    for role in ('finalWeb', 'finalWorker'):
        old = record(previous[role], 'held runtime image')
        new = record(manifest[role], 'replacement runtime image')
        if (source_sha(new['sha']) != runtime_source
                or new['imageId'] == old['imageId']):
            raise ValueError('new-same-source-supersession-images-required')
    old_runtime = record(old_worker['runtime'], 'held worker runtime')
    new_runtime = record(new_worker['runtime'], 'replacement worker runtime')
    if new_runtime['queueNames'] != old_runtime['queueNames']:
        raise ValueError('supersession-queues-changed')
    stages = rows(manifest['stages'], 'replacement migration stage')
    prior_stages = rows(previous['stages'], 'held migration stage')
    if len(stages) != 1 or len(prior_stages) != 1:
        raise ValueError('supersession-migrations-changed')
    prior_raw = record(prior_stages[0]['migrations'], 'held migration SQL')
    cand_raw = record(stages[0]['migrations'], 'replacement migration SQL')
    prior_inv = migration_inventory(prior_stages[0])
    cand_inv = migration_inventory(stages[0])
    if (not prior_inv or len(prior_inv) != len(prior_raw)
            or len(cand_inv) != len(cand_raw)):
        raise ValueError('supersession-migrations-changed')
    if runtime_only_successor(manifest):
        if cand_inv != prior_inv:
            raise ValueError('supersession-migrations-changed')
    else:
        if not prior_inv.items() < cand_inv.items():
            raise ValueError('supersession-migrations-changed')
        added = sorted(cand_inv.keys() - prior_inv.keys())
        if added[0] <= max(prior_inv):
            raise ValueError('supersession-migrations-changed')
        try:
            validate_review_stage_change(
                prior_stages[0], stages[0], unchanged=False,
            )
        except ValueError as error:
            raise ValueError('supersession-migrations-changed') from error
    operations.lock.validate()
    current = HostOperations(held, operations.lock)
    current.root = RECOVERY_ROOT / held_source / 'source'
    return current


def verify_retained_failures(
    held: Attempt, manifest: dict[str, object], previous: dict[str, object],
) -> None:
    """Preserve the settled rejected delivery without admitting another replay."""
    if any(key in manifest for key in (
        'recoverAssessmentExecution', 'retainedRejectedAssessmentFailure',
    )) or any(
        manifest.get(key) != previous.get(key)
        for key in ('retainedAssessmentFailure', 'retainedStitchingFailure')
    ):
        raise ValueError('supersession-retained-failure-policy-changed')
    rejected = record(
        previous['retainedRejectedAssessmentFailure'],
        'held rejected assessment',
    )
    result = private_json(
        held.directory / 'settled-rejected-delivery-result.json',
    )
    if (result.get('completed') is not True
            or result.get('id') != rejected['id']
            or result.get('fingerprint') != rejected['fingerprint']):
        raise ValueError('held-rejected-delivery-not-settled')
    admitted = rows(
        previous.get('retainedSettledInteractionFailures', []),
        'held settled interactions',
    )
    expected = [
        *admitted,
        {'id': rejected['id'], 'version': 6,
         'fingerprint': rejected['fingerprint']},
    ]
    current = rows(
        manifest.get('retainedSettledInteractionFailures'),
        'replacement settled interactions',
    )
    if (len({item['id'] for item in expected}) != len(expected)
            or sorted(map(checksum, current)) != sorted(map(checksum, expected))):
        raise ValueError('supersession-retained-failure-set-changed')


def inspect_held_writers(
    current: HostOperations, *, fence_owner: HostOperations | None = None,
) -> dict[str, dict[str, object]]:
    """Prove that the authorized containers are the current fenced writers."""
    from scripts.deploy.review.runtime import services
    from scripts.deploy.review.runtime.controller import process_identity
    from scripts.deploy.review.runtime.inventory.stopped_writer import (
        capture_running_writer,
    )

    owner = fence_owner or current
    if current.lock is not owner.lock:
        raise ValueError('shared-supersession-lock-required')
    current.lock.validate()
    supervisor = private_json(current.attempt.directory / 'supervisor.json')
    pid = supervisor.get('pid')
    if (type(pid) is not int or pid <= 1 or supervisor.get('status') != 'held'
            or supervisor.get('manifestSha256') != current.attempt.manifest_hash):
        raise ValueError('exact-held-review-supervisor-required')
    try:
        process = process_identity(pid)
    except FileNotFoundError:
        pass
    else:
        if process['startTicks'] == supervisor.get('startTicks'):
            raise ValueError('held-review-supervisor-still-running')
    current.verify_tools()
    owner.verify_fence()
    current.verify_egress()
    current.verify_images(require_imports=False, final_only=True)
    current.verify_storage()
    writers: dict[str, dict[str, object]] = {}
    for role in ('web', 'workers'):
        binding = private_json(
            current.attempt.directory / f'candidate-{role}.json',
        )
        identity = services.verify_candidate(current, role)
        observed = current.inspect(identity)
        if len(observed) != 1 or identity != binding.get('id'):
            raise ValueError('exact-held-review-writer-required')
        writers[role] = capture_running_writer(observed[0], binding, role=role)
    if writers['web']['id'] == writers['workers']['id']:
        raise ValueError('distinct-held-review-writers-required')
    owner.verify_fence()
    return writers


def cancelled_workload_baseline(
    operations: HostOperations,
) -> dict[str, object] | None:
    """Bind any new workload to the exact cancelled synthetic course."""
    held = admit_supersession(operations)
    if held is None:
        return None
    baseline = record(operations.manifest['supersessionCourse'], 'synthetic course')
    if set(baseline) != {'profileId', 'courseId', 'classId', 'operationId'} or any(
        not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', value)
        for value in baseline.values()
    ):
        raise ValueError('exact-cancelled-synthetic-course-required')
    if str(UUID(str(baseline['operationId']))) != baseline['operationId']:
        raise ValueError('exact-cancelled-synthetic-operation-required')
    directory = held.attempt.directory
    original = private_json(directory / 'failed-class-retry-admission.json')
    checkpoint = private_json(directory / 'workload-checkpoint.json')
    latest = [
        row for row in rows(checkpoint['profiles'], 'held workload profiles')
        if row.get('profileId') == baseline['profileId']
    ]
    if (len(latest) != 1
            or any(latest[0].get(key) != baseline[key]
                   for key in ('profileId', 'operationId', 'courseId'))
            or any(original.get(key) != baseline[key]
                   for key in ('profileId', 'courseId'))
            or original['operationId'] == baseline['operationId']
            or original['classId'] == baseline['classId']
            or latest[0].get('classId') not in (None, baseline['classId'])
            or latest[0].get('cancelled') is not True
            or latest[0].get('cancelIntent') is not True
            or latest[0].get('verified') is not False
            or latest[0].get('recordingId') is not None):
        raise ValueError('cancelled-synthetic-workload-evidence-changed')
    return {
        **baseline,
        'retiredOperationId': original['operationId'],
        'retiredClassId': original['classId'],
    }


def verify_held_image_protection(
    previous: HostOperations, held: HostOperations, retention: Path,
) -> None:
    """Keep the failed attempt's exact protection for both older revisions."""
    directory = held.attempt.directory
    saved = private_json(directory / 'retention-begin.json')
    live = private_json(retention / f'{PROJECT}-attempt-{directory.name}.json')
    images = live.get('protected_images')
    required = {
        digest(record(item.manifest[role], role)['imageId'], role, 'sha256:')
        for item in (previous, held)
        for role in ('finalWeb', 'finalWorker')
    }
    if live != saved.get('record') or not isinstance(images, list) or any(
        identity not in images for identity in required
    ):
        raise ValueError('held-supersession-image-protection-changed')


def transfer_supersession_fence(
    operations: HostOperations, held: HostOperations, marker: Path,
) -> None:
    """Keep Caddy fenced while changing only the owner of its recovery."""
    if operations.lock is not held.lock:
        raise ValueError('shared-supersession-lock-required')
    attempt = operations.attempt
    if private_json(marker).get('attemptDirectory') == str(attempt.directory):
        attempt.verify_marker(marker)
        writers = inspect_held_writers(held, fence_owner=operations)
    else:
        writers = inspect_held_writers(held)
    receipt = attempt.directory / 'supersession-writers.json'
    binding = {
        'held': attempt.manifest()['supersedes'],
        'replacementManifestSha256': attempt.manifest_hash,
        'replacementEvidenceSha256': attempt.evidence_hash,
        'writers': writers,
    }
    if not receipt.exists() and not receipt.is_symlink():
        held.attempt.verify_marker(marker)
        atomic_json(receipt, binding)
    if private_json(receipt) != binding:
        raise ValueError('held-supersession-writers-changed')
    original = held.attempt.directory / 'original-caddy.conf'
    saved = bounded_bytes(original, private=True)
    files = record(attempt.manifest()['originalFiles'], 'replacement files')
    if sha256(saved).hexdigest() != digest(
        files['caddyFragment'], 'original Caddy fragment',
    ):
        raise ValueError('supersession-original-caddy-changed')
    retained = attempt.directory / 'original-caddy.conf'
    if not retained.exists() and not retained.is_symlink():
        os.link(original, retained, follow_symlinks=False)
    sync_directory(retained.parent)
    if bounded_bytes(retained, private=True) != saved:
        raise ValueError('supersession-retained-caddy-changed')
    verified = admit_supersession(operations)
    if (verified is None or verified.attempt.directory != held.attempt.directory
            or verified.root != held.root):
        raise ValueError('supersession-authorization-changed-before-transfer')
    attempt.transfer_held_marker(marker, operations.lock)
    operations.verify_fence()
