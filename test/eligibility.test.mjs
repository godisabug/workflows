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

async function eligible(changes = {}, reviews = [], comments = [], preferNative = false) {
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
        return comments;
      }
      assert.equal(fn, 'listReviews');
      assert.equal(args.pull_number, 7);
      return reviews;
    },
  };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { pull_request: current } };
  const saved = process.env;
  process.env = { ...saved, PREFER_NATIVE: String(preferNative) };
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
