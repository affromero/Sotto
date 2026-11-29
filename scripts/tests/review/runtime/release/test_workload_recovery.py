"""Exercise the immutable tool and checkpoint boundaries of forward recovery."""

from __future__ import annotations

import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.deploy.review.runtime.recovery import workload
from scripts.deploy.review.state import Attempt, atomic_json, checksum


class WorkloadForwardRecoveryTests(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        root.chmod(0o700)
        self.root = root
        self.source = root / 'source'
        self.mutable = 'scripts/deploy/review/runtime/workload.ts'
        self.protected = 'scripts/deploy/review/runtime/privileged.py'
        self.tools = {self.mutable: 'a' * 64, self.protected: 'b' * 64}
        self.attempt = Attempt.create(root, 'review', {'tools': self.tools}, 'c' * 64)
        self.directory = self.attempt.directory
        atomic_json(self.directory / 'state.json', {
            'phase': 'EGRESS_GUARDED', 'status': 'active', 'sqlMayHaveStarted': True,
            'manifestSha256': self.attempt.manifest_hash,
        })
        self.checkpoint: dict[str, object] = {'inputHash': 'course-record', 'startedAt': 100_000}
        atomic_json(self.directory / workload.CHECKPOINT, self.checkpoint)
        self.checkpoint_bytes = (self.directory / workload.CHECKPOINT).read_bytes()
        failure = 'runtime-failure-1.json'
        files = {
            failure: {'mode': 'workloads'},
            'supervisor-before-workload-recovery.json': {
                'operation': 'deploy', 'status': 'held', 'manifestSha256': self.attempt.manifest_hash,
            },
            'backups.json': {'backup': 'verified'},
            'settled-legacy-storage-gate-recovery.json': {
                'applied': True, 'executionRetained': True, 'storageObjectsTouched': 0,
                'serializedBySdkBackendLock': True,
            },
            'synthetic-stitch-retry.json': {
                'retried': True, 'jobId': 'current', 'previousJobId': 'old', 'episodeId': 'episode',
            },
        }
        for name, value in files.items():
            atomic_json(self.directory / name, value)
        self.authorization: dict[str, object] = {
            'tools': {**self.tools, self.mutable: 'd' * 64},
            'priorToolsSha256': checksum(self.tools),
            'checkpointSha256': hashlib.sha256(self.checkpoint_bytes).hexdigest(),
            'failure': {'file': failure, 'sha256': workload.file_sha(self.directory / failure)},
            'backupsSha256': workload.file_sha(self.directory / 'backups.json'),
            'supervisorSha256': workload.file_sha(
                self.directory / 'supervisor-before-workload-recovery.json',
            ),
            'storageRecoverySha256': workload.file_sha(
                self.directory / 'settled-legacy-storage-gate-recovery.json',
            ),
            'stitchRetrySha256': workload.file_sha(self.directory / 'synthetic-stitch-retry.json'),
        }

    def test_sealed_tool_manifest_remains_unchanged_outside_recovery_source(self) -> None:
        manifest = self.attempt.manifest()
        self.assertEqual(workload.effective_tool_manifest(self.source, self.attempt, manifest), manifest)
        self.assertEqual(workload.recovery_workload_input(self.source, self.attempt, self.checkpoint),
                         self.checkpoint)

    def test_failed_class_retry_binds_the_archived_operation_and_one_window(self) -> None:
        operation_id = '8e37dd93-5395-40e0-8f39-1b4330579f04'
        row = {'profileId': 'synthetic', 'courseId': 'course', 'operationId': operation_id,
               'classId': None}
        self.checkpoint['profiles'] = [row, {'profileId': 'passive'}]
        atomic_json(self.directory / workload.CHECKPOINT, self.checkpoint)
        path = self.directory / workload.FAILED_CLASS
        admission = {**row, 'classId': 'failed-draft', 'failure': 'generation_failed'}
        atomic_json(path, admission)
        authorization = dict(self.authorization)
        authorization.pop('storageRecoverySha256')
        authorization.pop('stitchRetrySha256')
        authorization['checkpointSha256'] = workload.file_sha(self.directory / workload.CHECKPOINT)
        authorization['failedClassRetrySha256'] = workload.file_sha(path)
        with patch.object(workload, 'reviewed_source', return_value=authorization), \
             patch.object(workload.time, 'time', return_value=10_000):
            first = workload.recovery_workload_input(self.source, self.attempt, self.checkpoint)
            self.assertEqual(first['recovery'], {
                'prior': self.checkpoint, 'readbackOnly': False, 'failedClassId': 'failed-draft',
                'failedOperationId': operation_id,
                'startedAt': 10_000_000, 'expiresAt': 12_100_000,
            })
            self.assertEqual(workload.recovery_workload_input(
                self.source, self.attempt, self.checkpoint), first)
            atomic_json(path, {**admission, 'classId': 'new-draft'})
            with self.assertRaisesRegex(ValueError, 'review-recovery-history-changed'):
                workload.recovery_workload_input(self.source, self.attempt, self.checkpoint)

    def test_reattempt_preserves_the_first_budget_and_failed_intent(self) -> None:
        identity = {'profileId': 'synthetic', 'courseId': 'course',
                    'operationId': '8e37dd93-5395-40e0-8f39-1b4330579f04', 'classId': 'draft'}
        row = {**identity, 'classId': None, 'preparationStartedAt': 1_000_000}
        prior = {**self.checkpoint, 'profiles': [row, {'profileId': 'passive'}]}
        current_path = self.directory / workload.CHECKPOINT
        atomic_json(current_path, prior)
        admission_path = self.directory / workload.FAILED_CLASS
        atomic_json(admission_path, {**identity, 'failure': 'generation_failed'})
        first = dict(self.authorization)
        first.pop('storageRecoverySha256')
        first.pop('stitchRetrySha256')
        first['manifestSha256'] = self.attempt.manifest_hash
        first['checkpointSha256'] = workload.file_sha(current_path)
        first['failedClassRetrySha256'] = workload.file_sha(admission_path)
        atomic_json(self.directory / workload.FIRST_CLASS_AUTHORIZATION, first)
        with patch.object(workload, 'reviewed_source', return_value=first), \
             patch.object(workload.time, 'time', return_value=10_000):
            workload.recovery_workload_input(self.source, self.attempt, prior)
        budget = self.directory / workload.CONSUMED
        first_budget = budget.read_bytes()
        intent_at = 10_005_000
        failed = {**prior, 'profiles': [
            {**row, 'operationId': None, 'preparationStartedAt': intent_at}, {'profileId': 'passive'},
        ]}
        atomic_json(current_path, failed)
        failure = 'runtime-failure-2.json'
        supervisor = 'supervisor-before-workload-reattempt.json'
        observation = 'failed-class-no-admission-observation.json'
        atomic_json(self.directory / failure, {'mode': 'workloads'})
        atomic_json(self.directory / supervisor, {
            'status': 'held', 'operation': 'deploy', 'attemptDirectory': str(self.directory),
            'manifestSha256': self.attempt.manifest_hash,
        })
        observed = {
            **identity, 'httpStatus': 500, 'sqlState': '40001', 'newOperationAdmitted': False,
            'deliverySettled': True, 'queueDrained': True,
        }
        atomic_json(self.directory / observation, observed)
        receipt = self.directory / workload.FAILED_CLASS_NO_ADMISSION
        rejected = {
            'id': 'rejected-job', 'assessmentId': 'rejected-assessment',
            'fingerprint': 'a' * 64, 'reviewSha256': 'b' * 64,
        }
        atomic_json(receipt, {
            'checkpointSha256': workload.file_sha(current_path),
            'firstBudgetSha256': workload.file_sha(budget),
            'firstAuthorizationSha256': checksum(first),
            'failure': {'file': failure, 'sha256': workload.file_sha(self.directory / failure)},
            'supervisorSha256': workload.file_sha(self.directory / supervisor),
            'observationSha256': workload.file_sha(self.directory / observation),
            'rejectedDeliverySha256': checksum(rejected),
        })
        reattempt = {**first, 'failedClassNoAdmissionSha256': workload.file_sha(receipt)}
        with patch.object(workload, 'reviewed_source', return_value=reattempt), \
             patch.object(workload.time, 'time', return_value=13_000):
            manifest = {**self.attempt.manifest(),
                        'retainedRejectedAssessmentFailure': rejected,
                        'retainedAssessmentFailure': 'older-unknown-job'}
            with patch.object(Attempt, 'manifest', return_value=manifest):
                self.assertEqual(workload.rejected_delivery_recovery(
                    self.source, self.attempt), rejected)
                manifest['retainedAssessmentFailure'] = rejected['id']
                with self.assertRaisesRegex(ValueError, 'exact-settled-rejected-delivery-required'):
                    workload.rejected_delivery_recovery(self.source, self.attempt)
            recovered = workload.recovery_workload_input(self.source, self.attempt, failed)
            assert recovered is not None
            self.assertEqual(recovered['checkpoint'], failed)
            self.assertEqual(recovered['recovery'], {
                'prior': prior, 'readbackOnly': False, 'failedClassId': 'draft',
                'failedOperationId': identity['operationId'], 'failedRetryIntentAt': intent_at,
                'startedAt': 13_000_000, 'expiresAt': 15_100_000,
            })
            self.assertEqual(budget.read_bytes(), first_budget)
            self.assertEqual(workload.recovery_workload_input(
                self.source, self.attempt, failed), recovered)
            atomic_json(self.directory / observation, {**identity, 'queueDrained': False})
            with self.assertRaisesRegex(ValueError, 'failed-class-no-admission-history-changed'):
                workload.recovery_workload_input(self.source, self.attempt, failed)
        with patch.object(workload, 'reviewed_source', return_value=reattempt), \
             patch.object(workload.time, 'time', return_value=15_101):
            atomic_json(self.directory / observation, observed)
            with self.assertRaisesRegex(ValueError, 'review-workload-recovery-budget-expired'):
                workload.recovery_workload_input(self.source, self.attempt, failed)

    def test_recovery_tools_cannot_replace_privileged_code_or_drop_a_sealed_hash(self) -> None:
        manifest = self.attempt.manifest()
        with patch.object(workload, 'reviewed_source', return_value=self.authorization):
            self.assertEqual(workload.effective_tool_manifest(self.source, self.attempt, manifest),
                             {'tools': {**self.tools, self.mutable: 'd' * 64}})
            for replacement in ({self.mutable: 'd' * 64},
                                {**self.tools, self.protected: 'd' * 64}):
                self.authorization['tools'] = replacement
                with self.assertRaisesRegex(ValueError, 'recovery-runtime-tools-out-of-scope'):
                    workload.effective_tool_manifest(self.source, self.attempt, manifest)
        self.assertEqual(self.attempt.manifest(), manifest)

    def test_only_explicit_recovery_increases_the_attached_web_capacity(self) -> None:
        prior = 512 * 1024 * 1024
        resources = {'webMemoryBytes': prior}
        attempt = Attempt.create(self.root, 'memory', {'resources': resources}, 'e' * 64)
        self.assertEqual(workload.web_memory_delta(self.source, attempt), 0)
        self.authorization['webMemory'] = {
            'bindingSha256': 'b' * 64, 'oomEvidenceSha256': 'c' * 64,
            'priorBytes': prior, 'bytes': 768 * 1024 * 1024,
        }
        with patch.object(workload, 'reviewed_source', return_value=self.authorization):
            self.assertEqual(workload.web_memory_delta(self.source, attempt), 256 * 1024 * 1024)
        self.assertEqual(attempt.manifest()['resources'], resources)

    def test_resume_retains_the_original_workload_and_never_renews_the_budget(self) -> None:
        with (patch.object(workload, 'reviewed_source', return_value=self.authorization),
              patch.object(workload.time, 'time', return_value=2_000) as clock):
            initial = workload.recovery_workload_input(self.source, self.attempt, self.checkpoint)
            self.assertEqual(initial, {'checkpoint': self.checkpoint, 'recovery': {
                'expiresAt': 2_900_000, 'startedAt': 2_000_000, 'readbackOnly': False,
                'prior': self.checkpoint, 'episodeId': 'episode',
            }})
            self.assertEqual((self.directory / workload.BEFORE).read_bytes(), self.checkpoint_bytes)
            self.assertEqual((self.directory / workload.CHECKPOINT).read_bytes(), self.checkpoint_bytes)
            clock.return_value = 2_500
            self.assertEqual(workload.recovery_workload_input(self.source, self.attempt, self.checkpoint),
                             initial)
            clock.return_value = 2_901
            with self.assertRaisesRegex(ValueError, 'review-workload-recovery-budget-expired'):
                workload.recovery_workload_input(self.source, self.attempt, self.checkpoint)
            atomic_json(self.directory / 'workloads-verified.json', {
                'selectedSpeechWorkload': 'verified', 'syntheticAssessments': 1,
            })
            self.assertEqual(workload.recovery_workload_input(self.source, self.attempt, self.checkpoint),
                             {'checkpoint': self.checkpoint, 'recovery': {
                                 'expiresAt': 3_261_000, 'startedAt': 2_000_000,
                                 'readbackOnly': True, 'prior': self.checkpoint, 'episodeId': 'episode',
                             }})

    def test_changed_original_workload_or_retry_proof_cannot_consume_the_budget(self) -> None:
        with patch.object(workload, 'reviewed_source', return_value=self.authorization):
            with self.assertRaisesRegex(ValueError, 'authorized-original-workload-checkpoint'):
                workload.recovery_workload_input(self.source, self.attempt, {})
            atomic_json(self.directory / 'synthetic-stitch-retry.json', {'retried': False})
            with self.assertRaisesRegex(ValueError, 'review-recovery-history-changed'):
                workload.recovery_workload_input(self.source, self.attempt, self.checkpoint)
        self.assertFalse((self.directory / workload.CONSUMED).exists())

    def test_activation_recovery_requires_the_exact_old_inspection_and_web(self) -> None:
        tools = {path: 'a' * 64 for path in workload.ACTIVATION_TOOLS}
        attempt = Attempt.create(self.root, 'activation', {
            'tools': tools, 'retainedRejectedAssessmentFailure': {'id': 'retained'},
        }, 'e' * 64)
        directory = attempt.directory
        atomic_json(directory / 'state.json', {
            'phase': 'EGRESS_GUARDED', 'status': 'unresolved', 'sqlMayHaveStarted': True,
            'manifestSha256': attempt.manifest_hash,
        })
        activation = {'prepareIntent': True, 'queuesPrepared': True, 'workerStartIntent': False,
                      'restoreIntent': False, 'queuesRestored': False}
        history = {
            'runtime-failure-2.json': {'mode': 'inspect', 'category': 'ValueError'},
            'backups.json': {'backup': 'verified'},
            'candidate-web.json': {'id': 'admitted'},
            'retained-redis.json': {'successorManifestSha256': attempt.manifest_hash,
                                    'successorEvidenceSha256': attempt.evidence_hash},
            workload.BEFORE_ACTIVATION: activation,
            workload.ACTIVATION_SUPERVISOR: {
                'operation': 'deploy', 'status': 'held', 'attemptDirectory': str(directory),
                'manifestSha256': attempt.manifest_hash,
            },
        }
        for name, value in history.items():
            atomic_json(directory / name, value)
        atomic_json(directory / 'activation.json', activation)
        checksums = {name: workload.file_sha(directory / name) for name in history}
        proposed = {path: 'b' * 64 for path in tools}
        authorization = {
            'tools': proposed, 'priorToolsSha256': checksum(tools),
            'failure': {'file': 'runtime-failure-2.json', 'sha256': checksums['runtime-failure-2.json']},
            'backupsSha256': checksums['backups.json'],
            'supervisorSha256': checksums[workload.ACTIVATION_SUPERVISOR],
            'activationInspection': {
                'activationSha256': checksums[workload.BEFORE_ACTIVATION],
                'webSha256': checksums['candidate-web.json'],
                'retainedRedisSha256': checksums['retained-redis.json'],
            },
        }
        manifest = attempt.manifest()
        with patch.object(workload, 'reviewed_source', return_value=authorization):
            self.assertEqual(workload.effective_tool_manifest(self.source, attempt, manifest),
                             {**manifest, 'tools': proposed})
            self.assertIsNone(workload.recovery_workload_input(self.source, attempt, None))
            self.assertFalse((directory / workload.CONSUMED).exists())
            atomic_json(directory / 'runtime-failure-3.json', {'mode': 'inspect'})
            with self.assertRaisesRegex(ValueError, 'original-failure-must-be-latest'):
                workload.effective_tool_manifest(self.source, attempt, manifest)
            (directory / 'runtime-failure-3.json').unlink()
            atomic_json(directory / 'activation.json', {**activation, 'workerStartIntent': True})
            atomic_json(directory / 'initial-inspect.json', {'admitted': True})
            with self.assertRaisesRegex(ValueError, 'retained-recovered-inspection-changed'):
                workload.effective_tool_manifest(self.source, attempt, manifest)
            atomic_json(directory / 'initial-inspect.json', {
                'evidenceSha256': attempt.evidence_hash, 'admitted': True,
                'zeroWork': False, 'pending': 3,
            })
            self.assertEqual(workload.effective_tool_manifest(self.source, attempt, manifest),
                             {**manifest, 'tools': proposed})
            atomic_json(directory / 'candidate-web.json', {'id': 'different'})
            with self.assertRaisesRegex(ValueError, 'review-activation-recovery-history-changed'):
                workload.effective_tool_manifest(self.source, attempt, manifest)
