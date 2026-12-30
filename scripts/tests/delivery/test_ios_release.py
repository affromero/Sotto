"""Check release admission without an Apple account or signing credentials."""

from __future__ import annotations

import os
import plistlib
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.ci import ios_release as release

SHA = '1' * 40
ASSOCIATED = ['applinks:sotto.fm', 'applinks:sotto.afromero.co']


class ReleaseAdmissionTests(unittest.TestCase):
    def admit(self, *, head: str = SHA, repository: str = release.REPO,
              job: str = 'success', job_sha: str = SHA) -> None:
        def github(path: str) -> dict:
            if path == 'commits/main':
                return {'sha': head}
            workflow = 'ci.yml' if '/ci.yml/' in path else 'release-surfaces-ci.yml'
            if path.startswith('actions/workflows/'):
                return {'workflow_runs': [{
                    'head_sha': SHA, 'head_branch': 'main', 'event': 'push',
                    'head_repository': {'full_name': repository},
                    'path': f'.github/workflows/{workflow}', 'status': 'completed',
                    'id': 1 if workflow == 'ci.yml' else 2, 'conclusion': 'success',
                }]}
            if path.startswith('actions/runs/1/jobs'):
                return {'jobs': [{'name': 'ci / Lint, Type Check, Test & Build',
                                  'head_sha': SHA, 'conclusion': 'success'}]}
            return {'jobs': [{'name': 'ios', 'head_sha': job_sha, 'conclusion': job}]}

        with patch.object(release, 'github', github):
            release.check_revision(SHA)

    def test_current_main_with_both_checks_can_sign(self) -> None:
        self.admit()

    def test_green_workflow_cannot_replace_missing_device_tests(self) -> None:
        for mismatch in ({'head': '2' * 40}, {'repository': 'other/Sotto'},
                         {'job': 'skipped'}, {'job_sha': '2' * 40}):
            with self.subTest(mismatch=mismatch), self.assertRaises(SystemExit):
                self.admit(**mismatch)


class SignedAppTests(unittest.TestCase):
    def setUp(self) -> None:
        self.signed = {
            'application-identifier': '2HVQQ4W769.fm.sotto.app',
            'com.apple.developer.team-identifier': '2HVQQ4W769',
            'get-task-allow': False, 'beta-reports-active': True,
            'com.apple.developer.associated-domains': ASSOCIATED,
        }
        self.info = {
            'CFBundleIdentifier': 'fm.sotto.app', 'CFBundleShortVersionString': '1.3.0',
            'CFBundleVersion': '31', 'UIDeviceFamily': [1, 2],
            'ITSAppUsesNonExemptEncryption': False,
        }

    def test_debug_wrong_team_or_missing_applinks_cannot_ship(self) -> None:
        for name, value in (
            ('get-task-allow', True), ('beta-reports-active', False),
            ('application-identifier', '2HVQQ4W769.fm.sotto.app.tests'),
            ('com.apple.developer.team-identifier', 'other'),
            ('com.apple.developer.associated-domains', ASSOCIATED[:1]),
        ):
            with self.subTest(name=name), self.assertRaises(SystemExit):
                release.check_signing({**self.signed, name: value}, ASSOCIATED)

    def test_build_renumbering_or_missing_ipad_support_blocks_distribution(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory)
            for change in ({'CFBundleVersion': '32'}, {'UIDeviceFamily': [1]},
                           {'CFBundleShortVersionString': '1.2.0'}):
                (app / 'Info.plist').write_bytes(plistlib.dumps({**self.info, **change}))
                with self.subTest(change=change), self.assertRaises(SystemExit):
                    release.check_app(app, '1.3.0', '31')

    def test_only_explicit_upload_after_validation_sends_the_checked_ipa(self) -> None:
        for upload, valid in [(False, True), (True, False), (True, True)]:
            with self.subTest(upload=upload, valid=valid), tempfile.TemporaryDirectory() as tmp:
                work = Path(tmp)
                archive = work / 'Sotto.xcarchive'
                ipa = work / 'export/Sotto.ipa'
                ipa.parent.mkdir()
                ipa.write_bytes(b'test')
                for app in [archive / 'Products/Applications/Sotto.app',
                            work / 'unpacked/Payload/Sotto.app']:
                    app.mkdir(parents=True)
                    (app / 'Info.plist').write_bytes(plistlib.dumps(self.info))
                requests = []

                def apple(directory: Path, command: list[str]) -> None:
                    if command[0] == 'xcodebuild':
                        options = plistlib.loads((directory / 'ExportOptions.plist').read_bytes())
                        self.assertEqual(options['destination'], 'export')
                        self.assertFalse(options['manageAppVersionAndBuildNumber'])
                        return
                    self.assertEqual(command[3:5], ['-f', str(ipa)])
                    requests.append(command[2])
                    if command[2] == '--validate-app' and not valid:
                        raise SystemExit('Validation failed')

                def codesign(command: list[str], *, stderr: int | None = None) -> bytes:
                    if '--entitlements' in command:
                        if '--xml' not in command or stderr == subprocess.STDOUT:
                            return b'[Dict]'
                        return plistlib.dumps(self.signed)
                    return b'Authority=Apple Distribution: Example' if stderr == subprocess.STDOUT else b''

                with (
                    patch.dict(os.environ, RELEASE_VERSION='1.3.0', RELEASE_BUILD='31',
                               ASC_API_KEY_ID='A' * 10, ASC_ISSUER_ID='a' * 36,
                               ASC_API_KEY_P8='dGVzdA=='),
                    patch.object(release, 'apple_tool', apple),
                    patch('subprocess.run'),
                    patch('subprocess.check_output', codesign),
                ):
                    if valid:
                        release.distribute(work, archive, upload)
                    else:
                        with self.assertRaisesRegex(SystemExit, 'Validation failed'):
                            release.distribute(work, archive, upload)
                expected = ['--validate-app']
                if upload and valid:
                    expected.append('--upload-app')
                self.assertEqual(requests, expected)
