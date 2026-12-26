import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workflow = readFileSync(new URL('../.github/workflows/codex-pr-review.yml', import.meta.url), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

export function workflowScript(name) {
  const marker = new RegExp(`^( *)// --- begin ${name} script.*\\n([\\s\\S]*?)^ *// --- end ${name} script ---$`, 'm');
  const block = marker.exec(workflow);
  assert.ok(block, `missing ${name} script`);
  const script = block[2].split('\n').map(line => line.slice(block[1].length)).join('\n');
  return new AsyncFunction('github', 'context', 'core', script);
}

export const staleStates = [
  { head: { sha: 'next' } }, { base: { ref: 'dev' } }, { state: 'closed' },
  { draft: true }, { labels: [{ name: 'No-Codex-Review' }] },
];
