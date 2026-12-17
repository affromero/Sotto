"""Single-project maintenance under one shared host lock."""

from importlib import import_module
import json
import os
from pathlib import Path
import re

from scripts.deploy.review.state import (
    DeploymentLock, atomic_json, checksum, private_directory, private_file,
    private_json, sync_directory,
)
from scripts.deploy.runtime.queue_control import QueueControl


review = import_module('scripts.deploy.compatibility-review')


class Fence:
    """Run from the proxy state directory with a trusted adapter path."""

    def __init__(
        self, lock: DeploymentLock, tools: Path, bound: Path,
        pins: tuple[str, str, str],
    ) -> None:
        root = Path.cwd()
        private_directory(root)
        lock.validate()
        if lock.path.absolute() != root / 'single.lock':
            raise ValueError('Shared single-project lock required')
        if not tools.is_absolute() or not bound.is_absolute():
            raise ValueError('Absolute deployment paths required')
        if len(pins) != 3 or any(
            not re.fullmatch('[a-f0-9]{40}', pin) for pin in pins
        ):
            raise ValueError('Three full release pins required')
        project = os.environ['SOTTO_STACK']
        if project not in ('sotto-showcase', 'sotto-personal'):
            raise ValueError('Unknown single-project stack')
        self.site = project.removeprefix('sotto-')
        activation = review.bound_continuity(bound)
        if activation['previousReleaseSha'] != pins[
            1 if self.site == 'showcase' else 2
        ]:
            raise ValueError('Original release pin differs from review')
        self.worker = review.previous_runtimes(activation)[
            'workers-light'
        ]['containerId']
        self.lock = lock
        self.bound = bound
        self.tools = tools
        self.pins = pins
        self.marker = root / 'single.pending.json'
        self.review_digest = checksum(private_json(bound))
        self.binding = checksum({
            'project': project, 'pins': pins, 'tools': str(tools),
            'bound': str(bound), 'review': self.review_digest,
        })
        self.queues = QueueControl(lock, bound.parent, None)

    def _validate(self) -> None:
        self.lock.validate()
        if (
            Path.cwd() != self.marker.parent
            or os.environ['SOTTO_STACK'] != 'sotto-' + self.site
            or checksum(private_json(self.bound)) != self.review_digest
        ):
            raise ValueError('Deployment context changed')

    def _edge(self, *args: str) -> None:
        self._validate()
        result = self.lock.run(
            [str(self.tools / args[0]), *args[1:]], timeout=180,
        )
        if result.returncode:
            raise ValueError(f'Host guard failed: {args[0]}')

    def _check(self) -> None:
        self._edge('switch-review-edge', 'verify-fence', self.site)

    def _read(self, *allowed: str) -> dict[str, object]:
        self._validate()
        record = private_json(self.marker)
        if record.get('binding') != self.binding or record.get(
            'phase'
        ) not in allowed:
            raise ValueError('Different or unresolved deployment')
        return record

    def _advance(self, phase: str, **details: object) -> None:
        self._validate()
        atomic_json(self.marker, {
            **private_json(self.marker), **details, 'phase': phase,
        })

    def hold(self) -> None:
        self._validate()
        review.existing_continuity(self.bound, 'single')
        self._edge('check-public', '--local-only', *self.pins)
        private_file(self.marker, json.dumps({
            'binding': self.binding, 'phase': 'holding',
        }).encode())
        self._edge('switch-review-edge', 'maintenance', self.site)
        self._check()
        self._advance('held')

    def drain(self) -> bool:
        record = self._read('holding', 'held', 'pausing', 'paused')
        self._check()
        review.existing_continuity(self.bound, 'single')
        if record['phase'] in ('holding', 'held'):
            digest = self.queues.capture(self.worker)
            self._advance('pausing', digest=digest)
        else:
            digest = str(record['digest'])
        if record['phase'] != 'paused':
            self._check()
            self.queues.pause(self.worker, digest)
            self._advance('paused')
        if not self.queues.drained(self.worker, digest):
            return False
        self._check()
        self._advance('drained')
        return True

    def restore_original(self) -> None:
        record = self._read(
            'holding', 'held', 'pausing', 'paused', 'drained', 'resuming',
        )
        self._check()
        review.existing_continuity(self.bound, 'single')
        if record['phase'] not in ('holding', 'held'):
            digest = str(record['digest'])
            self._advance('resuming')
            self.queues.restore(self.worker, digest)
            review.existing_continuity(self.bound, 'single')
        self._check()
        self._advance('opening')
        self._edge('restore-review-edge', self.site, *self.pins[1:])
        self._edge('check-public', *self.pins)
        self._advance('verified')

    def archive(self) -> None:
        record = self._read('verified')
        archive = self.bound.parent / 'single.completed.json'
        if not archive.exists():
            private_file(archive, json.dumps(record).encode())
        if private_json(archive) != record:
            raise ValueError('Different archived deployment')
        self.marker.unlink()
        sync_directory(self.marker.parent)
