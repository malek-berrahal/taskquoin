/**
 * PROVES (ADR-0020 §1, the reader of `/plan`, `/diff`, `taskquoin view` and `taskquoin approve`; fakes, a real store):
 *  - what it shows: `/plan` is the plan, then the critique (only the plan counts for "read to the end"); `/diff` is
 *    every file of the latest diff, then verify, RED proof and review of that attempt (only the files count); the
 *    binding is the pending hash only when what is shown is what waits;
 *  - what it reports, as ONE JSON line on the descriptor the parent named: `readToEnd` only once the last line of every
 *    file was on screen; the binding only when it still waits after the last key (a change while it was open: none);
 *    `p` alone asks for the approval form (never in a chunk of several keys); the parent's parser refuses any line
 *    that is not exactly that shape, and a "read to the end" that does not add up;
 *  - where it cannot open (TERM=dumb, a pipe, plain mode, under 40 × 12): the plain text, a line that says so, and a
 *    report `shown` — never "read to the end"; the terminal is always given back;
 *  - `spawnView` hands the child a pipe as descriptor 3 and reads its line; no line is no result.
 * DOES NOT PROVE: a real terminal (pty-reading.test.ts does).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { putArtifact, repoStore, type RepoStore } from '@taskquoin/store-fs';
import { loadReading } from '../src/dashboard-data.ts';
import { canView, cmdView, parseViewResult, readerKey, readLine, resultWriter, spawnView, viewReport, type ViewResult } from '../src/view-cli.ts';
import { keyDecoder } from '../src/tui/keys.ts';
import { openViewer } from '../src/tui/components/diff-viewer.ts';
import { RESTORE } from '../src/tui/screen.ts';
import { caps, fakeSignals, fakeTty, type FakeTty } from './support/tui-fixtures.ts';

const root = mkdtempSync(join(tmpdir(), 'tq-view-'));
after(() => rmSync(root, { recursive: true, force: true }));
const RUN = 'run-20261122T101100-ab12c1';
const TREE = '9c1e04b7aa31d2f04c11aa0b3e2e5f9d8c7b6a51';
const TWO_FILES = ['diff --git a/a.js b/a.js', '--- a/a.js', '+++ b/a.js', '@@ -1 +1 @@', '-old', '+new',
  'diff --git a/b.js b/b.js', '--- a/b.js', '+++ b/b.js', '@@ -1 +1 @@', '-x', '+y', ''].join('\n');
const art = (s: RepoStore, name: string, text: string): string => putArtifact(s, Buffer.from(text), { mediaType: 'text/plain', producer: name }).sha256;
function world(o: { gate?: 'plan' | 'commit'; planText?: string } = {}) {
  const store = repoStore(mkdtempSync(join(root, 'repo-')), mkdtempSync(join(root, 'state-')));
  const plan = art(store, 'plan', o.planText ?? 'the plan\nstep 1\n'), challenge = art(store, 'challenge', 'looks fine\n');
  const gate = o.gate ?? 'commit';
  const artifacts: Record<string, string> = { plan, challenge, ...(gate === 'commit' ? { 'diff-1': art(store, 'diff-1', TWO_FILES), 'verify-1': art(store, 'verify-1', 'ok\n'), 'review-1': art(store, 'review-1', 'APPROVE\n') } : {}) };
  const state = { runId: RUN, workflow: 'feature-governed', request: 'add sum', status: 'waiting-approval', current: gate === 'plan' ? 'approve-plan' : 'approve-commit',
    revision: 1, attempts: 1, artifacts, approvals: {}, history: [{ node: 'plan', outcome: 'planned', at: '2026-11-22T10:15:00.000Z' }], ...(gate === 'commit' ? { reviewedTree: TREE } : {}) };
  const write = (over: Record<string, unknown> = {}): void => { mkdirSync(join(store.runs, RUN), { recursive: true }); writeFileSync(join(store.runs, RUN, 'state.json'), JSON.stringify({ ...state, ...over })); };
  write();
  writeFileSync(join(store.runs, RUN, 'events.jsonl'), '');
  return { store, plan, write };
}
const send = (tty: FakeTty, s: string): void => { for (const f of [...tty.dataHandlers]) f(s); };
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
/** cmdView with a fake terminal; the reports are kept. Timers are real but the polling interval is long. */
function open(store: RepoStore, what: 'plan' | 'diff', o: { columns?: number; rows?: number; plain?: boolean } = {}) {
  const tty = fakeTty(o.columns ?? 80, o.rows ?? 24), sig = fakeSignals();
  const reports: ViewResult[] = [], out: string[] = [], shown: string[] = [];
  const done = cmdView({ store, runId: RUN, what, tty, signals: sig,
    caps: (size) => caps({ ...(size ?? { columns: o.columns ?? 80, rows: o.rows ?? 24 }), ...(o.plain ? { plain: true } : {}) }),
    show: (a) => { shown.push(a); return 0; }, out: (s) => { out.push(s); }, err: (s) => { out.push(s); }, report: (r) => { reports.push(r); } });
  return { tty, done, reports, out, shown };
}

test('loadReading: /plan is the plan then the critique (only the plan counts); /diff is every file then verify and review (only the files count); bound only to what waits', () => {
  const p = world({ gate: 'plan' });
  const plan = loadReading(p.store, RUN, 'plan');
  assert.ok(!('error' in plan));
  assert.deepEqual(plan.docs.map((d) => d.name), ['plan', 'challenge']);
  assert.equal(plan.required, 1); assert.equal(plan.binding, p.plan); assert.equal(plan.artifact, 'plan');
  const none = loadReading(p.store, RUN, 'diff');
  assert.ok('error' in none, 'no diff yet: nothing to show');
  const c = world();
  const diff = loadReading(c.store, RUN, 'diff');
  assert.ok(!('error' in diff));
  assert.deepEqual(diff.docs.map((d) => d.name), ['a.js', 'b.js', 'verify-1', 'review-1']);
  assert.equal(diff.required, 2); assert.equal(diff.binding, TREE); assert.equal(diff.artifact, 'diff-1');
  const planAtCommit = loadReading(c.store, RUN, 'plan');
  assert.ok(!('error' in planAtCommit)); assert.equal(planAtCommit.binding, undefined, 'the plan no longer waits: unbound');
  c.write({ attempts: 2 });
  const old = loadReading(c.store, RUN, 'diff');
  assert.ok('error' in old, 'the diff of another attempt is not what waits');
});

test('the reader: q at once reports 1/2 files and not read to the end; n shows the second file → read to the end, bound to the tree; the terminal is given back', async () => {
  const { store } = world();
  const a = open(store, 'diff');
  assert.equal(a.tty.rawMode, true);
  send(a.tty, 'q');
  assert.equal(await a.done, 0);
  assert.deepEqual(a.reports, [{ artifact: 'diff-1', hash: a.reports[0]!.hash, readToEnd: false, files: [1, 2], binding: TREE }]);
  assert.equal(a.tty.rawMode, false); assert.ok(a.tty.text().endsWith(RESTORE));
  const b = open(store, 'diff');
  send(b.tty, 'n'); send(b.tty, 'q');
  await b.done;
  assert.equal(b.reports[0]!.readToEnd, true); assert.deepEqual(b.reports[0]!.files, [2, 2]); assert.equal(b.reports[0]!.binding, TREE);
  assert.equal(b.reports[0]!.next, undefined, 'q only closes');
  assert.match(readLine(b.reports[0]!, caps()), /^✔ diff-1 read to the end \(2\/2 files\)$/);
  assert.match(readLine(a.reports[0]!, caps()), /^· diff-1 opened, 1\/2 files read to the end$/);
  assert.match(readLine(a.reports[0]!, caps({ charset: 'ascii' })), /^\[ \] diff-1/);
});

test('p alone closes the reader and asks for the approval form (it never approves); p inside a chunk of several keys is ignored', async () => {
  const { store } = world({ gate: 'plan' });
  const a = open(store, 'plan');
  send(a.tty, 'jp'); // type-ahead: never the form
  await tick();
  assert.equal(a.reports.length, 0, 'still open');
  send(a.tty, 'p');
  await a.done;
  assert.equal(a.reports[0]!.next, 'approve');
  assert.equal(a.reports[0]!.readToEnd, true, 'the short plan fits the first screen: read to the end (the critique does not count)');
  assert.ok(a.tty.text().includes('plan waiting for approval'), 'the header says what waits');
  const s = openViewer({ title: 't', docs: [{ name: 'x', added: 0, removed: 0, lines: [], marked: 0 }], artifact: 'plan', sha: 'a'.repeat(64), binding: 'a'.repeat(64) }, 10);
  const chunk = (x: string) => { const d = keyDecoder(); return [...d.feed(x), ...d.flush()][0]!; };
  assert.equal(readerKey(s, false, chunk('p'), 10).close, 'approve');
  assert.equal(readerKey(s, false, chunk('pp'), 10).close, undefined);
  assert.equal(readerKey(s, true, chunk('p'), 10).close, undefined, 'the help overlay takes the keys');
});

test('a jump to the end leaves unread rows; paging through a long wrapped line counts all its rows', async () => {
  const { store } = world({ gate: 'plan', planText: 'x'.repeat(1600) + '\n' + Array.from({ length: 40 }, (_, i) => `row ${i}`).join('\n') });
  const skipped = open(store, 'plan', { columns: 40, rows: 12 });
  send(skipped.tty, 'G');
  send(skipped.tty, 'q');
  await skipped.done;
  assert.equal(skipped.reports[0]!.readToEnd, false);

  const paged = open(store, 'plan', { columns: 40, rows: 12 });
  for (let i = 0; i < 15; i++) send(paged.tty, '\x1b[6~');
  send(paged.tty, 'q');
  await paged.done;
  assert.equal(paged.reports[0]!.readToEnd, true);
});

test('the report retains the original binding when the pending tree changes', async () => {
  const w = world();
  const a = open(w.store, 'diff');
  send(a.tty, 'n');
  w.write({ reviewedTree: '7'.repeat(40) });
  send(a.tty, 'q');
  await a.done;
  assert.equal(a.reports[0]!.readToEnd, true);
  assert.equal(a.reports[0]!.binding, TREE);
});

test('where it cannot open (plain mode, under 40 × 12): the plain text, a line that says so, a report `shown`, never read to the end', async () => {
  for (const o of [{ plain: true }, { columns: 39, rows: 24 }, { columns: 80, rows: 11 }]) {
    const { store } = world();
    const a = open(store, 'diff', o);
    assert.equal(await a.done, 0);
    assert.deepEqual(a.shown, ['diff-1']);
    assert.match(a.out.join('\n'), /Showing diff-1 as plain text: the reader needs a terminal of at least 40 × 12\./);
    assert.equal(a.reports[0]!.shown, true); assert.equal(a.reports[0]!.readToEnd, false);
    assert.equal(a.tty.writes.length, 0, 'no screen was drawn');
    assert.match(readLine(a.reports[0]!, caps()), /^▤ diff-1 displayed as plain text/);
  }
  assert.equal(canView(caps({ cursor: false })), false); assert.equal(canView(caps({ columns: 40, rows: 12 })), true);
});

test('the parent\'s parser: only the exact shape; a "read to the end" that does not add up is no result', () => {
  const ok: ViewResult = { artifact: 'diff-1', hash: 'a'.repeat(64), readToEnd: true, files: [2, 2], binding: TREE, next: 'approve' };
  const wire = viewReport(ok);
  assert.deepEqual(parseViewResult(JSON.stringify(wire)), ok);
  const invalid = [
    { ...wire, v: 2 },
    { ...wire, artifacts: { '../x': ok.hash } },
    { ...wire, artifacts: { 'diff-1': 'zz' } },
    { ...wire, files: [3, 2] }, { ...wire, files: [1, 2] }, { ...wire, files: [0, 0] },
    { ...wire, action: 'approved' }, { ...wire, binding: 'x' }, { ...wire, gate: 'plan' },
    { ...wire, shown: true }, { ...wire, readToEnd: { 'diff-1': 'yes' } },
  ];
  for (const bad of ['not json', '[]', '{}', JSON.stringify(ok), ...invalid.map((v) => JSON.stringify(v))]) {
    assert.equal(parseViewResult(bad), undefined, bad);
  }
});

test('resultWriter: one JSON line on the descriptor named in --result-fd (3 to 9), nothing otherwise', () => {
  const r: ViewResult = { artifact: 'plan', hash: 'b'.repeat(64), readToEnd: false, files: [0, 1] };
  const got: [number, string][] = [];
  resultWriter('3', (fd, s) => { got.push([fd, s]); })(r);
  assert.deepEqual(got, [[3, JSON.stringify(viewReport(r)) + '\n']]);
  for (const env of [undefined, '1', '12', 'x']) {
    const none: unknown[] = [];
    resultWriter(env, (...a) => { none.push(a); })(r);
    assert.deepEqual(none, [], JSON.stringify(env));
  }
  assert.doesNotThrow(() => resultWriter('3', () => { throw new Error('EBADF'); })(r), 'a parent gone is not an error');
});

test('spawnView: `taskquoin view <run> <what>` with the terminal inherited and a pipe as fd 3; its line is the result; no line, no result', async () => {
  const calls: { args: string[]; opts: { stdio: unknown[]; env: Record<string, string> } }[] = [];
  const fake = (line: string | undefined, code = 0) => ((_: string, args: string[], opts: { stdio: unknown[]; env: Record<string, string> }) => {
    calls.push({ args, opts });
    const pipe = new PassThrough();
    const kid = Object.assign(new EventEmitter(), { stdio: [null, null, null, pipe] });
    setImmediate(() => { if (line !== undefined) pipe.write(line); pipe.end(); setImmediate(() => kid.emit('close', code)); });
    return kid;
  }) as unknown as typeof import('node:child_process').spawn;
  const r: ViewResult = { artifact: 'plan', hash: 'c'.repeat(64), readToEnd: true, files: [1, 1] };
  const o = await spawnView({ node: '/node', entry: '/tq/main.ts', cwd: '/repo', env: { X: '1' }, runId: RUN, what: 'plan', spawn: fake(JSON.stringify(viewReport(r)) + '\n') });
  assert.deepEqual(o, { code: 0, result: r });
  assert.deepEqual(calls[0]!.args, ['/tq/main.ts', 'view', RUN, 'plan', '--result-fd', '3']);
  assert.deepEqual(calls[0]!.opts.stdio, ['inherit', 'inherit', 'inherit', 'pipe']);
  assert.equal(calls[0]!.opts.env.X, '1');
  assert.deepEqual(await spawnView({ node: '/node', entry: '/tq/main.ts', cwd: '/repo', env: {}, runId: RUN, what: 'diff', spawn: fake(undefined, 1) }), { code: 1 });
  assert.deepEqual(await spawnView({ node: '/node', entry: '/tq/main.ts', cwd: '/repo', env: {}, runId: RUN, what: 'diff', spawn: fake('{"artifact":"plan"}\n') }), { code: 0 });
  const thrower = (() => { throw new Error('ENOENT'); }) as unknown as typeof import('node:child_process').spawn;
  assert.deepEqual(await spawnView({ node: '/node', entry: '/tq/main.ts', cwd: '/repo', env: {}, runId: RUN, what: 'diff', spawn: thrower }), { code: 127 });
});
