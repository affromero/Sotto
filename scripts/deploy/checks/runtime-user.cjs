const assert = require('node:assert/strict');
const { accessSync, constants, statSync } = require('node:fs');
const { createRequire } = require('node:module');
const { delimiter, join } = require('node:path');

function findOnPath(binary) {
  for (const entry of (process.env.PATH || '').split(delimiter)) {
    if (!entry) continue;
    const candidate = join(entry, binary);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

function main() {
  const owner = Number(process.env.EXPECTED_UID);
  const home = process.env.HOME;
  assert.ok(Number.isInteger(owner), 'EXPECTED_UID must be an integer');
  assert.ok(home, 'HOME must be set');
  const homeStat = statSync(home);
  assert.equal(process.getuid(), owner, 'The runtime matches the expected UID');
  assert.equal(homeStat.uid, owner, 'HOME is owned by the expected UID');
  for (const binary of ['claude', 'codex']) {
    const found = findOnPath(binary);
    assert.equal(found, null, `Container image must not bake ${binary} CLI (${found})`);
  }
  const applicationRequire = createRequire(join(process.cwd(), 'package.json'));
  const cliBridge = applicationRequire('thesidedoor-core/runtime/cli-bridge');
  assert.equal(
    typeof cliBridge.CliBridgeClient,
    'function',
    'The runtime image must bundle thesidedoor-core/runtime/cli-bridge'
  );
  console.log(`Runtime UID ${owner}, no baked CLIs, and host CLI bridge client verified.`);
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
