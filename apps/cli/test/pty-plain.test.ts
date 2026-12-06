/**
 * PROVES (R5-1, AC-2): in a real pseudo-terminal the console (home, the `/` menu, /status, /show, a live /run timeline,
 * /approve, /agents, /help) and the dashboard refusal write NO escape byte at all under TERM=dumb, and no colour (SGR)
 * under NO_COLOR=1 (cursor and erase sequences of the line editor stay: they are not colour); the dashboard itself,
 * under NO_COLOR=1, draws without any SGR.
 * DOES NOT PROVE: the content of the screens (the unit tests) nor TASKQUOIN_PLAIN.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ESC, ptyUnavailable, startPty, visible, liveBytes, type Pty } from './support/pty.ts';
import { consoleSession } from './support/pty-console.ts';
import { makeWorld, putRun, stateOf, eventOf, artifactOf, RUN, type World } from './support/pty-world.ts';

const skip = ptyUnavailable();
// The tour starts a real run: without bubblewrap + socat (CI) the agents are refused before anything runs.
const sandbox = (() => { try { execFileSync('bwrap', ['--ro-bind', '/', '/', '--unshare-net', '--dev', '/dev', 'true'], { stdio: 'ignore' }); execFileSync('sh', ['-c', 'command -v socat'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const skipTour = skip || (sandbox ? false : 'bubblewrap + socat required');
const base = mkdtempSync(join(tmpdir(), 'tq-pty-plain-'));
const live: Pty[] = [];
after(() => { for (const p of live) p.dispose(); rmSync(base, { recursive: true, force: true }); });

let world: World | undefined;
const w = (): World => {
  if (!world) {
    world = makeWorld(base);
    const head = world.git('rev-parse', 'HEAD').trim(), tree = world.git('rev-parse', 'HEAD^{tree}').trim();
    putRun(world.store, RUN(1), stateOf(RUN(1), { status: 'waiting-approval', current: 'approve-commit', base: head, reviewedTree: tree,
      artifacts: { plan: artifactOf(world.store, 'plan', 'the plan\n'), 'diff-1': artifactOf(world.store, 'diff-1', 'diff --git a/x b/x\n+x\n') } }), [eventOf('run.waiting-approval', { node: 'approve-commit' })]);
  }
  return world;
};

async function tour(env: Record<string, string>): Promise<string> {
  const x = w();
  const p = await startPty({ cmd: `${x.cli} console`, cwd: x.repo, env: { ...x.env, ...env } });
  live.push(p);
  const s = await consoleSession(p);
  p.write('/'); await new Promise((r) => setTimeout(r, 400)); p.write(env.TERM === 'dumb' ? '\r' : '\x7f'); await new Promise((r) => setTimeout(r, 200)); // the `/` menu (no menu at all on a dumb terminal: a bare `/` line)
  await s.run('/help'); await s.run('/agents');
  await s.run(`/use ${RUN(1)}`); await s.run('/status'); await s.run('/show'); await s.run('/show diff-1');
  if (env.TERM !== 'dumb') await s.run('/diff', { viewer: true });
  await s.run('/approve commit', { until: env.TERM === 'dumb' ? /Fingerprint:/ : /Type the word above/, replies: [''] });
  await s.run('/run add a sum function', { until: /\(current run: run-/ }); // a live timeline
  const r = await s.quit();
  assert.ok(/Commit approval/.test(r.out) && /✔|\[ok\]|done/.test(r.out), 'the tour really showed the screens');
  assert.match(visible(r.out), /recall/, 'including a live timeline');
  return r.out;
}

test('AC-2: TERM=dumb - the console writes no escape byte at all', { skip: skipTour }, async () => {
  const out = await tour({ TERM: 'dumb' });
  const bad = out.replace(/TQPID[^\n]*\n/, '').split(ESC).length - 1;
  assert.equal(bad, 0, `${bad} ESC bytes in ${JSON.stringify(out.slice(0, 300))}`);
  assert.deepEqual(liveBytes(out), []);
});

test('AC-2: NO_COLOR=1 - the console writes no colour (no SGR)', { skip: skipTour }, async () => {
  const out = await tour({ TERM: 'xterm-256color', NO_COLOR: '1' });
  assert.ok(!new RegExp(`${ESC}\\[(?!0m)[0-9;:]*m`).test(out), 'no SGR sequence');
  assert.deepEqual(liveBytes(out, { allowColour: false }), []);
});

test('AC-2: TERM=dumb - the dashboard refuses with a message and no escape', { skip }, async () => {
  const x = w();
  const p = await startPty({ cmd: `${x.cli} dashboard`, cwd: x.repo, env: { ...x.env, TERM: 'dumb' } });
  live.push(p);
  const r = await p.finish();
  assert.equal(r.code, 1);
  assert.ok(!visible(r.out).includes(ESC));
  assert.match(visible(r.out), /taskquoin status/);
});

test('AC-2: NO_COLOR=1 - the dashboard draws without a single colour sequence', { skip }, async () => {
  const x = w();
  const p = await startPty({ cmd: `${x.cli} dashboard`, cwd: x.repo, env: { ...x.env, TERM: 'xterm-256color', NO_COLOR: '1' } });
  live.push(p);
  await p.waitFor(`${ESC}[1;1H`); await new Promise((r) => setTimeout(r, 400));
  for (const k of ['a', 'l', '\t', 'd', 'q', '?', 'q']) { p.write(k); await new Promise((r) => setTimeout(r, 120)); }
  const r = await p.finish();
  assert.ok(!new RegExp(`${ESC}\\[(?!0m)[0-9;:]*m`).test(r.out), 'no SGR sequence');
  assert.deepEqual(liveBytes(r.out, { allowColour: false }), []);
});
