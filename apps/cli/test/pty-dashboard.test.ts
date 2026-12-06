/**
 * PROVES (R5-1, AC-9): `taskquoin dashboard` in a real pseudo-terminal (util-linux `script`): after Ctrl+C (the key),
 * SIGINT, SIGTERM and SIGHUP the capture ends with show-cursor, leave-alt-screen and bracketed-paste-off, the first
 * two of them in that order after paste-off, and the exit codes are 0 / 130 / 143 / 129; a resize (stty + SIGWINCH)
 * redraws the whole screen, to the too-small message and back, with no stale row; the refusal outside a terminal.
 * DOES NOT PROVE: another terminal emulator's reading of the bytes.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ESC, noSgr, ptyUnavailable, replay, startPty, visible, type Pty } from './support/pty.ts';
import { makeWorld, putRun, stateOf, eventOf, RUN, type World } from './support/pty-world.ts';
import { RESTORE } from '../src/tui/screen.ts';

const skip = ptyUnavailable();
const base = mkdtempSync(join(tmpdir(), 'tq-pty-dash-'));
const live: Pty[] = [];
after(() => { for (const p of live) p.dispose(); rmSync(base, { recursive: true, force: true }); });

let world: World | undefined;
const w = (): World => {
  if (!world) {
    world = makeWorld(base);
    putRun(world.store, RUN(0), stateOf(RUN(0)), [eventOf('agent.started', { agent: 'implementer', runtime: 'claude' })], process.pid);
    putRun(world.store, RUN(1), stateOf(RUN(1), { status: 'completed', current: 'done' }), [eventOf('run.completed')]);
  }
  return world;
};
const open = async (env: Record<string, string> = {}, size = { cols: 100, rows: 30 }): Promise<Pty> => {
  const x = w();
  const p = await startPty({ cmd: `${x.cli} dashboard`, cwd: x.repo, env: { ...x.env, TERM: 'xterm-256color', ...env }, ...size });
  live.push(p);
  await p.waitFor(`${ESC}[1;1H`);
  return p;
};
/** The terminal is given back: paste off, cursor shown, alt screen left - the last bytes written, in that order. */
const restoredAtEnd = (out: string): void => {
  const v = visible(out).trimEnd();
  assert.ok(v.endsWith(RESTORE), `ends with RESTORE, got ${JSON.stringify(v.slice(-80))}`);
  assert.ok(RESTORE.indexOf('?2004l') < RESTORE.indexOf('?25h') && RESTORE.indexOf('?25h') < RESTORE.indexOf('?1049l'));
};

test('Ctrl+C (the key) quits 0 and gives the terminal back', { skip }, async () => {
  const p = await open();
  p.write('\x03');
  const r = await p.finish();
  assert.equal(r.code, 0);
  restoredAtEnd(r.out);
});

test('view --agent opens the selected lane and q returns directly to the terminal', { skip }, async () => {
  const x = w();
  const p = await startPty({ cmd: `${x.cli} view ${RUN(0)} --agent implementer`, cwd: x.repo,
    env: { ...x.env, TERM: 'xterm-256color' }, cols: 100, rows: 30 });
  live.push(p);
  await p.waitFor(/starts its turn/);
  const mark = p.out.length;
  p.write('1');
  await p.waitFor(/Nothing from this agent yet/, { from: mark });
  p.write('q');
  const r = await p.finish();
  assert.equal(r.code, 0);
  restoredAtEnd(r.out);
});

test('console /agent restores the console prompt when the read-only view closes', { skip }, async () => {
  const x = w();
  const p = await startPty({ cmd: `${x.cli} console`, cwd: x.repo,
    env: { ...x.env, TERM: 'xterm-256color' }, cols: 100, rows: 30 });
  live.push(p);
  await p.waitFor(/taskquoin ›/);
  p.write(`/use ${RUN(0)}\r`);
  await p.waitFor(/current run:/);
  p.write('/agent implementer\r');
  await p.waitFor(/starts its turn/);
  const mark = p.out.length;
  p.write('q');
  await p.waitFor(/taskquoin \[/, { from: mark });
  p.write('/quit\r');
  assert.equal((await p.finish()).code, 0);
});

for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
  test(`${sig} exits ${code} and the terminal is restored (AC-9)`, { skip }, async () => {
    const p = await open();
    p.kill(sig);
    const r = await p.finish();
    assert.equal(r.code, code);
    restoredAtEnd(r.out);
    assert.equal((visible(r.out).match(/\?1049l/g) ?? []).length, 1, 'restored once');
  });
}

test('a resize redraws everything: too small, then back, and a bigger window, with no stale row', { skip }, async () => {
  const p = await open({}, { cols: 100, rows: 30 });
  let mark = p.out.length;
  p.resize(30, 8);
  await p.waitFor(/[Tt]oo small|too narrow|enlarge|larger/i, { from: mark });
  assert.ok(noSgr(replay(p.out, 8).join('\n')).trim().length > 0);
  mark = p.out.length;
  p.resize(120, 36);
  await p.waitFor(/Pipeline/, { from: mark });
  await new Promise((r) => setTimeout(r, 300));
  const rows = replay(p.out, 36).map((l) => noSgr(l));
  assert.match(rows[0]!, /Taskquoin/);
  assert.ok(!rows.some((l) => /[Tt]oo small|too narrow|enlarge|larger/i.test(l)), 'the too-small message is gone from every row');
  // the same screen as a dashboard that started at that size: the resize left nothing of the other sizes behind
  const fresh = await open({}, { cols: 120, rows: 36 });
  await new Promise((r) => setTimeout(r, 300));
  const want = replay(fresh.out, 36).map((l) => noSgr(l));
  fresh.write('q'); await fresh.finish();
  assert.deepEqual(rows.slice(0, 35), want.slice(0, 35), 'every row but the clock in the footer equals a fresh draw');
  p.write('q');
  restoredAtEnd((await p.finish()).out);
});

test('outside a terminal-like TERM the dashboard refuses with one line, no escape at all', { skip }, async () => {
  const x = w();
  const p = await startPty({ cmd: `${x.cli} dashboard`, cwd: x.repo, env: { ...x.env, TERM: 'dumb' } });
  live.push(p);
  const r = await p.finish();
  assert.equal(r.code, 1);
  assert.match(visible(r.out), /needs an interactive terminal/);
  assert.ok(!r.out.includes(ESC));
});
