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

async function eligible(changes = {}, reviews = []) {
  const github = {
    rest: { pulls: {
      get: async ({ pull_number }) => {
        assert.equal(pull_number, 7);
        return { data: { ...current, ...changes } };
      },
      listReviews: 'listReviews',
    } },
    paginate: async (fn, args) => {
      assert.equal(fn, 'listReviews');
      assert.equal(args.pull_number, 7);
      return reviews;
    },
  };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { pull_request: current } };
  return check(github, context, { info() {}, notice() {} });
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
