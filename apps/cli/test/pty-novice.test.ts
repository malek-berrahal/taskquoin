/**
 * PROVES, in a real pseudo-terminal (the real CLI, simulated agents):
 * - the "/" menu with the arrows: they choose only while the menu was opened by typing; Enter and Tab INSERT the chosen
 *   command and never run it (a second Enter does); Esc closes it; a recalled history line never opens it. This is the
 *   test that fails the day Node drops readline's `_ttyWrite` alias (the menu would stop being navigable);
 * - the fallback (TASKQUOIN_NO_ARROW_MENU=1, what happens without that alias): the menu is drawn, the arrows are the
 *   history, the questions are typed;
 * - the choice prompt: free text asks "Start this run?", Enter alone starts nothing, an Enter pasted with other keys
 *   answers nothing, Esc is No; down then Enter starts the run, whose progress lines precede the gate question; at the
 *   gate "Read" opens the plan in the reader (q closes it), Esc is "Later" and nothing is approved; /approve, once the
 *   plan was read to the end, offers a choice whose default is "Later", signed with git's user.name; /diff, then
 *   /approve takes the code word typed with Enter alone (ADR-0020);
 * - TERM=dumb and TASKQUOIN_PLAIN=1: the same questions asked in lines and answered by typing, no escape at all on a
 *   dumb terminal;
 * - `taskquoin "<request>"` on a repository that is not prepared: init's onboarding first (its questions are choices
 *   whose default commits nothing and accepts nothing), then the console with the request behind the question;
 * - `taskquoin run` at a terminal says the run started and where to follow it, before the progress lines; in a pipe
 *   the lines are as before; `taskquoin approve` at a terminal asks the name, then opens the reader before any
 *   question; in a pipe without --expect it refuses in one line, and --expect is unchanged; `taskquoin accept-risk` alone is guided
 *   and records only on the typed word.
 * Every capture holds only the allowed escape sequences (liveBytes) and no lone carriage return.
 * DOES NOT PROVE: how a given terminal emulator draws these bytes.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ESC, noSgr, ptyUnavailable, sh, startPty, visible, liveBytes, type Pty } from './support/pty.ts';
import { makeWorld, putRun, stateOf, eventOf, artifactOf, RUN, CLI, type World } from './support/pty-world.ts';
import { createDemo } from '../../../scripts/docs-screens/demo.mjs';

const skip = ptyUnavailable();
const sandbox = (() => { try { execFileSync('bwrap', ['--ro-bind', '/', '/', '--unshare-net', '--dev', '/dev', 'true'], { stdio: 'ignore' }); execFileSync('sh', ['-c', 'command -v socat'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const skipRun = skip || (sandbox ? false : 'bubblewrap + socat required');
const base = mkdtempSync(join(tmpdir(), 'tq-pty-novice-'));
const live: Pty[] = [];
after(() => { for (const p of live) p.dispose(); rmSync(base, { recursive: true, force: true }); });

const UP = `${ESC}[A`, DOWN = `${ESC}[B`, CTRL_U = String.fromCharCode(0x15);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fresh = (): World => makeWorld(mkdtempSync(join(base, 'w-')));
async function open(w: World, args: string, env: Record<string, string> = {}, size: { cols?: number; rows?: number } = {}): Promise<Pty> {
  const p = await startPty({ cmd: `${w.cli} ${args}`, cwd: w.repo, env: { ...w.env, ...env }, ...size });
  live.push(p);
  return p;
}
/** What the program wrote, colour removed, the harness line dropped. */
const text = (p: Pty, from = 0): string => noSgr(visible(p.out).slice(from));
/** Only the allowed sequences, and never a carriage return that is not part of a line end. */
function inert(out: string): void {
  assert.deepEqual(liveBytes(out), []);
  assert.equal(/\r(?!\r*\n)/.test(out.replace(/TQPID [^\n]*\n/, '')), false, 'no lone carriage return');
}

test('the "/" menu: the arrows choose, Enter and Tab insert and never run, Esc closes, history is untouched when the menu was not typed open', { skip }, async () => {
  const w = fresh();
  const p = await open(w, 'console', { TERM: 'xterm-256color' });
  await p.waitFor(/Taskquoin console/);
  await p.waitFor(/history/); assert.match(text(p), /\/ commands {2}Tab complete/); // the key bar under the prompt
  // typing opens the menu, with the line that says the keys in words
  p.write('/h'); await p.waitFor(/Enter or Tab insert/);
  assert.match(text(p), /\n {2}\/help +this help/);
  let mark = p.out.length;
  p.write(DOWN); await p.waitFor(/▸ \/help/, { from: mark });
  assert.ok(p.out.slice(mark).includes(`${ESC}[1m▸ /help`), 'the chosen command is bold, and carried by a glyph');
  // Enter on a chosen command inserts it: nothing runs
  mark = p.out.length;
  p.write('\r'); await p.waitFor(/elp /, { from: mark });
  await sleep(300);
  assert.doesNotMatch(text(p), /Commands \(/, 'Enter chose, it did not run /help');
  // the second Enter sends the line
  p.write('\r'); await p.waitFor(/Commands \(plain text is a request/);

  // a recalled history line does not open the menu: the arrows stay the history
  await sleep(200); mark = p.out.length;
  p.write(UP); await p.waitFor(/\/help/, { from: mark });
  await sleep(200);
  p.write(UP); p.write(DOWN); await sleep(300);
  assert.equal(p.out.slice(mark).includes('▸'), false, 'no menu selection from a history recall');
  p.write(CTRL_U); await sleep(150);

  // Tab inserts too; the command runs only on the Enter that follows
  p.write('/st'); await p.waitFor(/Enter or Tab insert/, { from: mark });
  mark = p.out.length;
  p.write(DOWN); await p.waitFor(/▸ \/status/, { from: mark });
  p.write('\t'); await sleep(300);
  assert.doesNotMatch(text(p).slice(-400), /no run selected/, 'Tab chose, it did not run /status');
  p.write('\r'); await p.waitFor(/no run selected/);

  // Esc closes the menu: the arrows are the history again, nothing is chosen
  await sleep(200);
  p.write('/s'); await sleep(300);
  mark = p.out.length;
  p.write(ESC); await sleep(300);
  p.write(DOWN); await sleep(300);
  assert.equal(p.out.slice(mark).includes('▸'), false, 'closed by Esc: down chooses nothing');
  p.write(CTRL_U); await sleep(150);
  p.write('/quit\r');
  const r = await p.finish();
  assert.equal(r.code, 1, 'the /status without a run failed the session; nothing else did');
  assert.equal(w.tq(['status']).out, '', 'no run was started');
  inert(r.out);
});

test('without the readline hook (TASKQUOIN_NO_ARROW_MENU=1): the menu is drawn but not navigable, the arrows are the history, the question is typed', { skip }, async () => {
  const w = fresh();
  const p = await open(w, 'console', { TASKQUOIN_NO_ARROW_MENU: '1' });
  await p.waitFor(/Taskquoin console/);
  p.write('/s'); await p.waitFor(/\/skills/);
  const mark = p.out.length;
  p.write(DOWN); await sleep(300);
  assert.equal(p.out.slice(mark).includes('▸'), false);
  assert.doesNotMatch(text(p), /Enter or Tab insert/, 'no key line for keys that do nothing');
  p.write(CTRL_U); await sleep(150);
  p.write('Add a sum function\r'); await p.waitFor(/Your choice \[1-2, Enter = 1\]:/);
  p.write('\r'); await p.waitFor(/Start this run\? › No/);
  p.write('/quit\r');
  const r = await p.finish();
  assert.equal(r.code, 0);
  assert.equal(w.tq(['status']).out, '');
  inert(r.out);
});

test('the choice prompt: Enter alone and a pasted Enter start nothing, Esc is No; down + Enter starts the run; at the gate Read opens the reader, Esc is Later; /approve after reading: Later by default, then the plan; /diff then the word', { skip: skipRun }, async () => {
  const w = fresh();
  const p = await open(w, 'console');
  await p.waitFor(/Taskquoin console/);
  // Enter alone: the default is No
  p.write('Add a sum function\r'); await p.waitFor(/▸ 1\. No/);
  assert.match(text(p), /Start this run\?\n {2}▸ 1\. No\n {4}2\. Yes\n {2}↑↓ choose · Enter confirm · Esc: No/);
  p.write('\r'); await p.waitFor(/Start this run\? › No/);
  assert.equal(w.tq(['status']).out, '', 'Enter alone started nothing');
  // a paste "2⏎": the digit moves the highlight, its Enter answers nothing; Esc is No even with Yes highlighted
  let mark = p.out.length;
  p.write('Add a sum function\r'); await p.waitFor(/▸ 1\. No/, { from: mark });
  p.write('2\r'); await p.waitFor(/▸ 2\. Yes/, { from: mark });
  await sleep(400);
  assert.equal(w.tq(['status']).out, '', 'an Enter that did not come alone started nothing');
  p.write(ESC); await p.waitFor(/Start this run\? › No/, { from: mark });
  assert.equal(w.tq(['status']).out, '');
  // down, then Enter alone: the run starts; its progress lines come before the gate question
  mark = p.out.length;
  p.write('Add a sum function\r'); await p.waitFor(/▸ 1\. No/, { from: mark });
  p.write(DOWN); await p.waitFor(/▸ 2\. Yes/, { from: mark });
  p.write('\r'); await p.waitFor(/The plan is ready\. What do you want to do\?/, { from: mark, timeout: 60_000 });
  await p.waitFor(/▸ 1\. Read the plan/, { from: mark });
  const ran = text(p);
  assert.ok(ran.indexOf('started: planner') >= 0 && ran.indexOf('started: planner') < ran.lastIndexOf('The plan is ready.'), 'progress, then the question');
  assert.match(ran, /Plan fingerprint, to retype or paste:[^]*?[\nJ][0-9a-f]{12}\n/, 'the gate report ends with the fingerprint alone on its line (the live squad view redraws around it)');
  const runId = w.tq(['status']).out.split(/\s+/)[0]!;
  const pending = JSON.parse(w.tq(['status', runId, '--json']).out).pendingApproval as { gate: string; expectedHash: string };
  // Read (the option under the cursor) opens the plan in the reader; q closes it, then the question again with the
  // form under the cursor; Esc is Later
  mark = p.out.length;
  p.write('\r'); await p.waitFor(/Opening the plan in the reader… q closes it\./, { from: mark });
  await p.waitFor(/Plan · run [0-9a-f]{6}/, { from: mark, timeout: 20_000 });
  p.write('G'); await sleep(300); p.write('q');
  await p.waitFor(/▸ 2\. Approve…/, { from: mark, timeout: 20_000 });
  assert.match(text(p, mark), /✔ plan read to the end/);
  p.write(ESC); await p.waitFor(/What do you want to do\? › Later/, { from: mark });
  assert.equal(JSON.parse(w.tq(['status', runId, '--json']).out).status, 'waiting-approval', 'reading and Later approved nothing');
  // the key bar now names the action that waits
  await p.waitFor(/\/plan read {2}\/approve approve/, { from: mark });
  // /approve alone: the waiting gate, signed with git's name; read to the end, so the choice — Enter alone is Later
  mark = p.out.length;
  p.write('/approve\r'); await p.waitFor(/▸ 1\. Later/, { from: mark });
  assert.match(text(p, mark), /Signed with your git name \(you\)/);
  assert.match(text(p, mark), /You read the plan to the end\. Approve it\?/);
  await sleep(200); p.write('\r'); await p.waitFor(/Approve it\? › Later/, { from: mark });
  assert.equal(JSON.parse(w.tq(['status', runId, '--json']).out).pendingApproval.gate, 'plan', 'the default approved nothing');
  // down then Enter alone: the plan is approved with its whole hash
  mark = p.out.length;
  p.write('/approve\r'); await p.waitFor(/▸ 1\. Later/, { from: mark });
  await sleep(200); p.write(DOWN); await p.waitFor(/▸ 2\. Approve the plan/, { from: mark });
  await sleep(200); p.write('\r');
  await p.waitFor(/The change is ready\. What do you want to do\?/, { from: mark, timeout: 120_000 });
  p.write(ESC); await p.waitFor(/What do you want to do\? › Later/, { from: mark });
  const after = JSON.parse(w.tq(['status', runId, '--json']).out) as { current: string; pendingApproval: { gate: string; expectedHash: string } };
  assert.equal(after.pendingApproval.gate, 'commit', 'the plan was approved; the commit waits');
  // /approve before reading the diff: one sentence, Read or Later — nothing approves
  mark = p.out.length;
  p.write('/approve\r'); await p.waitFor(/To approve the change, first read every changed file to the end\./, { from: mark });
  await p.waitFor(/▸ 1\. Read the diff/, { from: mark });
  p.write(ESC); await p.waitFor(/› Later/, { from: mark });
  // /diff: every file to its end (G then n), q; then /approve asks the word, and a paste with its Enter sends nothing
  mark = p.out.length;
  p.write('/diff\r'); await p.waitFor(/Diff · run [0-9a-f]{6}/, { from: mark, timeout: 20_000 });
  for (let i = 0; i < 4; i++) { p.write('G'); await sleep(150); p.write('n'); await sleep(150); }
  p.write('q'); await p.waitFor(/✔ diff-\d+ read to the end/, { from: mark, timeout: 20_000 });
  mark = p.out.length;
  p.write('/approve\r'); await p.waitFor(/Type the word above/, { from: mark });
  const word = /word: ([a-z]+-[a-z]+)/.exec(text(p, mark))![1]!;
  assert.match(text(p, mark), new RegExp(`fingerprint ${after.pendingApproval.expectedHash.slice(0, 12)} · word: ${word}`));
  await sleep(200); p.write(word + '\r'); await p.waitFor(/That Enter came with the text, so nothing was sent/, { from: mark });
  assert.equal(JSON.parse(w.tq(['status', runId, '--json']).out).pendingApproval?.gate, 'commit', 'a paste never validates');
  await sleep(200); p.write(word); await sleep(300); p.write('\r');
  await p.waitFor(/Commit [0-9a-f]+ created on branch /, { from: mark, timeout: 120_000 });
  await p.waitFor(/Merge into main\?/, { from: mark });
  p.write('\r');
  await p.waitFor(/Merge into main\? › No, later/, { from: mark });
  assert.equal(JSON.parse(w.tq(['status', runId, '--json']).out).pendingApproval, null, 'approved by the word typed, Enter alone');
  p.write('/quit\r');
  const r = await p.finish();
  assert.equal(r.code, 0);
  inert(r.out);
});

for (const [name, env] of [['TERM=dumb', { TERM: 'dumb' }], ['TASKQUOIN_PLAIN=1', { TASKQUOIN_PLAIN: '1' }]] as const) {
  test(`${name}: the questions are asked in lines and answered by typing; the default starts nothing`, { skip: skipRun }, async () => {
    const w = fresh();
    const p = await open(w, 'console', env);
    await p.waitFor(/Taskquoin console/);
    p.write('Add a sum function\r'); await p.waitFor(/Your choice \[1-2, Enter = 1\]:/);
    p.write('\r'); await p.waitFor(/Start this run\? › No/);
    assert.equal(w.tq(['status']).out, '');
    let mark = p.out.length;
    p.write('Add a sum function\r'); await p.waitFor(/Your choice \[1-2, Enter = 1\]:/, { from: mark });
    p.write('2\r'); await p.waitFor(/Your choice \[1-3, Enter = 1\]:/, { from: mark, timeout: 60_000 });
    assert.match(text(p), /The plan is ready\. What do you want to do\?\n {4}1\. Read the plan\n {4}2\. Approve…\n {4}3\. Later/);
    mark = p.out.length;
    p.write('3\r'); await p.waitFor(/What do you want to do\? › Later/, { from: mark });
    p.write('/quit\r');
    const r = await p.finish();
    assert.equal(r.code, 0);
    assert.doesNotMatch(text(p), /▸/, 'no highlight glyph: nothing is redrawn');
    if (name === 'TERM=dumb') assert.equal(r.out.replace(/TQPID[^\n]*\n/, '').includes(ESC), false, 'no escape byte at all');
    inert(r.out);
  });
}

test('taskquoin "<request>" on a repository that is not prepared: init\'s questions (their default changes nothing), then the console asks "Start this run?"', { skip }, async () => {
  for (const accept of [false, true]) {
    const demo = createDemo(mkdtempSync(join(base, 'd-')));
    const p = await startPty({ cmd: `${process.execPath} ${CLI} ${sh('Add a sum function')}`, cwd: demo.repo, env: demo.env });
    live.push(p);
    await p.waitFor(/taskquoin\.yaml created/);
    await p.waitFor(/Try your tests now in the isolated copy\?/);
    p.write('\r');
    await p.waitFor(/▸ 1\. Not now, I will do it/);
    assert.match(noSgr(visible(p.out)), /Save taskquoin\.yaml in git now\? \(a run needs a clean tree\)\n {2}▸ 1\. Not now, I will do it\n {4}2\. Yes, save it \(git commit\)/);
    let mark = p.out.length;
    if (accept) { p.write(DOWN); await p.waitFor(/▸ 2\. Yes, save it/, { from: mark }); }
    p.write('\r');
    await p.waitFor(/▸ 1\. No, keep it blocked/, { from: mark });
    mark = p.out.length;
    if (accept) { p.write(DOWN); await p.waitFor(/▸ 2\. Yes, accept it for 90 days/, { from: mark }); }
    p.write('\r');
    await p.waitFor(/Taskquoin console/, { from: mark });
    await p.waitFor(/▸ 1\. No/, { from: mark });
    const shown = noSgr(visible(p.out));
    assert.match(shown, /taskquoin › Add a sum function\n {2}Start this run\?/, 'the request is behind the question');
    assert.doesNotMatch(shown, /Next: taskquoin doctor/, 'the console follows: no "next" line');
    p.write('\r'); await p.waitFor(/Start this run\? › No/, { from: mark });
    p.write('/quit\r');
    const r = await p.finish();
    assert.equal(r.code, 0, r.out.slice(-600));
    const dirty = demo.git('status', '--porcelain').trim();
    const risk = demo.tq(['check', 'challenger']).code;
    if (accept) { assert.equal(dirty, '', 'taskquoin.yaml was committed'); assert.equal(risk, 0, 'the risk was accepted'); assert.match(shown, /risk accepted by you until/); }
    else { assert.equal(dirty, '?? taskquoin.yaml', 'Enter alone committed nothing'); assert.equal(risk, 1, 'Enter alone accepted nothing'); assert.match(shown, /Before a run, commit it:/); }
    assert.equal(demo.tq(['status']).out, '', 'no run was started');
    inert(r.out);
  }
  // not a terminal: a request needs the console, so it is a usage error (scripts use `taskquoin run`)
  const demo = createDemo(mkdtempSync(join(base, 'd-')));
  const piped = demo.tq(['Add a sum function']);
  assert.equal(piped.code, 2); assert.match(piped.out, /usage: taskquoin/);
  assert.equal(existsSync(join(demo.repo, 'taskquoin.yaml')), false, 'nothing was created');
});

test('taskquoin run at a terminal says the run started and where to follow it, before the progress lines; in a pipe the lines are as before', { skip: skipRun }, async () => {
  const w = fresh();
  const p = await open(w, `run ${sh('Add a sum function')}`);
  const r = await p.finish(120_000);
  const out = noSgr(visible(r.out));
  assert.equal(r.code, 0, out.slice(-600));
  assert.match(out, /Run [0-9a-f]{6} started on branch taskquoin\/run-\S+\n {2}Follow it live: taskquoin dashboard \(in another terminal\)\n/);
  assert.ok(out.indexOf('started on branch') < out.indexOf('started: planner') && out.indexOf('started: planner') < out.indexOf('finished: planner'), 'the progress lines follow, one per event');
  assert.match(out, / {2}Approve it: {2}taskquoin approve\n/, 'the short command: no run id, no --expect, no --as');
  assert.match(out, /Plan fingerprint, to retype or paste:\n[0-9a-f]{12}\n$/, 'the fingerprint alone on the last line');
  inert(r.out);
  const piped = fresh().tq(['run', 'Add a sum function']);
  assert.equal(piped.code, 0);
  assert.doesNotMatch(piped.out, /started on branch|Follow it live/, 'a pipe gets the event lines alone');
  assert.match(piped.out, /started: planner/);
  assert.match(piped.out, /\n[0-9a-f]{12}\n$/);
});

test('taskquoin approve at a terminal, no git name and no --as: the name, then the reader before any question; read to the end, the choice whose default is Later', { skip }, async () => {
  const w = fresh();
  w.git('config', '--unset', 'user.name');
  putRun(w.store, RUN(1), stateOf(RUN(1), { status: 'waiting-approval', current: 'approve-plan', artifacts: { plan: artifactOf(w.store, 'plan', 'the plan\n') } }), [eventOf('run.waiting-approval', { node: 'approve-plan' })]);
  const p = await open(w, 'approve');
  await p.waitFor(/Your name \(recorded in the approval\): /);
  p.write('alice\r');
  await p.waitFor(/Plan · run ab12c1/, { timeout: 20_000 });
  assert.match(text(p), /plan waiting for approval/);
  p.write('q');
  await p.waitFor(/▸ 1\. Later/, { timeout: 20_000 });
  assert.match(text(p), /✔ plan read to the end/);
  assert.match(text(p), /You read the plan to the end\. Approve it\?\n {2}▸ 1\. Later\n {4}2\. Approve the plan/);
  await sleep(200); p.write('\r');
  const r = await p.finish();
  assert.match(visible(r.out), /Cancelled: nothing was approved\./);
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(w.tq(['status', RUN(1), '--json']).out).status, 'waiting-approval', 'the default approved nothing');
  // not a terminal and no --expect: refused in one line that says how, never a wait
  const piped = w.tq(['approve']);
  assert.equal(piped.code, 2);
  assert.match(piped.out, /taskquoin approve needs a terminal to show what you approve\. In a script: taskquoin approve run-20261122T101100-ab12c1 plan --expect <fingerprint> --as <name>/);
  inert(r.out);
});

test('taskquoin approve at the commit gate: the reader first; not every file read → Read or Later; read to the end → the word, Enter alone approves; --expect in a pipe is unchanged', { skip: skipRun }, async () => {
  const w = fresh();
  assert.equal(w.tq(['run', 'Add a sum function']).code, 0);
  const runId = w.tq(['status']).out.split(/\s+/)[0]!;
  const plan = JSON.parse(w.tq(['status', runId, '--json']).out).pendingApproval as { gate: string; expectedHash: string };
  const ok = w.tq(['approve', runId, 'plan', '--expect', plan.expectedHash, '--as', 'alice']); // a script: as before
  assert.equal(ok.code, 0, ok.out.slice(-600));
  const commit = JSON.parse(w.tq(['status', runId, '--json']).out).pendingApproval as { gate: string; expectedHash: string };
  assert.equal(commit.gate, 'commit');
  const p = await open(w, 'approve');
  await p.waitFor(/Diff · run [0-9a-f]{6}/, { timeout: 20_000 });
  p.write('q'); // closed before the end
  await p.waitFor(/▸ 1\. Read the diff|Type the word above/, { timeout: 20_000 });
  let mark = 0;
  if (/▸ 1\. Read the diff/.test(text(p))) {
    assert.match(text(p), /To approve the change, first read every changed file to the end\./);
    mark = p.out.length;
    await sleep(200); p.write('\r'); await p.waitFor(/Diff · run/, { from: mark, timeout: 20_000 });
    for (let i = 0; i < 4; i++) { p.write('G'); await sleep(150); p.write('n'); await sleep(150); }
    p.write('q');
    await p.waitFor(/Type the word above/, { from: mark, timeout: 20_000 });
  }
  const word = /word: ([a-z]+-[a-z]+)/.exec(text(p, mark))![1]!;
  await sleep(200); p.write(word); await sleep(300); p.write('\r');
  await p.waitFor(/Merge into main\?/, { from: mark, timeout: 120_000 });
  p.write('\r');
  const r = await p.finish(120_000);
  assert.equal(r.code, 0, text(p).slice(-800));
  assert.equal(JSON.parse(w.tq(['status', runId, '--json']).out).pendingApproval, null, 'approved by the word');
  inert(r.out);
});

test('taskquoin view: the reader full screen, then one line that says what was read; in a pipe the plain text', { skip }, async () => {
  const w = fresh();
  putRun(w.store, RUN(1), stateOf(RUN(1), { status: 'waiting-approval', current: 'approve-plan', artifacts: { plan: artifactOf(w.store, 'plan', 'the plan\n'), challenge: artifactOf(w.store, 'challenge', 'fine\n') } }), [eventOf('run.waiting-approval', { node: 'approve-plan' })]);
  const p = await open(w, 'view');
  await p.waitFor(/Plan · run ab12c1/, { timeout: 20_000 });
  p.write('q');
  const r = await p.finish();
  assert.equal(r.code, 0);
  assert.match(text(p), /✔ plan read to the end\n/);
  inert(r.out);
  const piped = w.tq(['view', RUN(1), 'plan']);
  assert.equal(piped.code, 0);
  assert.match(piped.out, /Showing plan as plain text: the reader needs a terminal of at least 40 × 12\.[^]*the plan/);
});

test('taskquoin accept-risk alone at a terminal is guided: plain words, defaults, and it records only on the typed word', { skip }, async () => {
  const demo = createDemo(mkdtempSync(join(base, 'd-')));
  demo.init('en');
  const guided = async (word: string): Promise<{ code: number | null; out: string }> => {
    const p = await startPty({ cmd: `${process.execPath} ${CLI} accept-risk`, cwd: demo.repo, env: demo.env });
    live.push(p);
    await p.waitFor(/Why do you accept it\? \[Codex reviews read-only; no connector configured\] /); p.write('\r');
    await p.waitFor(/Until which date\? \[\d{4}-\d{2}-\d{2}\] /); p.write('\r');
    await p.waitFor(/In your name: \[you\] /); p.write('\r');
    await p.waitFor(/Type "accept" to record it \(Enter alone: cancel\): /); p.write(word + '\r');
    const r = await p.finish();
    return { code: r.code, out: noSgr(visible(r.out)) };
  };
  const no = await guided('y');
  assert.equal(no.code, 1); assert.match(no.out, /Cancelled: nothing was recorded\./);
  assert.match(no.out, /1 unmeasured rule can be allowed by you:\n\n {2}challenger \(Codex [\d.]+\)\n {2}Mandatory rule: write nothing to a remote service\. Codex says it complies, but Taskquoin could not measure it\./);
  assert.doesNotMatch(no.out, /ENFORCED|ADR-|deny-all/);
  assert.equal(demo.tq(['check', 'challenger']).code, 1, 'a reflex "y" recorded nothing');
  const yes = await guided('accept');
  assert.equal(yes.code, 0, yes.out); assert.match(yes.out, /risk accepted by you until \d{4}-\d{2}-\d{2} for challenger\/connector\.write/);
  assert.equal(demo.tq(['check', 'challenger']).code, 0);
  // nothing left to accept: said, exit 0; not a terminal: the usage line, as before
  const p = await startPty({ cmd: `${process.execPath} ${CLI} accept-risk`, cwd: demo.repo, env: demo.env }); live.push(p);
  const none = await p.finish();
  assert.equal(none.code, 0); assert.match(visible(none.out), /No rule is waiting for you: nothing to accept\./);
  const piped = demo.tq(['accept-risk']);
  assert.equal(piped.code, 2); assert.match(piped.out, /usage: taskquoin accept-risk/);
});
