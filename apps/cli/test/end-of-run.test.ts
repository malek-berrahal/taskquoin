/**
 * PROVES (real git, temp repositories, a control store in a temp directory; no agent): the end of a completed run
 * (ADR-0020, novice UX wave 3b):
 *  - at a terminal (a `choose` is given) the local merge is OFFERED as a choice whose default ("No, later") and Esc
 *    answer do nothing and leave the two exact commands on screen; "Yes" switches to the start branch and
 *    fast-forwards it to the run's commit — nothing pushed, no repository hook run, said in plain words;
 *  - nothing asked, nothing done, the two exact commands printed: the folder is not clean, the start branch moved (not a
 *    fast-forward), the start branch no longer exists, a run state written before the start branch was recorded
 *    (still read; the command names a placeholder, never a guessed branch);
 *  - in a pipe (no `choose`): no question, the two exact commands;
 *  - a start branch name that a shell or a terminal would read as more than a name is quoted and neutralised;
 *  - `status` of a completed run ends with the two commands, never "merge it yourself";
 *  - the console offers it after an approval (its choice at a terminal, no question for a script).
 * DOES NOT PROVE: the arrow keys of the choice (tui-choice tests) — features/fin-de-run.feature runs the real CLI in a
 * pipe, through a whole run.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newRun, type RunState } from '@taskquoin/application';
import { defaultConfig } from '@taskquoin/config';
import { GitWorkspace } from '@taskquoin/git';
import { ensureTrustedDir, repoStore, saveRunState } from '@taskquoin/store-fs';
import { cmdStatus, mergeCommands, afterCommit, type CliContext } from '../src/workflow-cli.ts';
import { runConsole, type ConsoleCommands, type ConsoleIO } from '../src/console.ts';
import type { ChoiceModel } from '../src/tui/components/choice.ts';
import { setLanguage } from '../src/i18n/index.ts';

const gitBin = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const RUN = 'run-20261206T100000-abcdef';
const BRANCH = `taskquoin/${RUN}`;

/** A repository whose run is completed the way Taskquoin completes one: a commit-tree commit on the run branch, HEAD on it. */
async function finished(o: { record?: boolean } = {}) {
  const ws = realpathSync(mkdtempSync(join(tmpdir(), 'tq-end-')));
  const g = (...a: string[]) => execFileSync(gitBin, a, { cwd: ws, encoding: 'utf8' });
  g('init', '-q'); g('config', 'user.email', 'o@example.invalid'); g('config', 'user.name', 'owner');
  writeFileSync(join(ws, 'a.txt'), 'one\n'); g('add', '.'); g('commit', '-q', '-m', 'init');
  const start = g('rev-parse', '--abbrev-ref', 'HEAD').trim();
  const store = repoStore(ws, realpathSync(mkdtempSync(join(tmpdir(), 'tq-end-state-'))));
  const git = new GitWorkspace({ gitBin, cwd: ws, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' }, scratchDir: ensureTrustedDir(join(store.root, 'scratch')) });
  const startBranch = await git.branchName();
  const base = await git.startRunBranch(BRANCH);
  writeFileSync(join(ws, 'sum.js'), 'module.exports = (a, b) => a + b;\n');
  const sha = await git.commitTree(await git.candidateTree(base), base, BRANCH, 'taskquoin: sum');
  const state: RunState = { ...newRun(RUN, 'Add sum'), status: 'completed', current: 'done', branch: BRANCH, base, commit: sha, ...(o.record !== false && startBranch ? { startBranch } : {}) };
  saveRunState(store, RUN, state);
  const lines: string[] = [];
  const c = { cfg: defaultConfig('node', { claude: true, codex: true }), root: ws, store, out: (s = '') => { lines.push(s); }, err: (s: string) => { lines.push(s); } } as unknown as CliContext;
  return { ws, g, git, c, lines, start, base, sha, state };
}
const trap = (ws: string, hook: string) => { const p = join(ws, '.git', 'hooks', hook); writeFileSync(p, `#!/bin/sh\ntouch ${join(ws, `HOOK-${hook}`)}\n`); chmodSync(p, 0o755); };
/** A `choose` that records the question and answers `pick`. */
const answering = (pick: number) => { const asked: ChoiceModel[] = []; return { asked, choose: async (m: ChoiceModel) => { asked.push(m); return pick; } }; };
const commands = (start: string) => [`  git switch ${start}`, `  git merge --ff-only ${BRANCH}`];

test('the start branch is recorded by name and a run state without it is still read (an older run)', async () => {
  const { state, start } = await finished();
  assert.equal(state.startBranch, start);
  const old = await finished({ record: false });
  assert.equal(old.state.startBranch, undefined);
  assert.deepEqual(mergeCommands(old.state), ['git switch <your-branch>', `git merge --ff-only ${BRANCH}`], 'a placeholder, never a guessed name');
});

test('at a terminal, Yes: switch to the start branch then merge --ff-only; nothing pushed, no hook run, said plainly', async () => {
  const { ws, g, git, c, lines, start, sha } = await finished();
  for (const h of ['post-checkout', 'post-merge', 'reference-transaction']) trap(ws, h);
  const { asked, choose } = answering(1);
  await afterCommit(c, git, RUN, choose);
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0], { question: `Merge into ${start}?`, options: ['No, later', 'Yes, merge here (local, nothing is pushed)'], initial: 0, cancel: 0 }, 'the default and Esc are the option without effect');
  assert.equal(g('rev-parse', '--abbrev-ref', 'HEAD').trim(), start, 'on the start branch');
  assert.equal(g('rev-parse', start).trim(), sha, 'fast-forwarded to the run commit');
  assert.equal(g('rev-parse', BRANCH).trim(), sha, 'the run branch is kept');
  for (const h of ['post-checkout', 'post-merge', 'reference-transaction']) assert.equal(existsSync(join(ws, `HOOK-${h}`)), false, `${h} must not run`);
  assert.equal(g('remote').trim(), '', 'no remote, nothing pushed');
  const text = lines.join('\n');
  for (const l of commands(start)) assert.ok(lines.includes(l), `${l}\n${text}`);
  assert.match(text, /Taskquoin merges with git hooks turned off/, 'said before the question');
  assert.ok(lines.includes(`${start} now includes commit ${sha.slice(0, 12)}. You are on ${start}. No git hook ran, nothing was pushed.`), text);
});

test('at a terminal, "No, later" (the default) does nothing: the two exact commands stay on screen', async () => {
  const { g, git, c, lines, start, base } = await finished();
  const { asked, choose } = answering(0);
  await afterCommit(c, git, RUN, choose);
  assert.equal(asked.length, 1);
  assert.equal(g('rev-parse', '--abbrev-ref', 'HEAD').trim(), BRANCH, 'still on the run branch');
  assert.equal(g('rev-parse', start).trim(), base, 'the start branch did not move');
  assert.ok(lines.includes(`To bring it into ${start}, type:`), lines.join('\n'));
  for (const l of commands(start)) assert.ok(lines.includes(l), l);
});

test('in a pipe (no choose): no question, nothing done, the two exact commands', async () => {
  const { g, git, c, lines, start, base } = await finished();
  await afterCommit(c, git, RUN);
  assert.deepEqual(lines, [`To bring it into ${start}, type:`, ...commands(start)]);
  assert.equal(g('rev-parse', start).trim(), base);
});

test('not offered, nothing done, the two commands: the folder is not clean', async () => {
  const { ws, g, git, c, lines, start, base } = await finished();
  writeFileSync(join(ws, 'draft.txt'), 'mine\n');
  const { asked, choose } = answering(1);
  await afterCommit(c, git, RUN, choose);
  assert.equal(asked.length, 0, 'no question');
  assert.match(lines.join('\n'), /No merge: your folder has changes that git has not saved\. Commit or stash them first\./);
  for (const l of commands(start)) assert.ok(lines.includes(l), l);
  assert.equal(g('rev-parse', '--abbrev-ref', 'HEAD').trim(), BRANCH); assert.equal(g('rev-parse', start).trim(), base);
});

test('not offered, nothing done, the two commands: the start branch moved (not a fast-forward)', async () => {
  const { ws, g, git, c, lines, start } = await finished();
  g('switch', '-q', start); writeFileSync(join(ws, 'other.txt'), 'x\n'); g('add', '.'); g('commit', '-q', '-m', 'meanwhile');
  const moved = g('rev-parse', start).trim();
  g('switch', '-q', BRANCH);
  const { asked, choose } = answering(1);
  await afterCommit(c, git, RUN, choose);
  assert.equal(asked.length, 0);
  assert.match(lines.join('\n'), new RegExp(`No merge: ${start} has new commits since the run began`));
  for (const l of [`  git switch ${start}`, `  git merge ${BRANCH}`]) assert.ok(lines.includes(l), l);
  assert.equal(g('rev-parse', start).trim(), moved);
});

test('not offered, nothing done: the start branch no longer exists, or was never recorded (an older run)', async () => {
  const gone = await finished();
  gone.g('branch', '-q', '-D', gone.start);
  const a = answering(1);
  await afterCommit(gone.c, gone.git, RUN, a.choose);
  assert.equal(a.asked.length, 0);
  assert.match(gone.lines.join('\n'), new RegExp(`No merge: the branch ${gone.start} no longer exists`));
  const old = await finished({ record: false });
  const b = answering(1);
  await afterCommit(old.c, old.git, RUN, b.choose);
  assert.equal(b.asked.length, 0);
  assert.deepEqual(old.lines, ['This run did not record the branch it started from. To bring it into yours, type:', '  git switch <your-branch>', `  git merge --ff-only ${BRANCH}`]);
  assert.equal(old.g('rev-parse', old.start).trim(), old.base);
});

test('a run already in its start branch is said so, and nothing is asked', async () => {
  const { git, c, lines, start } = await finished();
  await afterCommit(c, git, RUN, answering(1).choose);
  await git.mergeFastForward(start, BRANCH).catch(() => undefined);
  execFileSync(gitBin, ['switch', '-q', BRANCH], { cwd: c.root });
  lines.length = 0;
  const again = answering(1);
  await afterCommit(c, git, RUN, again.choose);
  assert.equal(again.asked.length, 0);
  assert.deepEqual(lines, [`${start} already includes this commit. Nothing to merge.`]);
});

test('a start branch name a shell or a terminal would read as more than a name: quoted, and neutralised', () => {
  const s = { ...newRun(RUN, 'x'), branch: BRANCH, startBranch: "feat/it's$(id)\u202e\u001b[31m" } as RunState;
  const [sw] = mergeCommands(s);
  assert.equal(sw.startsWith("git switch 'feat/it'\\''s$(id)"), true, sw);
  assert.doesNotMatch(sw, /[\u001b\u202e]/);
  assert.match(sw, /‹U\+202E›/);
  assert.deepEqual(mergeCommands({ ...s, startBranch: 'main' }), ['git switch main', `git merge --ff-only ${BRANCH}`]);
});

test('status of a completed run ends with the two exact commands, never "merge it yourself"; in French too', async () => {
  const { c, lines, start, sha } = await finished();
  assert.equal(cmdStatus(c, RUN), 0);
  const text = lines.join('\n');
  assert.match(text, new RegExp(`Commit ${sha.slice(0, 12)} created on branch ${BRANCH.replace('/', '\\/')}\\. Nothing was pushed\\.`));
  for (const l of commands(start)) assert.ok(lines.includes(l), l);
  assert.doesNotMatch(text, /merge it yourself/);
  lines.length = 0;
  setLanguage('fr');
  try { cmdStatus(c, RUN); } finally { setLanguage('en'); }
  assert.ok(lines.includes(`Pour le récupérer dans ${start}, tapez :`), lines.join('\n'));
  assert.match(lines.join('\n'), /Rien n'a été poussé\./);
});

test('the console offers the end of the run after an approval: its choice at a terminal, no question for a script', async () => {
  const HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f9001122334';
  const session = async (terminal: boolean) => {
    const input = ['/use run-x', '/approve', HASH.slice(0, 12), '/quit']; const ends: string[] = [];
    let waiting = true;
    const cmds = {
      run: async () => ({ code: 0 }), status: async () => 0, show: async () => 0, resume: async () => 0, dashboard: async () => 0, doctor: async () => 0, skills: async () => 0, agents: async () => 0, upgrade: async () => 0,
      approve: async () => { waiting = false; return 0; },
      pending: () => (waiting ? { gate: 'plan' as const, binding: HASH } : undefined),
      runs: () => ['run-x'], approver: () => 'alice',
      approval: () => undefined,
      end: async (r: string, choose?: (m: ChoiceModel) => Promise<number>) => { ends.push(`${r}:${choose ? 'asks' : 'prints'}`); return 0; },
    } as unknown as ConsoleCommands;
    const io: ConsoleIO = { ask: async () => input.shift(), out: () => {}, err: () => {}, terminal };
    // `approval` undefined: the form refuses before approving — give it a run view instead.
    (cmds as { approval: unknown }).approval = () => ({ run: { runId: 'run-x', status: 'waiting-approval', current: 'approve-plan', attempts: 0, startedAt: '', steps: [] }, acceptedRisks: [] });
    await runConsole(io, cmds);
    return ends;
  };
  assert.deepEqual(await session(false), ['run-x:prints']);
  assert.deepEqual(await session(true), ['run-x:asks']);
});
