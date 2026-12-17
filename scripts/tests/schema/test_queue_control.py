"""Queue recovery across interrupted Docker operations."""

from contextlib import chdir
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import test_deploy_processes as processes
from scripts.deploy.review.state import DeploymentLock, private_json
from scripts.deploy.runtime.fence import Fence
from scripts.deploy.runtime.queue_control import QueueControl


WORKER = 'a' * 64


class QueueTests(unittest.TestCase):
    def setUp(self) -> None:
        root = Path(self.enterContext(TemporaryDirectory()))
        path = root / 'lock'
        path.touch()
        lock = DeploymentLock(path)
        self.addCleanup(lock.close)
        self.control = QueueControl(lock, root, None)
        self.paused = [False, True]
        self.interrupt = False
        self.drift = False
        self.enterContext(patch('subprocess.run', self.docker))

    def fence(self) -> Fence:
        case = processes.CompatibilityReviewTests()
        case.setUp()
        self.addCleanup(case.tearDown)
        self.enterContext(patch.dict(os.environ, case.environment))
        fixture = case.legacy_continuity_fixture()
        activation = fixture['review']['providerActivation']
        identifier = activation['previousRuntimes']['web']['containerId']
        labels = fixture['rows'][identifier]['Config']['Labels']
        labels['com.docker.compose.project'] = 'sotto-personal'
        self.enterContext(chdir(case.root))
        Path('original.json').write_text('{"routes": []}')
        Path('original.json').chmod(0o600)
        lock = self.control.lock
        (Path.cwd() / 'single.lock').hardlink_to(lock.path)
        lock.path = Path.cwd() / 'single.lock'
        self.held = False
        self.lost = False

        def boundary(args, **options):
            if args[:2] == ['docker', 'exec']:
                return self.docker(args, **options)
            if args[0] == 'docker':
                return fixture['docker'](args, **options)
            if args[1] == 'maintenance':
                self.held = True
            if args[1] == 'verify-fence' and not self.held:
                return subprocess.CompletedProcess(args, 1, b'', b'')
            if args[1] == 'verify-open' and self.held:
                return subprocess.CompletedProcess(args, 1, b'', b'')
            if args[1] == 'personal':
                self.held = False
                if self.lost:
                    raise subprocess.TimeoutExpired('restore', 180)
            return subprocess.CompletedProcess(args, 0, b'', b'')

        self.enterContext(patch('subprocess.run', boundary))
        pins = ('b' * 40, 'c' * 40, activation['previousReleaseSha'])
        return Fence(lock, Path.cwd(), fixture['bound'], pins)

    def test_pause_interruption_and_recovery_under_fence(self) -> None:
        fence = self.fence()
        fence.hold()
        self.interrupt = True
        with self.assertRaises(subprocess.TimeoutExpired):
            fence.drain()
        self.assertTrue(self.held)
        self.interrupt = False
        self.assertTrue(fence.drain())
        fence.restore_original()
        self.assertFalse(self.held)
        self.assertEqual(self.paused, [False, True])
        fence.archive()
        self.assertFalse(fence.marker.exists())

    def test_cancel_after_snapshot_before_pause_keeps_queues(self) -> None:
        fence = self.fence()
        fence.hold()
        fence.queues.capture(fence.worker)
        self.paused = [True, False]
        fence.restore_original()
        self.assertEqual(self.paused, [True, False])
        self.assertFalse(self.held)

    def test_lost_open_response_blocks_mutations(self) -> None:
        fence = self.fence()
        fence.hold()
        self.assertTrue(fence.drain())
        self.lost = True
        with self.assertRaises(subprocess.TimeoutExpired):
            fence.restore_original()
        self.assertEqual(private_json(fence.marker)['phase'], 'opening')
        for operation in (fence.drain, fence.restore_original, fence.archive):
            with self.assertRaisesRegex(ValueError, 'unresolved'):
                operation()
        self.assertEqual(self.paused, [False, True])
        self.held = True
        with self.assertRaisesRegex(ValueError, 'Host guard'):
            fence.reconcile_open()
        self.held = False
        self.paused[0] = True
        with self.assertRaisesRegex(ValueError, 'Live queues'):
            fence.reconcile_open()
        self.assertTrue(self.paused[0])
        self.paused[0] = False
        fence.reconcile_open()
        self.assertEqual(private_json(fence.marker)['phase'], 'verified')

    def test_changed_original_blocks_open_reconciliation(self) -> None:
        fence = self.fence()
        fence.hold()
        self.lost = True
        with self.assertRaises(subprocess.TimeoutExpired):
            fence.restore_original()
        fence.original.write_text('{"routes": ["other"]}')
        with self.assertRaisesRegex(ValueError, 'context changed'):
            fence.reconcile_open()
        self.assertEqual(private_json(fence.marker)['phase'], 'opening')

    def docker(
        self, args: list[str], *, input: bytes, **options: object,
    ) -> subprocess.CompletedProcess[bytes]:
        payload = json.loads(input)
        command = payload['command']
        if command == 'pause':
            self.paused[0] = True
            if self.interrupt:
                raise subprocess.TimeoutExpired('docker', 60)
        if command == 'restore':
            self.paused = [q['paused'] for q in payload['manifest']['queues']]
        report = {
            'schemaVersion': 1, 'connectionIdentity': 'b' * 64,
            'queues': [
                {'name': str(i), 'paused': value}
                for i, value in enumerate(self.paused)
            ],
        }
        if command == 'restore' and self.drift:
            self.paused[1] = False
        if command == 'drained-all':
            report['drained'] = not self.interrupt
        output = b'SOTTO_DEPLOY_QUEUE=' + json.dumps(report).encode()
        return subprocess.CompletedProcess(args, 0, output, b'')

    def test_interruption_preserves_original_pause_states(self) -> None:
        digest = self.control.capture(WORKER)
        self.interrupt = True
        with self.assertRaises(subprocess.TimeoutExpired):
            self.control.pause(WORKER, digest)
        with self.assertRaises(FileExistsError):
            self.control.capture(WORKER)
        self.assertFalse(self.control.drained(WORKER, digest))
        self.interrupt = False
        self.control.pause(WORKER, digest)
        self.assertTrue(self.control.drained(WORKER, digest))
        self.control.restore(WORKER, digest)
        self.assertEqual(self.paused, [False, True])

    def test_drift_after_successful_restore_is_detected(self) -> None:
        digest = self.control.capture(WORKER)
        self.drift = True
        with self.assertRaisesRegex(ValueError, 'Live queues'):
            self.control.restore(WORKER, digest)

    def test_changed_snapshot_cannot_pause_queues(self) -> None:
        digest = self.control.capture(WORKER)
        self.control.path.write_text('{}')
        with self.assertRaisesRegex(ValueError, 'snapshot changed'):
            self.control.pause(WORKER, digest)
        self.assertEqual(self.paused, [False, True])
