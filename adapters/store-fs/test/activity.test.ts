/**
 * PROVES (novice UX wave 3a, the agents' activity journal):
 *  - appendActivity writes runs/<run>/activity.jsonl with mode 0600, keeps only the listed fields (a `text` up to
 *    ACTIVITY_MAX_TEXT characters, any other string up to 256), drops objects and unknown keys, and refuses any event
 *    that is not a gesture or a message; events.jsonl is not touched;
 *  - the size cap: the file never grows beyond ACTIVITY_MAX_BYTES; a line that would cross the cap is not recorded,
 *    one `activity.capped` line says so, and later lines are dropped;
 *  - readActivity tolerates a partial last line and a missing file, and refuses a symlink; appendActivity refuses to
 *    append through a symlink.
 * DOES NOT PROVE: protection against a hostile process running as the same OS user (ADR-0007).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACTIVITY_MAX_BYTES, ACTIVITY_MAX_TEXT, appendActivity, readActivity, repoStore } from '../src/index.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'tq-activity-')));
after(() => rmSync(root, { recursive: true, force: true }));
const ws = join(root, 'ws'); mkdirSync(ws);
const store = repoStore(ws, join(root, 'state'));
const file = (run: string) => join(store.runs, run, 'activity.jsonl');

test('what is stored: listed scalar fields only, bounded, mode 0600; other events refused', () => {
  assert.equal(appendActivity(store, 'run-a', { type: 'agent.gesture', runId: 'run-a', agent: 'planner', runtime: 'claude', tool: 'read', name: 'Read', target: 'p'.repeat(999), ok: null, marked: 0,
    output: 'TOOL-RESULT', input: { file_path: 'x' }, prompt: 'PROMPT' }), true);
  assert.equal(appendActivity(store, 'run-a', { type: 'agent.message', runId: 'run-a', agent: 'planner', runtime: 'claude', text: 'm'.repeat(ACTIVITY_MAX_TEXT + 50), marked: 2, cut: true }), true);
  assert.equal(statSync(file('run-a')).mode & 0o777, 0o600);
  const { events, skipped } = readActivity(store, 'run-a');
  assert.equal(skipped, 0); assert.equal(events.length, 2);
  const [g, m] = events as [Record<string, unknown>, Record<string, unknown>];
  assert.deepEqual(Object.keys(g).sort(), ['agent', 'marked', 'name', 'ok', 'runId', 'runtime', 'target', 'tool', 'ts', 'type']);
  assert.equal((g.target as string).length, 256); assert.equal(g.ok, null);
  assert.equal((m.text as string).length, ACTIVITY_MAX_TEXT); assert.equal(m.cut, true);
  assert.doesNotMatch(readFileSync(file('run-a'), 'utf8'), /TOOL-RESULT|PROMPT|file_path/);
  assert.throws(() => appendActivity(store, 'run-a', { type: 'node.transition' }), /not an activity event/);
  assert.throws(() => appendActivity(store, '../x', { type: 'agent.gesture' }), /invalid run id/);
  assert.equal(existsSync(join(store.runs, 'run-a', 'events.jsonl')), false);
});

test('size cap: never beyond ACTIVITY_MAX_BYTES; one capped line, then nothing more', () => {
  const msg = { type: 'agent.message', runId: 'run-b', agent: 'planner', runtime: 'claude', text: 'x'.repeat(ACTIVITY_MAX_TEXT), marked: 0 };
  let recorded = 0, dropped = 0;
  for (let i = 0; i < 400; i++) (appendActivity(store, 'run-b', msg) ? recorded++ : dropped++);
  assert.ok(recorded > 100 && dropped > 0, `${recorded} recorded, ${dropped} dropped`);
  const size = statSync(file('run-b')).size;
  assert.ok(size <= ACTIVITY_MAX_BYTES, `${size} bytes`);
  assert.equal(appendActivity(store, 'run-b', { type: 'agent.gesture', runId: 'run-b', agent: 'planner', tool: 'read', name: 'Read', target: 'small', marked: 0 }), false, 'even a small line is refused after the marker');
  assert.equal(appendActivity(store, 'run-b', msg), false);
  assert.equal(statSync(file('run-b')).size <= ACTIVITY_MAX_BYTES, true);
  const lines = readFileSync(file('run-b'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { type: string });
  assert.equal(lines.filter(l => l.type === 'activity.capped').length, 1);
  assert.equal(lines.filter(l => l.type === 'agent.message').length, recorded);
});

test('reading: a partial last line and a missing file are tolerated; links are refused both ways', () => {
  assert.deepEqual(readActivity(store, 'run-none'), { events: [], skipped: 0, cut: false });
  appendActivity(store, 'run-c', { type: 'agent.gesture', runId: 'run-c', agent: 'implementer', tool: 'run', name: 'Bash', target: 'npm test', marked: 0 });
  appendFileSync(file('run-c'), '{"type":"agent.mess');
  const r = readActivity(store, 'run-c');
  assert.equal(r.events.length, 1); assert.equal(r.skipped, 1);
  const elsewhere = join(root, 'elsewhere.jsonl'); writeFileSync(elsewhere, '');
  mkdirSync(join(store.runs, 'run-d'), { mode: 0o700 }); symlinkSync(elsewhere, file('run-d'));
  assert.throws(() => appendActivity(store, 'run-d', { type: 'agent.gesture', agent: 'planner' }), /not a regular file/);
  assert.throws(() => readActivity(store, 'run-d'), /symlink/);
  assert.equal(readFileSync(elsewhere, 'utf8'), '');
});
