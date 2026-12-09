"""Exercise exact App Review replacement authorization and recovery fencing."""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

from scripts.deploy.review.runtime import controller
from scripts.deploy.review.runtime.operations import HostOperations
from scripts.deploy.review.runtime.recovery.supersession import (
    RETAINED_FILES,
    admit_supersession,
    cancelled_workload_baseline,
    inspect_held_writers,
    read_authorization,
    transfer_supersession_fence,
)
from scripts.deploy.review.runtime.recovery.workload import file_sha
from scripts.deploy.review.runtime.release.rollback import require_pre_sql
from scripts.deploy.review.state import (
    PHASES,
    Attempt,
    DeploymentLock,
    atomic_json,
    checksum,
    private_json,
)


class ReviewImageSupersessionTests(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.root.chmod(0o700)
        lock_path = self.root / 'fixture.lock'
        lock_path.touch()
        self.lock = DeploymentLock(lock_path)
        self.addCleanup(self.lock.close)
        self.marker = self.root / 'unresolved.json'
        self.sql = {'db/migrations/initial/migration.sql': 'a' * 64}
        self.caddy = b'reviewed public routing\n'
        self.rejected = {
            'id': '00000000-0000-4000-8000-000000000006',
            'fingerprint': 'f' * 64,
        }
        self.old_manifest = {
            **self.manifest('a', 'b'),
            'retainedRejectedAssessmentFailure': self.rejected,
        }
        self.held = Attempt.create(
            self.root, 'held', self.old_manifest, 'c' * 64,
        )
        for phase in PHASES[1:PHASES.index('EGRESS_GUARDED') + 1]:
            self.held.advance(phase)
        self.held.unresolved('workload-failed')
        self.held.install_marker(self.marker)
        routing = self.held.directory / 'original-caddy.conf'
        routing.write_bytes(self.caddy)
        routing.chmod(0o600)
        self.binding = {
            **private_json(self.marker),
            'stateSha256': checksum(self.held.state()),
        }
        self.cancelled = {
            'profileId': 'synthetic-member',
            'courseId': 'synthetic-es-en',
            'classId': 'cancelled-draft',
            'operationId': '00000000-0000-4000-8000-000000000001',
        }
        self.retained = {}
        for name in RETAINED_FILES:
            path = self.held.directory / name
            content: dict[str, object] = {'evidence': name}
            if name == 'failed-class-retry-admission.json':
                content = {
                    **self.cancelled, 'classId': 'failed-draft',
                    'operationId': '00000000-0000-4000-8000-000000000002',
                }
            elif name == 'workload-checkpoint.json':
                content = {'profiles': [{
                    **self.cancelled, 'cancelled': True,
                    'cancelIntent': True, 'verified': False,
                }]}
            elif name == 'settled-rejected-delivery-result.json':
                content = {**self.rejected, 'completed': True}
            atomic_json(path, content)
            self.retained[name] = file_sha(path)

    def manifest(
        self, source: str, runtime: str, *, migration_hash: str | None = None,
    ) -> dict[str, object]:
        worker = {
            'sha': runtime * 40, 'imageId': 'sha256:' + runtime * 64,
            'runtime': {'queueNames': ['class-preparation']},
        }
        return {
            'source': source * 40, 'predecessor': {'manifestSha256': 'b' * 64},
            'runtimeOnly': True, 'runtimeUid': 1000, 'runtimeGid': 1000,
            'initialStage': {'migrations': self.sql},
            'topology': {'name': 'review'}, 'originalQueues': {'queues': []},
            'runtimePolicy': {}, 'queueTransition': {},
            'originalFiles': {'caddyFragment': sha256(self.caddy).hexdigest()},
            'stages': [{
                'receipt': worker,
                'migrations': (dict.fromkeys(self.sql, migration_hash)
                               if migration_hash else self.sql),
            }],
            'finalWeb': {
                'sha': runtime * 40, 'imageId': 'sha256:' + source * 64,
            },
            'finalWorker': worker,
        }

    def replacement(
        self, *, migration_hash: str | None = None,
        baseline: dict[str, object] | None = None,
        retained_failures: list[dict[str, object]] | None = None,
    ) -> tuple[HostOperations, dict[str, object]]:
        manifest = self.manifest('c', 'd', migration_hash=migration_hash)
        attempt = Attempt.create(self.root, 'replacement', {
            **manifest, 'supersedes': self.binding,
            'supersessionHistorySha256': checksum(self.retained),
            'supersessionHeldSource': 'e' * 40,
            'supersessionCourse': baseline or self.cancelled,
            'retainedSettledInteractionFailures': (
                [{**self.rejected, 'version': 6}]
                if retained_failures is None else retained_failures
            ),
        }, 'd' * 64)
        return HostOperations(attempt, self.lock), {
            'version': 1,
            'source': manifest['source'],
            'attemptDirectory': str(attempt.directory),
            'manifestSha256': attempt.manifest_hash,
            'evidenceSha256': attempt.evidence_hash,
            'held': self.binding,
            'heldSource': 'e' * 40,
            'retainedFiles': self.retained,
        }

    def test_admits_exact_authorization_and_refuses_changed_history(self) -> None:
        operations, authorization = self.replacement()
        with patch(
            'scripts.deploy.review.runtime.recovery.supersession.'
            'read_authorization', return_value=authorization,
        ):
            held = admit_supersession(operations)
            assert held is not None
            self.assertEqual(held.attempt.directory, self.held.directory)
            self.assertIs(held.lock, operations.lock)
            self.assertEqual(held.root.parent.name, 'e' * 40)
            self.held.verify_marker(self.marker)
            atomic_json(self.held.directory / 'workload-checkpoint.json', {})
            with self.assertRaisesRegex(ValueError, 'history-changed'):
                admit_supersession(operations)
            self.retained['workload-checkpoint.json'] = file_sha(
                self.held.directory / 'workload-checkpoint.json',
            )
            with self.assertRaisesRegex(ValueError, 'history-binding-changed'):
                admit_supersession(operations)

    def test_rejects_a_schema_change_even_with_root_authorization(self) -> None:
        operations, authorization = self.replacement(migration_hash='e' * 64)
        with (patch(
            'scripts.deploy.review.runtime.recovery.supersession.'
            'read_authorization', return_value=authorization,
        ), self.assertRaisesRegex(ValueError, 'migrations-changed')):
            admit_supersession(operations)
        self.held.verify_marker(self.marker)

    def test_cancelled_workload_retains_its_exact_profile_and_operation(self) -> None:
        operations, authorization = self.replacement()
        with patch(
            'scripts.deploy.review.runtime.recovery.supersession.'
            'read_authorization', return_value=authorization,
        ):
            self.assertEqual(
                cancelled_workload_baseline(operations), {
                    **self.cancelled,
                    'retiredClassId': 'failed-draft',
                    'retiredOperationId': '00000000-0000-4000-8000-000000000002',
                },
            )

    def test_cancelled_workload_refuses_another_course(self) -> None:
        operations, authorization = self.replacement(baseline={
            **self.cancelled, 'courseId': 'another-course',
        })
        with (patch(
            'scripts.deploy.review.runtime.recovery.supersession.'
            'read_authorization', return_value=authorization,
        ), self.assertRaisesRegex(ValueError, 'workload-evidence-changed')):
            cancelled_workload_baseline(operations)

    def test_replacement_cannot_drop_the_rejected_assessment(self) -> None:
        operations, authorization = self.replacement(retained_failures=[])
        with (patch(
            'scripts.deploy.review.runtime.recovery.supersession.'
            'read_authorization', return_value=authorization,
        ), self.assertRaisesRegex(ValueError, 'retained-failure-set-changed')):
            admit_supersession(operations)

    @unittest.skipIf(os.geteuid() == 0, 'Requires a non-root file owner')
    def test_operator_owned_authorization_is_refused(self) -> None:
        directory = self.root / ('d' * 40)
        directory.mkdir(mode=0o700)
        atomic_json(directory / 'image-supersession.json', {'version': 1})
        with (patch(
            'scripts.deploy.review.runtime.recovery.supersession.RECOVERY_ROOT',
            self.root,
        ), self.assertRaisesRegex(ValueError, 'protected-supersession')):
            read_authorization(directory.name)

    def test_refuses_to_adopt_writers_from_a_live_supervisor(self) -> None:
        atomic_json(self.held.directory / 'supervisor.json', {
            'status': 'held', 'pid': 42, 'startTicks': '812',
            'manifestSha256': self.held.manifest_hash,
        })
        current = HostOperations(self.held, self.lock)
        with (patch.object(controller, 'process_identity',
                           return_value={'startTicks': '812'}),
              self.assertRaisesRegex(ValueError, 'supervisor-still-running')):
            inspect_held_writers(current)
        self.held.verify_marker(self.marker)

    def test_recovery_refuses_old_attempt_after_marker_transfer(self) -> None:
        operations, authorization = self.replacement()
        replacement = operations.attempt
        for phase in PHASES[1:PHASES.index('PREPARED') + 1]:
            replacement.advance(phase)
        retained = (self.held.directory / 'state.json').read_bytes()
        prefix = 'scripts.deploy.review.runtime.recovery.supersession.'
        captured = {'web': {'id': 'web'}, 'workers': {'id': 'workers'}}
        with (patch(prefix + 'read_authorization', return_value=authorization),
              patch(prefix + 'inspect_held_writers', return_value=captured)
              as inspect,
              patch.object(operations, 'verify_fence',
                           side_effect=lambda: replacement.verify_marker(self.marker))):
            held = admit_supersession(operations)
            assert held is not None
            transfer_supersession_fence(operations, held, self.marker)
            transfer_supersession_fence(operations, held, self.marker)
            inspect.assert_any_call(held)
            inspect.assert_any_call(held, fence_owner=operations)
            inspect.return_value = {
                **captured, 'web': {'id': 'different-writer'},
            }
            with self.assertRaisesRegex(ValueError, 'writers-changed'):
                transfer_supersession_fence(operations, held, self.marker)
        self.assertEqual(
            private_json(replacement.directory / 'supersession-writers.json')[
                'writers'
            ],
            captured,
        )
        self.assertEqual(
            (replacement.directory / 'original-caddy.conf').read_bytes(),
            self.caddy,
        )
        with (patch.object(controller, 'HOST_STATE', self.root),
              patch.object(sys, 'platform', 'linux')):
            for operation in (
                lambda: controller.launch(self.held, recover=True),
                lambda: controller.supervise(
                    self.held, self.lock, recover=True,
                ),
                lambda: controller.request_recovery(self.held),
            ):
                with self.assertRaisesRegex(ValueError, 'does not match'):
                    operation()
        self.assertEqual(
            (self.held.directory / 'state.json').read_bytes(), retained,
        )
        replacement.verify_marker(self.marker)
        for phase in PHASES[PHASES.index('PREPARED') + 1:]:
            replacement.advance(phase)
        replacement.clear_marker(self.marker)
        with (patch.object(controller, 'HOST_STATE', self.root),
              self.assertRaisesRegex(ValueError, 'marker-required')):
            controller.launch(self.held, recover=True)
        self.assertFalse(self.marker.exists())

    def test_replacement_cannot_restart_the_completed_release_via_rollback(self) -> None:
        operations, _ = self.replacement()
        replacement = operations.attempt
        for phase in PHASES[1:PHASES.index('FENCED') + 1]:
            replacement.advance(phase)
        replacement.unresolved('preflight-failed')
        with self.assertRaisesRegex(ValueError, 'requires-forward-recovery'):
            require_pre_sql(replacement)
        self.held.verify_marker(self.marker)

    def test_admits_additive_supersession_and_rejects_non_append_migrations(
        self,
    ) -> None:
        base_path = 'apps/web/prisma/migrations/20261108000000_base/migration.sql'
        added_path = 'apps/web/prisma/migrations/20261205010000_added/migration.sql'
        earlier_path = 'apps/web/prisma/migrations/20261101000000_old/migration.sql'
        self.sql = {base_path: 'a' * 64}
        held = Attempt.create(
            self.root, 'held-additive',
            {**self.manifest('a', 'b'), 'retainedRejectedAssessmentFailure': self.rejected},
            'c' * 64,
        )
        for phase in PHASES[1:PHASES.index('EGRESS_GUARDED') + 1]:
            held.advance(phase)
        held.unresolved('workload-failed')
        marker = self.root / 'unresolved-additive.json'
        held.install_marker(marker)
        binding = {**private_json(marker), 'stateSha256': checksum(held.state())}
        retained: dict[str, str] = {}
        for name in RETAINED_FILES:
            path = held.directory / name
            content: dict[str, object] = {'evidence': name}
            if name == 'settled-rejected-delivery-result.json':
                content = {**self.rejected, 'completed': True}
            atomic_json(path, content)
            retained[name] = file_sha(path)

        def make_additive(
            name: str, migrations: dict[str, str], *, runtime_only: bool = False,
        ) -> tuple[HostOperations, dict[str, object]]:
            manifest = self.manifest('c', 'd')
            if not runtime_only:
                manifest.pop('runtimeOnly')
            manifest['stages'] = [{
                'receipt': manifest['finalWorker'], 'migrations': migrations,
            }]
            attempt = Attempt.create(self.root, name, {
                **manifest, 'supersedes': binding,
                'supersessionHistorySha256': checksum(retained),
                'supersessionHeldSource': 'e' * 40,
                'supersessionCourse': self.cancelled,
                'retainedSettledInteractionFailures': [{**self.rejected, 'version': 6}],
            }, 'd' * 64)
            return HostOperations(attempt, self.lock), {
                'version': 1, 'source': manifest['source'],
                'attemptDirectory': str(attempt.directory),
                'manifestSha256': attempt.manifest_hash,
                'evidenceSha256': attempt.evidence_hash,
                'held': binding, 'heldSource': 'e' * 40,
                'retainedFiles': retained,
            }

        prefix = 'scripts.deploy.review.runtime.recovery.supersession.'
        valid, auth = make_additive(
            'valid-add', {base_path: 'a' * 64, added_path: 'b' * 64},
        )
        with patch(prefix + 'read_authorization', return_value=auth):
            admitted = admit_supersession(valid)
            assert admitted is not None
            self.assertEqual(admitted.attempt.directory, held.directory)

        for label, migrations, rt_only in (
            ('unchanged-without-runtime-only', {base_path: 'a' * 64}, False),
            ('added-with-runtime-only', {base_path: 'a' * 64, added_path: 'b' * 64}, True),
            ('modified-base', {base_path: 'f' * 64, added_path: 'b' * 64}, False),
            ('out-of-order', {base_path: 'a' * 64, earlier_path: 'b' * 64}, False),
            ('extra-non-sql', {
                base_path: 'a' * 64, added_path: 'b' * 64, 'README.md': 'c' * 64,
            }, False),
        ):
            ops, bad_auth = make_additive(label, migrations, runtime_only=rt_only)
            with (self.subTest(case=label),
                  patch(prefix + 'read_authorization', return_value=bad_auth),
                  self.assertRaisesRegex(ValueError, 'supersession-migrations-changed')):
                admit_supersession(ops)
