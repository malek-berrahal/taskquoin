/**
 * `taskquoin run | approve | resume | status | show` — composition of the feature-governed workflow with real adapters.
 * Tree-based (ADR-0013): verify/review/approve/commit refer to one git tree id; git runs on the host with hooks and
 * fsmonitor disabled and commits with `commit-tree` (no repository code runs on the host). Verify runs the project's
 * tests in a clean room (ADR-0014): the tree materialized outside the workspace, mounted at the repository path in
 * bubblewrap with no network, .git and the inherited dependency dirs read-only, HOME hidden, secrets masked.
 * Approvals name the gate and the expected hash; a per-run lock serialises concurrent CLI calls (Codex R4 N4).
 */
import { wordLine, type ReadRecord } from './approve-reading.ts';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, linkSync, lstatSync, renameSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { homedir } from 'node:os';
import { advance, approve, interrupt, newRun, pendingApproval, projectRun, resume, type GateResult, type RunState, type WorkflowDeps } from '@taskquoin/application';
import { inheritGlobs, keyEnvName, testCommand, workflowOf, type TaskquoinConfig } from '@taskquoin/config';
import { ApiExecutor } from '@taskquoin/runtime-api';
import type { HostReport } from '@taskquoin/host-probe';
import { appendActivity, appendEvent, ensureTrustedDir, getArtifact, listRuns, loadRunState, putArtifact, readEvents, saveRunState, stateBase, type RepoStore } from '@taskquoin/store-fs';
import { ClaudeExecutor } from '@taskquoin/runtime-claude';
import { CodexExecutor } from '@taskquoin/runtime-codex';
import { OpenCodeExecutor, userOpenCodeDirs } from '@taskquoin/runtime-opencode';
import { ClaudeMemMemory } from '@taskquoin/memory-claude-mem';
import type { GitWorkspace, MergeRefusal } from '@taskquoin/git';
import { defaultMaskDirs, dependencyDigests, fingerprintEntries, runSandboxedTool, scanWorkspace } from '@taskquoin/local-tool';
import { currentLanguage, english, t, tn } from './i18n/index.ts';
import { alignColumns, displayWidth, padEndDisplay } from './i18n/width.ts';
import { LANGUAGES } from './i18n/languages.ts';
import { jsonOut, n, nBlock, nCut, nLog } from './tui/neutral.ts';
import type { Caps } from './tui/caps.ts';
import type { ChoiceModel } from './tui/components/choice.ts';
import { renderTimeline } from './tui/components/timeline.ts';
import { activityPrinter, type ActivityPrinter } from './tui/components/agent-activity.ts';
import { resolveAgentSkills, skillsBlock } from './skills-cli.ts';
import { matchGlob, SECRET_READ_GLOBS, selectInheritedRoots, TEST_HARNESS_GLOBS, TEST_PATH_GLOBS } from '@taskquoin/rules';
/** Never sent to any judge (multi-LLM A3): the same names Taskquoin masks and denies elsewhere. */
const isSecretPath = (p: string) => SECRET_READ_GLOBS.some(g => matchGlob(g, p));

/** Always required; the judges are whoever `workflow` cites (the `challenger` agent by default — optional otherwise). */
const ROLES = ['planner', 'implementer'] as const;
/** Planner and challenger must stay read-only: an "independent reviewer" that can write is not one (Codex R4 N8). */
const READ_ONLY_ROLES = ['planner'] as const;
const FORBIDDEN_FOR_READ_ONLY = ['fs.write', 'shell.run', 'net.egress', 'vcs.commit', 'vcs.push', 'connector.write', 'config.modify'] as const;

/** A Verify that could not even start (no test command, tree not materialized, refusal): never red tests, no rework can fix it. */
export const verifyNotRun = (log: string) => ({ passed: false, exitCode: null, conclusive: false, couldNotRun: true, treeChanged: false, log, firstLine: log.split('\n')[0].slice(0, 200) });

export interface CliContext { cfg: TaskquoinConfig; h: HostReport; root: string; store: RepoStore; gate: (id: string) => GateResult; hookEntry: string; out: (s?: string) => void; err: (s: string) => void;
  /** The terminal's facts (colour, charset, width); without them the timeline is plain, 80 columns, UTF-8. */
  caps?: Caps;
  /** Told of every event a run writes, as the run goes (the console). Without it each progress event is printed as one line. */
  onEvent?: (event: Record<string, unknown>) => void;
  /** The next step when a tool is missing (main.ts: `taskquoin` in a terminal, else the install and sign-in commands). */
  next?: (runtime: string) => string }

const PLAIN: Caps = { interactive: false, cursor: false, colorDepth: 0, charset: 'utf8', theme: 'dark', motion: false, plain: true, columns: 80, rows: 24 };
const capsOf = (c: CliContext): Caps => c.caps ?? PLAIN;
/** The live events of an agent's turn (wave 3a): shown as they come, recorded in the activity journal. */
export const isActivity = (e: { type?: unknown }): boolean => e.type === 'agent.gesture' || e.type === 'agent.message';
const printers = new WeakMap<CliContext, ActivityPrinter>();
/**
 * One printer per command: the step lines and, under them, the agents' gestures. Where no other view can show a
 * message whole (a pipe, TERM=dumb) it is printed whole once complete; in a terminal one line says it was written.
 */
export function printerOf(c: CliContext): ActivityPrinter {
  let p = printers.get(c);
  if (!p) { p = activityPrinter({ messages: capsOf(c).cursor ? 'summary' : 'full' }); printers.set(c, p); }
  return p;
}

export const configDigest = (root: string) => 'sha256:' + createHash('sha256').update(readFileSync(join(root, 'taskquoin.yaml'))).digest('hex');

/** A refusal and, when there is one, the command that lifts it. */
interface Refusal { message: string; hint?: string }

/** Editor and OS files that `taskquoin init` keeps out of runs (local git exclude; the project's .gitignore is untouched). */
export const EDITOR_EXCLUDES = ['.idea/', '*.iml', '.vscode/', '.history/', '.cursor/', '.zed/', '.fleet/', '.settings/', '.project', '.classpath', 'nbproject/',
  '*.sublime-project', '*.sublime-workspace', '*.swp', '*.swo', '*~', '.#*', '.DS_Store', 'Thumbs.db', 'desktop.ini'];
const editorPattern = (pattern: string): RegExp => new RegExp('^' + pattern.replace(/\/$/, '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$');
const EDITOR_RE = EDITOR_EXCLUDES.map(editorPattern);
/** An editor or OS file: one of its path segments is in the list `init` excludes. */
export const isEditorPath = (path: string): boolean => path.split('/').filter(Boolean).some(seg => EDITOR_RE.some(re => re.test(seg)));

const DIRTY_SHOWN = 10;
/**
 * Why a run does not start on a tree that is not clean, in plain words: how many items, each named with what to do
 * about it (an editor folder and taskquoin.yaml are `taskquoin init`'s job; the rest is the user's own work), then
 * the ONE command to type. Paths come from the working tree: neutralised, and never more than ten of them.
 */
export function dirtyTreeReport(paths: readonly { code: string; path: string }[]): string[] {
  const kind = (p: string) => (p === 'taskquoin.yaml' ? 'config' : isEditorPath(p) ? 'editor' : 'other') as 'config' | 'editor' | 'other';
  const rows = paths.slice(0, DIRTY_SHOWN).map(p => [`  ${p.code.replace(/ /g, '\u00b7')} ${n(p.path)}`, t(`workflow.dirty.${kind(p.path)}`)] as const);
  const lines = [tn('workflow.dirty.head', paths.length), ...alignColumns(rows)];
  if (paths.length > DIRTY_SHOWN) lines.push('  ' + t('workflow.dirty.more', { n: paths.length - DIRTY_SHOWN }));
  const kinds = new Set(paths.map(p => kind(p.path)));
  lines.push(t(kinds.has('other') ? (kinds.size > 1 ? 'workflow.dirty.doBoth' : 'workflow.dirty.doCommit') : 'workflow.dirty.doInit'));
  return lines;
}

/** The words a novice reads for a capability rule; undefined: the capability's own name is shown. */
const RULE_WORDS: Record<string, () => string> = { 'connector.write': () => t('plain.rule.connectorWrite') };
const RUNTIME_NAME: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', api: 'API' };
/** The product name of a runtime id (`claude` is Claude Code). */
export const runtimeName = (rt: string): string => RUNTIME_NAME[rt] ?? n(rt);

/**
 * A gate failure in plain words, with the one action that lifts it (doctor and the refusal of `run` say the same).
 * `kind` tells the caller which action it is. The engine's own message stays in `taskquoin doctor --details`.
 */
export function plainFailure(o: { agent: string; runtime: string; runtimeFound: boolean; readOnly: boolean; hasShell: boolean; failure?: { capability: string; message: string }; next?: string }):
  { kind: 'missing' | 'version' | 'accept' | 'configure' | 'other'; why: string; action?: string } {
  const rt = runtimeName(o.runtime);
  if (!o.runtimeFound) return { kind: 'missing', why: t('plain.missing', { runtime: rt }), action: o.next ?? t('plain.missing.action', { runtime: rt }) };
  const f = o.failure;
  if (!f) return { kind: 'other', why: t('plain.other') };
  const v = /capability matrix measured for \S+ ([^,\s]+), installed (\S+)/.exec(f.message);
  if (v) return { kind: 'version', why: t('plain.version', { runtime: rt, measured: n(v[1]!), installed: n(v[2]!) }), action: t('plain.version.action') };
  if (/unmet precondition\(s\): .*(bash-sandbox|file-sandbox)/.test(f.message)) return { kind: 'other', why: t('plain.sandbox'), action: t('plain.sandbox.action') };
  if (/the mechanism is not measured/.test(f.message)) {
    const rule = RULE_WORDS[f.capability]?.() ?? n(f.capability);
    const why = t('plain.unmeasured', { rule, runtime: rt });
    if (o.readOnly) return { kind: 'accept', why, action: t('plain.unmeasured.action') };
    if (!o.hasShell) return { kind: 'configure', why, action: t('workflow.hint.configure', { agent: n(o.agent), config: 'taskquoin.yaml' }) };
    return { kind: 'other', why };
  }
  return { kind: 'other', why: n(f.message) };
}

function preflight(c: CliContext): Refusal | undefined {
  const wf = workflowOf(c.cfg);
  for (const r of [...new Set([...ROLES, ...wf.challengers, ...wf.reviewers])]) {
    if (!Object.hasOwn(c.cfg.agents, r)) return { message: t('workflow.missingAgent', { agent: n(r) }) };
    const sk = resolveAgentSkills(c.cfg, c.store, r);
    if (sk.errors.length) return { message: t('workflow.skillsUnusableStart', { agent: n(r), errors: sk.errors.map(n).join('; ') }) };
  }
  for (const r of [...new Set([...READ_ONLY_ROLES, ...wf.challengers, ...wf.reviewers])]) {
    const bad = FORBIDDEN_FOR_READ_ONLY.filter(k => (c.cfg.agents[r].capabilities[k]?.length ?? 0) > 0);
    if (bad.length) return { message: t('workflow.mustBeReadOnly', { agent: n(r), granted: bad.join(', ') }) };
  }
  return gatesProblem(c);
}

/**
 * The gate of EVERY agent the workflow will call (planner, implementer, challengers, reviewers, whatever the runtime),
 * checked before anything runs or is paid for: a refusal known in advance must not come after the planner's call.
 * The remedy is the documented one, never a waiver pushed on the agent that writes:
 * - a runtime that is not installed is said as such (`upgrade` does not install it);
 * - a runtime version the matrix was not measured on → `upgrade`;
 * - an unmeasured restriction of a read-only agent (planner, challengers, reviewers) → `accept-risk`, one line per
 *   capability (ADR-0002: the owner decides knowingly);
 * - an implementer without `shell.run` → the configuration (`shell.run`, `verify.command`): that is what makes its
 *   restrictions measured; accepting the risk would waive the protection of `.git` and `taskquoin.yaml` against it.
 */
function gatesProblem(c: CliContext): Refusal | undefined {
  const wf = workflowOf(c.cfg);
  // An api / OpenCode judge that cannot start keeps its own, more specific message (a missing key, an unconnected provider).
  const judge = judgesProblem(c); if (judge) return { message: judge };
  const readOnly = new Set<string>([...READ_ONLY_ROLES, ...wf.challengers, ...wf.reviewers]);
  for (const r of [...new Set([...ROLES, ...wf.challengers, ...wf.reviewers])]) {
    const g = c.gate(r);
    if (g.ok) continue;
    const a = c.cfg.agents[r];
    if (a.runtime !== 'api' && !c.h.runtimes[a.runtime]) return missingTool(c, r, a.runtime);
    const message = t('workflow.judgeCannotStart', { agent: n(r), reasons: g.failures.map(f => n(f.message)).join('; ') });
    if (g.failures.some(f => /capability matrix measured for/.test(f.message))) return { message, hint: t('workflow.hint.upgrade') };
    const unmeasured = g.failures.filter(f => /the mechanism is not measured/.test(f.message));
    if (!unmeasured.length) return { message };
    // In plain words: the rule, what the tool claims, and the one command (guided in a terminal). The engine's
    // sentence (class, ADR) stays in `taskquoin doctor --details`.
    const hasShell = !!(a.capabilities['shell.run']?.length);
    const plain = unmeasured.map(f => plainFailure({ agent: r, runtime: a.runtime, runtimeFound: true, readOnly: readOnly.has(r), hasShell: hasShell || a.runtime === 'opencode', failure: f }));
    const said = t('workflow.blocked', { agent: n(r), reasons: [...new Set(plain.map(p => p.why))].join(' ') });
    const action = plain.find(p => p.action)?.action;
    return { message: said, ...(action ? { hint: action } : {}) };
  }
  return undefined;
}

/** A tool that is not installed, in words: the tool and what the agent cannot do, then the next step (no runtime id, no agent id). */
function missingTool(c: CliContext, agent: string, runtime: string): Refusal {
  const tool = runtimeName(runtime);
  const message = agent === 'planner' ? t('workflow.missing.planner', { tool }) : agent === 'implementer' ? t('workflow.missing.implementer', { tool })
    : t('workflow.missing.reviewer', { tool, agent: agent === 'challenger' ? t('console.role.challenger') : agent === 'security' ? t('console.role.security') : n(agent) });
  return { message, hint: c.next?.(runtime) ?? t('plain.missing.action', { runtime: tool }) };
}

/**
 * An api or OpenCode judge that cannot run (a missing key, an unconnected provider) stops `run`, `approve` and `resume`
 * BEFORE anything changes — never after a paid implementation (multi-LLM A, project B). Claude/Codex keep their gate
 * where they run.
 */
function judgesProblem(c: CliContext): string | undefined {
  const wf = workflowOf(c.cfg);
  for (const r of [...new Set([...wf.challengers, ...wf.reviewers])].filter(id => c.cfg.agents[id].runtime === 'api' || c.cfg.agents[id].runtime === 'opencode')) {
    const g = c.gate(r);
    if (!g.ok) return t('workflow.judgeCannotStart', { agent: n(r), reasons: g.failures.map(f => n(f.message)).join('; ') });
  }
  return undefined;
}

/**
 * The run lock holds the owner's pid on the first line and, where the platform tells it (Linux), the owner's process
 * start time on the second (additive: an older one-line lock still reads as a pid). The start time guards against a
 * pid that was reused by an unrelated process after the owner died.
 */
function processStart(pid: number): string | undefined {
  try { const f = readFileSync(`/proc/${pid}/stat`, 'utf8'); return f.slice(f.lastIndexOf(')') + 2).split(' ')[19]; } catch { return undefined; }
}
const lockContent = () => { const st = processStart(process.pid); return `${process.pid}\n${st ?? ''}\n`; };
/** Alive unless the pid does not exist (ESRCH) or now belongs to a process that started after the lock was taken. EPERM = alive, never taken over. */
function lockOwner(content: string): { pid: number; alive: boolean } {
  const [first, start] = content.split('\n'); const pid = Number(first);
  // An empty or non-numeric lock names no holder: kill(0, 0) would signal the whole process group and "succeed". The
  // holder cannot be shown dead, so it counts as alive (never taken over); the run stays `running` and `resume` refuses.
  if (!Number.isSafeInteger(pid) || pid <= 0) return { pid: 0, alive: true };
  try { process.kill(pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EPERM') return { pid, alive: false }; }
  const now = start ? processStart(pid) : undefined;
  return { pid, alive: !(start && now && now !== start) };
}
/**
 * `running` with no live owner is a run whose process was killed. While a takeover is in progress (`lock.takeover`
 * held, the lock briefly absent) the run is NOT reported as interrupted: its next owner is already being installed.
 */
function ownerGone(c: CliContext, s: RunState): boolean {
  if (s.status !== 'running') return false;
  const dir = join(c.store.runs, s.runId);
  const read = (): string | undefined => { try { return readFileSync(join(dir, 'lock'), 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e; } };
  try {
    let text = read();
    if (text === undefined) { // absent: a takeover in flight, or no owner at all
      let m: string | undefined; try { m = readFileSync(join(dir, 'lock.takeover'), 'utf8'); } catch { m = undefined; }
      if (m !== undefined && lockOwner(m).alive) return false; // a live taker is installing the next owner
      text = read(); // the takeover may have finished between the two looks
      if (text === undefined) return true;
    }
    return !lockOwner(text).alive;
  } catch { return false; }
}
/** What `status` shows: a killed run reads as interrupted, with the reason. */
const effective = (c: CliContext, s: RunState): RunState => (ownerGone(c, s) ? { ...s, status: 'interrupted', reason: s.reason ?? english('workflow.processGone') } : s);

/**
 * Serialise every state-changing CLI call on a run. The lock is created with link() (atomic, never half-written). A
 * lock of a dead process is replaced under a second mutex, `lock.takeover`, created the same way: only its holder may
 * touch the lock, re-checks under it that the lock is still the dead one that was read, and unlinks and relinks it.
 * A live lock is never renamed, moved or unlinked, so it is never displaced, even transiently.
 * The mutex is removed only by its own holder, or — when its holder is dead — by the holder of the RUN lock (one
 * process at a time; no live taker can exist then, since only one mutex exists and its holder is dead). A takeover
 * never clears a dead mutex itself: a crash mid-takeover plus racing resumes could otherwise remove a live taker's
 * mutex and give two holders. Such a run refuses with the file to delete (when no taskquoin process runs).
 */
export async function withRunLock<T>(c: CliContext, runId: string, fn: () => Promise<T>): Promise<T> {
  const dir = ensureTrustedDir(join(c.store.runs, runId)); const lock = join(dir, 'lock'), mutex = join(dir, 'lock.takeover');
  const tag = `${process.pid}.${randomBytes(4).toString('hex')}`;
  const mine = join(dir, `.lock.${tag}`), mineMutex = join(dir, `.takeover.${tag}`);
  const busy = (pid: number) => new Error(t('workflow.busy', { run: n(runId), pid }));
  const stuck = (file: string) => new Error(t('workflow.lockStuck', { run: n(runId), file: n(file) }));
  const exists = (e: unknown) => (e as NodeJS.ErrnoException).code === 'EEXIST';
  const content = lockContent();
  writeFileSync(mine, content, { mode: 0o600 });
  const readOr = (f: string) => { try { return readFileSync(f, 'utf8'); } catch { return undefined; } };
  let mutexHeld = false;
  try {
    for (let tries = 0; ; tries++) {
      try { linkSync(mine, lock); break; } catch (e) { if (!exists(e)) throw e; }
      const seen = readOr(lock); if (seen === undefined) continue; // released meanwhile
      const owner = lockOwner(seen);
      if (owner.alive && owner.pid === 0) throw stuck(lock); // names no process: no command can clear it
      if (owner.alive || tries > 8) throw busy(owner.pid);
      // The holder is dead: take over, serialised on the mutex.
      writeFileSync(mineMutex, content, { mode: 0o600 });
      try { linkSync(mineMutex, mutex); mutexHeld = true; } catch (e) {
        if (!exists(e)) throw e;
        const m = readOr(mutex);
        if (m === undefined) continue; // released meanwhile
        if (lockOwner(m).alive && lockOwner(m).pid !== 0) throw busy(owner.pid); // another resume is taking over now
        throw stuck(mutex); // a takeover whose holder died: never cleared here (see above)
      } finally { rmSync(mineMutex, { force: true }); }
      try {
        if (readOr(lock) === seen) { // still the dead lock that was read: replace it (a creator racing us wins the link, we retry)
          rmSync(lock, { force: true });
          try { linkSync(mine, lock); break; } catch (e) { if (!exists(e)) throw e; }
        }
      } finally { if (readOr(mutex) === content) rmSync(mutex, { force: true }); mutexHeld = false; }
    }
  } finally { rmSync(mine, { force: true }); if (mutexHeld && readOr(mutex) === content) rmSync(mutex, { force: true }); }
  // Holding the run lock: a mutex left by a taker that died (e.g. between removing the dead lock and linking its own)
  // can no longer be anyone's — clear it, so the next takeover is not refused.
  const m = readOr(mutex); if (m !== undefined && !lockOwner(m).alive) rmSync(mutex, { force: true });
  try { return await fn(); } finally { rmSync(lock, { force: true }); }
}

function deps(c: CliContext, state: RunState, git: GitWorkspace): WorkflowDeps {
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? homedir(), LANG: process.env.LANG ?? 'C.UTF-8' };
  const claude = c.h.runtimes.claude, codex = c.h.runtimes.codex;
  const executors = {
    claude: claude?.version ? new ClaudeExecutor({ bin: claude.bin, version: claude.version }, { hook: { nodeBin: process.execPath, entry: c.hookEntry, policyDir: c.store.policies, controlStore: c.store.root } }) : undefined,
    codex: codex?.version ? new CodexExecutor({ bin: codex.bin, version: codex.version }) : undefined,
    opencode: c.h.runtimes.opencode?.version ? new OpenCodeExecutor({ bin: c.h.runtimes.opencode.bin, version: c.h.runtimes.opencode.version },
      { userDirs: userOpenCodeDirs(), runBase: join(stateBase(), 'opencode', 'runs'), controlStore: c.store.root }) : undefined,
  };
  const agent = (id: string) => {
    const a = c.cfg.agents[id];
    const p = a.runtime === 'api' ? c.cfg.providers![a.provider!] : undefined;
    const ex = p ? new ApiExecutor({ id: a.provider!, url: p.url, model: p.model, ...(keyEnvName(p) ? { keyEnv: keyEnvName(p) } : {}), maxOutputTokens: p.maxOutputTokens, timeoutSeconds: p.timeoutSeconds, tokenField: p.tokenField })
      : executors[a.runtime as 'claude' | 'codex' | 'opencode'];
    if (!ex) throw new Error(t('workflow.runtimeMissing', { runtime: a.runtime, agent: id }));
    const sk = resolveAgentSkills(c.cfg, c.store, id);
    if (sk.errors.length) throw new Error(t('workflow.skillsUnusable', { agent: n(id), errors: sk.errors.map(n).join('; ') }));
    const label = p ? `api: ${new URL(p.url).host}/${p.model}` : a.runtime === 'opencode' ? `opencode: ${a.model}` : a.runtime;
    // An implementer without commands (OpenCode, or no shell.run): Taskquoin runs the tests and allows more reworks.
    const noCommands = id === 'implementer' && !(a.capabilities['shell.run']?.length);
    return { spec: { id, description: a.description, prompt: a.prompt + skillsBlock(sk.loaded), capabilities: a.capabilities, model: a.model, maxTurns: a.maxTurns }, executor: ex, label, textOnly: !!p, ...(noCommands ? { noCommands } : {}) };
  };
  const testCmd = testCommand(c.cfg);
  const base = state.base!, branch = state.branch!;
  return {
    agents: Object.fromEntries([...new Set(['planner', 'implementer', ...workflowOf(c.cfg).challengers, ...workflowOf(c.cfg).reviewers])].map(id => [id, agent(id)])),
    workflow: workflowOf(c.cfg),
    judgeBudgetChars: (id) => { const a = c.cfg.agents[id]; return a.runtime === 'api' ? c.cfg.providers![a.provider!].maxInputChars : undefined; },
    gate: c.gate,
    artifacts: { put: (name, text) => putArtifact(c.store, Buffer.from(text), { mediaType: 'text/plain', producer: name }).sha256, get: (h) => getArtifact(c.store, h).toString('utf8') },
    save: (s) => saveRunState(c.store, s.runId, s),
    event: (e) => {
      // The agents' live activity (gestures, whole messages) goes to its own capped journal, never to events.jsonl
      // (metadata only); a journal that cannot be written never stops the run.
      if (isActivity(e)) { try { appendActivity(c.store, state.runId, e); } catch { /* the live view is best effort */ } }
      else appendEvent(c.store, state.runId, e);
      const seen = { ts: new Date().toISOString(), ...e };
      if (c.onEvent) c.onEvent(seen); else for (const line of printerOf(c).lines(seen, capsOf(c))) c.out(line);
    },
    verify: (tree, roots) => cleanRoomVerify(c, git, { label: state.runId, base, testCmd, env }, tree, roots),
    workspace: {
      snapshot: async (roots) => {
        const entries = await git.ignoredEntries();
        const r = roots ?? selectInheritedRoots(entries, inheritGlobs(c.cfg), (p) => existsSync(join(c.root, p)));
        const unfreezable = symlinkedRoot(c.root, r);
        if (unfreezable) return { roots: r, deps: {}, ignored: {}, refusal: unfreezable };
        const other = entries.filter(e => !r.some(x => e.path === x || e.path.startsWith(x + '/')));
        return { roots: r, deps: dependencyDigests(c.root, r), ignored: fingerprintEntries(c.root, other, r) };
      },
    },
    git: {
      candidateTree: () => git.candidateTree(base),
      diff: (t) => git.diff(base, t),
      changes: (t) => git.changes(base, t),
      gitlinks: (t) => git.gitlinks(t),
      commit: (t, m) => git.commitTree(t, base, branch, m),
      redTree: (t) => git.redTree(base, t, (p) => [...TEST_PATH_GLOBS, ...TEST_HARNESS_GLOBS].some(g => matchGlob(g, p))),
      judgeDiff: (t) => git.judgeDiff(base, t, isSecretPath),
      changedTexts: (t, budget) => git.changedTexts(base, t, isSecretPath, budget),
    },
    memory: c.cfg.memory.claudeMem.enabled ? new ClaudeMemMemory() : undefined,
    project: basename(c.root),
    run: { cwd: c.root, env, timeoutMs: 20 * 60_000, maxOutputBytes: 8_000_000 },
    now: () => new Date(),
  };
}

/** What the clean room needs besides the tree: a label for its directory, the base commit, the command and the tests' environment. */
export const VERIFY_TIMEOUT_MS = 15 * 60_000;
export interface CleanRoomJob { timeoutMs?: number; label: string; base: string; testCmd: string | undefined; env: { PATH: string; HOME: string; LANG: string } }
/**
 * Verify's clean room (ADR-0014), the ONE implementation: a run's Verify and RED proof, and `taskquoin doctor --tests`
 * on the current tree, all go through here — the tree materialized outside the workspace, mounted at the repository
 * path in bubblewrap with no network, .git and the inherited dependency dirs read-only, HOME hidden, secrets masked.
 */
export async function cleanRoomVerify(c: Pick<CliContext, 'root' | 'store'>, git: GitWorkspace, o: CleanRoomJob, tree: string, roots: string[]) {
  const no = verifyNotRun;
  const refuse = (why: string) => ({ ...no(`TASKQUOIN — Verify refused: ${why}`), refusal: why });
  const { base, testCmd, env } = o;
  if (!testCmd) return no('no test command configured (verify.command, or the implementer\'s shell.run) — cannot verify, failing closed');
  // Clean room (ADR-0014): the tree is materialized OUTSIDE the workspace (control store: agents cannot write it)
  // and mounted at the repository path; only `.git` and the inherited dependency dirs come from the working dir.
  const rooms = ensureTrustedDir(join(c.store.root, 'verify'), c.root);
  const room = mkdtempSync(join(rooms, `${o.label}-`));
  try {
    try { await git.materialize(tree, room); } catch (e) { return no(`could not materialize tree ${tree.slice(0, 12)} in the clean room: ${(e as Error).message}`); }
    const unfreezable = symlinkedRoot(c.root, roots); if (unfreezable) return refuse(unfreezable);
    const scan = scanWorkspace(room);
    if (!scan.complete) return refuse(`clean-room scan incomplete (${scan.problem}) — cannot mask every secret`);
    const toVisible = (f: string) => (f === room || f.startsWith(room + '/') ? join(c.root, relative(room, f)) : f);
    const hideFiles = scan.secretFiles.map(toVisible);
    // Inherited dirs come from the working directory: scan them as content (their .git included) and mask their
    // secrets, also behind secret-named links (Codex CR #3, CR2 #3).
    for (const x of roots) {
      const dep = scanWorkspace(join(c.root, x), 200_000, { includeRootGit: true });
      if (!dep.complete) return refuse(`scan of inherited ${x} incomplete (${dep.problem}) — cannot mask every secret`);
      hideFiles.push(...dep.secretFiles);
    }
    const profile = { writableRoot: room, mountAt: c.root, home: env.HOME, hideHome: true, readOnly: [join(c.root, '.git'), ...roots.map(x => join(c.root, x))], hideFiles, maskDirs: [...defaultMaskDirs(), c.store.root] };
    // Links are resolved INSIDE the very sandbox the tests will get (realpath -m: every component physically,
    // dangling ones included) — no emulation can drift from what tests see (Codex CR #1, CR2 #1).
    const probe = await runSandboxedTool({ bin: '/bin/sh', args: ['-c', LINK_PROBE, 'probe', c.root], cwd: c.root, env: { PATH: '/usr/bin:/bin', LANG: 'C' }, timeoutMs: 120_000, maxOutputBytes: 20_000_000 }, profile);
    const parts = probe.stdout.split('\0'); const sep = parts.indexOf('TQ-SEP');
    const links = parts.slice(0, Math.max(sep, 0)).map(l => join(c.root, l)); const reals = parts.slice(sep + 1, sep + 1 + links.length);
    if (probe.status !== 'completed' || probe.truncated || sep < 0 || reals.length !== links.length || parts.length !== 2 * links.length + 2) return refuse(`could not resolve every symlink in the clean room (status ${probe.status}${probe.stderr ? `: ${probe.stderr.slice(0, 200)}` : ''})`);
    const inRepo = (t: string) => t === c.root || t.startsWith(c.root + '/');
    const leaving = links.filter((_l, i) => !inRepo(reals[i])).map(l => relative(c.root, l));
    const inDeps = leaving.filter(l => roots.some(x => l === x || l.startsWith(x + '/'))), inTree = leaving.filter(l => !inDeps.includes(l));
    if (inTree.length) return refuse(`the tree links outside the repository: ${inTree.slice(0, 5).join(', ')} — Verify would run code that is not in the tree`);
    if (inDeps.length) return refuse(`inherited dependencies link outside the repository: ${inDeps.slice(0, 5).join(', ')} — install them into the repository (not npm link) or remove them from verify.inherit`);
    // What a secret-NAMED link points to is masked, as resolved INSIDE the sandbox (a host-side resolution in the
    // room misses targets that only the inherited mounts provide, Codex CR3 #1).
    links.forEach((l, i) => { if (SECRET_READ_GLOBS.some(g => matchGlob(g, relative(c.root, l)))) hideFiles.push(reals[i]); });
    // The marker is printed INSIDE the sandbox before the test command: its presence proves the sandbox started.
    const r = await runSandboxedTool({ bin: '/bin/sh', args: ['-c', `echo ${SANDBOX_STARTED}; exec /bin/sh -c "$0"`, testCmd], cwd: c.root, env: { PATH: env.PATH, HOME: '/tmp', LANG: env.LANG }, timeoutMs: o.timeoutMs ?? VERIFY_TIMEOUT_MS, maxOutputBytes: 2_000_000 }, profile);
    const treeChanged = (await git.dirTree(room, base)) !== tree;
    // Conclusive = the command ran in the sandbox, exited by itself with a test result (126/127 = not runnable,
    // 128+n = signal) and its WHOLE output was kept (a truncated log hides why it failed — Codex RED re-review #2).
    const started = r.stdout.startsWith(`${SANDBOX_STARTED}\n`);
    const conclusive = started && !r.truncated && (r.status === 'completed' || r.status === 'failed') && r.exitCode !== null && r.exitCode < 126;
    const firstLine = `${started ? r.stdout.slice(SANDBOX_STARTED.length + 1) : r.stdout}\n${r.stderr}`.split('\n').find(l => l.trim() !== '') ?? '';
    // What the test command itself printed (the marker line removed), for `doctor --tests`; `log` stays the artifact.
    const output = `${started ? r.stdout.slice(SANDBOX_STARTED.length + 1) : r.stdout}\n${r.stderr}`;
    return { output, durationMs: r.durationMs, timedOut: r.status === 'timeout', truncated: r.truncated, passed: started && r.status === 'completed' && r.exitCode === 0, exitCode: r.exitCode, conclusive, couldNotRun: !started || (r.exitCode !== null && r.exitCode >= 126) || (r.exitCode === null && r.status !== 'timeout'), treeChanged, firstLine: firstLine.slice(0, 200),
      log: `$ ${testCmd}  (clean room of tree ${tree.slice(0, 12)}: no network, .git read-only, HOME hidden, ${roots.length ? `inherited read-only: ${roots.join(', ')}` : 'no inherited dirs'}, ${hideFiles.length} secret file(s) masked)\nstatus=${r.status} exit=${r.exitCode}${r.truncated ? ' OUTPUT TRUNCATED' : ''}\n${r.stdout}\n${r.stderr}`.slice(-200_000) };
  } finally { removeRoom(room); }
}

/**
 * Inherited paths must be plain directories of the working dir: a symlink anywhere on the way would mount (and let
 * the agent's sandbox resolve) what it points to, which neither the fingerprint nor the scans cover (Codex CR2 #2).
 */
function symlinkedRoot(root: string, roots: string[]): string | undefined {
  for (const x of roots) {
    let p = root;
    for (const seg of x.split('/')) { p = join(p, seg); let link = false; try { link = lstatSync(p).isSymbolicLink(); } catch { break; } if (link) return `inherited path ${x} goes through a symlink (${relative(root, p)}) — Verify would mount what it points to`; }
  }
  return undefined;
}

/** Delete a clean room even if tests left read-only directories in it (never follows symlinks). */
function removeRoom(dir: string): void {
  try { rmSync(dir, { recursive: true, force: true }); return; } catch { /* read-only dirs: make them writable, retry */ }
  const fix = (p: string) => { const s = lstatSync(p); if (!s.isDirectory()) return; chmodSync(p, 0o700); for (const n of readdirSync(p)) fix(join(p, n)); };
  try { fix(dir); rmSync(dir, { recursive: true, force: true }); } catch { /* left in the control store; harmless, never reused */ }
}

const GATE = { plan: 'approve-plan', commit: 'approve-commit' } as const;
const SANDBOX_STARTED = 'TASKQUOIN-SANDBOX-STARTED';
/** Every symlink of the clean room (and inherited dirs), then each one's physical resolution, NUL-separated, in order. */
const LINK_PROBE = 'cd "$1" && find . -path ./.git -prune -o -type l -print0 > /tmp/tq-links && xargs -0 -r realpath -m -z -- < /tmp/tq-links > /tmp/tq-real && cat /tmp/tq-links && printf "TQ-SEP\\0" && cat /tmp/tq-real';
// cd + a fixed `./.git` pattern: the repository path is never used as a find pattern (glob characters, Codex CR3 #2).
/** The CLI word for an approval node (`taskquoin approve <run> <plan|commit>`). */
const gateWord = (node: string) => (node === GATE.plan ? 'plan' : 'commit');

/** The run as text. The fingerprint to copy is the LAST line: with `tail: false` those lines are returned for the caller to print after its own. */
function report(c: CliContext, s: RunState, o: { tail?: boolean } = {}): string[] {
  const tail: string[] = [];
  c.out(t('workflow.report.head', { run: n(s.runId), status: n(s.status), node: n(s.current), attempt: s.attempts, branch: n(s.branch ?? '') }));
  if (s.reason) c.out(`  ${n(s.reason)}`);
  // The steps of the real state machine (never a progress bar), from the stored state and its event log.
  let events: Record<string, unknown>[] = [];
  try { events = readEvents(c.store, s.runId).events; } catch { /* no log yet, or unreadable: the view shows what the state holds */ }
  for (const l of renderTimeline(projectRun(s, events), capsOf(c), Date.now(), { slash: !!c.onEvent })) c.out(l);
  const p = pendingApproval(s);
  // Labels share one column whatever the language (display width, so CJK aligns too).
  const names = [t('workflow.report.reviewLabel'), t('workflow.report.approveLabel'), t('workflow.report.resumeLabel')];
  const width = Math.max(...names.map(displayWidth)) + 2;
  const labels = names.map(x => padEndDisplay(x, width));
  if (p) {
    const gate = gateWord(p.node);
    const att = s.attempts;
    const ignored = (s.artifacts[`ignored-${att}`] ? t('workflow.report.ignoredNote', { n: att }) : '') + (s.artifacts[`signals-${att}`] ? `, signals-${att}` : ''); // i18n-ok: artifact id
    const what = gate === 'plan' ? t('workflow.report.planArtifacts') : t('workflow.report.diffArtifacts', { n: att, ignored });
    // The SHORT commands: in the console /show and /approve; on the command line `taskquoin show plan` and
    // `taskquoin approve`, which find the waiting run themselves (the run id is added only when another run would be found).
    const inConsole = !!c.onEvent;
    const found = inConsole ? s.runId : resolveRun(c, undefined, undefined, true)[0];
    const run = found === s.runId ? '' : ` ${n(s.runId)}`;
    c.out(`  ${labels[0]}${inConsole ? `/show ${what}` : `taskquoin show${run} ${what}`}`); // i18n-ok: command line to type
    c.out(`  ${labels[1]}${inConsole ? '/approve' : `taskquoin approve${run}`}`); // i18n-ok: command to type
    c.out(`  ${' '.repeat(width)}${gate === 'plan' ? t('workflow.report.bindingPlan', { hash: p.binding }) : t('workflow.report.bindingTree', { hash: p.binding })}`);
    // The fingerprint alone on the last line, no indent, no punctuation: a double click selects it, to paste at the prompt.
    if (gate === 'commit') tail.push(`  ${wordLine(p.binding)}`);
    tail.push(`  ${t(gate === 'plan' ? 'workflow.report.fingerprintPlan' : 'workflow.report.fingerprintTree')}`, n(p.binding.slice(0, 12)));
  }
  if (s.status === 'interrupted') c.out(`  ${labels[2]}${c.onEvent ? '/resume' : `taskquoin resume ${n(s.runId)}`}`); // i18n-ok: command line to type
  if (s.status === 'completed') c.out(t('workflow.report.commitCreated', { commit: n((s.commit ?? '').slice(0, 12)), branch: n(s.branch ?? '') }));
  if (o.tail === false) return tail;
  for (const l of tail) c.out(l);
  return [];
}
const exitFor = (s: RunState) => (s.status === 'completed' || s.status === 'waiting-approval' ? 0 : 1);

async function checkRunContext(c: CliContext, git: GitWorkspace, s: RunState): Promise<string | undefined> {
  if ((await git.currentBranch()) !== s.branch) return t('workflow.switchBranch', { branch: n(s.branch ?? '') });
  if (s.configDigest && s.configDigest !== configDigest(c.root)) return t('workflow.configChanged');
  return judgesProblem(c);
}

/** The language agents write their prose in for a run started in `lang`: the English name, or undefined for English. */
export const proseLanguageFor = (lang: string): string | undefined => (lang === 'en' ? undefined : LANGUAGES.find(l => l.code === lang)?.englishName);

/** `onStart` receives the id of the run THIS call creates (the console selects exactly that run). */
/** The request of `run`: every positional after the command, joined by single spaces (flags are not positionals). */
export const requestFrom = (positionals: string[]): string | undefined => (positionals.length > 1 ? positionals.slice(1).join(' ') : undefined);

export async function cmdRun(c: CliContext, git: GitWorkspace, request: string | undefined, onStart?: (runId: string) => void, checkSignIn?: () => Promise<Refusal | undefined>): Promise<number> {
  if (!request?.trim()) { c.err(t('workflow.usage.run')); return 2; }
  // The free local check first (no agent called, nothing created), then the gates of every agent.
  if (!(await git.isClean())) {
    let paths: { code: string; path: string }[] = []; try { paths = await git.dirtyPaths(); } catch { /* the short message below */ }
    const lines = paths.length ? dirtyTreeReport(paths) : [t('workflow.dirtyTree')];
    c.err(t('workflow.cmdError', { command: 'run', message: lines[0]! })); for (const l of lines.slice(1)) c.err(l);
    return 1;
  }
  const pf = preflight(c) ?? await checkSignIn?.();
  if (pf) { c.err(t('workflow.cmdError', { command: 'run', message: pf.message })); if (pf.hint) c.err(pf.hint); return 1; }
  const runId = `run-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}-${randomBytes(3).toString('hex')}`;
  const branch = `taskquoin/${runId}`;
  const startBranch = (await git.branchName())?.replace(/^taskquoin\/.*$/, ''); // by name, for the merge offered at the end (a detached HEAD has none)
  const base = await git.startRunBranch(branch);
  const proseLanguage = proseLanguageFor(currentLanguage());
  const s0: RunState = { ...newRun(runId, request), branch, base, ...(startBranch ? { startBranch } : {}), configDigest: configDigest(c.root), ...(proseLanguage ? { proseLanguage } : {}) };
  onStart?.(runId);
  // At a terminal the command says at once that the run started and where to watch it; then one line per event.
  // (The console draws its own live view; a pipe gets the event lines alone, as before.)
  if (!c.onEvent && c.caps?.interactive) { c.out(t('workflow.run.started', { run: n(runId.slice(-6)), branch: n(branch) })); c.out(`  ${t('workflow.run.follow')}`); }
  const s = await withRunLock(c, runId, () => advance(s0, deps(c, s0, git)));
  report(c, s);
  return exitFor(s);
}

/** `show plan`, `approve`, `resume` without a run id: the newest run waiting for an approval, else the newest run. */
export function resolveRun(c: CliContext, a: string | undefined, b: string | undefined, bare = false): [string | undefined, string | undefined] {
  if (a?.startsWith('run-') || (!a && !bare)) return [a, b]; // a bare `show` keeps its usage line
  let ids: string[] = []; try { ids = readdirSync(c.store.runs).filter(x => x.startsWith('run-')).sort().reverse(); } catch { /* no run yet */ }
  const waiting = ids.find(id => { try { return loadRunState<RunState>(c.store, id)?.status === 'waiting-approval'; } catch { return false; } });
  return [waiting ?? ids[0], a];
}

export async function cmdApprove(c: CliContext, git: GitWorkspace, runId: string | undefined, gate: string | undefined, expect: string | undefined, as: string | undefined, ask?: (q: string) => Promise<string>, read?: ReadRecord): Promise<number> {
  // In a terminal the gate and the hash can be left out: the waiting gate is shown and its 12 characters retyped.
  const s0 = runId ? loadRunState<RunState>(c.store, runId) : undefined; const p0 = s0 ? pendingApproval(s0) : undefined;
  if (p0 && !gate) gate = gateWord(p0.node);
  // A missing name is asked for (a terminal), before the hash: the last thing typed before approving is the hash.
  if (p0 && ask && !as?.trim() && (gate === 'plan' || gate === 'commit')) {
    as = (await ask(t('workflow.approve.askName'))).trim();
    if (!as) { c.out(t('workflow.approve.cancelled')); return 1; }
  }
  if (p0 && !expect && ask && gate === gateWord(p0.node)) {
    c.out(t('workflow.approve.retype', { run: n(runId!), gate, hash: p0.binding.slice(0, 12) }));
    c.out(n(p0.binding.slice(0, 12)));
    expect = (await ask(t('workflow.approve.retypePrompt'))).replace(/\s+/g, '');
    if (!expect) { c.out(t('workflow.approve.cancelled')); return 1; }
  }
  if (!runId || (gate !== 'plan' && gate !== 'commit') || !expect || !as?.trim()) { c.err(t('workflow.usage.approve')); return 2; }
  if (!loadRunState<RunState>(c.store, runId)) { c.err(t('workflow.unknownRun', { run: n(runId) })); return 1; }
  try {
    const s = await withRunLock(c, runId, async () => {
      const s0 = loadRunState<RunState>(c.store, runId)!;
      const problem = await checkRunContext(c, git, s0); if (problem) throw new Error(problem);
      const node = GATE[gate];
      if (read) {
        const name = gate === 'plan' ? 'plan' : `diff-${s0.attempts}`;
        if (read.name !== name || !read.sha || s0.artifacts?.[name] !== read.sha || pendingApproval(s0)?.binding !== read.binding) {
          throw new Error(t(gate === 'plan' ? 'reading.changed.plan' : 'reading.changed.commit'));
        }
      }
      const s1 = approve(s0, node, as.trim(), new Date(), expect.replace(/\s+/g, '').toLowerCase());
      appendEvent(c.store, runId, { type: 'approval', node, method: read?.state === 'read' ? 'viewer' : 'expect', approvedBy: as.trim(), binding: s1.approvals[node]!.binding });
      return advance(s1, deps(c, s1, git));
    });
    report(c, s); return exitFor(s);
  } catch (e) { c.err(t('workflow.cmdError', { command: 'approve', message: nLog((e as Error).message) })); return 1; }
}

/** A word of a command line to copy: quoted when it holds anything a shell could read as more than a name. */
export const shellWord = (s: string): string => (/^[A-Za-z0-9._\/@+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
/**
 * The two exact commands that bring a finished run into the branch it started from. The start branch is absent for a
 * run started before it was recorded (or on a detached HEAD): a placeholder says so, never a guessed name.
 */
export function mergeCommands(s: RunState, divergent = false): [string, string] {
  return [`git switch ${s.startBranch ? n(shellWord(s.startBranch)) : t('workflow.end.yourBranch')}`, `git merge ${divergent ? '' : '--ff-only '}${n(shellWord(s.branch ?? ''))}`]; // i18n-ok: command lines to type
}
const mergeHowTo = (s: RunState, divergent = false): string[] =>
  [s.startBranch ? t('workflow.end.howTo', { start: n(s.startBranch) }) : t('workflow.end.howToUnknown'), ...mergeCommands(s, divergent).map(l => `  ${l}`)];

/**
 * The end of a completed run (ADR-0020): the commit is on the run's branch, nothing was pushed, and the two exact
 * commands that bring it into the start branch are printed. At a terminal (`choose`), when the merge can be a
 * fast-forward on a clean tree, the human is OFFERED to run them: a choice whose default and Esc do nothing. Yes runs
 * `git switch <start>` then `git merge --ff-only taskquoin/<run>` through the git adapter (no repository hook runs,
 * nothing is pushed). Otherwise — a pipe, a start branch that moved, is gone or unknown, a tree that is not clean —
 * nothing is asked and nothing is done. A run that is not completed: nothing at all.
 */
export async function afterCommit(c: Pick<CliContext, 'store' | 'out'>, git: GitWorkspace, runId: string | undefined, choose?: (m: ChoiceModel) => Promise<number>): Promise<void> {
  const s = runId ? loadRunState<RunState>(c.store, runId) : undefined;
  if (!s || s.status !== 'completed' || !s.branch) return;
  const start = n(s.startBranch ?? '');
  let why: MergeRefusal | undefined; let detail: string | undefined;
  try { why = await git.fastForwardRefusal(s.startBranch, s.branch); } catch (e) { why = 'failed'; detail = (e as Error).message; }
  const howTo = () => { for (const l of mergeHowTo(s, why === 'not-fast-forward')) c.out(l); };
  if (!why && choose) {
    howTo();
    c.out(t('workflow.end.hooks'));
    const pick = await choose({ question: t('workflow.end.ask', { start }), options: [t('workflow.end.no'), t('workflow.end.yes')], initial: 0, cancel: 0 });
    if (pick !== 1) return; // later: the two commands are on screen
    const r = await git.mergeFastForward(s.startBranch, s.branch);
    if (r.merged) { c.out(t('workflow.end.merged', { start, commit: n(r.head.slice(0, 12)) })); return; }
    why = r.why; detail = r.detail;
    if (!why) return;
  }
  if (why === 'already-merged') { c.out(t('workflow.end.alreadyMerged', { start })); return; }
  if (why === 'dirty') c.out(t('workflow.end.refusedDirty'));
  else if (why === 'other-worktree') c.out(t('workflow.end.refusedWorktree', { start }));
  else if (why === 'not-fast-forward') c.out(t('workflow.end.refusedNotFastForward', { start }));
  else if (why === 'unknown-branch' && s.startBranch) c.out(t('workflow.end.refusedUnknown', { start }));
  else if (why === 'failed') c.out(t('workflow.end.refusedFailed', { reason: nLog((detail || `${s.branch}?`).trim().slice(0, 300)) }));
  howTo(); // a start branch never recorded: the heading itself says so
}

/** A killed run: record `run.interrupted` and the history entry (once the lock proves nobody owns the run), and save it. */
function recordInterruption(c: CliContext, s: RunState, reason: string): RunState {
  const s1 = interrupt(s, reason, new Date());
  appendEvent(c.store, s.runId, { type: 'run.interrupted', runId: s.runId, node: s.current });
  saveRunState(c.store, s.runId, s1);
  return s1;
}

export async function cmdResume(c: CliContext, git: GitWorkspace, runId: string | undefined): Promise<number> {
  if (!runId) { c.err(t('workflow.usage.resume')); return 2; }
  if (!loadRunState<RunState>(c.store, runId)) { c.err(t('workflow.unknownRun', { run: n(runId) })); return 1; }
  try {
    const s = await withRunLock(c, runId, async () => {
      const s0 = loadRunState<RunState>(c.store, runId)!;
      const problem = await checkRunContext(c, git, s0); if (problem) throw new Error(problem);
      // Holding the lock, a `running` state has no owner: its process was killed. Record that, then re-enter at the same node.
      const s1 = resume(s0.status === 'running' ? recordInterruption(c, s0, english('workflow.processGone')) : s0);
      return advance(s1, deps(c, s1, git));
    });
    report(c, s); return exitFor(s);
  } catch (e) { c.err(t('workflow.cmdError', { command: 'resume', message: nLog((e as Error).message) })); return 1; }
}

/** Fields shared by `status --json` and `status <run> --json`; every key is always present (null when unset). */
const runSummary = (s: RunState) => ({ runId: s.runId, status: s.status, current: s.current, attempts: s.attempts,
  branch: s.branch ?? null, commit: s.commit ?? null, request: s.request.split('\n')[0] });

/**
 * `--json` goes through jsonOut, not the neutraliser: JSON.stringify escapes only C0, so jsonOut also escapes DEL, C1,
 * the bidi controls and U+2028/U+2029 as \u sequences. The parsed value is unchanged, and the bytes are identical for
 * any output without those characters (the text output is neutralised below).
 */
export function cmdStatus(c: CliContext, runId?: string, json = false): number {
  if (!runId && json) { c.out(jsonOut(listRuns(c.store).map(id => runSummary(effective(c, loadRunState<RunState>(c.store, id)!))))); return 0; }
  if (!runId) { for (const id of listRuns(c.store)) { const s = effective(c, loadRunState<RunState>(c.store, id)!); c.out(`${n(id)}  ${n(s.status).padEnd(16)} ${n(s.current).padEnd(15)} ${nCut(s.request.split('\n')[0], 60)}`); } return 0; }
  const s0 = loadRunState<RunState>(c.store, runId); if (!s0) { c.err(t('workflow.unknownRun', { run: n(runId) })); return 1; }
  const s = effective(c, s0);
  if (json) {
    const p = pendingApproval(s);
    c.out(jsonOut({ ...runSummary(s), history: s.history, pendingApproval: p ? { gate: gateWord(p.node), expectedHash: p.binding } : null, reason: s.reason ?? null }));
    return 0;
  }
  const tail = report(c, s, { tail: false });
  // Where the code goes for this run's judges (spec §2 objective 6), from the current configuration.
  const wf = workflowOf(c.cfg); const judge = (id: string) => { const a = c.cfg.agents[id]; if (!a) return t('workflow.judgeAbsent', { id: n(id) });
    if (a.runtime === 'opencode') return `${n(id)} (opencode: ${n(a.model ?? '')})`;
    if (a.runtime !== 'api') return `${n(id)} (${a.runtime})`; const p = c.cfg.providers![a.provider!]; return `${n(id)} (api: ${n(new URL(p.url).host)}/${n(p.model)})`; };
  const judges = [...new Set([...wf.challengers, ...wf.reviewers])].map(judge).join(', ');
  if (c.cfg.workflow) c.out(`  ${t('workflow.judges', { list: judges })}`); // default projects: no line
  for (const h of s.history) c.out(`  ${n(h.at)}  ${n(h.node).padEnd(15)} ${n(h.outcome)}`);
  if (s.status === 'completed') for (const l of mergeHowTo(s)) c.out(l);
  for (const l of tail) c.out(l);
  return 0;
}

export function cmdShow(c: CliContext, runId: string | undefined, artifact: string | undefined): number {
  if (!runId) { c.err(t('workflow.usage.show')); return 2; }
  const s = loadRunState<RunState>(c.store, runId); if (!s) { c.err(t('workflow.unknownRun', { run: n(runId) })); return 1; }
  if (!artifact) { for (const name of Object.keys(s.artifacts).sort()) c.out(`${n(name)}  ${getArtifact(c.store, s.artifacts[name]).length}`); return 0; }
  const h = s.artifacts[artifact]; if (!h) { c.err(t('workflow.noArtifact', { artifact: n(artifact), available: Object.keys(s.artifacts).map(n).join(', ') })); return 1; }
  c.out(nBlock(getArtifact(c.store, h).toString('utf8'))); return 0;
}
