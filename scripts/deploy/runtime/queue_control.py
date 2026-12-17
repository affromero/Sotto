"""Fenced queue operations for single-project deployments."""

import json
from pathlib import Path
import re

from scripts.deploy.review.state import (
    DeploymentLock, checksum, private_directory, private_file, private_json,
)


HELPER = Path(__file__).parents[1] / 'queue-lifecycle.cjs'
PREFIX = b'SOTTO_DEPLOY_QUEUE='


class QueueControl:
    """Use the reviewed worker directly without starting a Compose job."""

    def __init__(
        self, lock: DeploymentLock, directory: Path,
        transition: dict[str, object] | None,
    ) -> None:
        private_directory(directory)
        self.lock = lock
        self.path = directory / 'original-queues.json'
        self.transition = transition

    def _run(
        self, worker: str, command: str,
        manifest: dict[str, object] | None = None,
        *, candidate: bool = False,
    ) -> dict[str, object]:
        if not re.fullmatch('[0-9a-f]{64}', worker):
            raise ValueError('Full queue worker ID required')
        payload: dict[str, object] = {'command': command}
        if self.transition is not None:
            payload.update(
                transition=self.transition,
                role='candidate' if candidate else 'previous',
            )
        if manifest is not None:
            payload['manifest'] = manifest
        source = HELPER.read_text() + (
            '\nmodule.exports.main().catch(() => process.exit(1));'
        )
        result = self.lock.run([
            'docker', 'exec', '-i', '-w', '/app/apps/web', worker,
            'node', '--import', 'tsx', '-e', source,
        ], content=json.dumps(payload).encode(), timeout=60)
        lines = [
            line[len(PREFIX):] for line in result.stdout.splitlines()
            if line.startswith(PREFIX)
        ]
        if result.returncode or len(lines) != 1:
            raise ValueError(f'Queue {command} failed or ambiguous')
        report = json.loads(lines[0])
        if not isinstance(report, dict) or not report.get('queues'):
            raise ValueError('Missing queue inventory')
        return report

    def capture(self, worker: str) -> str:
        report = self._run(worker, 'snapshot')
        private_file(self.path, json.dumps(report).encode())
        return checksum(report)

    def _original(self, digest: str) -> dict[str, object]:
        report = private_json(self.path)
        if checksum(report) != digest:
            raise ValueError('Original queue snapshot changed')
        return report

    def pause(self, worker: str, digest: str) -> None:
        self._run(worker, 'pause', self._original(digest))

    def drained(self, worker: str, digest: str) -> bool:
        result = self._run(worker, 'drained-all', self._original(digest))
        return result.get('drained') is True

    def restore(
        self, worker: str, digest: str, *, candidate: bool = False,
    ) -> None:
        original = self._original(digest)
        self._run(worker, 'restore', original, candidate=candidate)
        self.verify(worker, digest, candidate=candidate)

    def observed_digest(self, worker: str, *, candidate: bool = False) -> str:
        return checksum(self._run(worker, 'snapshot', candidate=candidate))

    def verify(
        self, worker: str, digest: str, *, candidate: bool = False,
    ) -> None:
        if self.observed_digest(worker, candidate=candidate) != digest:
            raise ValueError('Live queues differ from original snapshot')
