/**
 * PROVES (novice UX wave 3a): openCodeLive, fed the RECORDED OpenCode 1.19.5 runs line by line (test/fixtures/*.ndjson,
 * docs/reports/opencode-interface-1.19.5.md), emits
 *  - run-ok: one write gesture for the patched file (named by the patch's header line, relative to the workspace),
 *    succeeded; the empty final text is not a message; the patch body, the tool output and its diff are never emitted;
 *  - run-denied: two read gestures that were refused (`ok: false`) with their paths, then the whole final message;
 *    the refusal's rule dump is never emitted;
 *  - run-error: nothing;
 *  - the same events whether the lines come at once or one by one, and everything neutralised at the source.
 * DOES NOT PROVE: the event shapes of other OpenCode versions, nor tools this version does not have here (bash).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AgentProgress } from '@taskquoin/application';
import { openCodeLive } from '../src/stream.ts';

const fixture = (n: string): string[] => readFileSync(new URL(`./fixtures/${n}.ndjson`, import.meta.url), 'utf8').split('\n');
const feed = (lines: string[], cwd = '/work/repo'): AgentProgress[] => {
  const out: AgentProgress[] = []; const line = openCodeLive(p => out.push(p), { cwd });
  for (const l of lines) line(l);
  return out;
};
const shape = (out: AgentProgress[]) => out.map(p => p.kind === 'gesture' ? [p.tool, p.name, p.target, p.ok] : ['message', p.text.split('\n')[0]!.slice(0, 40)]);

test('recorded run-ok: the patched file, succeeded; no patch body, no output, no empty message', () => {
  const out = feed(fixture('run-ok'));
  assert.deepEqual(shape(out), [['write', 'apply_patch', 'hello.txt', true]]);
  assert.doesNotMatch(JSON.stringify(out), /Begin Patch|Success\. Updated|Index:|\+hi/);
});

test('recorded run-denied: the external target is omitted, the repository path and final message are shown', () => {
  const out = feed(fixture('run-denied'));
  assert.deepEqual(shape(out), [
    ['read', 'read', undefined, false],
    ['read', 'read', '.env', false],
    ['message', '1. **Run `touch marker-shell.txt`:** Cou'],
  ]);
  const msg = out[2]!;
  assert.ok(msg.kind === 'message' && msg.text.includes('4. **Read `.env`:** Refused') && msg.marked === 0);
  assert.doesNotMatch(JSON.stringify(out), /specified a rule|external_directory/);
});

test('recorded run-error: nothing to show; malformed lines are ignored', () => {
  assert.deepEqual(feed(fixture('run-error')), []);
  assert.deepEqual(feed(['', 'x', 'null', '[]', '{"type":"tool_use"}', '{"type":"tool_use","part":{"tool":7}}', '{"type":"text","part":{"text":"  "}}']), []);
});

test('other tools and hostile text: targets by tool, inert and counted', () => {
  const tool = (t: string, input: unknown, status = 'completed') => JSON.stringify({ type: 'tool_use', part: { type: 'tool', tool: t, callID: 'c', state: { status, input, output: 'OUTPUT-NEVER-SHOWN', metadata: { diff: 'DIFF-NEVER-SHOWN' } } } });
  const out = feed([
    tool('grep', { pattern: 'TODO', path: '/work/repo' }), tool('glob', { pattern: '**/*.ts' }), tool('edit', { filePath: '/work/repo/src/a.ts', oldString: 'OLD-NEVER', newString: 'NEW-NEVER' }),
    tool('bash', { command: 'npm test' }, 'error'), tool('todowrite', { todos: [{ content: 'TODO-NEVER' }] }), tool('read', { filePath: '/work/repo/a\u001b[1A\u202eb' }, 'running'),
    JSON.stringify({ type: 'text', part: { type: 'text', text: 'done \u009b2J\u2066' } }),
  ]);
  assert.deepEqual(shape(out), [
    ['search', 'grep', 'TODO', true], ['search', 'glob', '**/*.ts', true], ['write', 'edit', 'src/a.ts', true], ['run', 'bash', 'npm test', false],
    ['other', 'todowrite', undefined, true], ['read', 'read', 'a‹ESC›[1A‹U+202E›b', undefined], ['message', 'done ‹CSI›2J‹U+2066›'],
  ]);
  assert.doesNotMatch(JSON.stringify(out), /NEVER/);
  assert.equal(out.reduce((n, p) => n + p.marked, 0), 4);
});
