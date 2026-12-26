import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/setup-repo.sh', import.meta.url));

// The fake gh only logs arguments. It reads the sample secret via stdin.
function run(t, state, args = ['project'], input = 'OPENAI_API_KEY=fake-value-for-testing\n') {
  const dir = mkdtempSync(join(tmpdir(), 'setup-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'secrets'), input, { mode: 0o600 });
  writeFileSync(join(dir, 'calls'), '');
  writeFileSync(join(dir, 'gh'), `#!/bin/bash
set -eu
echo "$*" | tr '\\n' ' ' >>"$CALLS"
echo >>"$CALLS"
case "$1 $2" in
  "api graphql")
    [[ "$STATE" != error ]] || exit 1
    workflow=-
    branch=-
    if [[ "$STATE" == installed ]]; then workflow=abc; fi
    if [[ "$STATE" == pending ]]; then branch=ci/codex-pr-review; fi
    printf 'stable\\t%040d\\t%s\\t%s\\n' 1 "$workflow" "$branch" ;;
  "api repos/"*) echo true ;;
  "secret list") if [[ "$STATE" == installed ]]; then echo OPENAI_API_KEY; fi ;;
  "secret set") [[ "$(cat)" == fake-value-for-testing ]] ;;
  "api -X" | "pr create") ;;
  "repo list") exit 1 ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
  const result = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: {
      PATH: dir + ':/usr/bin:/bin', OWNER: 'sample', STATE: state,
      CALLS: join(dir, 'calls'), CODEX_REVIEW_SECRETS: join(dir, 'secrets'),
    },
  });
  const calls = readFileSync(join(dir, 'calls'), 'utf8');
  assert.doesNotMatch(calls + result.stdout + result.stderr, /fake-value-for-testing/);
  return { calls, status: result.status, stderr: result.stderr };
}

test('setup opens a PR from its own branch and keeps the key out of arguments', t => {
  const { status, calls, stderr } = run(t, 'new');
  assert.equal(status, 0, stderr);
  assert.match(calls, /secret set OPENAI_API_KEY/);
  assert.match(calls, /api -X POST .*git\/refs .*ref=refs\/heads\/ci\/codex-pr-review/);
  assert.match(calls, /api -X PUT .*contents\/.*branch=ci\/codex-pr-review/);
  assert.doesNotMatch(calls, /branch=stable/);
  assert.match(calls, /pr create .*--base stable .*--head ci\/codex-pr-review/);
});

test('dry run, an existing workflow and a pending branch cannot write to a repository', t => {
  for (const [state, args] of [['new', ['-n', 'project']], ['installed'], ['pending']]) {
    const { status, calls, stderr } = run(t, state, args);
    assert.equal(status, 0, stderr);
    assert.doesNotMatch(calls, /api -X|pr create|secret set/);
  }
});

test('lookup and enumeration failures do not become empty successful runs', t => {
  for (const args of [['project'], ['--all']]) {
    const { status, calls } = run(t, 'error', args);
    assert.notEqual(status, 0);
    assert.doesNotMatch(calls, /api -X|pr create|secret set/);
  }
});

test('a malformed secrets line is rejected without printing its contents', t => {
  assert.notEqual(run(t, 'new', ['project'], 'fake-value-for-testing\n').status, 0);
});
