"""Durable fences and inherited shared locks for review upgrades."""

from __future__ import annotations

import hashlib
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.deploy.review.state import (
    PHASES,
    Attempt,
    DeploymentLock,
    atomic_json,
    checksum,
    private_json,
    sync_directory,
)

ROOT = Path(__file__).resolve().parents[3]


class DurableAttemptTests(unittest.TestCase):
    def test_identity_hash_supports_javascript_utf8_without_changing_defaults(
        self,
    ) -> None:
        value = {'schemaName': 'cours_é', 'serverPort': 5432}
        javascript = '{"schemaName":"cours_é","serverPort":5432}'.encode()
        escaped = b'{"schemaName":"cours_\\u00e9","serverPort":5432}'
        self.assertEqual(checksum(value, ensure_ascii=False),
                         hashlib.sha256(javascript).hexdigest())
        self.assertEqual(checksum(value), hashlib.sha256(escaped).hexdigest())

    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.root.chmod(0o700)
        self.attempt = Attempt.create(
            self.root, 'upgrade-a', {'source': 'a' * 40}, 'b' * 64,
        )
        self.marker = self.root / 'unresolved.json'

    def test_sql_fence_survives_process_loss_and_only_exact_completion_clears(
        self,
    ) -> None:
        self.attempt.install_marker(self.marker)
        for phase in PHASES[1:PHASES.index('SQL_STARTED') + 1]:
            self.attempt.advance(phase)
        reopened = Attempt(self.attempt.directory)
        reopened.verify_marker(self.marker)
        self.assertTrue(reopened.state()['sqlMayHaveStarted'])
        reopened.unresolved('migration-failed')
        with self.assertRaisesRegex(ValueError, 'completed attempt'):
            reopened.clear_marker(self.marker)
        for phase in PHASES[PHASES.index('SQL_STARTED') + 1:]:
            reopened.advance(phase)
        reopened.clear_marker(self.marker)
        self.assertFalse(self.marker.exists())
        self.assertEqual(reopened.state()['status'], 'complete')
        self.assertEqual(
            stat.S_IMODE((reopened.directory / 'state.json').stat().st_mode),
            0o600,
        )

    def test_existing_or_foreign_marker_is_never_replaced_or_cleared(
        self,
    ) -> None:
        self.attempt.install_marker(self.marker)
        original = self.marker.read_bytes()
        other = Attempt.create(
            self.root, 'upgrade-b', {'source': 'c' * 40}, 'd' * 64,
        )
        with self.assertRaisesRegex(ValueError, 'marker exists'):
            other.install_marker(self.marker)
        with self.assertRaisesRegex(ValueError, 'does not match'):
            other.clear_marker(self.marker)
        self.assertEqual(self.marker.read_bytes(), original)
        self.assertFalse((other.directory / 'marker.json').exists())

    def test_changed_manifest_or_missing_irreversible_marker_fails_closed(
        self,
    ) -> None:
        original = self.attempt.manifest()
        atomic_json(self.attempt.directory / 'manifest.json', {'other': True})
        with self.assertRaisesRegex(ValueError, 'manifest changed'):
            self.attempt.state()
        atomic_json(self.attempt.directory / 'manifest.json', original)
        value = self.attempt.state()
        value['phase'] = 'SQL_STARTED'
        atomic_json(self.attempt.directory / 'state.json', value)
        with self.assertRaisesRegex(ValueError, 'schema marker'):
            self.attempt.state()

    def test_held_marker_transfers_atomically_and_reopens_under_the_same_lock(
        self,
    ) -> None:
        runtime_only = {'predecessor': {}, 'runtimeOnly': True}
        held = Attempt.create(self.root, 'held', runtime_only, 'a' * 64)
        for phase in PHASES[1:PHASES.index('EGRESS_GUARDED') + 1]:
            held.advance(phase)
        held.unresolved('workload-failed')
        held.install_marker(self.marker)
        original_marker = self.marker.read_bytes()
        original_state = (held.directory / 'state.json').read_bytes()
        successor = Attempt.create(self.root, 'forward', {
            **runtime_only,
            'supersedes': {
                **private_json(self.marker),
                'stateSha256': checksum(held.state()),
            },
        }, 'b' * 64)
        for phase in PHASES[1:PHASES.index('PREPARED') + 1]:
            successor.advance(phase)
        lock_path = self.root / 'shared.lock'
        lock_path.touch()
        lock = DeploymentLock(lock_path)
        self.addCleanup(lock.close)

        held.unresolved('held-state-changed')
        with self.assertRaisesRegex(ValueError, 'exact-runtime-only'):
            successor.transfer_held_marker(self.marker, lock)
        self.assertEqual(self.marker.read_bytes(), original_marker)
        atomic_json(held.directory / 'state.json', json.loads(original_state))

        with (patch('scripts.deploy.review.state.atomic_json',
                    side_effect=OSError('interrupted before rename')),
              self.assertRaisesRegex(OSError, 'interrupted before rename')):
            successor.transfer_held_marker(self.marker, lock)
        self.assertEqual(self.marker.read_bytes(), original_marker)
        held.verify_marker(self.marker)

        def lose_acknowledgment(path: Path, value: dict[str, object]) -> None:
            atomic_json(path, value)
            raise OSError('interrupted after rename')

        with (patch('scripts.deploy.review.state.atomic_json',
                    side_effect=lose_acknowledgment),
              self.assertRaisesRegex(OSError, 'interrupted after rename')):
            successor.transfer_held_marker(self.marker, lock)
        reopened = Attempt(successor.directory)
        with patch('scripts.deploy.review.state.sync_directory',
                   wraps=sync_directory) as sync:
            reopened.transfer_held_marker(self.marker, lock)
            sync.assert_called_once_with(self.marker.parent)
        reopened.verify_marker(self.marker)
        with self.assertRaisesRegex(ValueError, 'does not match'):
            held.clear_marker(self.marker)
        competing = Attempt.create(
            self.root, 'competing', successor.manifest(), 'c' * 64,
        )
        for phase in PHASES[1:PHASES.index('PREPARED') + 1]:
            competing.advance(phase)
        with self.assertRaisesRegex(ValueError, 'does not match'):
            competing.transfer_held_marker(self.marker, lock)
        reopened.verify_marker(self.marker)
        self.assertEqual(
            (held.directory / 'state.json').read_bytes(), original_state,
        )
        for phase in PHASES[PHASES.index('PREPARED') + 1:]:
            reopened.advance(phase)
        reopened.clear_marker(self.marker)
        self.assertFalse(self.marker.exists())

    def test_additive_supersession_transfers_marker_and_rejects_invalid_flags(
        self,
    ) -> None:
        runtime_only = {'predecessor': {'dir': 'done'}, 'runtimeOnly': True}
        held = Attempt.create(self.root, 'held-add', runtime_only, 'a' * 64)
        for phase in PHASES[1:PHASES.index('EGRESS_GUARDED') + 1]:
            held.advance(phase)
        held.unresolved('workload-failed')
        held.install_marker(self.marker)
        binding = {
            **private_json(self.marker),
            'stateSha256': checksum(held.state()),
        }
        lock_path = self.root / 'shared-add.lock'
        lock_path.touch()
        lock = DeploymentLock(lock_path)
        self.addCleanup(lock.close)

        invalid_flag = Attempt.create(self.root, 'bad-flag', {
            'predecessor': {'dir': 'done'}, 'runtimeOnly': False,
            'supersedes': binding,
        }, 'b' * 64)
        with self.assertRaisesRegex(ValueError, 'runtime-only-successor'):
            invalid_flag.superseded_attempt()

        wrong_pred = Attempt.create(self.root, 'wrong-pred', {
            'predecessor': {'dir': 'other'}, 'supersedes': binding,
        }, 'b' * 64)
        with self.assertRaisesRegex(ValueError, 'exact-runtime-only'):
            wrong_pred.superseded_attempt()

        additive = Attempt.create(self.root, 'forward-add', {
            'predecessor': {'dir': 'done'}, 'supersedes': binding,
        }, 'c' * 64)
        for phase in PHASES[1:PHASES.index('PREPARED') + 1]:
            additive.advance(phase)
        self.assertEqual(additive.superseded_attempt().directory, held.directory)
        additive.transfer_held_marker(self.marker, lock)
        additive.verify_marker(self.marker)

    def test_phase_skips_and_secret_failure_text_are_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, 'advance exactly once'):
            self.attempt.advance('SQL_STARTED')
        with self.assertRaisesRegex(ValueError, 'sanitized failure category'):
            self.attempt.unresolved('password=private')
        self.assertEqual(self.attempt.state()['phase'], 'PRECHECK')

    def test_public_or_symlinked_inputs_are_rejected(self) -> None:
        binding = self.attempt.directory / 'binding.json'
        binding.chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'private input'):
            Attempt(self.attempt.directory)
        binding.chmod(0o600)
        link = self.root / 'link.json'
        link.symlink_to(binding)
        with self.assertRaises(OSError):
            private_json(link)


class InheritedLockTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.lock = self.root / 'shared.lock'
        self.lock.touch(mode=0o644)

    def run_child(self, script: str) -> subprocess.CompletedProcess[str]:
        result = subprocess.run(
            [sys.executable, '-c', script, str(self.lock)],
            cwd=ROOT, env={**os.environ, 'PYTHONPATH': str(ROOT)},
            capture_output=True, text=True, timeout=10, check=False,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def test_mutating_child_inherits_same_open_description_without_lock_gap(
        self,
    ) -> None:
        result = self.run_child('''
import fcntl,json,os,subprocess,sys
from pathlib import Path
from scripts.deploy.review.state import DeploymentLock
path=Path(sys.argv[1]); lock=DeploymentLock(path)
code=''' + repr('''
import fcntl,json,os,sys
from pathlib import Path
from scripts.deploy.review.state import DeploymentLock
lock=DeploymentLock(Path(sys.argv[1]),9)
fd=os.open(sys.argv[1],os.O_RDONLY)
try:
 fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
 raise RuntimeError('overlapping writer acquired the lock')
except BlockingIOError:
 print(json.dumps({'inherited':True,'fd':lock.descriptor}))
finally:
 os.close(fd)
''') + '''
result=lock.run([sys.executable,'-c',code,str(path)],timeout=5)
sys.stdout.buffer.write(result.stdout);sys.stderr.buffer.write(result.stderr)
lock.close();sys.exit(result.returncode)
''')
        self.assertEqual(
            json.loads(result.stdout), {'inherited': True, 'fd': 9},
        )

    def test_replaced_lock_path_and_symlink_cannot_authorize_children(
        self,
    ) -> None:
        self.run_child('''
import os,sys
from pathlib import Path
from scripts.deploy.review.state import DeploymentLock
path=Path(sys.argv[1]);lock=DeploymentLock(path)
path.rename(path.with_suffix('.old'));path.touch()
try:
 lock.run([sys.executable,'-c','raise RuntimeError("must not run")'])
 raise RuntimeError('changed lock was accepted')
except ValueError:
 pass
finally:
 lock.close()
path.unlink();path.symlink_to(path.with_suffix('.old'))
try:
 DeploymentLock(path)
 raise RuntimeError('symlink lock was accepted')
except OSError:
 pass
''')


if __name__ == '__main__':
    unittest.main()
