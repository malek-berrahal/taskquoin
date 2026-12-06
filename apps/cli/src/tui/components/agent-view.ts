/**
 * The view of one agent (novice UX wave 3a, time 2): full screen, what one agent of the run did, read-only.
 *
 * Its lines come from the run's own records only: `agent.started` / `agent.finished` from events.jsonl and the
 * gestures and whole messages of activity.jsonl (the control store, written by `taskquoin run`). They are neutralised
 * ONCE, when the lanes are built (`agentLanes`); the renderer only measures, cuts and paints. A live message is a
 * draft and the view says so: what a human approves is the final artifact, with its fingerprint, re-read from the
 * store. Nothing here reads a file, and no key acts on the run.
 *
 * Keys (`agentViewKey`, the table is keymap.ts `agent`): 1 2 3 … the agent in the squad's order (Archi, Bino, Pipo;
 * an extra judge takes the next digit), Tab / Shift+Tab the next or previous agent, j k ↑ ↓ PgUp PgDn g G Home End
 * scroll, `f` follows the end (on when the view opens), 0 q Esc back to the main view.
 *
 * Layout: from 70 columns a column lists the agents (glyph and word, never colour alone) with the draft notice under
 * it; below 70 columns the column goes and the header says whom we look at. Exactly `height` lines, each within
 * `caps.columns`. Pure: no I/O, no clock (the caller passes `now`).
 */
import { t } from '../../i18n/index.ts';
import { displayWidth } from '../../i18n/width.ts';
import type { Caps } from '../caps.ts';
import type { Key, KeyChunk } from '../keys.ts';
import { cutNeutral, n, neutralize, type Neutral } from '../neutral.ts';
import { bold, brandMark, ellipsis, glyph, mark, paint, stateToken, type StateName } from '../tokens.ts';
import { clip, clock, cut, duration, expandTabs, pad, wrap } from '../text.ts';
import { barKeys } from '../keymap.ts';
import { renderFooter } from './status-bar.ts';
import { agentName, gesturePhrase } from './agent-activity.ts';
import { wrapRows } from './diff-viewer.ts';

/** One thing the view shows for an agent. Every string is already neutral. */
export type AgentItem =
  | { kind: 'started'; at: string; runtime: Neutral }
  | { kind: 'finished'; at: string; ok: boolean; status: Neutral; durationMs?: number }
  | { kind: 'gesture'; at: string; text: Neutral; failed: boolean }
  | { kind: 'message'; at: string; lines: Neutral[]; cut: boolean };

export interface AgentLane {
  id: Neutral; name: Neutral; role?: Neutral; runtime?: Neutral;
  /** From the run's events: started and not finished → running; finished → done or failed; nothing yet → pending. */
  state: 'running' | 'pending' | 'done' | 'failed';
  /** When its current turn began (running) — ISO. */
  since?: string;
  /** Its last turn's duration (done or failed). */
  durationMs?: number;
  items: AgentItem[];
}

export interface AgentViewModel {
  lanes: AgentLane[];
  /** The run shown: its short id and whether its process is known alive (a running lane of a dead run is `?`). */
  run?: { short: Neutral; live: boolean };
  /** The journal reached its size cap (this many bytes): what came after is not recorded. */
  capped?: number;
  /** Older lines exist that were not read (the journal's tail only). */
  cut?: boolean;
}

/** `top`: the first body line on screen; `maxTop`: the last one that fills the screen (set by `fitAgentView`). */
export interface AgentViewState { at: number; top: number; maxTop: number; follow: boolean }

/** At most this many items per agent (the oldest go first). A message is already bounded at the source (16 000 characters). */
export const MAX_ITEMS = 2000;
/** From this width the agents' column is shown. */
export const LIST_COLUMNS = 70;

const PREFERRED = ['planner', 'implementer', 'challenger'];

/** The squad's order on screen and for the digits: Archi, Bino, Pipo, then the extra judges as configured (digits 1–9). */
export function agentOrder(ids: readonly string[]): string[] {
  const known = [...new Set(ids)];
  return [...PREFERRED.filter((id) => known.includes(id)), ...known.filter((id) => !PREFERRED.includes(id))];
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const tsOf = (e: Record<string, unknown>): string => (typeof e.ts === 'string' ? e.ts : '');

/**
 * The lanes of a run, from its events (any order of files; merged by time, stable) and its activity journal. Builds
 * the neutral model: the one place a string from the store is neutralised for this view.
 */
export function agentLanes(order: readonly string[], events: readonly Record<string, unknown>[], activity: readonly Record<string, unknown>[], squad: readonly { agent?: string; role?: string; runtime?: string }[] = []): AgentLane[] {
  const lanes = new Map<string, AgentLane>();
  for (const id of order) {
    const m = squad.find((x) => x.agent === id);
    lanes.set(id, { id: n(id), name: agentName(id), ...(m?.role ? { role: n(m.role) } : {}), ...(m?.runtime ? { runtime: n(m.runtime) } : {}), state: 'pending', items: [] });
  }
  const own = (e: Record<string, unknown>): boolean => e.type === 'agent.started' || e.type === 'agent.finished';
  const all = [...events.filter(own), ...activity.filter((e) => e.type === 'agent.gesture' || e.type === 'agent.message')]
    .map((e, i) => ({ e, i, at: tsOf(e) }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.i - b.i));
  for (const { e, at } of all) {
    const lane = lanes.get(str(e.agent) ?? '');
    if (!lane) continue;
    const push = (item: AgentItem): void => { lane.items.push(item); if (lane.items.length > MAX_ITEMS) lane.items.splice(0, lane.items.length - MAX_ITEMS); };
    switch (e.type) {
      case 'agent.started':
        lane.state = 'running'; lane.since = at; delete lane.durationMs;
        push({ kind: 'started', at, runtime: n(str(e.label) ?? str(e.runtime) ?? '?') });
        break;
      case 'agent.finished': {
        const ok = e.status === 'completed';
        lane.state = ok ? 'done' : 'failed'; delete lane.since;
        const ms = typeof e.durationMs === 'number' && Number.isFinite(e.durationMs) ? e.durationMs : undefined;
        if (ms !== undefined) lane.durationMs = ms;
        push({ kind: 'finished', at, ok, status: n(str(e.status) ?? '?'), ...(ms !== undefined ? { durationMs: ms } : {}) });
        break;
      }
      case 'agent.gesture': push({ kind: 'gesture', at, text: gesturePhrase(e), failed: e.ok === false }); break;
      case 'agent.message': {
        const lines = neutralize(str(e.text) ?? '').text.split('\n').map((l) => expandTabs(l) as Neutral);
        while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop();
        push({ kind: 'message', at, lines, cut: e.cut === true });
        break;
      }
    }
  }
  return [...lanes.values()];
}

// ---- the keys -----------------------------------------------------------------------------------------------------

/** The view opened on agent `at` (an index into the lanes), following the end. */
export const openAgentView = (at: number): AgentViewState => ({ at, top: Number.MAX_SAFE_INTEGER, maxTop: Number.MAX_SAFE_INTEGER, follow: true });

const PAGE = 10;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** One key: the next state, or `close` (back to the main view). `lanes`: how many agents there are. Pure. */
export function agentViewStep(v: AgentViewState, key: Key, lanes: number): { v: AgentViewState; close?: true } {
  const scroll = (top: number): { v: AgentViewState } => {
    const next = clamp(top, 0, v.maxTop);
    return { v: { ...v, top: next, follow: v.follow && next >= v.maxTop } };
  };
  const from = Math.min(v.top, v.maxTop);
  switch (key.name) {
    case 'esc': return { v, close: true };
    case 'tab': case 'backtab': return lanes > 1 ? { v: openAgentView((v.at + (key.name === 'tab' ? 1 : lanes - 1)) % lanes) } : { v };
    case 'down': return scroll(from + 1);
    case 'up': return scroll(from - 1);
    case 'pagedown': return scroll(from + PAGE);
    case 'pageup': return scroll(from - PAGE);
    case 'home': return scroll(0);
    case 'end': return scroll(v.maxTop);
    case 'char': break;
    default: return { v };
  }
  const ch = key.ch;
  if (ch === 'q' || ch === 'Q' || ch === '0') return { v, close: true };
  if (/^[1-9]$/.test(ch)) { const i = Number(ch) - 1; return i < lanes && i !== v.at ? { v: openAgentView(i) } : { v }; }
  switch (ch) {
    case 'f': case 'F': return { v: v.follow ? { ...v, follow: false, top: from } : { ...v, follow: true, top: v.maxTop } };
    case 'j': case 'J': return scroll(from + 1);
    case 'k': case 'K': return scroll(from - 1);
    case 'g': return scroll(0);
    case 'G': return scroll(v.maxTop);
    default: return { v };
  }
}

/** The keys of one input chunk, in order; a close ends the chunk. */
export function agentViewKey(v: AgentViewState, chunk: KeyChunk, lanes: number): { v: AgentViewState; close?: true } {
  let cur = v;
  for (const key of chunk.keys) {
    const r = agentViewStep(cur, key, lanes);
    if (r.close) return { v: cur, close: true };
    cur = r.v;
  }
  return { v: cur };
}

// ---- geometry -----------------------------------------------------------------------------------------------------

interface Geometry { listW: number; bodyW: number; rows: number }
function geometryOf(caps: Caps, height: number): Geometry {
  const rows = Math.max(1, height - 2);
  if (caps.columns < LIST_COLUMNS) return { listW: 0, bodyW: caps.columns, rows };
  const listW = Math.min(26, Math.max(18, Math.floor(caps.columns * 0.24)));
  return { listW, bodyW: caps.columns - listW - 3, rows };
}

/** The state with `maxTop` measured for this model and screen; following, `top` is the end. Call after keys, polls, resizes. */
export function fitAgentView(v: AgentViewState, m: AgentViewModel, caps: Caps, height: number): AgentViewState {
  const at = m.lanes.length === 0 ? 0 : clamp(v.at, 0, m.lanes.length - 1);
  const g = geometryOf(caps, height);
  const lane = m.lanes[at];
  const total = lane ? bodyLines(lane, m, g.bodyW, caps).length : 0;
  const maxTop = Math.max(0, total - (g.rows - draftRows(lane, caps, g).length));
  const top = v.follow ? maxTop : clamp(v.top, 0, maxTop);
  return at === v.at && top === v.top && maxTop === v.maxTop ? v : { ...v, at, top, maxTop };
}

// ---- rendering ----------------------------------------------------------------------------------------------------

const fold = (s: string, caps: Caps): string => (caps.charset === 'utf8' ? s : s.replaceAll('—', '-').replaceAll('·', '-').replaceAll('…', '...').replaceAll('“', '"').replaceAll('”', '"').replaceAll('«', '"').replaceAll('»', '"'));

function laneState(lane: AgentLane, m: AgentViewModel): { state: StateName; word: string } {
  switch (lane.state) {
    case 'running': return m.run?.live === false ? { state: 'unknown', word: t('dashboard.status.notRunning') } : { state: 'running', word: t('agentView.state.working') };
    case 'done': return { state: 'done', word: t('agentView.state.done') };
    case 'failed': return { state: 'failed', word: t('agentView.state.failed') };
    default: return { state: 'pending', word: t('agentView.state.waiting') };
  }
}

const draftShown = (lane: AgentLane): boolean => lane.items.some((i) => i.kind === 'message');

/** The lines of an agent's body at `width` (time column, then the text; a message wrapped under it). */
function bodyLines(lane: AgentLane, m: AgentViewModel, width: number, caps: Caps): string[] {
  const out: string[] = [];
  const muted = (s: string): string => paint('muted', s, caps);
  /** One of Taskquoin's own sentences, word-wrapped (never cut: a cut sentence says less than it should). */
  const say = (text: string, token: Parameters<typeof paint>[0], indent = ''): void => { for (const l of wrap(fold(text, caps), Math.max(1, width - indent.length))) out.push(paint(token, indent + l, caps)); };
  const timed = (at: string, text: string, token?: Parameters<typeof paint>[0]): void => {
    const lead = `${clock(at)}  `;
    const room = Math.max(1, width - displayWidth(lead));
    const shown = cutNeutral(text as Neutral, room, { ascii: caps.charset !== 'utf8' });
    out.push(muted(lead) + (token ? paint(token, shown, caps) : shown));
  };
  if (m.cut) say(t('agentView.older'), 'muted');
  if (lane.items.length === 0) say(t('agentView.empty'), 'muted');
  for (const item of lane.items) {
    switch (item.kind) {
      case 'started': timed(item.at, `${glyph('running', caps)} ${fold(t('agentView.started', { runtime: item.runtime }), caps)}`, 'cyan'); break;
      case 'finished': {
        const took = item.durationMs !== undefined ? ` ${mark('sep', caps)} ${duration(item.durationMs)}` : '';
        timed(item.at, `${glyph(item.ok ? 'done' : 'failed', caps)} ${fold(item.ok ? t('agentView.finished') : t('agentView.finishedFailed', { status: item.status }), caps)}${took}`, item.ok ? 'green' : 'red');
        break;
      }
      case 'gesture': timed(item.at, fold(item.text, caps), item.failed ? 'red' : undefined); break;
      case 'message': {
        timed(item.at, fold(t('agentView.wrote'), caps));
        for (const line of item.lines) for (const r of wrapRows(line, Math.max(1, width - 2))) out.push(`  ${r}`);
        if (item.cut) say(t('activity.messageCut'), 'muted', '  ');
        break;
      }
    }
  }
  if (m.capped !== undefined) say(t('activity.capped', { size: `${Math.round(m.capped / 1048576)} MiB` }), 'amber');
  return out;
}

function header(lane: AgentLane | undefined, m: AgentViewModel, caps: Caps, now: number): string {
  const bar = caps.charset === 'utf8' ? ' │ ' : ' | ';
  const sep = ` ${mark('sep', caps)} `;
  const parts: { text: string; plain: string }[] = [];
  if (lane) {
    const who = [lane.name, lane.role, lane.runtime].filter((x): x is Neutral => x !== undefined && x !== '').join(sep);
    parts.push({ text: bold(who, caps), plain: who });
  }
  if (m.run) { const r = t('dashboard.top.run', { short: m.run.short }); parts.push({ text: r, plain: r }); }
  if (lane) {
    const st = laneState(lane, m);
    const since = lane.since ? Date.parse(lane.since) : NaN;
    const time = st.state === 'running' && Number.isFinite(since) ? sep + duration(Math.max(0, now - since)) : st.state !== 'pending' && st.state !== 'running' && lane.durationMs !== undefined ? sep + duration(lane.durationMs) : '';
    const word = fold(`${st.word}${time}`, caps);
    parts.push({ text: `${paint(stateToken(st.state), glyph(st.state, caps), caps)} ${paint(stateToken(st.state), word, caps)}`, plain: `${glyph(st.state, caps)} ${word}` });
  }
  const lead = ` ${brandMark(caps)}`;
  let line = lead, w = displayWidth(lead);
  for (const p of parts) {
    const pw = displayWidth(bar) + displayWidth(p.plain);
    if (w + pw <= caps.columns) { line += paint('muted', bar, caps) + p.text; w += pw; continue; }
    const room = caps.columns - w - displayWidth(bar);
    if (room >= 4) line += paint('muted', bar, caps) + cutNeutral(p.plain as Neutral, room, { ascii: caps.charset !== 'utf8' });
    break;
  }
  return line;
}

function listColumn(m: AgentViewModel, at: number, width: number, rows: number, caps: Caps): string[] {
  const out: string[] = [paint('muted', cut(fold(t('agentView.agents'), caps), width, ellipsis(caps)), caps)];
  const first = Math.max(0, at - Math.max(0, rows - 2));
  m.lanes.slice(first, first + rows - 1).forEach((lane, offset) => {
    const i = first + offset;
    const st = laneState(lane, m);
    const lead = `${i === at ? mark('cursor', caps) : ' '} ${i < 9 ? i + 1 : ' '} `;
    const plain = `${lead}${glyph(st.state, caps)} ${lane.name}  ${fold(st.word, caps)}`;
    const shown = cutNeutral(plain as Neutral, width, { ascii: caps.charset !== 'utf8' });
    // painted when the row fits; a cut row is shown plain — the glyph comes before the name, so the cut keeps it
    out.push(shown === plain ? `${lead}${paint(stateToken(st.state), glyph(st.state, caps), caps)} ${i === at ? bold(lane.name, caps) : lane.name}  ${paint('muted', fold(st.word, caps), caps)}` : shown);
  });
  return out.slice(0, rows);
}

function draftRows(lane: AgentLane | undefined, caps: Caps, g: Geometry): string[] {
  return lane && draftShown(lane) && g.rows > 1
    ? wrap(fold(t('activity.draft'), caps), g.bodyW).slice(0, g.rows - 1).map((line) => paint('amber', line, caps))
    : [];
}

/** The view: exactly `height` lines, each within `caps.columns`; everything shown is already neutral. */
export function renderAgentView(m: AgentViewModel, v: AgentViewState, caps: Caps, height: number, now: number): string[] {
  const g = geometryOf(caps, height);
  const at = m.lanes.length === 0 ? 0 : clamp(v.at, 0, m.lanes.length - 1);
  const lane = m.lanes[at];
  const body = lane ? bodyLines(lane, m, g.bodyW, caps) : wrap(fold(t('agentView.noRun'), caps), g.bodyW).map((l) => paint('muted', l, caps));
  const draft = draftRows(lane, caps, g);
  const visibleRows = g.rows - draft.length;
  const maxTop = Math.max(0, body.length - visibleRows);
  const top = v.follow ? maxTop : clamp(v.top, 0, maxTop);
  const shown = [...draft, ...body.slice(top, top + visibleRows)];
  const mid: string[] = [];
  if (g.listW > 0) {
    const list = listColumn(m, at, g.listW, g.rows, caps);
    const bar = paint('muted', caps.charset === 'utf8' ? '│' : '|', caps);
    for (let i = 0; i < g.rows; i++) mid.push(`${pad(list[i] ?? '', g.listW)} ${bar} ${shown[i] ?? ''}`);
  } else for (let i = 0; i < g.rows; i++) mid.push(shown[i] ?? '');
  const right = v.follow ? `${glyph('running', caps)} ${t('agentView.following')}` : body.length > visibleRows ? `${Math.min(body.length, top + visibleRows)}/${body.length}` : t('dashboard.frame.readOnly');
  const lines = [header(lane, m, caps, now), ...mid, renderFooter(barKeys('agent', caps), fold(right, caps), caps, v.follow ? 'cyan' : 'muted')];
  const out: string[] = [];
  for (let i = 0; i < height; i++) out.push(clip(lines[i] ?? '', caps.columns));
  return out;
}
