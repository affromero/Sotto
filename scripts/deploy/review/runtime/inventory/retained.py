"""Bind the fenced predecessor's retained Redis and worksheet evidence."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING

from scripts.deploy.images.metadata import digest, record
from scripts.deploy.review.runtime.inventory.queue_snapshot import _original_queues
from scripts.deploy.review.state import atomic_json, checksum, private_json, runtime_only_successor
from scripts.deploy.review.topology import rows

if TYPE_CHECKING:
    from scripts.deploy.review.runtime.operations import HostOperations


def observe_retained_inventory(
    previous: HostOperations, successor: HostOperations,
) -> dict[str, object]:
    """Recheck the same stopped runtime inventory without mutating Redis."""
    from scripts.deploy.review.runtime.controller import admitted_file

    attempt = successor.attempt
    evidence = admitted_file(attempt, 'evidence.json', attempt.evidence_hash)
    jobs = rows(evidence['jobs'], 'retained worksheet jobs')
    if (len(jobs) != 3 or len({job['id'] for job in jobs}) != 3
            or any(job.get('delivered') is not True for job in jobs)):
        raise ValueError('exact-delivered-worksheet-evidence-required')
    queue_manifest = _original_queues(successor, allow_unresolved=True)
    queues = [item['name'] for item in rows(queue_manifest['queues'], 'original review queues')]
    failures: dict[str, object] = {}
    ids: set[str] = set()
    uuid = r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
    for kind in ('assessment', 'stitching'):
        field = f'retained{kind.capitalize()}Failure'
        if field not in successor.manifest:
            continue
        failure = successor.manifest[field]
        if (not (runtime_only_successor(successor.manifest)
                 or 'supersedes' in successor.manifest)
                or not isinstance(failure, str)
                or not re.fullmatch(uuid, failure)):
            raise ValueError(f'exact-retained-{kind}-failure-required')
        failures[f'{kind}Failure'] = failure
        ids.add(failure)
    if 'retainedRejectedAssessmentFailure' in successor.manifest:
        rejected = record(successor.manifest['retainedRejectedAssessmentFailure'],
                          'rejected assessment evidence')
        if (not runtime_only_successor(successor.manifest)
                or 'supersedes' in successor.manifest
                or set(rejected) != {'id', 'assessmentId', 'fingerprint', 'reviewSha256'}):
            raise ValueError('exact-retained-rejected-assessment-failure-required')
        job = rejected['id']
        assessment = rejected['assessmentId']
        if (not isinstance(job, str) or not re.fullmatch(uuid, job)
                or not isinstance(assessment, str) or not re.fullmatch(uuid, assessment)):
            raise ValueError('exact-retained-rejected-assessment-failure-required')
        for key in ('fingerprint', 'reviewSha256'):
            digest(rejected[key], key)
        ids.add(job)
        failures['rejectedAssessmentFailure'] = rejected
    failure_count = len(failures)
    if 'retainedSettledInteractionFailures' in successor.manifest:
        settled = rows(successor.manifest['retainedSettledInteractionFailures'],
                       'settled interaction failures')
        if (not (runtime_only_successor(successor.manifest)
                 or 'supersedes' in successor.manifest)
                or not 1 <= len(settled) <= 16):
            raise ValueError('exact-retained-settled-interaction-failures-required')
        for item in settled:
            if set(item) != {'id', 'version', 'fingerprint'}:
                raise ValueError('exact-retained-settled-interaction-failures-required')
            operation = item['id']
            version = item['version']
            if (not isinstance(operation, str) or not re.fullmatch(uuid, operation)
                    or type(version) is not int or version not in (5, 6)):
                raise ValueError('exact-retained-settled-interaction-failures-required')
            digest(item['fingerprint'], 'settled interaction fingerprint')
            ids.add(operation)
        failures['settledInteractionFailures'] = settled
        failure_count += len(settled)
    if len(ids) != failure_count:
        raise ValueError('duplicate-retained-failure')
    result = record(successor.runtime_exchange(
        'retained-single-client', {'evidence': evidence, 'queues': queues, **failures},
        predecessor=previous,
    ), 'retained review inventory')
    if set(result) != {'server', 'fingerprint', 'jobsFingerprint',
                       'keys', 'queues', 'completed', 'failed'}:
        raise ValueError('exact-retained-review-inventory-required')
    for key in ('server', 'fingerprint', 'jobsFingerprint'):
        digest(result[key], key)
    if (any(type(result[key]) is not int for key in ('keys', 'queues', 'completed', 'failed'))
            or result['queues'] != len(queues)
            or result['failed'] != len(jobs) + failure_count):
        raise ValueError('retained-review-inventory-counts-changed')
    successor.verify_fence()
    receipt = {
        'predecessorManifestSha256': previous.attempt.manifest_hash,
        'predecessorEvidenceSha256': previous.attempt.evidence_hash,
        'successorManifestSha256': attempt.manifest_hash,
        'successorEvidenceSha256': attempt.evidence_hash,
        'originalQueuesSha256': checksum(queue_manifest),
        'observation': result,
    }
    path = attempt.directory / 'retained-redis.json'
    if path.exists() or path.is_symlink():
        if private_json(path) != receipt:
            raise ValueError('retained-review-inventory-changed')
    else:
        atomic_json(path, receipt)
    return result
