"""Bind compatible post-SQL review tools and a single workload continuation."""

from __future__ import annotations

import hashlib
import json
import re
import stat
import time
from collections.abc import Mapping
from pathlib import Path

from scripts.deploy.images.metadata import digest, record
from scripts.deploy.review.build_observer import bounded_bytes
from scripts.deploy.review.state import Attempt, checksum, private_file, private_json


RECOVERY_ROOT = Path('/var/lib/sotto-review-recovery')
BUDGET_SECONDS = 900
FAILED_CLASS_BUDGET_SECONDS = 2100
READBACK_SECONDS = 360
CHECKPOINT = 'workload-checkpoint.json'
BEFORE = 'workload-checkpoint-before-recovery.json'
CONSUMED = 'workload-recovery-budget.json'
FAILED_CLASS = 'failed-class-retry-admission.json'
MUTABLE_TOOLS = frozenset({
    'scripts/deploy/review/runtime/controller.py',
    'scripts/deploy/review/runtime/operations.py',
    'scripts/deploy/review/runtime/recovery/startup.py',
    'scripts/deploy/review/runtime/recovery/web_memory.py',
    'scripts/deploy/review/runtime/recovery/workload.py',
    'scripts/deploy/review/runtime/release/successor.py',
    'scripts/deploy/review/runtime/workload.ts',
})
ACTIVATION_TOOLS = frozenset({
    'scripts/deploy/review/runtime/channel.ts',
    'scripts/deploy/review/runtime/controller.py',
    'scripts/deploy/review/runtime/recovery/workload.py',
})
BEFORE_ACTIVATION = 'activation-before-activation-recovery.json'
ACTIVATION_SUPERVISOR = 'supervisor-before-activation-recovery.json'


def file_sha(path: Path, *, private: bool = True) -> str:
    return hashlib.sha256(bounded_bytes(path, private=private)).hexdigest()


def reviewed_source(root: Path, attempt: Attempt) -> dict[str, object] | None:
    """Use the root-managed continuation only for its bound post-SQL attempt."""
    if not root.is_relative_to(RECOVERY_ROOT):
        return None
    directory = root.parent
    if (root.name != 'source' or directory.parent != RECOVERY_ROOT
            or not re.fullmatch('[a-f0-9]{40}', directory.name)):
        raise ValueError('exact-review-recovery-source-required')
    for path in (root, directory, RECOVERY_ROOT, *RECOVERY_ROOT.parents):
        mode = path.lstat()
        if mode.st_uid != 0 or not stat.S_ISDIR(mode.st_mode) or mode.st_mode & 0o022:
            raise ValueError('root-owned-review-recovery-source-required')
    scripts = root / 'scripts'
    for entry in (scripts, *scripts.rglob('*')):
        mode = entry.lstat()
        if (mode.st_uid != 0 or mode.st_mode & 0o022
                or not (stat.S_ISDIR(mode.st_mode) or stat.S_ISREG(mode.st_mode))):
            raise ValueError('protected-review-recovery-script-tree-required')
    path = directory / 'authorization.json'
    mode = path.lstat()
    if mode.st_uid != 0 or not stat.S_ISREG(mode.st_mode) or mode.st_mode & 0o022:
        raise ValueError('root-owned-review-recovery-authorization-required')
    authorization = record(json.loads(bounded_bytes(path)), 'reviewed recovery authorization')
    common = {
        'version', 'source', 'attemptDirectory', 'manifestSha256', 'tools',
        'priorToolsSha256', 'failure', 'backupsSha256', 'supervisorSha256',
    }
    if 'activationInspection' in authorization:
        valid_keys = set(authorization) == common | {'activationInspection'}
    elif 'failedClassRetrySha256' in authorization:
        valid_keys = set(authorization) == common | {
            'checkpointSha256', 'failedClassRetrySha256',
        }
    else:
        required = common | {'checkpointSha256', 'storageRecoverySha256', 'stitchRetrySha256'}
        valid_keys = required <= set(authorization) <= required | {'webMemory', 'startup'}
    if (not valid_keys or type(authorization['version']) is not int or authorization['version'] != 1
            or authorization['source'] != directory.name
            or authorization['attemptDirectory'] != str(attempt.directory)
            or authorization['manifestSha256'] != attempt.manifest_hash):
        raise ValueError('review-recovery-authorization-does-not-bind-attempt')
    if attempt.state()['phase'] not in {
        'EGRESS_GUARDED', 'CANDIDATE_READY', 'PUBLIC_COMMITTED', 'COMPLETE',
    }:
        raise ValueError('recovery-source-cannot-enter-earlier-deployment-phase')
    return authorization


def web_memory_plan(root: Path, attempt: Attempt) -> dict[str, object] | None:
    """Read the exact bounded resource change from the root-owned authorization."""
    authorization = reviewed_source(root, attempt)
    if authorization is None or 'webMemory' not in authorization:
        return None
    plan = record(authorization['webMemory'], 'authorized recovery web memory')
    if (set(plan) != {'bindingSha256', 'oomEvidenceSha256', 'priorBytes', 'bytes'}
            or type(plan['priorBytes']) is not int or plan['priorBytes'] != 512 * 1024 * 1024
            or type(plan['bytes']) is not int or plan['bytes'] != 768 * 1024 * 1024
            or record(attempt.manifest()['resources'], 'review resources')['webMemoryBytes']
            != plan['priorBytes']):
        raise ValueError('exact-measured-review-web-memory-required')
    for name in ('bindingSha256', 'oomEvidenceSha256'):
        digest(plan[name], name)
    return plan


def web_memory_delta(root: Path, attempt: Attempt) -> int:
    """Count the authorized reserve for this attempt without changing its defaults."""
    plan = web_memory_plan(root, attempt)
    if plan is None:
        return 0
    before, after = plan['priorBytes'], plan['bytes']
    assert type(before) is int and type(after) is int
    return after - before


def effective_tool_manifest(
    root: Path, attempt: Attempt, manifest: Mapping[str, object],
) -> Mapping[str, object]:
    """Leave the sealed manifest intact and restrict the approved runtime diff."""
    authorization = reviewed_source(root, attempt)
    if authorization is None:
        return manifest
    prior = record(manifest['tools'], 'sealed tools')
    proposed = record(authorization['tools'], 'recovery tools')
    changed = {path for path in proposed if prior.get(path) != proposed[path]}
    if (authorization['priorToolsSha256'] != checksum(prior)
            or not prior.keys() <= proposed.keys() or not changed):
        raise ValueError('recovery-runtime-tools-out-of-scope')
    if 'activationInspection' in authorization:
        if changed != ACTIVATION_TOOLS or proposed.keys() != prior.keys():
            raise ValueError('activation-recovery-tools-out-of-scope')
        verify_activation_recovery(attempt, authorization)
    elif not changed <= MUTABLE_TOOLS:
        raise ValueError('recovery-runtime-tools-out-of-scope')
    return {**manifest, 'tools': proposed}


def verify_activation_recovery(attempt: Attempt, authorization: Mapping[str, object]) -> None:
    """Admit the exact held pre-worker inspection and retain its history across startup."""
    directory = attempt.directory
    plan = record(authorization['activationInspection'], 'activation inspection recovery')
    failure = record(authorization['failure'], 'prior activation inspection failure')
    name = failure.get('file')
    if (set(plan) != {'activationSha256', 'webSha256', 'retainedRedisSha256'}
            or set(failure) != {'file', 'sha256'}
            or not isinstance(name, str) or not re.fullmatch(r'runtime-failure-[0-9]+\.json', name)):
        raise ValueError('exact-activation-inspection-recovery-required')
    bindings = {
        name: failure['sha256'],
        'backups.json': authorization['backupsSha256'],
        'candidate-web.json': plan['webSha256'],
        'retained-redis.json': plan['retainedRedisSha256'],
        BEFORE_ACTIVATION: plan['activationSha256'],
        ACTIVATION_SUPERVISOR: authorization['supervisorSha256'],
    }
    for filename, expected in bindings.items():
        if file_sha(directory / filename) != digest(expected, filename):
            raise ValueError('review-activation-recovery-history-changed')
    supervisor = private_json(directory / ACTIVATION_SUPERVISOR)
    failed = private_json(directory / name)
    retained = private_json(directory / 'retained-redis.json')
    if (supervisor.get('status') != 'held' or supervisor.get('operation') != 'deploy'
            or supervisor.get('attemptDirectory') != str(directory)
            or supervisor.get('manifestSha256') != attempt.manifest_hash
            or failed.get('mode') != 'inspect' or failed.get('category') != 'ValueError'
            or retained.get('successorManifestSha256') != attempt.manifest_hash
            or retained.get('successorEvidenceSha256') != attempt.evidence_hash
            or 'retainedRejectedAssessmentFailure' not in attempt.manifest()
            or attempt.state()['sqlMayHaveStarted'] is not True):
        raise ValueError('exact-held-activation-inspection-required')
    before = private_json(directory / BEFORE_ACTIVATION)
    activation = private_json(directory / 'activation.json')
    if before != {'prepareIntent': True, 'queuesPrepared': True, 'workerStartIntent': False,
                  'restoreIntent': False, 'queuesRestored': False}:
        raise ValueError('activation-recovery-must-precede-worker-start')
    if activation.get('workerStartIntent') is True:
        if private_json(directory / 'initial-inspect.json') != {
            'evidenceSha256': attempt.evidence_hash, 'admitted': True, 'zeroWork': False, 'pending': 3,
        }:
            raise ValueError('retained-recovered-inspection-changed')
    elif (activation != before or (directory / 'candidate-workers.json').exists()
          or (directory / CHECKPOINT).exists()):
        raise ValueError('activation-recovery-must-precede-worker-start')
    elif max(directory.glob('runtime-failure-*.json')).name != name:
        raise ValueError('activation-recovery-original-failure-must-be-latest')


def verify_recovery_history(attempt: Attempt, authorization: Mapping[str, object]) -> None:
    """Bind the settled helper failure and exact operator repair to this run."""
    directory = attempt.directory
    failure = record(authorization['failure'], 'prior workload failure')
    name = failure.get('file')
    if (set(failure) != {'file', 'sha256'} or not isinstance(name, str)
            or not re.fullmatch(r'runtime-failure-[0-9]+\.json', name)):
        raise ValueError('exact-prior-workload-failure-required')
    bindings = {
        name: failure['sha256'],
        'backups.json': authorization['backupsSha256'],
        'supervisor-before-workload-recovery.json': authorization['supervisorSha256'],
    }
    if 'failedClassRetrySha256' in authorization:
        bindings[FAILED_CLASS] = authorization['failedClassRetrySha256']
    else:
        bindings['settled-legacy-storage-gate-recovery.json'] = authorization['storageRecoverySha256']
        bindings['synthetic-stitch-retry.json'] = authorization['stitchRetrySha256']
    for filename, expected in bindings.items():
        if file_sha(directory / filename) != digest(expected, filename):
            raise ValueError('review-recovery-history-changed')
    supervisor = private_json(directory / 'supervisor-before-workload-recovery.json')
    if (private_json(directory / name).get('mode') != 'workloads'
            or supervisor.get('status') != 'held' or supervisor.get('operation') != 'deploy'
            or supervisor.get('manifestSha256') != attempt.manifest_hash):
        raise ValueError('prior-review-workload-failure-required')
    if 'failedClassRetrySha256' in authorization:
        return
    storage = private_json(directory / 'settled-legacy-storage-gate-recovery.json')
    retry = private_json(directory / 'synthetic-stitch-retry.json')
    if (storage.get('applied') is not True or storage.get('executionRetained') is not True
            or type(storage.get('storageObjectsTouched')) is not int
            or storage['storageObjectsTouched'] != 0
            or storage.get('serializedBySdkBackendLock') is not True
            or retry.get('retried') is not True
            or any(not isinstance(retry.get(key), str) or not retry[key]
                   for key in ('jobId', 'previousJobId', 'episodeId'))
            or retry.get('jobId') == retry.get('previousJobId')):
        raise ValueError('completed-metadata-and-stitch-recovery-required')


def recovery_workload_input(
    root: Path, attempt: Attempt, checkpoint: dict[str, object] | None,
) -> dict[str, object] | None:
    """Start the approved window once and retain readback after completion."""
    authorization = reviewed_source(root, attempt)
    if authorization is None or 'activationInspection' in authorization:
        return checkpoint
    state = attempt.state()
    if (state['phase'] != 'EGRESS_GUARDED' or state['status'] != 'active'
            or state['sqlMayHaveStarted'] is not True or checkpoint is None):
        raise ValueError('exact-post-sql-workload-recovery-phase-required')
    verify_recovery_history(attempt, authorization)
    directory = attempt.directory
    archive = directory / BEFORE
    budget_path = directory / CONSUMED
    now = int(time.time() * 1000)
    expected = digest(authorization['checkpointSha256'], 'original workload checkpoint')
    if not archive.exists() and not archive.is_symlink():
        raw = bounded_bytes(directory / CHECKPOINT, private=True)
        if hashlib.sha256(raw).hexdigest() != expected or json.loads(raw) != checkpoint:
            raise ValueError('authorized-original-workload-checkpoint-required')
        private_file(archive, raw)
    if file_sha(archive) != expected:
        raise ValueError('original-workload-checkpoint-changed')
    prior = private_json(archive)
    if 'failedClassRetrySha256' in authorization:
        retry = private_json(directory / FAILED_CLASS)
        profiles = prior.get('profiles')
        if (set(retry) != {'profileId', 'courseId', 'operationId', 'classId', 'failure'}
                or retry['failure'] != 'generation_failed'
                or any(not isinstance(value := retry[key], str)
                       or not re.fullmatch(r'[a-zA-Z0-9_-]{1,100}', value)
                       for key in ('profileId', 'courseId', 'classId'))
                or not isinstance(operation_id := retry['operationId'], str)
                or not re.fullmatch(
                    r'(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
                    r'|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)',
                    operation_id, re.IGNORECASE,
                )
                or not isinstance(profiles, list)
                or sum(isinstance(row, dict) and all(row.get(key) == retry[key]
                       for key in ('profileId', 'courseId', 'operationId'))
                       and row.get('classId') is None
                       for row in profiles) != 1):
            raise ValueError('exact-unpublished-failed-class-admission-required')
        recovery_target = {
            'failedClassId': retry['classId'],
            'failedOperationId': operation_id,
        }
        budget_seconds = FAILED_CLASS_BUDGET_SECONDS
    else:
        recovery_target = {'episodeId': private_json(directory / 'synthetic-stitch-retry.json')['episodeId']}
        budget_seconds = BUDGET_SECONDS
    budget_binding = {'authorizationSha256': checksum(authorization), 'checkpointSha256': expected}
    if not budget_path.exists() and not budget_path.is_symlink():
        if prior != checkpoint:
            raise ValueError('original-checkpoint-required-to-start-recovery-budget')
        budget = {**budget_binding, 'expiresAt': now + budget_seconds * 1000}
        private_file(budget_path, json.dumps(budget, sort_keys=True).encode() + b'\n')
    budget = private_json(budget_path)
    end = budget.get('expiresAt')
    if (budget != {**budget_binding, 'expiresAt': end}
            or type(end) is not int or end > now + budget_seconds * 1000):
        raise ValueError('review-workload-recovery-budget-changed')
    verified_path = directory / 'workloads-verified.json'
    readback = verified_path.exists() or verified_path.is_symlink()
    if readback:
        verified = private_json(verified_path)
        if (type(verified.get('syntheticAssessments')) is not int
                or verified['syntheticAssessments'] != 1
                or verified.get('selectedSpeechWorkload') != 'verified'):
            raise ValueError('completed-review-workload-proof-required')
    elif end <= now:
        raise ValueError('review-workload-recovery-budget-expired')
    return {
        'checkpoint': checkpoint,
        'recovery': {
            'expiresAt': now + READBACK_SECONDS * 1000 if readback else end,
            'startedAt': end - budget_seconds * 1000,
            'readbackOnly': readback, 'prior': prior, **recovery_target,
        },
    }
