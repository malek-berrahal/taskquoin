/**
 * The squad at work, live in the console during a run: one card per agent — its mascot and what it is doing now —,
 * the files the implementer is changing (+/−, read from the working tree, never written) and the clean room. Drawn as
 * a block below the run's lines and redrawn in place; without cursor control nothing is drawn and the console keeps
 * its plain lines. The moods come only from the run's own events; the block is decoration around them.
 *
 * With room (100 columns, 35 rows, pixel art) the block is the squad's office (tui/components/squad-office.ts): header,
 * the run's status boxes, the mascots at their desks, one card per mascot, the step of the state machine and the last events. Smaller
 * terminals keep the small mascots, then the text faces.
 */
import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Caps } from './tui/caps.ts';
import { runIdTime, STEP_IDS, stepOfNode } from '@taskquoin/application';
import { face, mascotOf, mascotToken, pixelArt, sprite, spriteWidth, type Mascot, type Mood } from './tui/components/mascots.ts';
import { OFFICE_ROWS, renderOffice, type DeskCard, type OfficeLog, type OfficeModel } from './tui/components/squad-office.ts';
import { runState, statusWord, type RunStatusView } from './tui/components/status-bar.ts';
import { stepLabel } from './tui/components/timeline.ts';
import { doingOf, officeLog } from './dashboard-data.ts';
import { gesturePhrase } from './tui/components/agent-activity.ts';
import type { StateName } from './tui/tokens.ts';
import { paint } from './tui/tokens.ts';
import { clip, duration, fit } from './tui/text.ts';
import { n as nz } from './tui/neutral.ts';
import { t } from './i18n/index.ts';

/** `target`: what a critic reads (the plan before the code exists, the diff after); `touched`: its last event. */
export interface Member { id: string; mood: Mood; since?: number; note: string; model?: string; runtime?: string; durationMs?: number; target?: 'plan' | 'diff'; touched?: number }
export interface Edit { file: string; add: number; del: number; files: number }
/** `node` and `status` are the state machine's, as the run's events say them; `log` the office's lines (oldest first). */
export interface SquadState { members: Member[]; edit?: Edit; clean?: 'running' | 'green' | 'red'; startedAt: number; runId?: string; node?: string; status?: string; log?: OfficeLog[] }
/** What the office shows besides the events: where the run is, the command, and the agents as configured. */
export interface SquadContext { version: string; where: string; command?: string; branch?: string; agents?: Record<string, { runtime?: string; model?: string }> }

const NAMES = { archi: 'Archi', bino: 'Bino', pipo: 'Pipo' } as const;
const CARD = 22; const LOG_MAX = 40;
/** The office needs this many columns, and this many rows more than its own (the prompt and the run's last lines). */
export const OFFICE_COLUMNS = 100; export const OFFICE_MARGIN = 4;

export function initialSquad(ids: string[], now: number): SquadState {
  return { startedAt: now, members: [...new Set(ids)].map(id => ({ id, mood: 'waiting' as Mood, note: t('squad.waiting') })) };
}

/** The squad after one run event (pure). Unknown events change nothing. */
export function onSquadEvent(s0: SquadState, e: Record<string, unknown>, now: number): SquadState {
  const id = typeof e.agent === 'string' ? e.agent : undefined;
  const type = typeof e.type === 'string' ? e.type : '';
  if ((type === 'agent.started' || type === 'agent.finished') && (!id || !s0.members.some(x => x.id === id))) return s0;
  // Another run: a fresh squad (the events of one run never colour the next).
  const other = typeof e.runId === 'string' && s0.runId !== undefined && e.runId !== s0.runId;
  let s: SquadState = other ? { ...initialSquad(s0.members.map(m => m.id), now), runId: e.runId as string } : typeof e.runId === 'string' && s0.runId === undefined ? { ...s0, runId: e.runId } : s0;
  const line = officeLog(e);
  if (line) s = { ...s, log: [...(s.log ?? []), line].slice(-LOG_MAX) };
  const set = (m: Partial<Member>): SquadState => ({ ...s, status: 'running', members: s.members.map(x => (x.id === id ? { ...x, ...m, touched: now } : x)) });
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
  switch (type) {
    case 'node.transition': return { ...s, status: 'running', ...(str(e.next) ? { node: str(e.next) } : {}) };
    case 'agent.started': {
      const runtime = str(e.label) ?? str(e.runtime);
      return { ...set({ mood: 'working', since: now, note: doingOf(id!), durationMs: undefined, target: s.node === 'challenge' || s.node === 'plan' ? 'plan' : 'diff', ...(runtime ? { runtime } : {}) }), ...(id === 'implementer' ? { clean: undefined } : {}) };
    }
    case 'agent.finished': {
      const ok = e.status === 'completed';
      const since = s.members.find(x => x.id === id)?.since;
      const took = typeof e.durationMs === 'number' && Number.isFinite(e.durationMs) ? e.durationMs : since !== undefined ? now - since : undefined;
      const next = set({ mood: ok ? 'done' : 'failed', note: ok ? t('squad.done') : t('squad.failed'), ...(took !== undefined ? { durationMs: took } : {}), ...(str(e.model) ? { model: str(e.model) } : {}) });
      return id === 'implementer' && ok ? { ...next, clean: 'running' } : next;
    }
    // live (wave 3a): the desk says what its agent is doing right now, in the same words as the run's lines
    case 'agent.gesture': return e.followUp !== true && s.members.some(x => x.id === id && x.mood === 'working') ? set({ note: gesturePhrase(e) }) : s;
    case 'verify.result': return { ...s, clean: e.passed === true ? 'green' : 'red' };
    default:
      if (type.startsWith('run.')) return { ...s, status: type.slice(4), ...(str(e.node) ? { node: str(e.node) } : {}) };
      return s;
  }
}

const STATUSES = ['running', 'waiting-approval', 'completed', 'failed', 'needs-human', 'interrupted'];
const STATE_OF: Record<Mood, StateName> = { working: 'running', waiting: 'pending', done: 'done', failed: 'failed', sleeping: 'pending', thinking: 'pending' };

/** The office's model from the squad's state: three desks — the planner, the implementer, and the critic at work (or the last one that was). */
export function officeOfSquad(s: SquadState, ctx: SquadContext, now: number): OfficeModel {
  const by = (k: Mascot): Member | undefined => {
    const all = s.members.filter(m => mascotOf(m.id) === k);
    return all.find(m => m.mood === 'working') ?? all.filter(m => m.touched !== undefined).sort((a, b) => b.touched! - a.touched!)[0] ?? all[0];
  };
  const base = (m: Member, role: string): Omit<DeskCard, 'last'> => {
    const model = m.model ?? ctx.agents?.[m.id]?.model ?? m.runtime ?? ctx.agents?.[m.id]?.runtime;
    return { mascot: mascotOf(m.id), role, mood: m.mood, state: { name: STATE_OF[m.mood], word: m.note }, ...(model ? { model: nz(model) } : {}),
      ...(m.mood === 'working' && m.since !== undefined ? { since: m.since } : {}), ...(m.mood !== 'working' && m.durationMs !== undefined ? { durationMs: m.durationMs } : {}) };
  };
  const cards: DeskCard[] = [];
  const archi = by('archi'), bino = by('bino'), pipo = by('pipo');
  if (archi) cards.push({ ...base(archi, t('console.role.planner')), last: { label: t('squad.row.output'), ...(archi.mood === 'done' ? { value: 'plan' } : {}) } });
  if (bino) cards.push({ ...base(bino, t('console.role.implementer')), last: { label: t('squad.row.file'), ...(s.edit ? { value: nz(s.edit.file.split('/').pop() ?? ''), add: s.edit.add, del: s.edit.del } : {}) } });
  if (pipo) {
    const role = pipo.id === 'challenger' ? t('console.role.challenger') : nz(pipo.id);
    const diff = pipo.target === 'diff' && s.edit ? { add: s.edit.add, del: s.edit.del } : undefined;
    cards.push({ ...base(pipo, role), last: { label: t('squad.row.target'), ...(diff ?? (pipo.target === 'plan' ? { value: 'plan' } : pipo.target === 'diff' ? { value: 'diff' } : {})) } });
  }
  const status = (s.status !== undefined && STATUSES.includes(s.status) ? s.status : 'running') as RunStatusView;
  const at = s.node !== undefined ? stepOfNode(s.node) : s.runId !== undefined ? 0 : undefined;
  const mine: StateName = status === 'running' ? 'running' : status === 'waiting-approval' ? 'waiting' : status === 'completed' ? 'done' : status === 'interrupted' ? 'interrupted' : 'failed';
  const started = s.runId !== undefined ? Date.parse(runIdTime(s.runId) ?? '') : NaN;
  return {
    version: ctx.version, where: nz(ctx.where), command: nz(ctx.command ?? 'taskquoin'),
    ...(s.runId !== undefined ? { run: {
      short: nz(s.runId.split('-').at(-1) || s.runId), ...(ctx.branch ? { branch: nz(ctx.branch) } : {}), state: runState(status, 'live'), word: statusWord(status, 'live'),
      elapsedMs: Math.max(0, now - (Number.isFinite(started) ? started : s.startedAt)),
    } } : {}),
    cards, log: s.log ?? [],
    ...(at !== undefined ? { step: { index: at + 1, label: stepLabel(STEP_IDS[at]!), marks: STEP_IDS.map((_, i): StateName => (i < at ? 'done' : i === at ? mine : 'pending')) } } : {}),
  };
}

/** True when the terminal has the room and the colours for the office. */
export const officeFits = (caps: Caps, columns: number): boolean =>
  pixelArt(caps) && columns >= OFFICE_COLUMNS && caps.rows >= OFFICE_ROWS.sprites + OFFICE_MARGIN;

/** The block's lines, each within `columns` display columns: pixel cards when they fit, one text line per agent else. */
export function renderSquad(s: SquadState, caps: Caps, columns: number, now: number, frame: number, ctx?: SquadContext): string[] {
  if (ctx && officeFits(caps, columns)) return renderOffice(officeOfSquad(s, ctx, now), caps, { width: columns - 1, height: caps.rows - OFFICE_MARGIN }, now, frame);
  const head = paint('muted', fit(`── ${t('squad.title')} · ${duration(now - s.startedAt)} ──`, Math.max(10, columns - 1)), caps);
  const note = (m: Member) => {
    return m.id === 'implementer' && m.mood === 'working' && s.edit
      ? t('squad.editing', { file: nz(s.edit.file.split('/').pop() ?? ''), add: s.edit.add, del: s.edit.del }) : m.note;
  };
  const since = (m: Member) => (m.mood === 'working' && m.since !== undefined ? ` ${duration(now - m.since)}` : '');
  const name = (m: Member) => { const k = mascotOf(m.id); return `${NAMES[k]}${m.id === 'planner' || m.id === 'implementer' || m.id === 'challenger' ? '' : ` · ${nz(m.id)}`}`; };
  const cleanLine = s.clean ? [paint(s.clean === 'red' ? 'red' : s.clean === 'green' ? 'mint' : 'cyan', fit(t(`squad.clean.${s.clean}`), columns - 1), caps)] : [];
  const cards = s.members.slice(0, Math.floor((columns - 1) / CARD));
  if (pixelArt(caps) && cards.length === s.members.length && cards.length) {
    const card = CARD;
    const rows: string[] = [];
    const sprites = cards.map(m => sprite(mascotOf(m.id), caps, m.mood === 'working' && caps.motion ? frame : 0));
    const width = (m: Member) => spriteWidth(mascotOf(m.id));
    for (let r = 0; r < sprites[0].length; r++) rows.push(cards.map((m, i) => (sprites[i][r] ?? '') + ' '.repeat(card - width(m))).join(''));
    const glyph = (m: Member) => (m.mood === 'done' ? '✔' : m.mood === 'failed' ? '✖' : m.mood === 'working' ? '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[caps.motion ? frame % 10 : 0] : 'z');
    rows.push(cards.map(m => paint(mascotToken(mascotOf(m.id)), fit(`${name(m)} ${glyph(m)}${since(m)}`, card - 1), caps) + ' ').join(''));
    rows.push(cards.map(m => paint(m.mood === 'failed' ? 'red' : 'muted', fit(note(m), card - 1), caps) + ' ').join(''));
    return [head, ...rows, ...cleanLine].map(l => clip(l, columns - 1));
  }
  return [head, ...s.members.map(m => `${face(mascotOf(m.id), m.mood, caps)} ${paint(mascotToken(mascotOf(m.id)), name(m), caps)} — ${note(m)}${since(m)}`), ...cleanLine].map(l => clip(l, columns - 1));
}

/** The implementer's work so far, read from the working tree (tracked changes and new files); never writes. */
function readEdit(root: string): Promise<Edit | undefined> {
  const git = (args: string[]) => new Promise<string>(res => execFile('git', ['-C', root, ...args], { maxBuffer: 4 << 20 }, (_e, out) => res(out ?? '')));
  return Promise.all([git(['diff', '--numstat', 'HEAD']), git(['ls-files', '--others', '--exclude-standard'])]).then(([num, others]) => {
    const rows = num.split('\n').filter(Boolean).map(l => l.split('\t')).map(([a, d, f]) => ({ f, a: Number(a) || 0, d: Number(d) || 0 }));
    for (const f of others.split('\n').filter(Boolean)) {
      let lines = 0; try { if (statSync(join(root, f)).size < 1 << 20) lines = readFileSync(join(root, f), 'utf8').split('\n').length - 1; } catch { /* gone */ }
      rows.push({ f, a: lines, d: 0 });
    }
    if (!rows.length) return undefined;
    const mtime = (f: string) => { try { return statSync(join(root, f)).mtimeMs; } catch { return 0; } };
    const last = rows.reduce((x, y) => (mtime(y.f) > mtime(x.f) ? y : x));
    return { file: last.f, add: rows.reduce((n, r) => n + r.a, 0), del: rows.reduce((n, r) => n + r.d, 0), files: rows.length };
  });
}

type Stream = { write(chunk: unknown, ...rest: unknown[]): boolean; columns?: number; rows?: number };

/**
 * Runs `f` with the squad drawn below everything it prints. Writes to `out` and `err` first erase the block, and a
 * finished line brings it back; a timer animates it (repainted in place, and only when a line changed). Disabled
 * (plain pass-through) without cursor control. `info` names the command and, for a run that exists, its id; `branch`
 * reads the run's branch from the control store once the run is known, and `history` its stored events: a run this
 * console did not start itself (an approval after a restart) shows what its squad already did, at the events' own times.
 */
export function liveSquad(o: { ids: string[]; caps: Caps; root: string; out: Stream; err: Stream; now?: () => number; context?: Omit<SquadContext, 'command' | 'branch'>; branch?: (runId: string) => string | undefined; history?: (runId: string) => Record<string, unknown>[] }) {
  const now = o.now ?? Date.now;
  let state = initialSquad(o.ids, now());
  let command: string | undefined; let branch: string | undefined; let branchOf: string | undefined;
  const ctx = (): SquadContext | undefined => (o.context ? { ...o.context, ...(command ? { command } : {}), ...(branch ? { branch } : {}) } : undefined);
  const learn = (): void => {
    if (!o.branch || state.runId === undefined || (branchOf === state.runId && branch !== undefined)) return;
    if (branchOf !== state.runId) branch = undefined;
    branchOf = state.runId;
    try { branch = o.branch(state.runId); } catch { branch = undefined; }
  };
  return {
    event(e: Record<string, unknown>): void { state = onSquadEvent(state, e, now()); learn(); },
    async during<T>(f: () => Promise<T>, info: { command?: string; runId?: string } = {}): Promise<T> {
      if (!o.caps.cursor || o.caps.plain) return f();
      // The same run goes on (an approval, a resume): its squad keeps what it did; anything else starts fresh.
      if (info.runId === undefined || info.runId !== state.runId) {
        state = { ...initialSquad(o.ids, now()), ...(info.runId !== undefined ? { runId: info.runId } : {}) };
        let past: Record<string, unknown>[] = [];
        try { past = info.runId !== undefined ? o.history?.(info.runId) ?? [] : []; } catch { past = []; }
        for (const e of past) { const at = typeof e.ts === 'string' ? Date.parse(e.ts) : NaN; state = onSquadEvent(state, e, Number.isFinite(at) ? at : now()); }
        // nobody works before this command's own events say so
        state = { ...state, status: 'running', clean: undefined, members: state.members.map(m => (m.mood === 'working' ? { ...m, mood: 'waiting' as Mood, note: t('squad.waiting'), since: undefined } : m)) };
      } else state = { ...state, status: 'running' };
      command = info.command; learn();
      const origOut = o.out.write; const origErr = o.err.write;
      const raw = (s: string) => origOut.call(o.out, s);
      let shown = 0; let frame = 0; let atLineStart = true; let polling = false; let last = '';
      const caps = (): Caps => ({ ...o.caps, rows: o.out.rows && o.out.rows > 0 ? o.out.rows : o.caps.rows });
      const render = (): string[] => renderSquad(state, caps(), o.out.columns ?? 80, now(), o.caps.motion ? frame : 0, ctx());
      const erase = () => { if (shown) { raw(`\x1b[${shown}A\x1b[G\x1b[0J`); shown = 0; last = ''; } };
      const draw = () => { if (!atLineStart) return; const lines = render(); last = lines.join('\n'); raw(last + '\n'); shown = lines.length; };
      /** The timer's repaint: nothing when no line changed; in place (each line rewritten and cleared to its end) otherwise. */
      const repaint = () => {
        if (!atLineStart) return;
        if (!shown) { draw(); return; }
        const lines = render(); const next = lines.join('\n');
        if (next === last) return;
        raw(`\x1b[${shown}A\x1b[G` + lines.map(l => l + '\x1b[K').join('\n') + '\n' + (lines.length < shown ? '\x1b[0J' : ''));
        shown = lines.length; last = next;
      };
      const wrap = (orig: Stream['write'], target: Stream) => (chunk: unknown, ...rest: unknown[]) => {
        erase(); const r = orig.call(target, chunk, ...rest); atLineStart = String(chunk).endsWith('\n'); draw(); return r;
      };
      o.out.write = wrap(origOut, o.out); o.err.write = wrap(origErr, o.err);
      const tick = setInterval(() => {
        frame++;
        if (!polling && state.members.some(m => m.id === 'implementer' && m.mood === 'working')) {
          polling = true; void readEdit(o.root).then(edit => { state = { ...state, edit }; polling = false; }, () => { polling = false; });
        }
        repaint();
      }, 300);
      try { draw(); return await f(); } finally { clearInterval(tick); erase(); o.out.write = origOut; o.err.write = origErr; }
    },
  };
}
