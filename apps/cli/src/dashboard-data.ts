/**
 * The dashboard's data layer: a READ-ONLY watcher over the control store (spec §6, AC-10/13/14).
 *
 * It never writes, never locks, never creates a directory, never calls `repoStore()`, never opens `runs/<id>/lock`
 * for writing. `poll()` only stats (the `runs` directory, the `state.json` of the newest runs, the selected run's
 * directory, its `events.jsonl` and, for a running run, whether its process is alive); it reads a file only when its
 * stamp changed, and an unchanged stamp returns `false` with the same model object. Every string that comes from the
 * store goes through `n()` here, once, and the characters made visible are counted in `marked` (untrusted-text rules
 * 1 and 2); renderers receive neutral text only.
 */
import { lstatSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pendingApproval, projectRun, runIdTime, type RunState, type RunView, type WorkflowStatus } from '@taskquoin/application';
import type { SquadMember } from '@taskquoin/application';
import { ACTIVITY_FILE, getArtifact, listRuns, readActivity, readEvents, readRegularFile, type RepoStore } from '@taskquoin/store-fs';
import { t } from './i18n/index.ts';
import { parseDiff, textDocs, type Doc } from './tui/components/diff-viewer.ts';
import { n, neutralize, type Neutral } from './tui/neutral.ts';
import { shownRun } from './tui/view.ts';
import type { Token } from './tui/tokens.ts';
import type { AgentRow } from './tui/components/agent-list.ts';
import type { EventLine } from './tui/components/event-viewer.ts';
import { runState, statusWord, type Liveness, type RunStatusView } from './tui/components/status-bar.ts';
import { mascotOf } from './tui/components/mascots.ts';
import { stepLabel } from './tui/components/timeline.ts';
import { duration } from './tui/text.ts';
import { agentLanes, agentOrder, type AgentLane, type AgentViewModel } from './tui/components/agent-view.ts';
import type { StateName } from './tui/tokens.ts';
import type { DeskCard, OfficeLog, OfficeModel } from './tui/components/squad-office.ts';

/** Computed once when the dashboard opens (Task 6); every string already neutral. */
export interface DashStatic { version: string; repo: string; branch?: string; clean?: boolean; acceptedRisks: string[]; squad: SquadMember[]; runtimeVersions: Record<string, string>; checkedAt: string }
export interface RunEntry { runId: string; short: string; status: RunStatusView; request: string; startedAt: string; waiting?: 'plan' | 'commit'; liveness?: Liveness }
/** `runId` is the run's directory id: what the centre approves (a state.json naming another run is unreadable). */
export interface SelectedRun { runId: string; view: RunView<Neutral>; request: string; reason?: string; marked: number; events: EventLine[]; skipped: number; cut: boolean; liveness: Liveness; gone?: true; /** The office's event log (oldest first). */ squadLog?: OfficeLog[];
  /** What each agent did (wave 3a): its turns from events.jsonl and its gestures and messages from activity.jsonl, neutral. */
  agents?: { lanes: AgentLane[]; capped?: number; cut?: boolean } }
export interface DashboardModel { fixed: DashStatic; runs: RunEntry[]; selected?: SelectedRun; lastChange: string; readError?: string }

export const MAX_RUNS = 50;
/** The activity journal is read from its last MiB, at most this many lines (it is capped at 2 MiB when written). */
export const MAX_ACTIVITY = 5000;
const ACTIVITY_TAIL_BYTES = 1024 * 1024;
export const MAX_EVENTS = 1000;
const TAIL_BYTES = 512 * 1024;
const STATE_MAX_BYTES = 4 * 1024 * 1024;
const RUN_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const STATUSES: readonly string[] = ['running', 'waiting-approval', 'completed', 'failed', 'needs-human', 'interrupted'] satisfies WorkflowStatus[];

const validId = (id: string): boolean => RUN_ID_RE.test(id) && !id.includes('..');
const num = (v: unknown): string => (typeof v === 'number' && Number.isFinite(v) ? String(v) : '?');

// ---- event lines -------------------------------------------------------------------------------------------------

/** One stored event as a line: every string through `n()`, the number of characters made visible in `marked`. */
export function eventLine(e: Record<string, unknown>): EventLine {
  let marked = 0;
  const s = (v: unknown, fallback = '?'): string => {
    if (typeof v !== 'string' || v === '') return fallback;
    const r = neutralize(v, { singleLine: true }); marked += r.marked; return r.text;
  };
  const at = typeof e.ts === 'string' ? s(e.ts, '') : '';
  const type = typeof e.type === 'string' ? e.type : undefined;
  const done = (subject: string, text: string, tone?: Token): EventLine => ({ at, subject, text, ...(tone ? { tone } : {}), marked });
  const who = () => s(e.label ?? e.runtime);
  switch (type) {
    case 'node.transition': return done(s(e.node), t('dashboard.event.transition', { outcome: s(e.outcome), next: s(e.next) }));
    case 'agent.started': return done(s(e.agent), t('dashboard.event.agentStarted', { who: who() }));
    case 'agent.finished': return done(s(e.agent), t('dashboard.event.agentFinished', { who: who(), status: s(e.status) }));
    case 'verify.result': return e.passed === true
      ? done(s(type), t('dashboard.event.verifyPassed', { attempt: num(e.attempt) }), 'green')
      : done(s(type), t('dashboard.event.verifyFailed', { attempt: num(e.attempt), exit: e.exitCode === null || e.exitCode === undefined ? '?' : num(e.exitCode) }), 'red');
    case 'red.result': return e.inconclusive === true
      ? done(s(type), t('dashboard.event.redInconclusive', { attempt: num(e.attempt) }), 'amber')
      : e.redFailed === true ? done(s(type), t('dashboard.event.redProven', { attempt: num(e.attempt) }), 'green')
      : done(s(type), t('dashboard.event.redNotProven', { attempt: num(e.attempt) }), 'red');
    case 'approval': return done(s(e.node), t('dashboard.event.approval', { by: s(e.approvedBy) }), 'green');
    case 'risk.accepted': return done(s(e.agent), t('dashboard.event.risk', { capability: s(e.capability), by: s(e.approvedBy) }), 'amber');
    default:
      if (type !== undefined && type.startsWith('run.')) {
        const status = type.slice(4);
        const tone: Token | undefined = status === 'completed' ? 'green' : status === 'waiting-approval' ? 'amber' : ['failed', 'needs-human', 'interrupted'].includes(status) ? 'red' : undefined;
        return done(s('run'), t('dashboard.event.run', { status: s(status), node: s(e.node) }), tone);
      }
      return done('', s(type));
  }
}

// ---- the squad's office ------------------------------------------------------------------------------------------

/** What an agent is doing, in words: the planner drafts, the implementer codes, everyone else reviews. */
export const doingOf = (agent: string): string => (agent === 'planner' ? t('squad.planning') : agent === 'implementer' ? t('squad.coding') : t('squad.reviewing'));

/**
 * One stored event as a line of the office's log, or undefined for the events it leaves out (the transitions: the
 * step line shows them). Agent lines carry the mascot; the others are Taskquoin's own (clean room, approvals, run).
 */
export function officeLog(e: Record<string, unknown>): OfficeLog | undefined {
  const type = typeof e.type === 'string' ? e.type : undefined;
  // the agents' live activity (wave 3a) is the desk's note and the run's indented lines, never the office's log
  if (type === undefined || type === 'node.transition' || type === 'agent.gesture' || type === 'agent.message') return undefined;
  const base = eventLine(e);
  const at = base.at === '' ? {} : { at: base.at };
  const agent = typeof e.agent === 'string' ? e.agent : undefined;
  if (agent !== undefined && (type === 'agent.started' || type === 'agent.finished')) {
    const who = mascotOf(agent);
    if (type === 'agent.started') return { ...at, who, text: t('squad.log.started', { doing: doingOf(agent), who: n(typeof e.label === 'string' && e.label ? e.label : typeof e.runtime === 'string' ? e.runtime : '?') }) };
    if (e.status === 'completed') return { ...at, who, text: typeof e.durationMs === 'number' ? t('squad.log.finished', { time: duration(e.durationMs) }) : t('squad.done') };
    return { ...at, who, text: t('squad.log.failed', { status: n(typeof e.status === 'string' ? e.status : '?') }), tone: 'red' };
  }
  if (agent !== undefined && type === 'risk.accepted') return { ...at, who: mascotOf(agent), text: base.text, tone: 'amber' };
  return { ...at, subject: 'Taskquoin', text: base.text, ...(base.tone ? { tone: base.tone } : {}) };
}

const SQUAD_LOG_MAX = 40;

/**
 * The office for the selected run, from what the control store holds (never the working tree: the Dashboard reads no
 * git): each mascot's card is its step of the state machine — Archi the planning, Bino the implementation, Pipo the
 * critique then the review. A running step whose process is not known alive is `?` "not running?", never working.
 */
export function officeOfDashboard(m: DashboardModel, now: number): OfficeModel {
  const sel = m.selected;
  const base = { version: m.fixed.version, where: m.fixed.repo };
  if (!sel) return { ...base, command: 'taskquoin dashboard', cards: [], log: [] };
  const view = sel.view, live = sel.liveness === 'live';
  const status = view.status as RunStatusView;
  const started = Date.parse(view.startedAt);
  const runtimeOf = (agent: string | undefined): string | undefined => m.fixed.squad.find(x => x.agent !== undefined && x.agent === agent)?.runtime;
  const card = (mascot: DeskCard['mascot'], role: string, stepId: string, fallbackAgent: string, last: (artifacts: string[]) => DeskCard['last']): DeskCard => {
    const st = view.steps.find(x => x.id === stepId);
    const agent = st?.runs?.at(-1)?.agent ?? st?.agent ?? fallbackAgent;
    const model = st?.runs?.findLast(r => r.model)?.model ?? st?.model ?? runtimeOf(agent);
    const since = st?.startedAt ? Date.parse(st.startedAt) : NaN;
    let state: DeskCard['state'] = { name: 'pending', word: t('squad.waiting') }; let mood: DeskCard['mood'] = 'waiting';
    if (st?.state === 'running') { if (live) { state = { name: 'running', word: doingOf(agent) }; mood = 'working'; } else state = { name: 'unknown', word: t('dashboard.status.notRunning') }; }
    else if (st?.state === 'done') { state = { name: 'done', word: t('squad.done') }; mood = 'done'; }
    else if (st?.state === 'failed') { state = status === 'interrupted' ? { name: 'interrupted', word: t('dashboard.status.interrupted') } : { name: 'failed', word: t('squad.failed') }; mood = 'failed'; }
    else if (st?.state === 'unknown') state = { name: 'unknown', word: t('timeline.state.unknown') };
    const l = last(st?.artifacts ?? []);
    return { mascot, role, mood, state, ...(model ? { model } : {}), ...(mood === 'working' && Number.isFinite(since) ? { since } : {}), ...(st?.durationMs !== undefined && mood !== 'working' ? { durationMs: st.durationMs } : {}), ...(l ? { last: l } : {}) };
  };
  const newest = (names: string[], re: RegExp): string | undefined => names.filter(x => re.test(x)).sort((a, b) => Number(a.split('-').at(-1)) - Number(b.split('-').at(-1))).at(-1);
  const review = view.steps.find(x => x.id === 'review');
  const reviewing = review !== undefined && review.state !== 'pending';
  const cards: DeskCard[] = [
    card('archi', t('console.role.planner'), 'planning', 'planner', (a) => ({ label: t('squad.row.output'), ...(a.some(x => x === 'plan') ? { value: 'plan' } : {}) })),
    card('bino', t('console.role.implementer'), 'implementation', 'implementer', (a) => { const v = newest(a, /^implement-\d+$/); return { label: t('squad.row.output'), ...(v ? { value: v } : {}) }; }),
    reviewing
      ? card('pipo', t('console.role.challenger'), 'review', 'challenger', (a) => { const v = newest(a, /^diff-\d+$/); return { label: t('squad.row.target'), ...(v ? { value: v } : {}) }; })
      : card('pipo', t('console.role.challenger'), 'critique', 'challenger', () => ({ label: t('squad.row.target'), ...(view.steps.find(x => x.id === 'planning')?.artifacts.some(x => x === 'plan') ? { value: 'plan' } : {}) })),
  ];
  const marks = view.steps.map((s): StateName => (s.state === 'running' ? (live ? 'running' : 'unknown') : s.state === 'failed' ? (status === 'interrupted' ? 'interrupted' : 'failed') : s.state));
  let at = view.steps.findIndex(s => s.state === 'running' || s.state === 'waiting' || s.state === 'failed');
  if (at < 0) at = Math.max(0, view.steps.findLastIndex(s => s.state === 'done'));
  const step = view.steps[at];
  return {
    ...base, command: sel.request ? `taskquoin run "${sel.request}"` : 'taskquoin run',
    run: {
      short: n(sel.runId.split('-').at(-1) || sel.runId), ...(view.branch ? { branch: view.branch } : {}), state: runState(status, sel.liveness), word: statusWord(status, sel.liveness),
      ...(status === 'running' && live && Number.isFinite(started) ? { elapsedMs: Math.max(0, now - started) } : {}), startedAt: view.startedAt,
    },
    cards, ...(step ? { step: { index: at + 1, label: stepLabel(step.id), marks } } : {}), log: sel.squadLog ?? [],
  };
}

// ---- the view of one agent (wave 3a) ----------------------------------------------------------------------------

/** The agents in the order of the desks and the digits: Archi, Bino, Pipo, then the extra judges. */
export const squadOrder = (fixed: DashStatic): string[] => agentOrder(fixed.squad.map((s) => s.agent).filter((a): a is string => typeof a === 'string' && a !== ''));

/** What the view of one agent shows for the selected run; the lanes are the squad's even before its first event. */
export function agentModel(m: DashboardModel): AgentViewModel {
  const sel = m.selected;
  if (!sel) return { lanes: [] };
  const lanes = sel.agents?.lanes ?? agentLanes(squadOrder(m.fixed), [], [], m.fixed.squad);
  return { lanes, run: { short: n(sel.runId.split('-').at(-1) || sel.runId), live: sel.liveness === 'live' }, ...(sel.agents?.capped !== undefined ? { capped: sel.agents.capped } : {}), ...(sel.agents?.cut ? { cut: true } : {}) };
}

// ---- agent rows --------------------------------------------------------------------------------------------------

/** The Agents panel's rows: the squad with each agent's runtime version, last model and, when live, its running step. */
export function agentRows(fixed: DashStatic, sel?: SelectedRun): AgentRow[] {
  return fixed.squad.map((m): AgentRow => {
    const runtime = m.runtime ?? '?';
    const base: AgentRow = { role: m.role, runtime: `${n(runtime)} ${n(fixed.runtimeVersions[runtime] ?? '?')}`, state: m.state, ...(m.note ? { note: m.note } : {}) };
    if (m.agent === undefined) return { ...base, model: null };
    let model: string | undefined; let workingSince: string | undefined;
    const steps = sel?.view.steps ?? [];
    for (let i = steps.length - 1; i >= 0 && model === undefined; i--) {
      const st = steps[i]!;
      model = (st.runs ?? []).findLast(r => r.agent === m.agent && r.model)?.model ?? (st.agent === m.agent ? st.model : undefined);
    }
    const running = steps.find(st => st.state === 'running' && (st.agent === m.agent || (st.runs ?? []).some(r => r.agent === m.agent)));
    if (running && sel?.liveness === 'live' && running.startedAt) workingSince = running.startedAt;
    return { ...base, id: m.agent, ...(model !== undefined ? { model } : {}), ...(workingSince ? { workingSince } : {}) };
  });
}

// ---- liveness ----------------------------------------------------------------------------------------------------

const defaultIsAlive = (pid: number): boolean | undefined => {
  try { process.kill(pid, 0); return true; }
  catch (e) { const c = (e as NodeJS.ErrnoException).code; return c === 'ESRCH' ? false : c === 'EPERM' ? true : undefined; }
};

/**
 * The pid written in runs/<id>/lock, read only (one descriptor: never a link, never a FIFO, at most 64 bytes): an
 * integer above 0 or nothing (kill(0) would signal our own group). The lock's first line is the pid; `taskquoin run`
 * writes the process's start time on a second line (workflow-cli.ts lockContent), which is not read here.
 */
function lockPid(store: RepoStore, id: string): number | undefined {
  try {
    const text = (readRegularFile(join(store.runs, id, 'lock'), { maxBytes: 64 }).bytes.toString('utf8').split('\n')[0] ?? '').trim();
    if (!/^\d{1,10}$/.test(text)) return undefined;
    const pid = Number(text);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
  } catch { return undefined; }
}

// ---- stamps ------------------------------------------------------------------------------------------------------

const BINDING_RE = /^[0-9a-f]{40,64}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const OPTIONAL_STRINGS = ['request', 'reason', 'branch', 'startBranch', 'commit', 'reviewedTree'] as const;

/**
 * state.json of run `id` (its directory), read now, and its shape: the one check between the store and every reader
 * here. A regular file of at most 4 MiB (opened once, never through a link, never blocking on a FIFO) holding an object whose `runId` is that directory (a state naming another run
 * would send an approval there), `status` and `current` strings, `attempts` a finite number, `artifacts` an object of
 * strings, `approvals` an object, `history` an array of `{node, outcome, at}` strings, `request`, `reason`, `branch`,
 * `commit` and `reviewedTree` strings when present, and a pending binding that is a hash (40 to 64 lowercase hex).
 * Throws otherwise: the row reads `unreadable` and the selection keeps its last view.
 */
function readStateFile(store: RepoStore, id: string): RunState {
  if (!validId(id)) throw new Error('invalid run id');
  const v = JSON.parse(readRegularFile(join(store.runs, id, 'state.json'), { maxBytes: STATE_MAX_BYTES }).bytes.toString('utf8')) as unknown;
  if (!isObject(v) || typeof v.status !== 'string') throw new Error('invalid state');
  if (v.runId !== id) throw new Error('the state of another run');
  if (typeof v.current !== 'string' || typeof v.attempts !== 'number' || !Number.isFinite(v.attempts)) throw new Error('invalid state');
  if (!isObject(v.artifacts) || !Object.values(v.artifacts).every((x) => typeof x === 'string') || !isObject(v.approvals)) throw new Error('invalid state');
  if (!Array.isArray(v.history) || !v.history.every((h) => isObject(h) && typeof h.node === 'string' && typeof h.outcome === 'string' && typeof h.at === 'string')) throw new Error('invalid state');
  if (OPTIONAL_STRINGS.some((k) => v[k] !== undefined && typeof v[k] !== 'string')) throw new Error('invalid state');
  const p = pendingApproval(v as unknown as RunState);
  if (p && !BINDING_RE.test(p.binding)) throw new Error('the pending binding is not a hash');
  return v as unknown as RunState;
}

// ---- the viewer's data -------------------------------------------------------------------------------------------

/**
 * The gate a run waits for and its binding, read from state.json NOW (never the cached model); undefined when none or
 * unreadable. `at`: when it started waiting (the run's last history entry), for the stale screen's re-verify time.
 */
export function freshPending(store: RepoStore, runId: string): { gate: 'plan' | 'commit'; binding: string; artifact: string; at?: string } | undefined {
  try {
    if (!validId(runId)) return undefined;
    const state = readStateFile(store, runId);
    const p = pendingApproval(state);
    if (!p || !BINDING_RE.test(p.binding)) return undefined; // a binding is a hash, or there is none
    const at = Array.isArray(state.history) ? state.history.at(-1)?.at : undefined;
    const artifact = p.node === 'approve-plan' ? 'plan' : `diff-${state.attempts}`;
    return { gate: p.node === 'approve-plan' ? 'plan' : 'commit', binding: p.binding, artifact, ...(typeof at === 'string' ? { at } : {}) };
  } catch { return undefined; }
}

/**
 * The run's state and its last events, read NOW, for one check only: did `taskquoin approve` record the approval
 * (dashboard-approve.ts approvalRecorded). Never rendered; nothing here is shown or neutralised.
 */
export function freshApproval(store: RepoStore, runId: string): { state?: RunState; events: Record<string, unknown>[] } {
  if (!validId(runId)) return { events: [] };
  let state: RunState | undefined;
  try { state = readStateFile(store, runId); } catch { state = undefined; }
  let events: Record<string, unknown>[] = [];
  try { events = readEvents(store, runId, { max: MAX_EVENTS, tailBytes: TAIL_BYTES }).events; } catch { events = []; }
  return { ...(state ? { state } : {}), events };
}

/** The sha of a named artifact in state.json now. */
export function artifactSha(store: RepoStore, runId: string, name: string): string | undefined {
  try {
    if (!validId(runId)) return undefined;
    const v = readStateFile(store, runId).artifacts?.[name];
    return typeof v === 'string' ? v : undefined;
  } catch { return undefined; }
}

export const MAX_ARTIFACT_BYTES = 4 * 1024 * 1024;
const SHA_RE = /^[0-9a-f]{64}$/;
const highest = (names: string[], prefix: string): number | undefined => {
  let best: number | undefined;
  for (const k of names) { const m = new RegExp(`^${prefix}-(\\d+)$`).exec(k); if (m && (best === undefined || Number(m[1]) > best)) best = Number(m[1]); }
  return best;
};

/**
 * What the viewer shows, read on demand: `review` is plan + challenge at the plan gate (or before any diff), else the
 * highest `diff-N`; `verify` is the highest `verify-N` and its `red-N`. Each artifact is opened once through
 * `getArtifact` (never through a link, never blocking on a FIFO or a device; over 4 MiB is refused, unread, with the
 * `taskquoin show` route) and re-hashed. `binding` is
 * the commit gate's tree hash when the run waits at commit and the artifact is its `diff-<attempts>`.
 */
export interface LoadedDocs { title: string; artifact: string; sha: string; docs: Doc[]; binding?: string; /** The first documents that ARE the artifact (its files); the ones after are there to read, and never count for "read to the end". */ required?: number }

/** One artifact per name, opened once and re-hashed; an error string when one cannot be shown. */
function readArtifacts(store: RepoStore, runId: string, arts: Record<string, string>, picked: string[]): { name: string; text: string }[] | { error: string } {
  const shaOf = (name: string): string | undefined => (typeof arts[name] === 'string' && SHA_RE.test(arts[name]!) ? arts[name] : undefined);
  for (const name of picked) if (shaOf(name) === undefined) return { error: t('dashboard.viewer.unreadable', { artifact: n(name), run: n(runId) }) };
  const texts: { name: string; text: string }[] = [];
  for (const name of picked) {
    try { texts.push({ name, text: getArtifact(store, shaOf(name)!, { maxBytes: MAX_ARTIFACT_BYTES }).toString('utf8') }); }
    catch (e) {
      const { code, size, message } = (e ?? {}) as { code?: unknown; size?: unknown; message?: unknown };
      if (code === 'EFBIG' && typeof size === 'number') return { error: t('dashboard.viewer.tooBig', { artifact: n(name), size: (size / 1048576).toFixed(1), run: n(runId) }) };
      const mismatch = /hash mismatch/.test(String(message));
      return { error: t(mismatch ? 'dashboard.viewer.mismatch' : 'dashboard.viewer.unreadable', { artifact: n(name), run: n(runId) }) };
    }
  }
  return texts;
}

export function loadDocs(store: RepoStore, runId: string, which: 'review' | 'verify'): LoadedDocs | { error: string } {
  if (!validId(runId)) return { error: t('dashboard.viewer.noRun') };
  let state: RunState;
  try { state = readStateFile(store, runId); } catch { return { error: t('dashboard.data.stateInvalid') }; }
  if (which === 'review' && state.status === 'waiting-approval' && (state.current === 'approve-plan' || state.current === 'approve-commit')) {
    return loadReading(store, runId, state.current === 'approve-plan' ? 'plan' : 'diff');
  }
  const arts = state.artifacts ?? {};
  const names = Object.keys(arts);
  const short = n(runId.split('-').at(-1) ?? runId);
  let picked: string[] = [], titleKey: 'dashboard.viewer.titleDiff' | 'dashboard.viewer.titlePlan' | 'dashboard.viewer.titleVerify' = 'dashboard.viewer.titleDiff', asDiff = false;
  if (which === 'verify') {
    const v = highest(names, 'verify');
    if (v !== undefined) picked = [`verify-${v}`, ...(`red-${v}` in arts ? [`red-${v}`] : [])];
    titleKey = 'dashboard.viewer.titleVerify';
  } else {
    const d = highest(names, 'diff');
    if (d !== undefined && state.current !== 'approve-plan') { picked = [`diff-${d}`]; asDiff = true; }
    else { picked = ['plan', 'challenge'].filter((k) => k in arts); titleKey = 'dashboard.viewer.titlePlan'; }
  }
  if (picked.length === 0) return { error: t('dashboard.viewer.none') };
  const texts = readArtifacts(store, runId, arts, picked);
  if ('error' in texts) return texts;
  let docs = asDiff ? parseDiff(texts[0]!.text) : textDocs(texts);
  if (docs.length === 0) docs = textDocs(texts);
  const pending = pendingApproval(state);
  const isPlan = !asDiff && which === 'review' && picked[0] === 'plan';
  const binding = asDiff && pending?.node === 'approve-commit' && picked[0] === `diff-${state.attempts}` && BINDING_RE.test(pending.binding) ? pending.binding
    : isPlan && pending?.node === 'approve-plan' && pending.binding === arts.plan && BINDING_RE.test(pending.binding) ? pending.binding : undefined;
  // the plan alone is what the plan approval binds: the challenge after it is there to read
  return { title: t(titleKey, { run: short }), artifact: picked[0]!, sha: arts[picked[0]!]!, docs, ...(binding !== undefined ? { binding } : {}), ...(isPlan ? { required: 1 } : {}) };
}

/**
 * What `/plan`, `/diff` and `taskquoin view` show (ADR-0020), always the latest attempt: `plan` is the plan, then the
 * reviewer's challenge as the next document; `diff` is the code changed (one document per file), then the verify log,
 * the RED proof and the reviews of the same attempt as the next documents. `required` counts the documents that are
 * the artifact itself — the ones "read to the end" is about. `binding` is the pending approval's hash when what is
 * shown is exactly what waits: the plan at the plan gate, the diff of the current attempt at the commit gate.
 */
export function loadReading(store: RepoStore, runId: string, what: 'plan' | 'diff'): LoadedDocs | { error: string } {
  if (!validId(runId)) return { error: t('dashboard.viewer.noRun') };
  let state: RunState;
  try { state = readStateFile(store, runId); } catch { return { error: t('dashboard.data.stateInvalid') }; }
  const arts = state.artifacts ?? {};
  const names = Object.keys(arts);
  const short = n(runId.split('-').at(-1) ?? runId);
  const pending = pendingApproval(state);
  if (what === 'plan') {
    const picked = ['plan', 'challenge'].filter((k) => k in arts);
    if (picked[0] !== 'plan') return { error: t('dashboard.viewer.none') };
    const texts = readArtifacts(store, runId, arts, picked);
    if ('error' in texts) return texts;
    const binding = pending?.node === 'approve-plan' && pending.binding === arts.plan && BINDING_RE.test(pending.binding) ? pending.binding : undefined;
    return { title: t('dashboard.viewer.titlePlan', { run: short }), artifact: 'plan', sha: arts.plan!, docs: textDocs(texts), required: 1, ...(binding !== undefined ? { binding } : {}) };
  }
  const d = pending?.node === 'approve-commit' ? state.attempts : highest(names, 'diff');
  if (d === undefined || !(`diff-${d}` in arts)) return { error: t('reading.noDiff') };
  const after = [`verify-${d}`, `red-${d}`, `ignored-${d}`, ...names.filter((k) => k === `review-${d}` || k.startsWith(`review-${d}-`)).sort(), `signals-${d}`, 'signals'].filter((k) => k in arts);
  const texts = readArtifacts(store, runId, arts, [`diff-${d}`, ...after]);
  if ('error' in texts) return texts;
  let files = parseDiff(texts[0]!.text);
  if (files.length === 0) files = textDocs([texts[0]!]);
  const binding = pending?.node === 'approve-commit' && d === state.attempts && BINDING_RE.test(pending.binding) ? pending.binding : undefined;
  return { title: t('dashboard.viewer.titleDiff', { run: short }), artifact: `diff-${d}`, sha: arts[`diff-${d}`]!, docs: [...files, ...textDocs(texts.slice(1))], required: files.length, ...(binding !== undefined ? { binding } : {}) };
}

const stampOf = (path: string, link = false): string => {
  try { const s = (link ? lstatSync : statSync)(path); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; }
};

interface Row { stamp: string; entry?: RunEntry }
interface Sel { id: string; stateStamp: string; evStamp: string; actStamp: string; selected?: SelectedRun; readError?: string }

export function createWatcher(store: RepoStore, fixed: DashStatic, o: { runId?: string; now: () => Date; isAlive?: (pid: number) => boolean | undefined }): { model(): DashboardModel; poll(): boolean; select(runId: string): void } {
  const isAlive = o.isAlive ?? defaultIsAlive;
  let runsStamp = '';
  let ids: string[] = [];
  const rows = new Map<string, Row>();
  let want: string | undefined = o.runId;
  let sel: Sel | undefined;
  let key = '';
  let current: DashboardModel;

  const listIds = (): string[] => {
    try { return listRuns(store).filter(validId).sort().reverse().slice(0, MAX_RUNS); } catch { return []; }
  };
  const readState = (id: string): RunState | undefined => readStateFile(store, id);
  const liveness = (id: string, status: string | undefined): Liveness => {
    if (status !== 'running') return 'none';
    const pid = lockPid(store, id);
    if (pid === undefined) return 'none';
    const a = isAlive(pid);
    return a === undefined ? 'unknown' : a ? 'live' : 'none';
  };
  const shortOf = (id: string): string => { const last = id.split('-').at(-1) ?? ''; return n(last === '' ? id : last); };
  const rowOf = (id: string): RunEntry => {
    const base = { runId: n(id), short: shortOf(id), startedAt: runIdTime(id) ?? '' };
    try {
      const s = readState(id)!;
      const status = (STATUSES.includes(s.status) ? s.status : 'unreadable') as RunStatusView;
      const pending = status === 'waiting-approval' ? pendingApproval(s) : undefined;
      const request = typeof s.request === 'string' ? n(s.request.split('\n')[0]!.slice(0, 300)) : n('');
      return { ...base, status, request, ...(pending ? { waiting: pending.node === 'approve-plan' ? 'plan' as const : 'commit' as const } : {}), ...(status === 'running' ? { liveness: liveness(id, status) } : {}) };
    } catch { return { ...base, status: 'unreadable', request: n('') }; }
  };

  /** The selected run: state, events and projection, neutralised. Throws when state.json cannot be used. */
  const loadSelected = (id: string, lv: (status: string) => Liveness): SelectedRun => {
    const state = readState(id)!;
    const { events: raw, skipped, cut } = readEvents(store, id, { max: MAX_EVENTS, tailBytes: TAIL_BYTES });
    const shown = shownRun(projectRun(state, raw));
    let marked = shown.marked;
    const reqText = typeof state.request === 'string' ? state.request.split('\n')[0]!.slice(0, 300) : '';
    const req = neutralize(reqText, { singleLine: true }); marked += req.marked;
    const events = raw.map(eventLine).reverse();
    for (const e of events) marked += e.marked;
    return { runId: id, view: shown.view, request: req.text, ...(shown.view.reason !== undefined ? { reason: shown.view.reason } : {}), marked, events, skipped, cut, liveness: lv(state.status), squadLog: raw.map(officeLog).filter((l): l is OfficeLog => l !== undefined).slice(-SQUAD_LOG_MAX),
      agents: agentsOf(id, raw) };
  };
  /** Each agent's lane: its turns (events.jsonl) and what it did in them (activity.jsonl, its tail; unreadable → none). */
  const agentsOf = (id: string, raw: Record<string, unknown>[]): NonNullable<SelectedRun['agents']> => {
    let activity: Record<string, unknown>[] = []; let cutAct = false;
    try { const r = readActivity(store, id, { max: MAX_ACTIVITY, tailBytes: ACTIVITY_TAIL_BYTES }); activity = r.events; cutAct = r.cut; } catch { activity = []; }
    const capped = activity.find((e) => e.type === 'activity.capped');
    const cap = capped && typeof capped.maxBytes === 'number' && Number.isFinite(capped.maxBytes) ? capped.maxBytes : undefined;
    return { lanes: agentLanes(squadOrder(fixed), raw, activity, fixed.squad), ...(cap !== undefined ? { capped: cap } : {}), ...(cutAct ? { cut: true } : {}) };
  };

  /** Rebuild what the stamps say changed; returns the new composite key. */
  const refresh = (first: boolean): string => {
    const rs = stampOf(store.runs);
    if (first || rs !== runsStamp) { runsStamp = rs; ids = listIds(); }
    const live = new Set(ids);
    for (const k of [...rows.keys()]) if (!live.has(k)) rows.delete(k);
    const parts: string[] = [rs];
    for (const id of ids) {
      const stamp = stampOf(join(store.runs, id, 'state.json'), true);
      const prev = rows.get(id);
      if (!prev || prev.stamp !== stamp) rows.set(id, { stamp, entry: stamp === '-' ? undefined : rowOf(id) });
      parts.push(`${id}=${stamp}`);
    }
    if (want !== undefined && validId(want)) {
      const id = want;
      const dir = stampOf(join(store.runs, id)), state = stampOf(join(store.runs, id, 'state.json'), true), ev = stampOf(join(store.runs, id, 'events.jsonl'), true);
      const act = stampOf(join(store.runs, id, ACTIVITY_FILE), true);
      const same = sel?.id === id;
      if (!same || sel!.stateStamp !== state || sel!.evStamp !== ev || sel!.actStamp !== act) {
        const next: Sel = { id, stateStamp: state, evStamp: ev, actStamp: act };
        if (state === '-' && dir === '-') {
          if (same && sel!.selected) next.selected = { ...sel!.selected, gone: true };
        } else {
          try { next.selected = loadSelected(id, st => liveness(id, st)); }
          catch { next.readError = t('dashboard.data.stateInvalid'); if (same) next.selected = sel!.selected; }
        }
        sel = next;
      } else if (sel!.selected && sel!.selected.view.status === 'running') {
        const lv = liveness(id, 'running'); // the process dying changes no file: it is probed on every poll
        if (sel!.selected.liveness !== lv) sel = { ...sel!, selected: { ...sel!.selected, liveness: lv } };
      }
      parts.push(`sel=${id}:${dir}:${state}:${ev}:${act}:${sel!.selected?.liveness ?? ''}`);
    } else { sel = undefined; parts.push('sel=none'); }
    return parts.join('|');
  };

  const build = (): DashboardModel => ({
    fixed,
    runs: ids.map(id => rows.get(id)?.entry).filter((e): e is RunEntry => e !== undefined),
    ...(sel?.selected ? { selected: sel.selected } : {}),
    lastChange: o.now().toISOString(),
    ...(sel?.readError ? { readError: sel.readError } : {}),
  });

  if (want === undefined) {
    ids = listIds(); runsStamp = stampOf(store.runs);
    want = ids[0];
  }
  key = refresh(true);
  current = build();

  return {
    model: () => current,
    poll(): boolean {
      const before = key;
      key = refresh(false);
      if (key === before) return false;
      current = build();
      return true;
    },
    select(runId: string): void {
      want = runId; sel = undefined;
      key = refresh(false);
      current = build();
    },
  };
}
