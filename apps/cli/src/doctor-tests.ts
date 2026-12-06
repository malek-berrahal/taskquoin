/**
 * `taskquoin doctor --tests` — the project's tests tried in Verify's clean room BEFORE the first run, with no agent.
 * It calls the one clean-room implementation (`cleanRoomVerify`, workflow-cli.ts) on the tree of the working directory
 * as it is now (tracked files and new files that are not ignored), with the dependency directories a run would inherit.
 * Everything printed is what the test command really gave: its exit code, its duration, the counts its own summary
 * states (none when it states none) and lines of its output, neutralised. The suggestion for PHP names the suites
 * written in the project's phpunit file and says that none was tried.
 * The last result is kept in the control store (outside the repository, where agents cannot write): the squad's
 * Tester line reads it, and only for the same configuration.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { inheritGlobs, testCommand, type TaskquoinConfig } from '@taskquoin/config';
import type { GitWorkspace } from '@taskquoin/git';
import { selectInheritedRoots } from '@taskquoin/rules';
import type { RepoStore } from '@taskquoin/store-fs';
import { t, tn } from './i18n/index.ts';
import type { Caps } from './tui/caps.ts';
import { cutNeutral, n, neutralize } from './tui/neutral.ts';
import { duration } from './tui/text.ts';
import { glyph } from './tui/tokens.ts';
import { sandboxedToolAvailable } from '@taskquoin/local-tool';
import { cleanRoomVerify, configDigest, shellWord, VERIFY_TIMEOUT_MS } from './workflow-cli.ts';

const CONFIG = 'taskquoin.yaml';
const SGR = /\x1b\[[0-9;]*m/g;

// ── what the test command's own summary states ───────────────────────────────────────────────────────────────────
export interface TestCounts { tests?: number; passed?: number; failed?: number; errors?: number; skipped?: number }

const lastMatch = (text: string, re: RegExp): RegExpMatchArray | undefined => [...text.matchAll(re)].at(-1);
const num = (s: string | undefined): number | undefined => (s === undefined ? undefined : Number(s));
/** `2 failed, 10 passed, 12 total` (jest, vitest, pytest): the number in front of a word. */
const before = (line: string, word: string): number | undefined => num(new RegExp(`(\\d+) ${word}\\b`).exec(line)?.[1]);
/** `Errors: 38` (PHPUnit, Maven): the number after a label. */
const after = (line: string, label: string): number | undefined => num(new RegExp(`\\b${label}: (\\d+)`).exec(line)?.[1]);
const defined = (c: TestCounts): TestCounts | undefined => {
  const out = Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined && Number.isSafeInteger(v)));
  return Object.keys(out).length ? out : undefined;
};

/**
 * The counts the output itself states, from the LAST summary of a known runner (PHPUnit, node:test, Jest, Vitest,
 * pytest, Maven). A field the summary does not state stays absent; an unknown format gives undefined. Never computed.
 */
export function parseTestCounts(output: string): TestCounts | undefined {
  const text = output.replace(SGR, '').replace(/\r\n/g, '\n');
  // node:test (TAP `# tests 3`, spec `ℹ tests 3`)
  const node = (word: string) => num(lastMatch(text, new RegExp(`^(?:#|\\u2139) ${word} (\\d+)$`, 'gm'))?.[1]);
  if (node('tests') !== undefined) return defined({ tests: node('tests'), passed: node('pass'), failed: node('fail'), skipped: node('skipped') });
  // PHPUnit: `Tests: 212, Assertions: 640, Errors: 38, Failures: 2.` or `OK (212 tests, 640 assertions)`
  const php = lastMatch(text, /^Tests: \d+, Assertions: \d+.*$/gm)?.[0];
  if (php) return defined({ tests: after(php, 'Tests'), failed: after(php, 'Failures'), errors: after(php, 'Errors'), skipped: after(php, 'Skipped') });
  const phpOk = lastMatch(text, /^OK \((\d+) tests?, \d+ assertions?\)/gm);
  if (phpOk) return defined({ tests: num(phpOk[1]) });
  // Maven Surefire: `Tests run: 5, Failures: 1, Errors: 0, Skipped: 0` (the last line is the total)
  const mvn = lastMatch(text, /Tests run: \d+, Failures: \d+.*$/gm)?.[0];
  if (mvn) return defined({ tests: after(mvn, 'Tests run'), failed: after(mvn, 'Failures'), errors: after(mvn, 'Errors'), skipped: after(mvn, 'Skipped') });
  // Jest `Tests:       2 failed, 10 passed, 12 total`, Vitest ` Tests  2 failed | 10 passed (12)`
  const jest = lastMatch(text, /^\s*Tests:?\s+(\d+ \w+.*)$/gm)?.[1];
  if (jest) return defined({ tests: before(jest, 'total') ?? num(/\((\d+)\)\s*$/.exec(jest)?.[1]), passed: before(jest, 'passed'), failed: before(jest, 'failed'), skipped: before(jest, 'skipped') });
  // pytest: `===== 2 failed, 10 passed, 1 skipped in 0.12s =====`
  const py = lastMatch(text, /^=+ (\d+ \w+.*) in [\d.]+s.*=+$/gm)?.[1];
  if (py) return defined({ passed: before(py, 'passed'), failed: before(py, 'failed'), errors: before(py, 'errors?'), skipped: before(py, 'skipped') });
  return undefined;
}

/** The counts as words, in the order a human reads them; a zero is said only for what a failure is about. */
export function countsText(c: TestCounts | undefined): string {
  if (!c) return '';
  const parts: string[] = [];
  if (c.tests !== undefined) parts.push(tn('doctorTests.count.tests', c.tests));
  if (c.passed !== undefined) parts.push(tn('doctorTests.count.passed', c.passed));
  if (c.failed !== undefined) parts.push(tn('doctorTests.count.failed', c.failed));
  if (c.errors !== undefined) parts.push(tn('doctorTests.count.errors', c.errors));
  if (c.skipped) parts.push(tn('doctorTests.count.skipped', c.skipped));
  return parts.join(', ');
}

const ERROR_RE = /\b(error|errors|exception|fatal|failed|failure|refused|denied|not found|cannot|could not|unable|timed out|timeout|SQLSTATE|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|Traceback|not ok)\b/i;
/**
 * Which lines of a failing output to show: from the first line that reads like an error, the next non-empty ones
 * (`error`); when none reads like one, the last lines, where a runner puts its summary (`last`). Raw text: the caller
 * neutralises it.
 */
export function errorLines(output: string, max = 10): { kind: 'error' | 'last' | 'none'; lines: string[] } {
  const lines = output.replace(SGR, '').replace(/\r\n/g, '\n').split('\n').map(l => l.trimEnd()).filter(l => l.trim() !== '');
  if (!lines.length) return { kind: 'none', lines: [] };
  const at = lines.findIndex(l => ERROR_RE.test(l));
  return at < 0 ? { kind: 'last', lines: lines.slice(-max) } : { kind: 'error', lines: lines.slice(at, at + max) };
}

// ── PHP: the suites the project's phpunit file names ─────────────────────────────────────────────────────────────
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string): string => s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-z]+);/g, (whole, e: string) => {
  if (e[0] !== '#') return ENTITIES[e] ?? whole;
  const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  try { return String.fromCodePoint(cp); } catch { return whole; }
});
/** The `name` of every `<testsuite>` of a phpunit configuration, in order, each once (at most 20, 100 characters each). Raw: display goes through the neutraliser. */
export function phpunitSuites(xml: string): string[] {
  const names: string[] = [];
  for (const m of xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<testsuite\b[^>]*?\sname\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const name = decode(m[1] ?? m[2] ?? '').trim();
    if (/^[A-Za-z0-9 _.-]{1,100}$/.test(name) && !names.includes(name)) names.push(name);
    if (names.length >= 20) break;
  }
  return names;
}
/**
 * For a PHP project: the command lines that would run ONE suite named in phpunit.xml (the file PHPUnit reads first) or
 * phpunit.xml.dist, under a heading that says it is a suggestion — nothing here was run. Each line is neutralised and
 * its suite name quoted for a shell when it is more than a plain word. No file, or no suite: no line.
 */
export function phpunitCommands(root: string): { file: string; commands: string[] } | undefined {
  for (const file of ['phpunit.xml', 'phpunit.xml.dist']) {
    const path = join(root, file);
    try {
      const st = lstatSync(path);
      if (!st.isFile() || st.size > 1_000_000) return undefined;
      const commands = phpunitSuites(readFileSync(path, 'utf8')).map(name => `vendor/bin/phpunit --testsuite ${shellWord(name)}`);
      return { file, commands };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
    }
  }
}

export function phpunitSuggestionLines(root: string): string[] {
  const suites = phpunitCommands(root);
  return suites?.commands.length ? [t('doctorTests.suggestion', { file: suites.file }), ...suites.commands.map(command => `  ${command}`)] : [];
}

interface TestsIdentity { configDigest: string; headTree: string; lockfiles: string }
interface TestsRecord extends TestsIdentity { version: 2; at: string; passed: boolean }
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb',
  'composer.lock', 'uv.lock', 'poetry.lock', 'Pipfile.lock', 'Cargo.lock', 'Gemfile.lock', 'go.sum', 'gradle.lockfile', 'mix.lock'];

export async function testsIdentity(root: string, git: Pick<GitWorkspace, 'headTree'>): Promise<TestsIdentity> {
  const headTree = await git.headTree();
  const hash = createHash('sha256');
  for (const file of LOCKFILES) {
    const path = join(root, file);
    try {
      if (!lstatSync(path).isFile()) throw new Error(`Invalid lockfile: ${file}`);
      hash.update(file).update(createHash('sha256').update(readFileSync(path)).digest());
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  return { configDigest: configDigest(root), headTree, lockfiles: hash.digest('hex') };
}

export type TesterState = boolean | 'tests-untried' | 'tests-failed';

const recordPath = (store: Pick<RepoStore, 'root'>): string => join(store.root, 'doctor-tests.json');
function saveTestsRecord(store: Pick<RepoStore, 'root'>, r: TestsRecord): void {
  const p = recordPath(store), tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(r) + '\n', { mode: 0o600 });
  renameSync(tmp, p);
}
/**
 * The squad's Tester (ADR-0014's clean room): READY needs the sandbox, and is withdrawn when the last `doctor --tests`
 * for THIS configuration failed ('tests-failed'). A result for another configuration says nothing about now. Read-only.
 */
export function testerState(sandbox: boolean, store: Pick<RepoStore, 'root'>, identity?: TestsIdentity): TesterState {
  if (!sandbox) return false;
  try {
    const r = JSON.parse(readFileSync(recordPath(store), 'utf8')) as Partial<TestsRecord>;
    if (identity && r.version === 2 && typeof r.passed === 'boolean' &&
        r.configDigest === identity.configDigest && r.headTree === identity.headTree && r.lockfiles === identity.lockfiles) {
      return r.passed ? true : 'tests-failed';
    }
  } catch { /* No readable result. */ }
  return 'tests-untried';
}

// ── the command ──────────────────────────────────────────────────────────────────────────────────────────────────
export interface DoctorTestsContext { cfg: TaskquoinConfig; root: string; store: RepoStore; out: (s?: string) => void; caps: Caps }

/** How to choose the test command: where it is set and what it is now, with the suggestion for PHP when the project names suites. */
function howToChoose(c: DoctorTestsContext, command: string): void {
  c.out(t('doctorTests.choose', { config: CONFIG }));
  c.out('  verify:');
  c.out(`    command: ${command}`); // i18n-ok: the configuration to write
  if (c.cfg.stack === 'php') for (const l of phpunitSuggestionLines(c.root)) c.out(l);
  c.out(t('doctorTests.guide'));
}

/** `taskquoin doctor --tests`. Exit code: 0 when the tests passed in the clean room, 1 otherwise. */
export async function doctorTests(c: DoctorTestsContext, git: GitWorkspace): Promise<number> {
  const ok = glyph('done', c.caps), ko = glyph('failed', c.caps), arrow = c.caps.charset === 'utf8' ? '→' : '->';
  let head: string;
  try { head = await git.head(); } catch { c.out(`${ko} ${t('doctorTests.noCommit')}`); return 2; }
  const testCmd = testCommand(c.cfg);
  if (!testCmd) { c.out(`${ko} ${t('doctorTests.noCommand')}`); howToChoose(c, t('doctorTests.yourCommand')); return 2; }
  if (!(await sandboxedToolAvailable())) { c.out(`${ko} ${t('plain.sandbox')}`); c.out(`  ${arrow} ${t('plain.sandbox.action')}`); return 2; }
  const identity = await testsIdentity(c.root, { headTree: () => git.treeOf(head) }).catch(() => undefined);
  c.out(t('doctorTests.head'));
  if (!(await git.isClean())) c.out(t('doctorTests.dirty'));
  c.out(`  $ ${n(testCmd)}`);
  const tree = await git.candidateTree(head);
  const roots = selectInheritedRoots(await git.ignoredEntries(), inheritGlobs(c.cfg), (p) => existsSync(join(c.root, p)));
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? homedir(), LANG: process.env.LANG ?? 'C.UTF-8' };
  const v = await cleanRoomVerify(c, git, { label: 'doctor', base: head, testCmd, env, timeoutMs: VERIFY_TIMEOUT_MS ?? 10 * 60_000 }, tree, roots);
  const passed = v.passed && !v.treeChanged;
  if (identity && 'output' in v && !v.couldNotRun) {
    saveTestsRecord(c.store, { ...identity, version: 2, at: new Date().toISOString(), passed });
  }
  if (!('output' in v)) { c.out(`  ${ko} ${t('doctorTests.notRun', { reason: n(v.firstLine) })}`); return 2; }
  const took = duration(v.durationMs);
  const counts = countsText(parseTestCounts(v.output));
  const tail = counts ? ` — ${counts}` : '';
  if (v.passed) c.out(`  ${ok} ${t('doctorTests.passed', { code: v.exitCode ?? 0, duration: took })}${tail}`);
  else if (v.timedOut) c.out(`  ${ko} ${t('doctorTests.timedOut', { duration: took })}`);
  else if (v.exitCode === null) c.out(`  ${ko} ${t('doctorTests.noExit', { duration: took })}`);
  else c.out(`  ${ko} ${t('doctorTests.failed', { code: v.exitCode, duration: took })}${tail}`);
  if (v.passed && v.treeChanged) c.out(`  ${ko} ${t('doctorTests.treeChanged')}`);
  if (passed) return 0;
  if (!v.passed) {
    const shown = errorLines(v.output);
    if (shown.kind === 'none') c.out(`  ${t('doctorTests.noOutput')}`);
    else {
      c.out(`  ${t(shown.kind === 'error' ? 'doctorTests.errorLines' : 'doctorTests.lastLines')}`);
      let marked = 0;
      for (const l of shown.lines) {
        const r = neutralize(l.slice(0, 500), { profile: 'log', singleLine: true }); marked += r.marked;
        c.out(`    ${cutNeutral(r.text, Math.max(20, c.caps.columns - 4), { ascii: c.caps.charset !== 'utf8' })}`);
      }
      if (marked) c.out(`  ${tn('doctorTests.marked', marked)}`);
    }
    if (v.truncated) c.out(`  ${t('doctorTests.truncated')}`);
    c.out(t('doctorTests.why'));
    howToChoose(c, n(testCmd));
  }
  return v.couldNotRun ? 2 : 1;
}
