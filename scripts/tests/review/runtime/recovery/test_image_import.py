"""Check durable protection across capacity rejection and import retry."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from images.fixtures import PROVENANCE, receipt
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
        with patch.dict(os.environ, DOCKER_HOST='tcp://remote.invalid:2375'):
            with self.assertRaisesRegex(ValueError, 'local-linux-docker-daemon-required'):
                image_import.import_replacement_images(self.operations)
        self.assertEqual(self.records(), [])
