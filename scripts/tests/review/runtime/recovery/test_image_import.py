"""Check durable protection across capacity rejection and import retry."""
import json
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from images.fixtures import PROVENANCE, receipt
from scripts.tests.review.runtime import admitted_runtime_fixture

from scripts.deploy.review.runtime.recovery import image_import
from scripts.deploy.review.state import private_json


class ReviewImageImportTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.operations = Mock()
        self.operations.attempt.state.return_value = {'phase': 'PRECHECK', 'status': 'active'}
        self.held = Mock()
        self.present = set()
        self.refuse = False
        self.fail_pull = False
        worker = receipt('workers')
        web = receipt('showcase')
        web.pop('role')
        web.update(
            reference='ghcr.io/affromero/sotto-review-web@sha256:' + 'c' * 64,
            imageId='sha256:' + 'c' * 64, purpose='sotto-review-upgrade',
            publicOrigin='https://demo.sotto.fm', runtimeUid=1000,
        )
        self.receipts = worker, web
        run = {key: value for key, value in PROVENANCE.items() if key != 'sourceRunId'}
        self.operations.attempt.manifest.return_value = {
            'finalWorker': worker, 'finalWeb': web,
            'runIdentities': {
                'source': {'runId': PROVENANCE['sourceRunId']},
                'production': run, 'review': run,
            },
        }
        self.operations.docker.side_effect = self.docker
        self.operations.command.side_effect = self.command
        for name, value in (
            ('RETENTION', self.root), ('HOST_STATE', self.root / 'review'),
            ('admit_supersession', Mock(return_value=self.held)),
            ('inspect_held_writers', Mock()), ('check_inodes', Mock()),
        ):
            self.enterContext(patch.object(image_import, name, value))
        self.enterContext(patch.object(image_import.sys, 'platform', 'linux'))
        self.enterContext(patch.dict(os.environ, DOCKER_HOST='unix:///var/run/docker.sock'))

    def test_rootless_socket_requires_private_runtime_and_matching_uid(self):
        directory = Mock(st_uid=502, st_mode=stat.S_IFDIR | 0o700)
        socket = Mock(st_uid=502, st_mode=stat.S_IFSOCK | 0o1660)
        path = Path('/run/user/502/docker.sock')
        with (patch.object(Path, 'stat', return_value=directory),
              patch.object(Path, 'lstat', return_value=socket),
              patch.object(Path, 'resolve', return_value=path)):
            self.assertEqual(image_import.rootless_socket(502), path)
            for item, field, value in (
                (directory, 'st_mode', stat.S_IFDIR | 0o755),
                (directory, 'st_uid', 0), (socket, 'st_uid', 0),
                (socket, 'st_mode', stat.S_IFLNK | 0o600),
                (socket, 'st_mode', stat.S_IFSOCK | 0o666),
            ):
                with patch.object(item, field, value), self.assertRaises(ValueError):
                    image_import.rootless_socket(502)

    def arm_guest(self):
        engine = '12345678-1234-4234-8234-123456789abc'
        socket = Path('/run/user/502/docker.sock')
        self.enterContext(patch.dict(os.environ, DOCKER_HOST=f'unix://{socket}',
                                     DOCKER_CONTEXT=''))
        self.enterContext(patch.object(image_import, 'rootless_socket', return_value=socket))
        self.engine = engine
        self.platform = b'linux/arm64'
        self.security = b'["name=rootless"]'
        for item in self.receipts:
            item['platform'] = 'linux/arm64'

        def guest(*args, **kwargs):
            if args[0] == 'version':
                return self.platform
            if args[-1] == '{{.ID}}':
                return self.engine.encode()
            if args[-1] == '{{json .SecurityOptions}}':
                return self.security
            if args[0] == 'pull':
                self.assertEqual(args[1:3], ('--platform', 'linux/arm64'))
            return self.docker(*args, **kwargs)

        self.operations.docker.side_effect = guest
        return engine

    def test_helper_pins_guest_socket_and_rejects_engine_drift(self):
        engine = self.arm_guest()
        attempt = Mock(directory=self.root)
        attempt.manifest.return_value = admitted_runtime_fixture()
        host = image_import.HostOperations(attempt, Mock(), arm_engine=engine)
        self.enterContext(patch.object(host, 'docker', self.operations.docker))
        self.enterContext(patch(
            'scripts.deploy.review.runtime.inventory.environment.runtime_helper_environment',
            return_value={},
        ))
        worker = self.receipts[0]
        command = host.tool_command(worker, 'node', ['--version'])
        self.assertEqual(command[:4], [
            'docker', '--host', 'unix:///run/user/502/docker.sock', 'run',
        ])
        self.assertEqual(command[command.index('--platform') + 1], 'linux/arm64')
        for platform in ('linux/amd64', 'linux/other', None):
            wrong = dict(worker, platform=platform)
            if platform is None:
                del wrong['platform']
            with self.assertRaisesRegex(ValueError, 'helper-platform-mismatch'):
                host.tool_command(wrong, 'node', ['--version'])
        self.engine = 'different'
        with self.assertRaisesRegex(ValueError, 'engine-mismatch'):
            host.tool_command(worker, 'node', ['--version'])

    def test_arm_import_requires_matching_rootless_engine(self):
        engine = self.arm_guest()
        for attribute, wrong in (
            ('engine', 'different'), ('platform', b'linux/amd64'),
            ('security', b'["name=seccomp"]'),
        ):
            with self.subTest(attribute=attribute), patch.object(self, attribute, wrong):
                with self.assertRaisesRegex(ValueError, 'engine-mismatch'):
                    image_import.import_replacement_images(self.operations, arm_engine=engine)
                self.assertEqual(self.records(), [])
                self.assertFalse(self.present)
        image_import.import_replacement_images(self.operations, arm_engine=engine)
        self.assertEqual(self.records(), ['verified', 'verified'])
        self.assertEqual(self.present, {item['imageId'] for item in self.receipts})

    def test_guest_rejects_override_before_contacting_docker(self):
        engine = self.arm_guest()
        for override in ({'DOCKER_CONTEXT': 'remote'}, {'DOCKER_HOST': 'unix:///run/docker.sock'}):
            with patch.dict(os.environ, override), self.assertRaises(ValueError):
                image_import.import_replacement_images(self.operations, arm_engine=engine)
        self.operations.docker.assert_not_called()

    def test_engine_change_during_capacity_check_prevents_pull(self):
        engine = self.arm_guest()
        self.operations.command.side_effect = lambda *args: setattr(self, 'engine', 'changed')
        with self.assertRaisesRegex(ValueError, 'engine-mismatch'):
            image_import.import_replacement_images(self.operations, arm_engine=engine)
        self.assertEqual(self.records(), [])
        self.assertFalse(self.present)

    def test_both_receipts_must_match_explicit_arm64_target(self):
        manifest = self.operations.attempt.manifest()
        worker, web = self.receipts
        worker['platform'] = 'linux/arm64'
        with self.assertRaisesRegex(ValueError, 'Review build differs'):
            image_import.replacement_receipts(manifest, platform='linux/arm64')
        web['platform'] = 'linux/arm64'
        with self.assertRaisesRegex(ValueError, 'worker-image-receipt'):
            image_import.import_replacement_images(self.operations)
        self.assertEqual(self.records(), [])
        self.assertEqual(self.present, set())
        self.assertEqual(image_import.replacement_receipts(
            manifest, platform='linux/arm64',
        ), self.receipts)
        worker['platform'] = web['platform'] = 'linux/riscv64'
        with self.assertRaisesRegex(ValueError, 'worker-image-receipt'):
            image_import.replacement_receipts(manifest, platform='linux/riscv64')

    def test_local_image_must_match_target_and_receipt(self):
        web = self.receipts[1]
        web['platform'] = 'linux/arm64'
        image = {
            'Id': web['imageId'], 'RepoDigests': [web['reference']],
            'Os': 'linux', 'Architecture': 'arm64',
            'Config': {'User': '1000', 'Labels': {
                'org.opencontainers.image.revision': web['sha'],
            }},
        }
        def verify(**kwargs):
            self.operations.docker.side_effect = None
            self.operations.docker.return_value = json.dumps([image]).encode()
            image_import.HostOperations.verify_image(
                self.operations, web, require_import=False, **kwargs,
            )
        verify(platform='linux/arm64')
        with (
            patch('scripts.deploy.review.runtime.operations.private_json',
                  return_value={'state': 'pending'}),
            self.assertRaisesRegex(ValueError, 'verified-import-protection'),
        ):
            image_import.HostOperations.verify_image(
                self.operations, web, platform='linux/arm64',
            )
        with self.assertRaisesRegex(ValueError, 'prestaged-image'):
            verify()
        image['Architecture'] = 'amd64'
        with self.assertRaisesRegex(ValueError, 'prestaged-image'):
            verify(platform='linux/arm64')
        with self.assertRaisesRegex(ValueError, 'prestaged-image'):
            verify()
        del web['platform']
        verify()

    def docker(self, *args, **_):
        if args[0] == 'version':
            return b'linux/amd64'
        if args[0] == 'info':
            return os.fsencode(self.root)
        if args[:2] == ('image', 'ls'):
            return '\n'.join(sorted(self.present)).encode()
        if args[0] == 'pull':
            if self.fail_pull:
                raise RuntimeError('pull interrupted')
            self.present.add(args[-1].split('@', 1)[1])
            return b''
        raise AssertionError(args)

    def command(self, args, **_):
        if 'before-import' in args and self.refuse:
            raise RuntimeError('capacity refused')

    def records(self):
        return sorted(private_json(path)['state'] for path in self.root.glob('*.json'))

    def test_capacity_refusal_creates_no_protection_or_images(self):
        self.refuse = True
        with self.assertRaisesRegex(RuntimeError, 'capacity refused'):
            image_import.import_replacement_images(self.operations)
        self.assertEqual(self.records(), [])
        self.assertEqual(self.present, set())

    def test_interrupted_pull_keeps_protection_and_recovers_on_retry(self):
        self.fail_pull = True
        with self.assertRaisesRegex(RuntimeError, 'pull interrupted'):
            image_import.import_replacement_images(self.operations)
        self.assertEqual(self.records(), ['pending'])
        self.fail_pull = False
        image_import.import_replacement_images(self.operations)
        self.assertEqual(self.records(), ['verified', 'verified'])
        self.assertEqual(self.present, {receipt['imageId'] for receipt in self.receipts})

    def test_missing_verified_image_does_not_downgrade_protection(self):
        image_import.import_replacement_images(self.operations)
        self.present.remove(self.receipts[0]['imageId'])
        with self.assertRaisesRegex(ValueError, 'verified-review-import-image-is-missing'):
            image_import.import_replacement_images(self.operations)
        self.assertEqual(self.records(), ['verified', 'verified'])

    def test_mismatched_web_receipt_refuses_before_either_pull(self):
        self.receipts[1]['revision'] = 'f' * 40
        with self.assertRaisesRegex(ValueError, 'Review build differs'):
            image_import.import_replacement_images(self.operations)
        self.assertEqual(self.records(), [])
        self.assertEqual(self.present, set())

    def test_mismatched_worker_provenance_refuses_before_either_pull(self):
        self.receipts[0]['provenance'] = {**PROVENANCE, 'runId': 456}
        with self.assertRaisesRegex(ValueError, 'worker-image-receipt-differs'):
            image_import.import_replacement_images(self.operations)
        self.assertEqual(self.records(), [])

    def test_unresolved_production_deployment_refuses_import(self):
        marker = self.root / 'sotto-deploy' / 'unresolved.json'
        marker.parent.mkdir()
        marker.touch()
        with self.assertRaisesRegex(ValueError, 'existing-unresolved-production-deployment'):
            image_import.import_replacement_images(self.operations)
        self.assertEqual(self.records(), [])

    def test_nonlocal_daemon_refuses_before_either_pull(self):
        with (
            patch.dict(os.environ, DOCKER_HOST='tcp://remote.invalid:2375'),
            self.assertRaisesRegex(ValueError, 'local-linux-docker-daemon-required'),
        ):
            image_import.import_replacement_images(self.operations)
        self.assertEqual(self.records(), [])
