/**
 * PROVES (novice UX wave 3a, end to end: the real CLI, a temp git repository, the features' fake runtimes on PATH —
 * never a real model): `taskquoin run` with its output in a PIPE prints the step lines and, indented under the
 * planner's step, what the planner does during its turn as the fake Claude Code streams it — a read (relative to the
 * repository), a search, a command that failed, then its messages whole under the draft notice, then the real counts.
 * The tool results never reach the output; the escape sequence the agent sent is a visible marker; no escape at all
 * with NO_COLOR. The gestures and messages are recorded in runs/<run>/activity.jsonl in the control store (0600, never
 * in the repository, never in events.jsonl), without the tool results.
 * DOES NOT PROVE: a real Claude Code's stream (adapters/runtime-claude/test/live.test.ts covers its shapes), a terminal.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { repoStore } from '@taskquoin/store-fs';

const main = new URL('../src/main.ts', import.meta.url).pathname;
const FAKES = new URL('../../../features/support/fakes/', import.meta.url).pathname;
const gitBin = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
// A real run needs a passing Claude gate, which needs the bash sandbox (bubblewrap with namespaces, and socat).
const sandboxReady = (() => { try { execFileSync('bwrap', ['--ro-bind', '/', '/', '--unshare-net', '--dev', '/dev', 'true'], { stdio: 'ignore' }); execFileSync('sh', ['-c', 'command -v socat'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('taskquoin run in a pipe: the step lines, the planner\'s gestures under its step, its messages whole, the counts — and the journal', { timeout: 200_000, skip: sandboxReady ? false : 'bubblewrap + socat required' }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tq-live-run-')));
  try {
    const bin = join(root, 'bin'); mkdirSync(bin); mkdirSync(join(root, 'home'));
    for (const [name, file] of [['claude', 'fake-claude.cjs'], ['codex', 'fake-codex.cjs']]) { writeFileSync(join(bin, name), `#!/bin/sh\nexec ${process.execPath} ${FAKES}${file} "$@"\n`); chmodSync(join(bin, name), 0o755); }
    const ws = join(root, 'repo'); mkdirSync(ws);
    const env = { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(root, 'home'), XDG_STATE_HOME: join(root, 'state'), LANG: 'C.UTF-8', TASKQUOIN_OFFLINE: '1', NO_COLOR: '1', TZ: 'UTC', TMPDIR: tmpdir() };
    const sh = (...a: string[]) => execFileSync(gitBin, a, { cwd: ws, env });
    const tq = (...a: string[]) => spawnSync(process.execPath, [main, ...a], { cwd: ws, env, encoding: 'utf8', timeout: 170_000 });
    writeFileSync(join(ws, 'package.json'), JSON.stringify({ name: 'calc', private: true, scripts: { test: 'node --test' } }, null, 2));
    writeFileSync(join(ws, 'sum.test.js'), "const test = require('node:test'); const assert = require('node:assert');\ntest('sum', () => { assert.strictEqual(require('./sum.js')(2, 3), 5); });\n");
    sh('init', '-q'); sh('config', 'user.email', 'owner@example.invalid'); sh('config', 'user.name', 'owner'); sh('add', '.'); sh('commit', '-q', '-m', 'calc');
    assert.equal(tq('init').status, 0);
    writeFileSync(join(ws, 'taskquoin.yaml'), readFileSync(join(ws, 'taskquoin.yaml'), 'utf8').replace(/claudeMem:\n(\s+)enabled: true/, 'claudeMem:\n$1enabled: false'));
    sh('add', '.'); sh('commit', '-q', '-m', 'taskquoin init');
    // as in features/workflow-gouverne.feature: the fixture owner (a throw-away store) accepts the fake Codex's connector risk
    assert.equal(tq('accept-risk', 'challenger', 'connector.write', '--reason', 'E2E fixture', '--expires', '2099-12-31', '--as', 'test-owner').status, 0);

    const r = tq('run', 'EN-DIRECT add a sum function');
    const out = r.stdout;
    const runId = /Run (run-[\w-]+) —/.exec(out)?.[1];
    assert.ok(runId, `${out}\n${r.stderr}`);
    const lines = out.split('\n');
    const started = lines.findIndex((l) => /started: planner · claude/.test(l));
    const finished = lines.findIndex((l) => /finished: planner · claude/.test(l));
    assert.ok(started >= 0 && finished > started, `the planner's step lines, in order:\n${out}`);
    assert.deepEqual(lines.slice(started + 1, started + 10), [
      '     Archi › writes a message (draft) · 1 line',
      '     draft in progress — what you will approve is the final text, with its fingerprint',
      '       I read the repository first.',
      '     Archi › reads package.json',
      '     Archi › searches “Docker‹ESC›[2Jfile”',
      '     Archi › runs npm test',
      '     Archi › runs npm test — failed or refused',
      '     Archi › writes a message (draft) · 5 lines',
      '       PLAN',
    ], out);
    assert.equal(lines[started + 10], '       - Goal: EN-DIRECT add a sum function', 'the plan, whole, once complete; the draft notice is not repeated');
    assert.equal(lines[finished + 1], '     Archi · 1 file read · 1 command run · 1 search · 2 messages · 1 failed or refused · 1 character neutralised');
    assert.match(out, /started: challenger · codex/, 'the next step follows');
    assert.doesNotMatch(out, /NEVER-SHOWN|no match/, 'a tool result never reaches the output');
    assert.ok(!out.includes('\u001b'), 'no escape at all with NO_COLOR, not even the agent\'s');

    const store = repoStore(ws, join(env.XDG_STATE_HOME, 'taskquoin'));
    const journal = join(store.runs, runId, 'activity.jsonl');
    assert.equal(lstatSync(journal).mode & 0o777, 0o600);
    const recorded = readFileSync(journal, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.deepEqual(recorded.filter((e) => e.agent === 'planner').map((e) => `${e.type}:${e.target ?? ''}`), [
      'agent.message:', 'agent.gesture:package.json', 'agent.gesture:Docker‹ESC›[2Jfile', 'agent.gesture:npm test', 'agent.gesture:npm test', 'agent.message:',
    ]);
    assert.doesNotMatch(readFileSync(journal, 'utf8'), /NEVER-SHOWN|no match/);
    assert.doesNotMatch(readFileSync(join(store.runs, runId, 'events.jsonl'), 'utf8'), /agent\.gesture|agent\.message/, 'events.jsonl keeps metadata only');
    const inRepo = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.name === '.git' ? [] : d.isDirectory() ? inRepo(join(dir, d.name)) : [d.name]));
    assert.ok(!inRepo(ws).includes('activity.jsonl') && !existsSync(join(ws, '.taskquoin', 'activity.jsonl')), 'the journal is never in the repository');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
