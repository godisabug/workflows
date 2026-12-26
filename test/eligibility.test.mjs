import { test } from 'node:test';
import assert from 'node:assert/strict';
import { staleStates, workflowScript } from './workflow-script.mjs';

const check = workflowScript('eligibility');
const author = { login: 'github-actions[bot]' };
const current = {
  number: 7, state: 'open', draft: false, head: { sha: 'current' }, base: { ref: 'main' }, labels: [],
};
const posted = {
  user: author, state: 'COMMENTED', body: '<!-- codex-pr-review -->\nReview', commit_id: 'current',
};

async function eligible(changes = {}, reviews = [], comments = [], preferNative = false, waitForNative = false) {
  const github = {
    rest: { issues: { listComments: "listComments" }, pulls: {
      get: async ({ pull_number }) => {
        assert.equal(pull_number, 7);
        return { data: { ...current, ...changes } };
      },
      listReviews: 'listReviews',
    } },
    paginate: async (fn, args) => {
      if (fn === 'listComments') {
        assert.equal(preferNative, true);
        assert.equal(args.issue_number, 7);
        return typeof comments === 'function' ? comments() : comments;
      }
      assert.equal(fn, 'listReviews');
      assert.equal(args.pull_number, 7);
      return reviews;
    },
  };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { pull_request: current } };
  const saved = process.env;
  process.env = { ...saved, PREFER_NATIVE: String(preferNative), WAIT_FOR_NATIVE: String(waitForNative) };
  try {
    return await check(github, context, { info() {}, notice() {} });
  } finally {
    process.env = saved;
  }
}

test('skips superseded, retargeted, closed, draft or opted-out reviews', async () => {
  for (const change of staleStates) {
    assert.equal(await eligible(change), false);
  }
});

test('deduplicates only a completed review by this workflow on this head', async () => {
  assert.equal(await eligible({}, [posted]), false);
  assert.equal(await eligible({}, [
    { ...posted, commit_id: 'old' }, { ...posted, state: 'PENDING' },
    { ...posted, user: { login: 'other' } }, { ...posted, body: 'other workflow' },
  ]), true);
});

function summary(status, commit_sha = 'current') {
  const state = JSON.stringify({ code_review: { status, commit_sha } });
  return {
    user: { login: 'chatgpt-codex-connector[bot]', type: 'Bot' },
    body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${state} -->`,
    updated_at: new Date().toISOString(),
  };
}

test('native review takes precedence only when requested, on this commit and by the expected app', async () => {
  for (const state of ['completed', 'running']) {
    assert.equal(await eligible({}, [], [summary(state)]), true);
    assert.equal(await eligible({}, [], [summary(state)], true), false);
  }
  for (const c of [
    summary('completed', 'old'), summary('failed'), summary('unknown'),
    { ...summary('running'), updated_at: '2001-01-01T00:00:00Z' },
    { ...summary('completed'), user: { type: 'User', login: 'other' } },
    { ...summary('completed'), body: '<!-- codex-review-state:v1 invalid -->' },
  ]) assert.equal(await eligible({}, [], [c], true), true);
});

function captureWaits(t) {
  let waited = 0;
  t.mock.method(globalThis, 'setTimeout', (resolve, ms) => {
    waited += ms;
    assert.ok(waited <= 180_000, 'waiting must be bounded');
    resolve();
  });
  return () => waited;
}

test('a late native result avoids a second model call, even with no running marker', async t => {
  const waited = captureWaits(t);
  const comments = () => waited() >= 128_000 ? [summary('completed')] : [];
  assert.equal(await eligible({}, [], comments, true, true), false);
  assert.ok(waited() >= 128_000);
});

test('wait only for first attempts with no matching marker, then fall back', async t => {
  const waited = captureWaits(t);
  assert.equal(await eligible({}, [], [], true), true);
  assert.equal(await eligible({}, [], [], false, true), true);
  assert.equal(await eligible({}, [], [summary('running')], true, true), false);
  assert.equal(await eligible({}, [], [summary('failed')], true, true), true);
  assert.equal(waited(), 0);
  assert.equal(await eligible({}, [], [summary('completed', 'old')], true, true), true);
  assert.ok(waited() > 0);
});

test('stop waiting as soon as the PR becomes ineligible', async t => {
  const waited = captureWaits(t);
  const changes = {};
  const comments = () => {
    changes.draft = true;
    return [];
  };
  assert.equal(await eligible(changes, [], comments, true, true), false);
  assert.ok(waited() > 0 && waited() <= 15_000);
});
