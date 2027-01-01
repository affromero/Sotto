"""Check release admission without an Apple account or signing credentials."""

from __future__ import annotations

import base64
import os
import plistlib
import subprocess
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from scripts.ci import ios_release as release

SHA = '1' * 40
ASSOCIATED = ['applinks:sotto.fm', 'applinks:sotto.afromero.co']
PROFILE = '35AC09CC-8E12-4E9D-B2CB-E34300B604F6'
SELECTOR = 'FF97352B9A68BBFEC304D32A402FFC8A4033ADB0'


class ReleaseAdmissionTests(unittest.TestCase):
    def admit(self, *, head: str = SHA, repository: str = release.REPO,
              job: str = 'success', job_sha: str = SHA) -> None:
        def github(path: str) -> dict[str, object]:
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

    def test_both_selected_and_archived_device_sdks_must_qualify(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / 'Sotto.xcarchive'
            app = archive / 'Products/Applications/Sotto.app'
            app.mkdir(parents=True)
            for selected, built in (('26.5', '27.1'), ('27.1', '26.5')):
                (app / 'Info.plist').write_bytes(plistlib.dumps({
                    'DTSDKName': f'iphoneos{built}', 'MinimumOSVersion': '18.0',
                }))
                with (
                    self.subTest(selected=selected, archived=built),
                    patch('subprocess.check_output', return_value=selected + '\n'),
                    patch('subprocess.run'),
                    self.assertRaisesRegex(SystemExit, 'iphoneos26[.]5'),
                ):
                    release.archive_app(archive)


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
            'CFBundleVersion': '32', 'UIDeviceFamily': [1, 2],
            'ITSAppUsesNonExemptEncryption': False,
            'DTSDKName': 'iphoneos27.1',
        }

    def test_app_requires_an_ios_27_or_newer_device_sdk(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory)
            plist = app / 'Info.plist'
            for sdk in (None, 'iphoneos26.5', 'iphonesimulator27.1',
                        'iphoneos27.bad', 'iphoneos27.1beta'):
                with self.subTest(sdk=sdk):
                    info = self.info.copy()
                    if sdk is None:
                        del info['DTSDKName']
                    else:
                        info['DTSDKName'] = sdk
                    plist.write_bytes(plistlib.dumps(info))
                    with self.assertRaisesRegex(SystemExit, 'iOS 27'):
                        release.check_app(app, '1.3.0', '32')
            for sdk in ('iphoneos27.0', 'iphoneos28.2'):
                with self.subTest(sdk=sdk):
                    plist.write_bytes(
                        plistlib.dumps({**self.info, 'DTSDKName': sdk})
                    )
                    release.check_app(app, '1.3.0', '32')

    def test_debug_wrong_team_or_missing_applinks_cannot_ship(self) -> None:
        for name, value in (
            ('get-task-allow', True), ('beta-reports-active', False),
            ('application-identifier', '2HVQQ4W769.fm.sotto.app.tests'),
            ('com.apple.developer.team-identifier', 'other'),
            ('com.apple.developer.associated-domains', ASSOCIATED[:1]),
            ('com.apple.developer.associated-domains', '*'),
        ):
            with self.subTest(name=name), self.assertRaises(SystemExit):
                release.check_signing({**self.signed, name: value}, ASSOCIATED)

    def test_build_renumbering_or_missing_ipad_support_blocks_distribution(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory)
            for change in ({'CFBundleVersion': '31'}, {'UIDeviceFamily': [1]},
                           {'CFBundleShortVersionString': '1.2.0'}):
                (app / 'Info.plist').write_bytes(plistlib.dumps({**self.info, **change}))
                with self.subTest(change=change), self.assertRaises(SystemExit):
                    release.check_app(app, '1.3.0', '32')

    def test_manual_request_without_identity_cannot_use_cloud_signing(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            archive = work / 'Sotto.xcarchive'
            app = archive / 'Products/Applications/Sotto.app'
            app.mkdir(parents=True)
            (app / 'Info.plist').write_bytes(plistlib.dumps(self.info))
            with (
                patch.dict(
                    os.environ,
                    clear=True,
                    IOS_SIGNING='manual',
                    RELEASE_VERSION='1.3.0',
                    RELEASE_BUILD='32',
                    ASC_API_KEY_ID='A' * 10,
                    ASC_ISSUER_ID='a' * 36,
                    ASC_API_KEY_P8='dGVzdA==',
                ),
                patch.object(
                    release,
                    'apple_tool',
                    side_effect=AssertionError('Contacted Apple'),
                ),
                self.assertRaisesRegex(SystemExit, 'Missing manual signing'),
            ):
                release.distribute(work, archive, upload=True)

    def profile(self) -> dict[str, object]:
        return {
            'UUID': PROFILE,
            'Platform': ['iOS', 'visionOS'],
            'Entitlements': {**self.signed, release.DOMAINS: '*'},
            'TeamIdentifier': ['2HVQQ4W769'],
            'ApplicationIdentifierPrefix': ['2HVQQ4W769'],
            'ExpirationDate': datetime(2099, 1, 1),
            'DeveloperCertificates': [b'sample certificate'],
        }

    def test_rejects_expired_non_store_and_ambiguous_profiles(self) -> None:
        for change in (
            {'ExpirationDate': datetime(2020, 1, 1)},
            {'ProvisionedDevices': ['phone']},
            {'ProvisionsAllDevices': True},
            {'DeveloperCertificates': [b'one', b'two']},
            {'Platform': ['OSX']},
            {'UUID': '../profile'},
            {'Entitlements': {**self.signed, release.DOMAINS: []}},
            {'TeamIdentifier': ['other']},
        ):
            with (
                self.subTest(change=change),
                tempfile.TemporaryDirectory() as tmp,
            ):
                profile = plistlib.dumps({**self.profile(), **change})
                with (
                    patch(
                        'subprocess.run',
                        return_value=subprocess.CompletedProcess(
                            [],
                            0,
                            stdout=profile,
                        ),
                    ),
                    self.assertRaises(SystemExit),
                ):
                    release.app_store_profile(
                        Path(tmp), Path('input'), ASSOCIATED
                    )

    def test_failed_manual_export_restores_the_runner_and_stops_upload(
        self,
    ) -> None:
        for failure in (
            'import',
            'unmatched',
            'export',
            'sdk',
            'certificate',
            'profile',
        ):
            with (
                self.subTest(failure=failure),
                tempfile.TemporaryDirectory() as tmp,
            ):
                self.exercise_release(Path(tmp), 'manual', True, failure)

    def test_only_explicit_upload_after_validation_sends_the_checked_ipa(
        self,
    ) -> None:
        for mode in ('automatic', 'manual'):
            for upload, failure in [
                (False, ''),
                (True, 'validation'),
                (True, ''),
            ]:
                with (
                    self.subTest(mode=mode, upload=upload, failure=failure),
                    tempfile.TemporaryDirectory() as tmp,
                ):
                    self.exercise_release(Path(tmp), mode, upload, failure)

    def exercise_release(
        self, work: Path, mode: str, upload: bool, failure: str
    ) -> None:
        archive = work / 'Sotto.xcarchive'
        exported = work / 'unpacked/Payload/Sotto.app'
        for app in (archive / 'Products/Applications/Sotto.app', exported):
            app.mkdir(parents=True)
            (app / 'Info.plist').write_bytes(plistlib.dumps(self.info))
        profiles = (
            work / 'Library/Developer/Xcode/UserData/Provisioning Profiles'
        )
        installed = profiles / f'{PROFILE}.mobileprovision'
        original = '/login with space.keychain-db'
        search = [original]
        keychains: set[str] = set()
        requests: list[str] = []
        ipa = work / 'export/Sotto.ipa'

        def command(
            argv: list[str] | tuple[str, ...], **kwargs: object
        ) -> subprocess.CompletedProcess[bytes]:
            args = list(map(str, argv))
            tool, op = args[:2]
            output = b''
            self.assertNotIn('SOTTO_IOS_P12_PASSWORD', os.environ)
            self.assertNotIn('ASC_API_KEY_P8', os.environ)
            if tool == 'security':
                self.assertEqual(mode, 'manual')
                if op == 'list-keychains':
                    if '-s' in args:
                        search[:] = args[args.index('-s') + 1 :]
                    else:
                        output = f'    "{original}"\n'.encode()
                elif op == 'create-keychain':
                    keychains.add(args[-1])
                elif op == 'delete-keychain':
                    keychains.remove(args[-1])
                elif op == 'import' and failure == 'import':
                    return subprocess.CompletedProcess(
                        args, 1, stderr=b'private data'
                    )
                elif op == 'find-identity' and failure != 'unmatched':
                    output = f'1) {SELECTOR} "Apple Distribution: Example"\n'.encode()
            elif op == 'cms':
                self.assertIn('-verify', args)
                self.assertIn('-CAfile', args)
                output = plistlib.dumps(self.profile())
            elif tool == 'codesign' and '--entitlements' in args:
                self.assertIn('--xml', args)
                self.assertNotEqual(kwargs.get('stderr'), subprocess.STDOUT)
                output = plistlib.dumps(self.signed)
            elif tool == 'codesign' and op == '-dv':
                self.assertEqual(kwargs.get('stderr'), subprocess.STDOUT)
                output = b'Authority=Apple Distribution: Example'
            elif tool == 'codesign' and op == '-d':
                option = next(
                    a for a in args if a.startswith('--extract-certificates=')
                )
                leaf = Path(option.split('=', 1)[1] + '0')
                leaf.write_bytes(
                    b'wrong'
                    if failure == 'certificate'
                    else b'sample certificate'
                )
            elif tool == 'xcodebuild':
                options = Path(args[args.index('-exportOptionsPlist') + 1])
                settings = plistlib.loads(options.read_bytes())
                self.assertEqual(settings['destination'], 'export')
                self.assertFalse(settings['manageAppVersionAndBuildNumber'])
                self.assertEqual(settings['signingStyle'], mode)
                if mode == 'manual':
                    self.assertNotIn('-allowProvisioningUpdates', args)
                    self.assertNotIn('-authenticationKeyPath', args)
                    self.assertIn(search[0], keychains)
                    self.assertEqual(installed.read_bytes(), b'provision')
                    self.assertEqual(settings['signingCertificate'], SELECTOR)
                    self.assertEqual(
                        settings['provisioningProfiles'],
                        {'fm.sotto.app': PROFILE},
                    )
                    (exported / 'embedded.mobileprovision').write_bytes(
                        b'wrong'
                        if failure == 'profile'
                        else installed.read_bytes()
                    )
                else:
                    self.assertIn('-allowProvisioningUpdates', args)
                    self.assertIn('-authenticationKeyPath', args)
                if failure == 'export':
                    return subprocess.CompletedProcess(args, 1, stdout=b'')
                if failure == 'sdk':
                    (exported / 'Info.plist').write_bytes(
                        plistlib.dumps({**self.info, 'DTSDKName': 'iphoneos26.5'})
                    )
                ipa.parent.mkdir()
                ipa.write_bytes(b'ipa')
            elif tool == 'xcrun':
                self.assertEqual(args[3:5], ['-f', str(ipa)])
                requests.append(args[2])
                if failure == 'validation':
                    return subprocess.CompletedProcess(args, 1, stdout=b'')
            return subprocess.CompletedProcess(args, 0, stdout=output)

        credentials = (
            {
                'SOTTO_IOS_P12_PASSWORD': 'sample',
                'SOTTO_IOS_P12_BASE64': base64.b64encode(b'bundle').decode(),
                'SOTTO_IOS_PROFILE_BASE64': base64.b64encode(
                    b'provision'
                ).decode(),
            }
            if mode == 'manual'
            else {}
        )
        with (
            patch.dict(
                os.environ,
                clear=True,
                HOME=str(work),
                IOS_SIGNING=mode,
                RELEASE_VERSION='1.3.0',
                RELEASE_BUILD='32',
                ASC_API_KEY_ID='A' * 10,
                ASC_ISSUER_ID='a' * 36,
                ASC_API_KEY_P8='dGVzdA==',
                **credentials,
            ),
            patch('subprocess.run', command),
        ):
            if failure:
                reason = {
                    'import': 'security import failed',
                    'unmatched': 'identity do not match',
                    'export': 'xcodebuild failed',
                    'sdk': 'iOS 27',
                    'certificate': 'Unexpected IPA certificate',
                    'profile': 'Unexpected IPA certificate',
                    'validation': 'xcrun failed',
                }[failure]
                with self.assertRaisesRegex(SystemExit, reason) as error:
                    release.distribute(work, archive, upload)
                self.assertNotIn('private data', str(error.exception))
                self.assertNotIn('sample', str(error.exception))
            else:
                release.distribute(work, archive, upload)
        expected = (
            [] if failure and failure != 'validation' else ['--validate-app']
        )
        if upload and not failure:
            expected.append('--upload-app')
        self.assertEqual(requests, expected)
        self.assertFalse(installed.exists())
        self.assertEqual(search, [original])
        self.assertEqual(keychains, set())
