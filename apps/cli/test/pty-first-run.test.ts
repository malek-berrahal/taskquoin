/**
 * PROVES, in a real pseudo-terminal (the real CLI; npm and Claude Code are stand-ins, the PATH holds no AI tool):
 * - `taskquoin` in a repository with no taskquoin.yaml, on a machine where no AI assistant can run: the choice with the
 *   squad drawn above it (the figurines, half blocks), Claude by default; the install shown with its exact command,
 *   « Later » highlighted first, run only after « Install » was chosen — the stand-in npm puts Claude Code on the PATH
 *   and the re-probe finds it; the sign-in given the terminal (the stand-in asks for Enter), then checked again; the
 *   config written for Claude (init's onboarding after it); the check; then the console;
 * - with a taskquoin.yaml and Claude Code gone: the header, then « Set one up now? »; Esc is Later; a request typed
 *   afterwards asks that question again, never « Start this run? »;
 * - only the allowed escape sequences, no lone carriage return.
 * DOES NOT PROVE: npm's registry, the real sign-in (the Docker smoke test installs Claude Code for real).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findOnPath } from '@taskquoin/host-probe';
import { ESC, noSgr, ptyUnavailable, startPty, visible, liveBytes, type Pty } from './support/pty.ts';
import { CLI } from './support/pty-world.ts';
import { createDemo } from '../../../scripts/docs-screens/demo.mjs';

const skip = ptyUnavailable();
const sandbox = (() => { try { execFileSync('bwrap', ['--ro-bind', '/', '/', '--unshare-net', '--dev', '/dev', 'true'], { stdio: 'ignore' }); execFileSync('sh', ['-c', 'command -v socat'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const base = mkdtempSync(join(tmpdir(), 'tq-pty-first-run-'));
const live: Pty[] = [];
after(() => { for (const p of live) p.dispose(); rmSync(base, { recursive: true, force: true }); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DOWN = `${ESC}[B`;
const FAKE_CLAUDE = new URL('../../../features/support/fakes/fake-claude.cjs', import.meta.url).pathname;

/**
 * The demo repository on a machine with no AI tool: the PATH is the demo's bin (an npm stand-in only) and a folder of
 * the system tools Taskquoin uses — never /usr/bin, where a real codex or npm may live.
 */
function machine(o: { config: boolean; motion?: boolean }) {
  const demo = createDemo(mkdtempSync(join(base, 'w-')));
  if (o.config) demo.init('en');
  const bin = join(demo.root, 'bin'), sys = join(demo.root, 'sys');
  for (const tool of ['claude', 'codex', 'opencode']) rmSync(join(bin, tool), { force: true });
  mkdirSync(sys);
  for (const tool of ['git', 'sh', 'bash', 'env', 'bwrap', 'socat', 'script', 'stty', 'tty', 'cat', 'touch', 'rm', 'mkdir', 'chmod', 'ls', 'sleep', 'uname', 'id', 'dirname', 'true']) {
    const p = findOnPath(tool, process.env.PATH ?? ''); if (p) symlinkSync(p, join(sys, tool));
  }
  // Claude Code as npm would install it: signed out until its sign-in (which asks for Enter) ran
  const claude = `#!/bin/sh\nif [ "$1" = auth ] && [ "$2" = status ]; then [ -f "$HOME/.signed-in" ]; exit $?; fi\nif [ "$1" = auth ] && [ "$2" = login ]; then echo "Stand-in sign-in: press Enter"; read x; touch "$HOME/.signed-in"; exit 0; fi\nexec ${process.execPath} ${FAKE_CLAUDE} "$@"\n`;
  writeFileSync(join(demo.root, 'claude.sh'), claude);
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho "npm $*" >> ${join(demo.root, 'npm.log')}\necho "added 3 packages in 2s"\ncat ${join(demo.root, 'claude.sh')} > ${join(bin, 'claude')}\nchmod 755 ${join(bin, 'claude')}\n`);
  chmodSync(join(bin, 'npm'), 0o755);
  const env = { ...demo.env, PATH: `${bin}:${sys}`, TERM: 'xterm-256color', COLORTERM: 'truecolor', ...(o.motion ? { TASKQUOIN_NO_ANIMATION: '0' } : {}) };
  return { demo, env, npmLog: join(demo.root, 'npm.log') };
}
async function open(m: ReturnType<typeof machine>, args = ''): Promise<Pty> {
  const p = await startPty({ cmd: `${process.execPath} ${CLI}${args ? ' ' + args : ''}`, cwd: m.demo.repo, env: m.env, cols: 100, rows: 34 });
  live.push(p);
  return p;
}
const text = (p: Pty, from = 0): string => noSgr(visible(p.out).slice(from));
/** Waits until the screen's text (colour removed) matches `re`. */
async function see(p: Pty, re: RegExp, timeout = 30_000): Promise<void> {
  const t0 = Date.now();
  while (!re.test(text(p))) {
    if (Date.now() - t0 > timeout) throw new Error(`timeout waiting for ${re}; the screen so far:\n${text(p).slice(-2000)}`);
    await sleep(50);
  }
}
/** A key alone, once the question it answers had time to settle (an Enter with other keys answers nothing). */
const key = async (p: Pty, k: string): Promise<void> => { await sleep(250); p.write(k); };

test('taskquoin on an empty machine: choose Claude, install it (consent), sign in, the config, the check, then the console', { skip, timeout: 120_000 }, async () => {
  const m = machine({ config: false, motion: true });
  const p = await open(m);
  await see(p, /Which AI assistant do you want to use\?/, 30_000);
  await see(p, /Later\s*\n/);
  const choice = text(p);
  assert.match(choice, /Archi +Bino +Pipo/, 'the squad above the question');
  assert.match(p.out, /▀|▄/, 'the figurines, in half blocks');
  assert.match(choice, /▸ 1\. Claude +Claude subscription or Anthropic key…/, 'nothing installed: Claude first');
  assert.match(choice, /GitHub Copilot +coming soon/);
  await key(p, '\r');

  await see(p, /Install Claude Code\?/);
  assert.match(text(p), /Install Claude Code \(version tested by Taskquoin: \d+\.\d+\.\d+\)\n {2}npm install -g @anthropic-ai\/claude-code@\d+\.\d+\.\d+\n {2}run in your home folder, not in the project/);
  assert.ok(!existsSync(m.npmLog), 'nothing installed before the choice');
  await key(p, DOWN); await key(p, '\r'); // « Later » is highlighted first: Install is the other option
  await see(p, /✔ Claude Code \d+\.\d+\.\d+ installed/, 30_000);
  assert.match(readFileSync(m.npmLog, 'utf8'), /^npm install -g @anthropic-ai\/claude-code@\d+\.\d+\.\d+$/m);

  await see(p, /Sign in now\?/);
  await key(p, '\r'); // « Open Claude Code… » opens the sign-in, which owns the terminal
  await see(p, /Stand-in sign-in: press Enter/);
  await key(p, '\r');
  await see(p, /✔ Claude Code: account connected/, 30_000);

  await see(p, /Project setup/);
  // init's onboarding, unchanged: its questions default to No (Esc)
  await see(p, /Try your tests now in the isolated copy\?/); await key(p, ESC);
  await see(p, /Save taskquoin\.yaml in git now\?/); await key(p, ESC);
  await see(p, /^Check$/m, 60_000);
  if (sandbox) await see(p, /All set\. Type what you want to do/, 60_000);
  else { await see(p, /Is it done\?/, 60_000); await key(p, ESC); }
  await see(p, /Taskquoin console/, 60_000);
  await key(p, '/quit\r');
  await p.finish(30_000);
  const all = text(p);
  if (process.env.TQ_SCREEN_OUT) writeFileSync(process.env.TQ_SCREEN_OUT, all);
  assert.ok(existsSync(join(m.demo.repo, 'taskquoin.yaml')));
  assert.match(readFileSync(join(m.demo.repo, 'taskquoin.yaml'), 'utf8'), /runtime: claude/);
  const order = ['Which AI assistant', 'Install Claude Code?', 'installed', 'Sign in now?', 'account connected', 'Project setup', 'Check', 'Taskquoin console'].map((s) => all.indexOf(s));
  assert.deepEqual([...order].sort((a, b) => a - b), order, `in order: ${order}`);
  assert.ok(order.every((i) => i >= 0), `every step: ${order}`);
  // the flow's bytes, frames included (the console's own logo animation, after it, is not this test's)
  const flow = p.out.slice(0, p.out.indexOf(`${ESC}[?25l`) >= 0 ? p.out.indexOf(`${ESC}[?25l`) : undefined);
  assert.deepEqual(liveBytes(flow), []);
  assert.equal(/\r(?!\r*\n)/.test(flow.replace(/TQPID [^\n]*\n/, '')), false, 'no lone carriage return');
});

test('a configured repository whose Claude Code is gone: « Set one up now? » after the header; a request asks it again, never « Start this run? »', { skip, timeout: 120_000 }, async () => {
  const m = machine({ config: true });
  const p = await open(m);
  await see(p, /No AI assistant is ready\. Set one up now\?/, 30_000);
  assert.match(text(p), /Architect[\s\S]*NOT READY/, 'the header first');
  await key(p, ESC);
  await see(p, /Taskquoin console/);
  await key(p, 'add a sum function\r');
  await see(p, /Set one up now\?[\s\S]*Set one up now\?/);
  await key(p, ESC);
  await sleep(300);
  await key(p, '/quit\r');
  await p.finish(30_000);
  assert.doesNotMatch(text(p), /Start this run\?/);
  assert.ok(!existsSync(m.npmLog), 'nothing installed');
  assert.deepEqual(liveBytes(p.out), []);
});

test('ChatGPT on an unknown stack reaches the check and opens the console with the config fix', { skip, timeout: 60_000 }, async () => {
  const m = machine({ config: false });
  for (const file of ['package.json', 'package-lock.json']) rmSync(join(m.demo.repo, file), { force: true });
  assert.equal(existsSync(join(m.demo.repo, 'package.json')), false);
  for (const [tool, version] of [['opencode', '1.19.5'], ['codex', '0.157.1']]) {
    writeFileSync(join(m.demo.root, 'bin', tool!), `#!/bin/sh\n[ "$1" = --version ] && { echo "${tool} ${version}"; exit 0; }\nexit 1\n`, { mode: 0o755 });
  }
  const p = await open(m);
  await see(p, /Which AI assistant do you want to use\?/);
  await key(p, '\r');
  await see(p, /Sign in now\?/);
  await key(p, ESC);
  await see(p, /Save taskquoin\.yaml in git now\?/);
  await key(p, ESC);
  await see(p, /^Check$|Accept this risk for 90 days/m);
  if (!/^Check$/m.test(text(p))) await key(p, ESC);
  await see(p, /^Check$/m);
  await see(p, /Taskquoin console|\.verify\.command: required/);
  assert.match(text(p), /Check\n[^\n]*verify\.command[^\n]*taskquoin\.yaml/);
  await see(p, /Taskquoin console/);
  assert.doesNotMatch(text(p), /All set/);
  await key(p, '/quit\r');
  assert.equal((await p.finish(15_000)).code, 0);
});

test('Ctrl+C interrupts the sign-in child and leaves init running', { skip, timeout: 45_000 }, async () => {
  for (const args of ['init', '']) {
    const m = machine({ config: false });
    const p = await open(m, args);
    await see(p, /Which AI assistant do you want to use\?/);
    await key(p, '\r');
    await see(p, /Install Claude Code\?/);
    await key(p, DOWN);
    await key(p, '\r');
    await see(p, /Sign in now\?/);
    await key(p, '\r');
    await see(p, /Stand-in sign-in: press Enter/);
    await key(p, '\x03');
    await see(p, /Project setup/, 5000);
    await see(p, /Try your tests now in the isolated copy\?/);
    await key(p, ESC);
    await see(p, /Save taskquoin\.yaml in git now\?/);
    await key(p, ESC);
    await see(p, /^Check$/m);
    if (!sandbox) { await see(p, /Is it done\?/); await key(p, ESC); }
    await see(p, /Claude Code is not signed in.*claude auth login/);
    assert.ok(existsSync(join(m.demo.repo, 'taskquoin.yaml')));
    assert.ok(!existsSync(join(m.demo.root, 'home', '.signed-in')));
    if (!args) { await see(p, /Taskquoin console/); await key(p, '/quit\r'); }
    assert.equal((await p.finish(10_000)).code, 0);
  }
});

test('doctor and console agree on setup for a missing configured Codex challenger', { skip, timeout: 30_000 }, async () => {
  const m = machine({ config: true });
  const bin = join(m.demo.root, 'bin', 'claude');
  writeFileSync(bin, readFileSync(join(m.demo.root, 'claude.sh')), { mode: 0o755 });
  writeFileSync(join(m.demo.root, 'home', '.signed-in'), '');
  const doctor = await open(m, 'doctor');
  assert.equal((await doctor.finish(10_000)).code, 1);
  assert.match(text(doctor), /To install it and sign in: taskquoin/);
  if (sandbox) {
    // All policy gates pass with a Claude reviewer, so the sign-in check can refuse this run.
    rmSync(join(m.demo.root, 'home', '.signed-in'));
    const config = join(m.demo.repo, 'taskquoin.yaml');
    const before = readFileSync(config, 'utf8');
    writeFileSync(config, before.replace('runtime: codex', 'runtime: claude'));
    m.demo.git('commit', '-qam', 'Use a Claude reviewer for the signed-out check');
    const refused = await open(m, 'run "add a sum function"');
    assert.equal((await refused.finish(10_000)).code, 1);
    assert.match(text(refused), /Claude Code is not signed in.*claude auth login/);
    writeFileSync(config, before);
    m.demo.git('commit', '-qam', 'Restore the Codex reviewer');
    writeFileSync(join(m.demo.root, 'home', '.signed-in'), '');
  }
  const p = await open(m);
  await see(p, /Set one up now\?/, 5000);
  await key(p, ESC);
  await see(p, /Taskquoin console/);
  await key(p, '/run add a sum function\r');
  await see(p, /Set one up now\?[\s\S]*Set one up now\?/);
  await key(p, ESC);
  await key(p, '/quit\r');
  await p.finish(10_000);
  assert.doesNotMatch(text(p), /Start this run\?/);
});

test('Ctrl+C cancels console installation and returns to the prompt', { skip, timeout: 25_000 }, async () => {
  const m = machine({ config: true, motion: true });
  const npm = join(m.demo.root, 'bin', 'npm');
  writeFileSync(npm, '#!/bin/sh\necho "Stand-in npm waiting"\nexec sleep 20\n');
  const p = await open(m);
  await see(p, /Set one up now\?/);
  await key(p, '\r');
  await see(p, /Which AI assistant do you want to use\?/);
  await key(p, '\r');
  await see(p, /Install Claude Code\?/);
  await key(p, DOWN);
  await key(p, '\r');
  await see(p, /Stand-in npm waiting/);
  await key(p, 'typed-during-install');
  await key(p, '\x03');
  await see(p, /Installation cancelled/, 5000);
  await see(p, /Taskquoin console/);
  await key(p, '/quit\r');
  assert.equal((await p.finish(10_000)).code, 0);
  assert.doesNotMatch(text(p), /typed-during-install|Ctrl\+C is ignored here/);
});

test('init keeps the config and manifest written while first-run setup waits for sign-in', { skip, timeout: 40_000 }, async () => {
  const m = machine({ config: false });
  const p = await open(m, 'init');
  await see(p, /Which AI assistant do you want to use\?/);
  await key(p, '\r');
  await see(p, /Install Claude Code\?/);
  await key(p, DOWN);
  await key(p, '\r');
  await see(p, /Sign in now\?/);

  const other = m.demo.tq(['init']);
  assert.equal(other.code, 0, other.out);
  const stores = join(m.demo.root, 'state', 'taskquoin', 'repos');
  const manifest = join(stores, readdirSync(stores)[0]!, 'manifest.json');
  const before = readFileSync(manifest, 'utf8');
  const config = join(m.demo.repo, 'taskquoin.yaml');
  const yaml = readFileSync(config, 'utf8');
  await key(p, ESC);
  await see(p, /is already there|EEXIST/);
  assert.match(text(p), /taskquoin\.yaml is already there: kept/);
  await see(p, /^Check$/m);
  if (!sandbox) { await see(p, /Is it done\?/); await key(p, ESC); }
  assert.equal((await p.finish(10_000)).code, 0);
  assert.equal(readFileSync(config, 'utf8'), yaml);
  assert.equal(readFileSync(manifest, 'utf8'), before);
});
