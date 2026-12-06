/**
 * PROVES (R5-1, AC-4): the hostile-string corpus (tui-fixtures CORPUS: escapes, OSC 52 / 8 / 0, DCS, C1, bidi, zero
 * width, tag characters, bell, backspace, DEL) planted in a run's request, reason and artifacts (names and contents),
 * in the event log (agent, runtime, model, reason, node), in the branch name and in the config (agent model and
 * description), reaches a real pseudo-terminal only as visible markers: in the raw capture of the console (/runs,
 * /use, /status, /show, /show <artifact>, /agents, /doctor, /approve, /help) and of the dashboard (every panel, both
 * viewers, search, help) nothing is left that a terminal could act on, except the renderer's own sequences; and the
 * markers are there. An invalid agent id in the config is refused with a message that is just as inert.
 * DOES NOT PROVE: a terminal emulator's behaviour (the capture is checked, not rendered).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import YAML from 'yaml';
import { ESC, liveBytes, noSgr, ptyUnavailable, startPty, visible, type Pty } from './support/pty.ts';
import { consoleSession } from './support/pty-console.ts';
import { makeWorld, putRun, stateOf, eventOf, artifactOf, RUN, type World } from './support/pty-world.ts';
import { CORPUS } from './support/tui-fixtures.ts';

const skip = ptyUnavailable();
const base = mkdtempSync(join(tmpdir(), 'tq-pty-adv-'));
const live: Pty[] = [];
after(() => { for (const p of live) p.dispose(); rmSync(base, { recursive: true, force: true }); });

const ALL = CORPUS.join(' | ');
const E = String.fromCharCode(0x1b);
const DIFF = `diff --git a/src/${E}[31mevil.js b/src/${E}[31mevil.js\n--- a/x\n+++ b/x\n@@ -1,2 +1,${CORPUS.length + 2} @@\n a\n` + CORPUS.map((c) => `+${c}\n`).join('') + `-${ALL}\n`;
const HOSTILE_ART = `src/${E}[31mevil${String.fromCharCode(0x202e)}.js`;

function hostileWorld(): World {
  const w = makeWorld(mkdtempSync(join(base, 'w-')));
  const head = w.git('rev-parse', 'HEAD').trim(), tree = w.git('rev-parse', 'HEAD^{tree}').trim();
  // the config: a hostile model and description on the implementer (the places the config lets free text in)
  const cfgPath = join(w.repo, 'taskquoin.yaml');
  const cfg = YAML.parse(readFileSync(cfgPath, 'utf8'));
  cfg.agents.implementer.model = CORPUS[0] + CORPUS[2];
  cfg.agents.implementer.description = ALL;
  writeFileSync(cfgPath, YAML.stringify(cfg));
  w.git('add', '.'); w.git('commit', '-q', '-m', 'hostile config');
  // a branch name git accepts but a terminal could be fooled by (git itself refuses control characters)
  const branch = `feat/${String.fromCharCode(0x202e)}pass${String.fromCharCode(0x200b)}word${String.fromCodePoint(0xe0041)}`;
  w.git('checkout', '-q', '-b', branch);
  const newHead = w.git('rev-parse', 'HEAD').trim(), newTree = w.git('rev-parse', 'HEAD^{tree}').trim();
  void head; void tree;
  const events = CORPUS.map((c, i) => eventOf(['agent.started', 'agent.finished', 'run.waiting-approval', 'node.transition', 'verify.result'][i % 5]!, {
    agent: c, runtime: c, model: c, reason: c, node: c, outcome: c, next: c, passed: false, attempt: i }));
  putRun(w.store, RUN(0), stateOf(RUN(0), { request: ALL, reason: ALL, status: 'needs-human', current: CORPUS[0] }), events, process.pid);
  putRun(w.store, RUN(1), stateOf(RUN(1), { request: CORPUS[2], status: 'waiting-approval', current: 'approve-commit', base: newHead, reviewedTree: newTree, branch,
    artifacts: { plan: artifactOf(w.store, 'plan', ALL + '\n'), 'diff-1': artifactOf(w.store, 'diff-1', DIFF), 'verify-1': artifactOf(w.store, 'verify-1', ALL + '\n'), 'red-1': artifactOf(w.store, 'red-1', ALL + '\n'),
      [HOSTILE_ART]: artifactOf(w.store, 'x', ALL) } }), [...events, eventOf('run.waiting-approval', { node: 'approve-commit' })]);
  return w;
}

const hostileMarkers = (shown: string): void => {
  assert.match(shown, /‹ESC›/, 'escapes are shown as ‹ESC›');
  assert.match(shown, /‹U\+202E›/, 'bidi controls are shown by code point');
  assert.match(shown, /‹U\+200B›/, 'zero-width characters are shown by code point');
  assert.match(shown, /‹U\+E0041›/, 'tag characters are shown by code point');
};
const inert = (raw: string, what: string): void => assert.deepEqual(liveBytes(raw), [], `${what}: nothing a terminal could act on`);

let world: World | undefined;
const w = (): World => (world ??= hostileWorld());
const env = (x: World, o: Record<string, string> = {}) => ({ ...x.env, TERM: 'xterm-256color', ...o });

test('AC-4: the console shows every hostile string as markers, over every command', { skip }, async () => {
  const x = w();
  const p = await startPty({ cmd: `${x.cli} console`, cwd: x.repo, env: env(x), cols: 220, rows: 50 });
  live.push(p);
  const s = await consoleSession(p);
  await s.run('/runs'); await s.run(`/use ${RUN(1)}`); await s.run('/status'); await s.run('/show'); await s.run('/show diff-1'); await s.run('/show plan');
  await s.run(`/show ${HOSTILE_ART}`); await s.run('/agents'); await s.run('/help'); await s.run('/diff', { viewer: true }); await s.run('/approve commit', { until: /Type the word above/, replies: [''] });
  await s.run(`/use ${RUN(0)}`); await s.run('/status'); await s.run('/show');
  await s.run(`/${E}[31mnope`); await s.run('/doctor', { until: /taskquoin doctor --details/ });
  const r = await s.quit();
  // the terminal's own echo of what the test TYPED is the user's keystrokes, not program output: taken out
  const out = r.out.split(`src/evil${String.fromCharCode(0x202e)}.js`).join('').split('/nope').join('');
  inert(out, 'console');
  const shown = noSgr(visible(out));
  hostileMarkers(shown);
  assert.match(shown, /unknown command/);
});

test('AC-4: the dashboard shows every hostile string as markers, in every panel and both viewers', { skip }, async () => {
  const x = w();
  const p = await startPty({ cmd: `${x.cli} dashboard`, cwd: x.repo, env: env(x), cols: 220, rows: 60 });
  live.push(p);
  await p.waitFor(`${ESC}[1;1H`);
  const tap = async (k: string): Promise<void> => { p.write(k); await new Promise((r) => setTimeout(r, 90)); };
  await new Promise((r) => setTimeout(r, 300));
  for (const k of ['r', 'j', 'k', 'a', 'j', 'l', 'G', 'g', 'p', '\t', '\t', '\t', '\x1b[Z', '?', '?']) await tap(k);
  for (const k of ['d', 'G', 'g', '\x1b[6~', '/', 'evil', '\r', 'n', 'N', '\x1b', 'n', 'w', 'v', 'G', 'q', 'd', 'j', 'q', 'r', 'j']) await tap(k);
  await tap('q');
  const r = await p.finish();
  assert.equal(r.code, 0);
  inert(r.out, 'dashboard');
  hostileMarkers(noSgr(visible(r.out)));
});

test('AC-4: an invalid agent id in the config is refused, and the message is inert', { skip }, async () => {
  const x = hostileWorld();
  const cfgPath = join(x.repo, 'taskquoin.yaml');
  const cfg = YAML.parse(readFileSync(cfgPath, 'utf8'));
  cfg.agents[CORPUS[0]!] = cfg.agents.planner;
  writeFileSync(cfgPath, YAML.stringify(cfg));
  for (const cmd of ['console', 'dashboard', 'status', 'agents']) {
    const p = await startPty({ cmd: `${x.cli} ${cmd}`, cwd: x.repo, env: env(x), cols: 200, rows: 40 });
    live.push(p);
    if (cmd === 'console') p.write('/quit\r');
    const r = await p.finish(60_000);
    inert(r.out, `taskquoin ${cmd}`);
    assert.notEqual(r.code, 0, `${cmd} refuses a config with an invalid agent id`);
  }
});

test('the check has teeth: every raw corpus string is flagged as live, none of the renderer\'s own sequences is', () => {
  for (const c of CORPUS) assert.notDeepEqual(liveBytes(`x${c}y`), [], JSON.stringify(c));
  assert.deepEqual(liveBytes(`${E}[?1049h${E}[?25l${E}[2J${E}[1;1H${E}[2K${E}[38;5;85mx${E}[39m${E}[1m${E}[22m${E}[0m${E}[1G${E}[0J${E}[14G${E}[J${E}[3A\r\nok\n`), []);
});
