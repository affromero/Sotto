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
shutdown = import_module('scripts.deploy.stop-workers')
rollback = import_module('scripts.deploy.runtime.verify-restored')
ORDER = ('web', 'workers-heavy', 'workers-pipeline', 'workers-light')
ROUTES = {'sotto-showcase': 'showcase', 'sotto-personal': 'personal'}


def docker(*arguments: str) -> str:
    return review.runtime_command(list(arguments)).decode()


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
        if project not in ROUTES:
            raise ValueError('Unknown single-project stack')
        self.site = ROUTES[project]
        self.project = project
        activation = review.bound_continuity(bound)
        if activation['previousReleaseSha'] != pins[
            1 if self.site == 'showcase' else 2
        ]:
            raise ValueError('Original release pin differs from review')
        self.activation = activation
        self.previous = review.previous_runtimes(activation)
        self.worker = self.previous['workers-light']['containerId']
        self.stopped = bound.parent / 'single.stopped.json'
        self.lock = lock
        self.bound = bound
        self.tools = tools
        self.pins = pins
        self.marker = root / 'single.pending.json'
        self.original = root / 'original.json'
        self.proxy_digest = checksum(private_json(self.original))
        self.review_digest = checksum(private_json(bound))
        self.binding = checksum({
            'project': project, 'pins': pins, 'tools': str(tools),
            'bound': str(bound), 'review': self.review_digest,
            'proxy': self.proxy_digest,
        })
        self.queues = QueueControl(lock, bound.parent, None)

    def _validate(self) -> None:
        self.lock.validate()
        if (
            Path.cwd() != self.marker.parent
            or os.environ['SOTTO_STACK'] != self.project
            or checksum(private_json(self.bound)) != self.review_digest
            or checksum(private_json(self.original)) != self.proxy_digest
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
        self._inventory(0)
        self._edge('restore-review-edge', '--check-review-pin', self.pins[0])
        self._edge('switch-review-edge', 'verify-open', self.site)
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
        self._inventory(0)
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

    def _inventory(self, settled: int) -> None:
        project = os.environ['SOTTO_STACK']
        for index, service in enumerate(ORDER):
            runtime = self.previous[service]
            if index < settled:
                review.stopped_service(
                    self.activation, 'single', service, runtime,
                )
            elif review.service_ids(project, service) != [runtime['containerId']]:
                raise ValueError('Unexpected running service identity')

    def stop(self) -> None:
        """Settle a pending stop by observation only, never by resending."""
        record = self._read('drained', 'stopping')
        self._check()
        if record['phase'] == 'drained':
            review.existing_continuity(self.bound, 'single')
            settled = 0
        else:
            service = str(record['service'])
            if self.previous[service]['containerId'] != record['target']:
                raise ValueError('Stop target changed')
            settled = ORDER.index(service) + 1
        for service in ORDER[settled:]:
            self._inventory(settled)
            if not self.queues.drained(self.worker, str(record['digest'])):
                raise ValueError('New work appeared during shutdown')
            self._check()
            identifier = self.previous[service]['containerId']
            self._advance('stopping', service=service, target=identifier)
            shutdown.stop_container(identifier, docker, worker=service != 'web')
            settled += 1
        self._check()
        proof = review.stopped_continuity(self.bound, 'single')
        if not self.stopped.exists():
            private_file(self.stopped, json.dumps(proof).encode())
        if private_json(self.stopped) != proof:
            raise ValueError('Conflicting shutdown evidence')
        self._advance('stopped', proof=checksum(proof))

    def _rollback_ids(self, record: dict[str, object]) -> dict[str, str]:
        if checksum(private_json(self.stopped)) != record['proof']:
            raise ValueError('Shutdown evidence changed')
        ids: dict[str, str] = rollback.verify(self.bound, self.stopped)
        if 'restored' in record and ids != record['restored']:
            raise ValueError('Restored service identities changed')
        return ids

    def finish_rollback(self) -> None:
        """Require all prior services back before touching queue state."""
        record = self._read('stopped', 'rollback-resuming')
        self._check()
        ids = self._rollback_ids(record)
        worker = ids['workers-light']
        digest = str(record['digest'])
        if record['phase'] == 'stopped':
            if not self.queues.drained(worker, digest):
                raise ValueError('Restored queues still have active jobs')
            self._advance('rollback-resuming', restored=ids)
        record = self._read('rollback-resuming')
        self._check()
        self._rollback_ids(record)
        self.queues.restore(worker, digest)
        self._rollback_ids(record)
        self._open(digest)

    def restore_original(self) -> None:
        record = self._read(
            'holding', 'held', 'pausing', 'paused', 'drained', 'resuming',
        )
        self._check()
        review.existing_continuity(self.bound, 'single')
        self._inventory(0)
        if record['phase'] not in ('holding', 'held'):
            digest = str(record['digest'])
            self._advance('resuming')
            self.queues.restore(self.worker, digest)
            review.existing_continuity(self.bound, 'single')
            self._inventory(0)
        else:
            digest = self.queues.observed_digest(self.worker)
        self._open(digest)

    def _open(self, digest: str) -> None:
        self._check()
        self._edge('restore-review-edge', '--check-review-pin', self.pins[0])
        self._advance('opening', openDigest=digest)
        self._edge('restore-review-edge', self.site, *self.pins[1:])
        self.reconcile_open()

    def reconcile_open(self) -> None:
        """A lost commit response may follow live writes. Never replay it."""
        record = self._read('opening')
        self._edge('switch-review-edge', 'verify-open', self.site)
        if 'proof' in record:
            worker = self._rollback_ids(record)['workers-light']
        else:
            review.existing_continuity(self.bound, 'single')
            self._inventory(0)
            worker = self.worker
        self.queues.verify(worker, str(record['openDigest']))
        self._edge('check-public', *self.pins)
        self._edge('switch-review-edge', 'verify-open', self.site)
        if self._read('opening') != record:
            raise ValueError('Opening evidence changed during verification')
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
