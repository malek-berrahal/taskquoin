/**
 * PROVES (the real CLI in a demo repository with simulated agents, no terminal; and the pure helpers):
 * - `doctor` is short by default: the verdict is the FIRST line (every agent ready, or who is blocked, why in plain
 *   words, and the one command), no engine vocabulary (class names, ADR numbers); `--details` keeps the full output
 *   after the same first line; the exit code is the same in both; French says it in French;
 * - a refused `run` names the rule in plain words and gives one command; a tree that is not clean names its files,
 *   says what each is, and gives one thing to do; paths are neutralised and never more than ten are listed;
 * - `plainFailure` covers the families (not installed, version not tested, sandbox missing, unmeasured rule of a
 *   read-only agent or of the agent that writes) and falls back to the engine's message, neutralised.
 * DOES NOT PROVE: the terminal paths (questions, guided accept-risk, the start line of `run`): pty-novice.test.ts.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dirtyTreeReport, isEditorPath, plainFailure } from '../src/workflow-cli.ts';
import { setLanguage } from '../src/i18n/index.ts';
import { createDemo } from '../../../scripts/docs-screens/demo.mjs';

const base = mkdtempSync(join(tmpdir(), 'tq-novice-'));
after(() => rmSync(base, { recursive: true, force: true }));
const demo = () => createDemo(mkdtempSync(join(base, 'd-')));
const sandbox = spawnSync('bwrap', ['--ro-bind', '/', '/', '--unshare-net', '--dev', '/dev', 'true'], { stdio: 'ignore' }).status === 0
  && spawnSync('sh', ['-c', 'command -v socat'], { stdio: 'ignore' }).status === 0;
const needsSandbox = { skip: sandbox ? false : 'bubblewrap + socat required' };
const ENGINE = /ENFORCED|ADR-\d|deny-all|mandatory restriction|\(inferred\)/;

test('doctor: the verdict first; blocked says who, why in plain words and the one command; --details keeps everything', needsSandbox, () => {
  const d = demo(); d.init('en');
  const short = d.tq(['doctor']);
  assert.equal(short.code, 1);
  const lines = short.stdout.split('\n');
  assert.equal(lines[0], '✖ 2 of 3 agents ready: the Reviewer (Codex) is blocked');
  assert.equal(lines[1], '  Mandatory rule: write nothing to a remote service. Codex says it complies, but Taskquoin could not measure it.');
  assert.equal(lines[2], '  → To allow it anyway, in your name: taskquoin accept-risk');
  assert.match(short.stdout, /^ {2}● Architect +planner · Claude Code [\d.]+ +ready$/m);
  assert.match(short.stdout, /^ {2}○ Reviewer +challenger · Codex [\d.]+ +blocked$/m);
  assert.match(short.stdout, /^ {2}● Tester +your tests · isolated copy \(bubblewrap\) +ready$/m);
  assert.match(short.stdout, /^ {2}Your code is sent to: Anthropic \(Claude Code\), OpenAI \(Codex\)$/m);
  assert.match(short.stdout, /^ {2}All the technical detail: taskquoin doctor --details$/m);
  assert.doesNotMatch(short.stdout, ENGINE, 'no engine vocabulary in the short output');
  assert.ok(lines.length <= 14, `short: ${lines.length} lines`);
  const full = d.tq(['doctor', '--details']);
  assert.equal(full.code, 1, 'same exit code');
  assert.equal(full.stdout.split('\n')[0], lines[0], 'the same verdict first');
  assert.match(full.stdout, /✔ fs\.write ENFORCED/); assert.match(full.stdout, /Execution refused \(ADR-0002\)/);
  assert.match(full.stdout, /Verdict: 2 of 3 agents can run/);
  const fr = d.tq(['doctor'], 'fr');
  assert.equal(fr.stdout.split('\n')[0], '✖ 2 agents sur 3 sont prêts : Reviewer (Codex) est bloqué');
  assert.match(fr.stdout, /Règle obligatoire : ne rien écrire dans un service distant\. Codex dit la respecter, mais Taskquoin n'a pas pu le mesurer\./);

  d.tq(['accept-risk', 'challenger', 'connector.write', '--reason', 'fixture', '--expires', '2099-12-31', '--as', 'you']);
  const ok = d.tq(['doctor']);
  assert.equal(ok.code, 0);
  assert.equal(ok.stdout.split('\n')[0], '✔ 3 agents ready');
  assert.match(ok.stdout, /^ {2}◐ Reviewer +challenger · Codex [\d.]+ +ready \(risk accepted by you\)$/m);
  assert.doesNotMatch(ok.stdout, ENGINE);
  assert.equal(d.tq(['doctor'], 'fr').stdout.split('\n')[0], '✔ 3 agents prêts');
  assert.match(d.tq(['doctor', '--details']).stdout, /Verdict: all 3 agents can run\./);
});

test('run refused for an unmeasured rule of the reviewer: plain words, one command, no engine vocabulary; nothing started', needsSandbox, () => {
  const d = demo(); d.init('en');
  const r = d.tq(['run', 'Add a sum function']);
  assert.equal(r.code, 1);
  assert.equal(r.out, 'taskquoin run: agent challenger is blocked. Mandatory rule: write nothing to a remote service. Codex says it complies, but Taskquoin could not measure it.\nTo allow it anyway, in your name: taskquoin accept-risk\n');
  assert.equal(d.tq(['status']).out, '');
});

test('run on a tree that is not clean: the files are named with what each is and one thing to do', () => {
  const d = demo(); d.init('en');
  d.tq(['accept-risk', 'challenger', 'connector.write', '--reason', 'fixture', '--expires', '2099-12-31', '--as', 'you']);
  writeFileSync(join(d.repo, 'notes.txt'), 'x\n');
  const one = d.tq(['run', 'Add a sum function']);
  assert.equal(one.code, 1);
  assert.equal(one.out, 'taskquoin run: the run does not start: 1 item of your folder has uncommitted changes (it is not saved in git). Taskquoin never mixes its work with yours.\n'
    + '  ?? notes.txt  → your work: save it (git add, git commit) or set it aside (git stash)\nTo do: git status, then commit or stash your work\n');
  writeFileSync(join(d.repo, 'taskquoin.yaml'), '# edited\n', { flag: 'a' });
  const two = d.tq(['run', 'Add a sum function']);
  assert.match(two.out, /2 items of your folder have uncommitted changes/);
  assert.match(two.out, /^ {2}·M taskquoin\.yaml +→ configuration: taskquoin init offers to save it$/m);
  assert.match(two.out, /^To do: taskquoin init, then commit or stash your own work \(git status\)$/m);
  assert.match(d.tq(['run', 'x'], 'fr').out, /le run ne démarre pas : 2 éléments de votre dossier ne sont pas enregistrés dans git/);
  assert.equal(d.tq(['status']).out, '', 'nothing started');
});

test('dirtyTreeReport: editor files and the configuration are init\'s job; paths are neutralised; at most ten are listed, with the real count', () => {
  assert.ok(isEditorPath('.idea/')); assert.ok(isEditorPath('.idea/workspace.xml')); assert.ok(isEditorPath('sub/app.iml')); assert.ok(isEditorPath('src/.x.swp')); assert.ok(isEditorPath('a/b~'));
  assert.ok(!isEditorPath('src/idea.ts')); assert.ok(!isEditorPath('taskquoin.yaml')); assert.ok(!isEditorPath('src/vscode/main.ts'));
  const init = dirtyTreeReport([{ code: '??', path: '.idea/' }, { code: '??', path: 'taskquoin.yaml' }]);
  assert.deepEqual(init.slice(1), ['  ?? .idea/          → editor file: taskquoin init sets it aside (nothing is deleted)', '  ?? taskquoin.yaml  → configuration: taskquoin init offers to save it', 'To do: taskquoin init']);
  const hostile = dirtyTreeReport([{ code: ' M', path: `a\x1b[2Jb${String.fromCharCode(0x202e)}.js` }]).join('\n');
  assert.ok(!hostile.includes('\x1b') && !hostile.includes(String.fromCharCode(0x202e)), 'a file name cannot act on the terminal');
  assert.match(hostile, /‹ESC›\[2Jb‹U\+202E›\.js/);
  const many = dirtyTreeReport(Array.from({ length: 25 }, (_, i) => ({ code: '??', path: `f${i}.txt` })));
  assert.match(many[0]!, /25 items/);
  assert.equal(many.filter((l) => /^ {2}\?\? f\d+\.txt/.test(l)).length, 10);
  assert.equal(many.at(-2), '  … and 15 more: git status lists them');
});

test('plainFailure: each family in plain words with its one action; anything else is the engine\'s message, neutralised', () => {
  const base = { agent: 'challenger', runtime: 'codex', runtimeFound: true, readOnly: true, hasShell: false };
  assert.deepEqual(plainFailure({ ...base, runtimeFound: false }), { kind: 'missing', why: 'Codex is not installed (or not on your PATH).', action: 'Install Codex, then run taskquoin doctor again' });
  assert.deepEqual(plainFailure({ ...base, runtime: 'claude', failure: { capability: 'fs.write', message: 'capability matrix measured for claude 2.1.327, installed 2.1.330' } }),
    { kind: 'version', why: 'Taskquoin tested Claude Code 2.1.327; you have 2.1.330.', action: 'To use the tested version: taskquoin upgrade' });
  const unmeasured = { capability: 'connector.write', message: 'mandatory restriction "connector.write" (deny-all) on codex 0.157.1: claimed ENFORCED but the mechanism is not measured (inferred). Execution refused (ADR-0002).' };
  assert.equal(plainFailure({ ...base, failure: unmeasured }).kind, 'accept');
  assert.equal(plainFailure({ ...base, failure: unmeasured }).action, 'To allow it anyway, in your name: taskquoin accept-risk');
  const writer = plainFailure({ ...base, agent: 'implementer', runtime: 'claude', readOnly: false, failure: { ...unmeasured, capability: 'config.modify' } });
  assert.equal(writer.kind, 'configure'); assert.doesNotMatch(writer.action!, /accept-risk/, 'the agent that writes is never offered a waiver');
  assert.match(writer.why, /Mandatory rule: config\.modify\. Claude Code says it complies/);
  assert.equal(plainFailure({ ...base, runtime: 'claude', failure: { capability: 'fs.write', message: 'mandatory restriction "fs.write" (workspace) on claude 2.1.327: unmet precondition(s): bash-sandbox. Execution refused (ADR-0002).' } }).action, 'Install it: sudo apt install -y bubblewrap socat');
  const other = plainFailure({ ...base, failure: { capability: 'net.egress', message: 'KEY is missing\x1b[2J' } });
  assert.equal(other.kind, 'other'); assert.ok(!other.why.includes('\x1b'));
  setLanguage('fr');
  try { assert.equal(plainFailure({ ...base, failure: unmeasured }).why, "Règle obligatoire : ne rien écrire dans un service distant. Codex dit la respecter, mais Taskquoin n'a pas pu le mesurer."); } finally { setLanguage('en'); }
});
