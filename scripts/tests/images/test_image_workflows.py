"""Keep image receipts and stable caches on trusted publishing paths."""

from __future__ import annotations

import fnmatch
import json
import os
import re
import subprocess
import unittest
from pathlib import Path

from images.fixtures import ROOT, ReceiptFixture


def _dockerignore_excludes(rules: list[str], rel_path: str) -> bool:
    excluded = False
    parts = rel_path.split('/')
    for raw in rules:
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        negated = line.startswith('!')
        pattern = line[1:].strip('/') if negated else line.strip('/')
        candidates = [
            '/'.join(parts[:index]) for index in range(1, len(parts) + 1)
        ]
        matched = any(
            fnmatch.fnmatch(candidate, pattern)
            or (
                pattern.startswith('**/')
                and fnmatch.fnmatch(candidate, pattern[3:])
            )
            for candidate in candidates
        )
        if matched:
            excluded = not negated
    return excluded


def _package_deps(manifest: Path) -> set[str]:
    data = json.loads(manifest.read_text())
    deps: set[str] = set()
    for section in ('dependencies', 'devDependencies', 'optionalDependencies'):
        deps.update(data.get(section, {}).keys())
    return deps


class ImageWorkflowTests(ReceiptFixture):
    @staticmethod
    def workflow_jobs_json() -> str:
        result = subprocess.run([
            'node', '-e',
            'process.stdout.write(JSON.stringify(require("yaml").parse('
            'require("node:fs").readFileSync(process.argv[1], "utf8")).jobs))',
            str(ROOT / '.github/workflows/deploy.yml'),
        ], cwd=ROOT, text=True, capture_output=True, check=True)
        return result.stdout

    def test_production_images_and_receipts_target_native_arm64(self) -> None:
        jobs = json.loads(self.workflow_jobs_json())
        for role in ('worker-base', 'showcase', 'personal', 'workers'):
            job = jobs[role]
            self.assertEqual(job['runs-on'], 'ubuntu-24.04-arm')
            build = next(step['with'] for step in job['steps']
                         if step.get('uses', '').startswith('docker/build-push-action@'))
            self.assertEqual(build['platforms'], 'linux/arm64')
            for tag in build['tags'].splitlines():
                self.assertTrue(tag.endswith('-arm64'), tag)
            for key in ('cache-from', 'cache-to'):
                self.assertIn('-arm64', build[key])
            publish = next(step['run'] for step in job['steps']
                           if step.get('id') == 'publish')
            self.assertLess(publish.index('{{.Architecture}}'),
                            publish.index('docker push'))
            if role != 'worker-base':
                self.assertIn('images.collect --platform linux/arm64', publish)
        assembly = next(step['run'] for step in jobs['release-record']['steps']
                        if 'images.metadata' in step.get('run', ''))
        self.assertIn('--platform linux/arm64', assembly)

    def test_reruns_download_exact_receipts_and_preserve_attempt_artifacts(
        self,
    ) -> None:
        jobs = json.loads(self.workflow_jobs_json())
        for role in ('showcase', 'personal', 'workers'):
            job = jobs[role]
            upload = next(step for step in job['steps']
                          if step.get('id') == 'metadata')
            self.assertEqual(job['outputs']['metadata-id'],
                             '${{ steps.metadata.outputs.artifact-id }}')
            self.assertEqual(
                upload['with']['name'],
                'production-image-metadata-${{ env.RELEASE_SHA }}-'
                + role + '-${{ github.run_attempt }}')
            self.assertFalse(upload['with'].get('overwrite', False))
        steps = jobs['release-record']['steps']
        selection = next(step for step in steps
                         if step.get('id') == 'receipts')
        self.assertEqual(selection['env'], {
            role.upper() + '_METADATA_ID':
                '${{ needs.' + role + '.outputs.metadata-id }}'
            for role in ('showcase', 'personal', 'workers')
        })
        output = self.root / 'selected-ids'
        for identifiers, admitted in (
            (('101', '102', '103'), True), (('', '102', '103'), False),
            (('101', '101', '103'), False), (('0', '102', '103'), False),
            (('101\n102', '102', '103'), False),
        ):
            with self.subTest(identifiers=identifiers):
                status = subprocess.run(
                    ['bash', '-e', '-o', 'pipefail', '-c', selection['run']],
                    env={**os.environ, 'GITHUB_OUTPUT': str(output),
                         **dict(zip(selection['env'], identifiers))},
                    text=True, capture_output=True,
                )
                self.assertEqual(status.returncode == 0, admitted,
                                 status.stdout + status.stderr)
                if admitted:
                    self.assertEqual(output.read_text(), 'ids=101,102,103\n')
        download = next(step for step in steps if step.get('uses', '')
                        .startswith('actions/download-artifact@'))
        self.assertNotIn('pattern', download['with'])
        self.assertEqual(download['with']['artifact-ids'],
                         '${{ steps.receipts.outputs.ids }}')
        self.assertEqual(download['with']['run-id'], '${{ github.run_id }}')
        self.assertEqual(download['with']['repository'],
                         '${{ github.repository }}')
        self.assertIs(download['with']['merge-multiple'], True)
        final = next(step for step in steps if step.get('uses', '')
                     .startswith('actions/upload-artifact@'))
        self.assertIs(final['with']['overwrite'], True)
        self.assertEqual(final['with']['path'].splitlines(), [
            'delivery/production-release.json',
            'delivery/production-release-metadata.json',
        ])

    def test_production_collects_all_smoked_images_in_matching_stores(
        self,
    ) -> None:
        source = (ROOT / '.github/workflows/deploy.yml').read_text()
        for role in ('showcase', 'personal', 'workers'):
            start = source.index(f'\n  {role}:\n')
            # Job names have exactly two spaces. Step indentation is deeper.
            end = next((index for index in range(start + 5, len(source))
                        if source.startswith('\n  ', index)
                        and source[index + 3] != ' '), len(source))
            job = source[start:end]
            self.assertIn('containerd-snapshotter', job)
            self.assertLess(job.index('smoke-'), job.index('images.collect'))
            self.assertIn(f'--role {role}', job)
            self.assertIn('SOURCE_RUN_ID:', job)
            self.assertIn('type=registry', job)
            self.assertNotIn('type=gha', job)
        self.assertIn('delivery/production-release-metadata.json', source)
        self.assertIn('merge-multiple: true', source)

    def test_release_identity_does_not_precede_worker_filesystem_layers(
        self,
    ) -> None:
        source = (ROOT / 'apps/web/Dockerfile.workers').read_text()
        metadata = source.index('ARG COMMIT_SHA=')
        self.assertGreater(metadata, source.rfind('\nRUN '))
        self.assertGreater(metadata, source.rfind('\nCOPY '))
        self.assertIn('ENV COMMIT_SHA=${COMMIT_SHA}', source[metadata:])
        cleanup = source.index('RUN node /tmp/prune-worker.cjs')
        self.assertLess(cleanup, source.index('# ---- Stage 2:'))

    def test_browser_cache_input_tracks_only_exact_locked_version(
        self,
    ) -> None:
        result = subprocess.run([
            'node', str(ROOT / 'scripts/deploy/images/playwright-version.cjs'),
        ], text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        lock = json.loads((ROOT / 'package-lock.json').read_text())
        version = lock['packages']['node_modules/playwright']['version']
        self.assertEqual(result.stdout.strip(), version)
        base = (ROOT / 'apps/web/Dockerfile.workers-base').read_text()
        self.assertNotIn('COPY package-lock.json', base)
        for workflow in ('deploy.yml', 'oss-image.yml'):
            source = (ROOT / '.github/workflows' / workflow).read_text()
            self.assertIn('PLAYWRIGHT_VERSION=${{ env.PLAYWRIGHT_VERSION }}',
                          source)
            self.assertIn('playwright-version.cjs', source)

    def test_web_docker_context_excludes_omitted_workspace_imports(
        self,
    ) -> None:
        rules = (ROOT / '.dockerignore').read_text().splitlines()
        dockerfile = (ROOT / 'apps/web/Dockerfile').read_text()
        copied_manifests = {
            'package.json',
            *re.findall(r'^COPY\s+(\S+/package\.json)\s+', dockerfile, re.M),
        }
        installed_deps: set[str] = set()
        for rel in copied_manifests:
            installed_deps.update(_package_deps(ROOT / rel))

        omitted_deps: set[str] = set()
        for manifest in sorted((ROOT / 'packages').glob('*/package.json')):
            rel = manifest.relative_to(ROOT).as_posix()
            if rel not in copied_manifests:
                omitted_deps.update(_package_deps(manifest) - installed_deps)
        self.assertIn('@modelcontextprotocol/sdk', omitted_deps)

        import_re = re.compile(
            r"""(?:from|import)\s+['"]([^'"]+)['"]"""
            r"""|require\(\s*['"]([^'"]+)['"]\s*\)"""
        )
        leaked: list[str] = []
        for root_dir, dirs, files in os.walk(ROOT / 'apps/web'):
            rel_dir = Path(root_dir).relative_to(ROOT).as_posix()
            dirs[:] = [
                name for name in sorted(dirs)
                if name not in ('node_modules', '.next', 'dist')
                and not _dockerignore_excludes(rules, f'{rel_dir}/{name}')
            ]
            for filename in sorted(files):
                if not filename.endswith(('.ts', '.tsx')):
                    continue
                rel_file = f'{rel_dir}/{filename}'
                if _dockerignore_excludes(rules, rel_file):
                    continue
                text = (Path(root_dir) / filename).read_text(errors='ignore')
                for match in import_re.finditer(text):
                    spec = match.group(1) or match.group(2)
                    for dep in omitted_deps:
                        if spec == dep or spec.startswith(f'{dep}/'):
                            leaked.append(f'{rel_file}: {spec}')
        self.assertEqual(leaked, [])

        for path in (
            'apps/web/tests/sample.test.ts',
            'apps/web/e2e/terminal.spec.ts',
            'e2e/run.mjs',
        ):
            self.assertTrue(
                _dockerignore_excludes(rules, path),
                f'.dockerignore must exclude {path}',
            )


if __name__ == '__main__':
    unittest.main()
