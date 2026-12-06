/**
 * PROVES: `taskquoin doctor --tests` (novice UX wave 3b, E1/E2):
 *  - the counts are read from the runners' own summaries (PHPUnit, node:test, Jest, Vitest, pytest, Maven), never
 *    computed: an unknown format gives none; the lines shown are the first error lines (else the last lines);
 *  - the suites of phpunit.xml / phpunit.xml.dist become `vendor/bin/phpunit --testsuite <name>` suggestions, shown as
 *    such; a hostile suite name (escape, bidi, newline, shell syntax) is quoted for a shell and neutralised; a link is
 *    not followed;
 *  - the squad's Tester is NOT READY when the last try of THIS configuration failed, READY again for another one;
 *  - the real CLI, in the very clean room Verify uses (bubblewrap; skipped with the reason where it is missing): a
 *    passing command says passed, its exit code, duration and counts (exit 0); a failing one says its real exit code,
 *    the counts, the first error lines neutralised, the sentence about no network and no local database, and where
 *    verify.command is set (exit 1); then `doctor` shows the Tester NOT READY; `init` in a pipe asks nothing and
 *    prints how to try the tests and, for PHP, the suggestion.
 * DOES NOT PROVE: the arrow-key choice of `init` in a terminal (the choice component's own tests do).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import YAML from 'yaml';
import { projectSquad } from '@taskquoin/application';
import { countsText, errorLines, parseTestCounts, phpunitSuggestionLines, phpunitSuites, testerState } from '../src/doctor-tests.ts';
import { shownSquad } from '../src/tui/view.ts';

const main = new URL('../src/main.ts', import.meta.url).pathname;
const sandboxReady = (() => { try { execFileSync('bwrap', ['--ro-bind', '/', '/', '--unshare-net', '--dev', '/dev', 'true'], { stdio: 'ignore' }); execFileSync('sh', ['-c', 'command -v socat'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const ESC = '\u001b', RLO = '\u202e';

test('counts: what the runner\'s own summary states, the last one, never computed', () => {
  assert.deepEqual(parseTestCounts('Tests: 212, Assertions: 640, Errors: 38, Failures: 2.\n'), { tests: 212, failed: 2, errors: 38 });
  assert.deepEqual(parseTestCounts('OK (12 tests, 30 assertions)\n'), { tests: 12 });
  assert.deepEqual(parseTestCounts('ℹ tests 3\nℹ suites 0\nℹ pass 2\nℹ fail 1\nℹ skipped 0\n'), { tests: 3, passed: 2, failed: 1, skipped: 0 });
  assert.deepEqual(parseTestCounts('# tests 4\n# pass 4\n# fail 0\n'), { tests: 4, passed: 4, failed: 0 });
  assert.deepEqual(parseTestCounts('Tests:       2 failed, 10 passed, 12 total\n'), { tests: 12, passed: 10, failed: 2 });
  assert.deepEqual(parseTestCounts(' Tests  2 failed | 10 passed (12)\n'), { tests: 12, passed: 10, failed: 2 });
  assert.deepEqual(parseTestCounts('===== 2 failed, 10 passed, 1 skipped in 0.12s =====\n'), { passed: 10, failed: 2, skipped: 1 });
  assert.deepEqual(parseTestCounts('Tests run: 3, Failures: 0, Errors: 0, Skipped: 0\nTests run: 5, Failures: 1, Errors: 0, Skipped: 1\n'), { tests: 5, failed: 1, errors: 0, skipped: 1 });
  assert.equal(parseTestCounts('all good, 12 things\n'), undefined, 'an unknown format: no number');
  assert.equal(parseTestCounts(`${ESC}[32mOK (2 tests, 2 assertions)${ESC}[0m\n`)?.tests, 2, 'colours do not hide the summary');
  assert.equal(countsText({ tests: 212, failed: 2, errors: 38, skipped: 0 }), '212 tests, 2 failed, 38 errors');
  assert.equal(countsText(undefined), '');
});

test('the lines shown: from the first that reads like an error, else the last ones; none for an empty output', () => {
  const out = 'PHPUnit 10.5\n\nRuntime: PHP 8.3\n...E\nThere was 1 error:\n1) Test\nSQLSTATE[HY000] [2002] Connection refused\nmore\nmore2\nmore3\n';
  assert.deepEqual(errorLines(out, 5), { kind: 'error', lines: ['There was 1 error:', '1) Test', 'SQLSTATE[HY000] [2002] Connection refused', 'more', 'more2'] });
  assert.deepEqual(errorLines('a\nb\nc\n', 2), { kind: 'last', lines: ['b', 'c'] });
  assert.deepEqual(errorLines('\n  \n'), { kind: 'none', lines: [] });
});

test('phpunit suites: in order, each once, comments ignored; hostile names quoted for a shell and neutralised; a link is not followed', () => {
  const xml = `<?xml version="1.0"?>
<phpunit><testsuites>
  <!-- <testsuite name="commented"> -->
  <testsuite name="unit"><directory>tests/Unit</directory></testsuite>
  <testsuite name='integration'><directory>tests/Integration</directory></testsuite>
  <testsuite name="unit"/>
  <testsuite name="x&#27;[31mRED&#x202E;&#10;y"/>
  <testsuite name="a'; rm -rf ~; '"/>
</testsuites></phpunit>`;
  assert.deepEqual(phpunitSuites(xml), ['unit', 'integration']);
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tq-php-')));
  assert.deepEqual(phpunitSuggestionLines(root), [], 'no file: no suggestion');
  writeFileSync(join(root, 'phpunit.xml.dist'), xml);
  const lines = phpunitSuggestionLines(root);
  assert.equal(lines[0], 'Suggestion for verify.command, from the test suites in phpunit.xml.dist (not tried):');
  assert.equal(lines[1], '  vendor/bin/phpunit --testsuite unit');
  assert.equal(lines[2], '  vendor/bin/phpunit --testsuite integration');
  assert.doesNotMatch(lines.join('\n'), /[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/, 'no control or bidi character reaches the screen');
  assert.equal(lines.length, 3, 'unsafe suite names are rejected');
  writeFileSync(join(root, 'phpunit.xml'), '<phpunit><testsuites><testsuite name="first"/></testsuites></phpunit>');
  assert.equal(phpunitSuggestionLines(root)[0], 'Suggestion for verify.command, from the test suites in phpunit.xml (not tried):', 'phpunit.xml first, as PHPUnit reads it');
  const linked = realpathSync(mkdtempSync(join(tmpdir(), 'tq-php-link-')));
  symlinkSync(join(root, 'phpunit.xml'), join(linked, 'phpunit.xml'));
  assert.deepEqual(phpunitSuggestionLines(linked), []);
});

test('the Tester: NOT READY when the last try of this configuration failed; READY for another configuration or with no record', () => {
  const store = { root: realpathSync(mkdtempSync(join(tmpdir(), 'tq-tester-'))) };
  const id = { configDigest: 'sha256:a', headTree: 'a', lockfiles: 'b' };
  assert.equal(testerState(true, store, id), 'tests-untried');
  assert.equal(testerState(false, store, id), false);
  writeFileSync(join(store.root, 'doctor-tests.json'), JSON.stringify({ version: 2, ...id, passed: false }));
  assert.equal(testerState(true, store, id), 'tests-failed');
  for (const key of Object.keys(id)) assert.equal(testerState(true, store, { ...id, [key]: 'changed' }), 'tests-untried');
  writeFileSync(join(store.root, 'doctor-tests.json'), JSON.stringify({ version: 2, ...id, passed: true }));
  assert.equal(testerState(true, store, id), true);
  const squad = shownSquad(projectSquad({}, () => ({ ok: true, runtimeFound: true, failures: [], acceptedRisks: [] }), 'tests-failed')).view;
  assert.deepEqual([squad[0]!.state, squad[0]!.noteKind, squad[0]!.note], ['blocked', 'tests', 'tests failed in the isolated copy: taskquoin doctor --tests']);
});

/** A repository with Taskquoin's config and `verify.command`, fake runtimes, an isolated HOME and control store (as the features' World). */
function project(command: string, files: Record<string, string> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tq-dt-')));
  const bin = join(root, 'bin'); mkdirSync(bin); mkdirSync(join(root, 'home'));
  for (const [rt, v] of [['claude', '2.1.327 (Claude Code)'], ['codex', 'codex-cli 0.157.1']]) { writeFileSync(join(bin, rt), `#!/bin/sh\necho "${v}"\n`); chmodSync(join(bin, rt), 0o755); }
  const ws = join(root, 'ws'); mkdirSync(ws);
  const env = { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(root, 'home'), XDG_STATE_HOME: join(root, 'state'), LANG: 'C.UTF-8', TASKQUOIN_OFFLINE: '1' };
  const tq = (...args: string[]) => spawnSync(process.execPath, [main, ...args], { cwd: ws, env, encoding: 'utf8', timeout: 170_000 });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: ws, env, encoding: 'utf8' });
  g('init', '-q'); g('config', 'user.email', 'o@example.invalid'); g('config', 'user.name', 'owner');
  for (const [f, text] of Object.entries(files)) writeFileSync(join(ws, f), text);
  assert.equal(tq('init').status, 0);
  const p = join(ws, 'taskquoin.yaml'); const doc = YAML.parse(readFileSync(p, 'utf8'));
  doc.verify = { ...(doc.verify ?? {}), command }; doc.memory = { claudeMem: { enabled: false } };
  writeFileSync(p, YAML.stringify(doc, { lineWidth: 0 }));
  g('add', '.'); g('commit', '-q', '-m', 'init');
  return { ws, tq };
}

test('doctor --tests, a passing command: passed, the real exit code, the duration and the counts; exit 0', { timeout: 300_000, skip: sandboxReady ? false : 'bubblewrap + socat required' }, () => {
  const { tq } = project('node --test', {
    'package.json': JSON.stringify({ name: 'calc', private: true }),
    'sum.test.js': "const test = require('node:test'); test('one', () => {}); test('two', () => {});\n",
  });
  const r = tq('doctor', '--tests');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^Trying your tests in the isolated copy \(no network, no personal files, no agent\):\n  \$ node --test\n  ✔ passed \(exit 0\) in \d+ s — 2 tests, 2 passed, 0 failed\n$/);
  assert.match(tq('doctor').stdout, /\u25cf Tester .* ready\n/);
});

test('doctor --tests, a failing command: the real exit code and counts, the first error lines neutralised, the no-network sentence, where to set verify.command; exit 1; then the Tester is NOT READY', { timeout: 300_000, skip: sandboxReady ? false : 'bubblewrap + socat required' }, () => {
  const { tq } = project('sh t.sh', {
    'composer.json': '{}',
    'phpunit.xml.dist': '<phpunit><testsuites><testsuite name="unit"/><testsuite name="db"/></testsuites></phpunit>',
    't.sh': `echo "PHPUnit 10.5"\necho "There was 1 error:"\necho "SQLSTATE[HY000] [2002] Connection refused \\033]0;pwned\\007"\necho "Tests: 212, Assertions: 640, Errors: 38."\nexit 2\n`,
  });
  const r = tq('doctor', '--tests');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const lines = r.stdout.split('\n');
  assert.match(r.stdout, /  ✖ failed \(exit 2\) in \d+ s — 212 tests, 38 errors\n/);
  assert.deepEqual(lines.slice(lines.indexOf('  First lines of the error:') + 1, lines.indexOf('  First lines of the error:') + 3),
    ['    There was 1 error:', '    SQLSTATE[HY000] [2002] Connection refused ‹ESC›]0;pwned‹BEL›']);
  assert.doesNotMatch(r.stdout, /[\u0007\u001b]/, 'nothing from the output reaches the terminal raw');
  for (const l of ['The isolated copy has no network and no local database: tests that connect to one always fail there.',
    'Choose a command that works without network, in taskquoin.yaml. It is now:', '  verify:', '    command: sh t.sh',
    'Suggestion for verify.command, from the test suites in phpunit.xml.dist (not tried):', '  vendor/bin/phpunit --testsuite unit', '  vendor/bin/phpunit --testsuite db',
    'Guide: docs/guides/verify-and-red-proof.md']) assert.ok(lines.includes(l), `${l}\n${r.stdout}`);
  assert.match(tq('doctor').stdout, /\u25cb Tester .* blocked\n      tests failed in the isolated copy: taskquoin doctor --tests\n/);
});

test('init in a pipe asks nothing about the tests: it says how to try them and, for PHP, the suggestion', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tq-dt-init-')));
  const ws = join(root, 'ws'); mkdirSync(ws); mkdirSync(join(root, 'home'));
  const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(root, 'home'), XDG_STATE_HOME: join(root, 'state'), LANG: 'C.UTF-8', TASKQUOIN_OFFLINE: '1' };
  execFileSync('git', ['init', '-q'], { cwd: ws, env });
  writeFileSync(join(ws, 'composer.json'), '{}');
  writeFileSync(join(ws, 'phpunit.xml.dist'), '<phpunit><testsuites><testsuite name="unit"/></testsuites></phpunit>');
  const r = spawnSync(process.execPath, [main, 'init'], { cwd: ws, env, encoding: 'utf8', input: '' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /Try your tests now in the isolated copy\?/);
  const lines = r.stdout.split('\n');
  for (const l of ['Suggestion for verify.command, from the test suites in phpunit.xml.dist (not tried):', '  vendor/bin/phpunit --testsuite unit',
    'Try your tests in the isolated copy anytime: taskquoin doctor --tests']) assert.ok(lines.includes(l), `${l}\n${r.stdout}`);
});
