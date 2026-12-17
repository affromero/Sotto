"""Single-project rollback checks against a simulated Docker boundary."""

from copy import deepcopy
import json
import os
import runpy
import subprocess
import unittest
from unittest.mock import patch

import test_deploy_processes as processes


verify = runpy.run_path(
    str(processes.ROOT / 'scripts/deploy/runtime/verify-restored.py')
)['verify']


class RestoredTests(unittest.TestCase):
    def setUp(self) -> None:
        case = processes.CompatibilityReviewTests()
        case.setUp()
        self.addCleanup(case.tearDown)
        self.enterContext(patch.dict(os.environ, case.environment))
        self.fixture = case.legacy_continuity_fixture()
        self.path = case.root / 'stopped.json'
        self.rows = self.fixture['rows']
        self.ids = self.fixture['candidates']
        self.proof = {}
        activation = self.fixture['review']['providerActivation']
        for service, runtime in activation['previousRuntimes'].items():
            original = runtime['containerId']
            self.proof[service] = {
                'containerId': original, 'imageId': runtime['imageId'],
                'exitCode': 143 if service == 'web' else 0,
            }
            row = self.rows[original]
            row['Config']['Labels']['com.docker.compose.project'] = (
                case.environment['SOTTO_STACK']
            )
            row['State'].update(
                Status='running', Error='', Dead=False, Paused=False,
                Restarting=False, Health={'Status': 'healthy'},
            )
            row['HostConfig'] = {'RestartPolicy': {
                'Name': 'unless-stopped', 'MaximumRetryCount': 0,
            }}
            self.rows[self.ids[service]] = dict(deepcopy(row), Id=self.ids[service])

    def check(self, docker=None):
        self.path.write_text(json.dumps(self.proof))
        self.path.chmod(0o600)
        with patch.object(subprocess, 'run', side_effect=docker or self.fixture['docker']):
            return verify(self.fixture['bound'], self.path)

    def test_recreated_and_retained_services(self):
        self.assertEqual(self.check(), self.ids)
        self.ids['web'] = self.proof['web']['containerId']
        self.assertEqual(self.check(), self.ids)

    def test_no_duplicate_or_replaced_writers(self):
        for duplicate in (True, False):
            observed = False

            def docker(args, **options):
                nonlocal observed
                result = self.fixture['docker'](args, **options)
                if 'label=com.docker.compose.service=workers-light' in args:
                    if duplicate:
                        result.stdout += b'f' * 64 + b'\n'
                    elif observed:
                        result.stdout = b'f' * 64 + b'\n'
                    observed = True
                return result

            with self.assertRaises(ValueError):
                self.check(docker)

    def test_stop_proof_matches_reviewed_writer(self):
        for change in (
            {'containerId': self.ids['workers-heavy']},
            {'imageId': 'sha256:' + '0' * 64},
            {'exitCode': 143}, {'exitCode': False},
        ):
            with patch.dict(self.proof['workers-heavy'], change):
                with self.assertRaises(ValueError):
                    self.check()
        del self.proof['web']
        with self.assertRaises(ValueError):
            self.check()

    def test_bad_rollback_never_passes(self):
        row = self.rows[self.ids['workers-pipeline']]
        for target, change in (
            (row, {'Image': 'sha256:' + '0' * 64}),
            (row['Config'], {'Env': ['SOTTO_PROVIDER_ACTIVATION_FILE=/tmp/changed']}),
            (row['HostConfig'], {'RestartPolicy': {'Name': 'always'}}),
            (row['State'], {'Health': {'Status': 'starting'}}),
            (row['State'], {'Paused': True}),
            (row['State'], {'Restarting': True}),
        ):
            with self.subTest(change=change), patch.dict(target, change):
                with self.assertRaises(ValueError):
                    self.check()
