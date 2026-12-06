/**
 * The agents' work, live, in the MAIN view (novice UX wave 3a): under the run's step lines, what each agent does —
 * one dimmed, indented line per gesture (`Archi › reads composer.json`), a line per whole message, and real counts
 * when its turn ends. Appended lines only: it works with TERM=dumb and in a pipe, where nothing is ever redrawn.
 *
 * Under 70 columns the gestures are grouped into one summary at the end of the turn.
 *
 * Messages: in a terminal the main view says that a message was written and how long it is (the per-agent view shows
 * it whole); in a pipe or with TERM=dumb, where there is no other view, the message is printed whole, once complete.
 * Either way a live message is a DRAFT and is labelled so: what a human approves is the final artifact.
 *
 * Every string of an event was neutralised by the runtime adapter (at the source); it is neutralised again here
 * (idempotent), because an event may also be read back from the run journal, a file. No escape sequence is ever built
 * from content: colour comes from tokens only, after the text is cut. Pure: no I/O, no clock.
 */
import { t, tn } from '../../i18n/index.ts';
import type { Caps } from '../caps.ts';
import { n, neutralize, type Neutral } from '../neutral.ts';
import { cut, expandTabs, wrap } from '../text.ts';
import { ellipsis, mark, paint } from '../tokens.ts';
import { mascotOf } from './mascots.ts';
import { timelineLine } from './timeline.ts';

export type GestureKind = 'read' | 'write' | 'run' | 'search' | 'other';
const KINDS: readonly GestureKind[] = ['read', 'write', 'run', 'search', 'other'];
/** Below this many columns the gestures are grouped into counts. */
export const NARROW_COLUMNS = 70;
/** Lines of one message printed whole in a pipe; the rest is counted (the artifact itself is read with `taskquoin show`). */
export const MAX_MESSAGE_LINES = 400;
const INDENT = '     ';
const MASCOT = { archi: 'Archi', bino: 'Bino', pipo: 'Pipo' } as const;
const STANDARD = new Set(['planner', 'implementer', 'challenger']);

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const kindOf = (v: unknown): GestureKind => (KINDS.includes(v as GestureKind) ? v as GestureKind : 'other');

/** The name on the desk: Archi, Bino, Pipo; an extra judge is `Pipo · <its id>`. The id comes from the config: neutralised. */
export function agentName(id: string): Neutral {
  return (STANDARD.has(id) ? MASCOT[mascotOf(id)] : `${MASCOT[mascotOf(id)]} ${String.fromCharCode(0xb7)} ${n(id)}`) as Neutral;
}

/** A gesture in words: `reads composer.json`, `runs npm test`, `searches "Dockerfile"`; a failure says so. */
export function gesturePhrase(e: Record<string, unknown>): Neutral {
  const tool = kindOf(e.tool); const raw = str(e.target);
  const target = raw !== undefined ? n(raw) : undefined;
  let text: string;
  switch (tool) {
    case 'read': text = target !== undefined ? t('activity.read', { target }) : t('activity.readNone'); break;
    case 'write': text = target !== undefined ? t('activity.write', { target }) : t('activity.writeNone'); break;
    case 'run': text = target !== undefined ? t('activity.run', { target }) : t('activity.runNone'); break;
    case 'search': text = target !== undefined ? t('activity.search', { target }) : t('activity.searchNone'); break;
    default: text = t('activity.other', { name: n(str(e.name) ?? '?') });
  }
  return (e.ok === false ? t('activity.failed', { gesture: text }) : text) as Neutral;
}

/** What one agent did in its turn so far. `read` counts distinct files; the others count calls. */
export interface TurnCounts { read: number; write: number; run: number; search: number; other: number; messages: number; failed: number; marked: number }
interface Turn { counts: TurnCounts; files: Set<string> }
const newTurn = (): Turn => ({ counts: { read: 0, write: 0, run: 0, search: 0, other: 0, messages: 0, failed: 0, marked: 0 }, files: new Set() });

/** `14 files read · 2 commands run · 1 message`, only what is above zero; '' when the agent did nothing that was seen. */
export function countsLine(c: TurnCounts, caps: Caps): string {
  const parts: string[] = [];
  if (c.read) parts.push(tn('activity.count.read', c.read));
  if (c.write) parts.push(tn('activity.count.write', c.write));
  if (c.run) parts.push(tn('activity.count.run', c.run));
  if (c.search) parts.push(tn('activity.count.search', c.search));
  if (c.other) parts.push(tn('activity.count.other', c.other));
  if (c.messages) parts.push(tn('activity.count.message', c.messages));
  if (c.failed) parts.push(tn('activity.count.failed', c.failed));
  if (c.marked) parts.push(tn('dashboard.events.marked', c.marked));
  return parts.join(` ${mark('sep', caps)} `);
}

export interface ActivityPrinter {
  /** The lines to append for one event of the run, in order: its step line (if it has one) and the activity lines. */
  lines(event: Record<string, unknown>, caps: Caps): string[];
  /** The counts of an agent's current (or last) turn. */
  counts(agent: string): TurnCounts | undefined;
}

/** `messages`: `summary` where another view shows a message whole (a terminal), `full` where none does (a pipe, TERM=dumb). */
export function activityPrinter(o: { messages: 'summary' | 'full' }): ActivityPrinter {
  const turns = new Map<string, Turn>();
  let draftTold = false;
  const dim = (text: string, caps: Caps): string => paint('muted', caps.interactive ? cut(text, Math.max(1, caps.columns), ellipsis(caps)) : text, caps);
  const who = (agent: string, caps: Caps): string => `${INDENT}${agentName(agent)} ${caps.charset === 'utf8' ? String.fromCharCode(0x203a) : '>'} `;
  const narrow = (caps: Caps): boolean => caps.interactive && caps.columns < NARROW_COLUMNS;
  const draft = (caps: Caps): string[] => {
    const label = t('activity.draft');
    const text = caps.charset === 'utf8' ? label : label.replaceAll(String.fromCharCode(0x2014), '-');
    return caps.interactive ? wrap(text, Math.max(10, caps.columns - INDENT.length)).map(l => paint('amber', INDENT + l, caps)) : [INDENT + text];
  };

  return {
    counts: (agent) => turns.get(agent)?.counts,
    lines(e, caps) {
      const type = str(e.type) ?? ''; const agent = str(e.agent);
      const step = (): string[] => { const l = timelineLine(e, caps); return l !== undefined ? [l] : []; };
      if (agent === undefined || !type.startsWith('agent.')) return step();
      if (type === 'agent.started') { turns.set(agent, newTurn()); return step(); }
      let turn = turns.get(agent);
      if (!turn) { turn = newTurn(); turns.set(agent, turn); } // a turn whose start was not seen (a resumed console)
      const c = turn.counts;
      if (typeof e.marked === 'number' && e.marked > 0 && e.followUp !== true) c.marked += e.marked;

      if (type === 'agent.gesture') {
        const tool = kindOf(e.tool);
        if (e.ok === false) c.failed++;
        if (e.followUp !== true) {
          const target = str(e.target);
          if (tool !== 'read') c[tool]++;
          else if (target !== undefined && !turn.files.has(target)) { turn.files.add(target); c.read++; }
        }
        return narrow(caps) ? [] : [dim(who(agent, caps) + gesturePhrase(e), caps)];
      }
      if (type === 'agent.message') {
        const text = neutralize(str(e.text) ?? '').text;
        const body = text.split('\n'); while (body.length && body[body.length - 1]!.trim() === '') body.pop();
        c.messages++;
        const out = [dim(who(agent, caps) + tn('activity.message', body.length), caps)];
        // the notice once: each message already says `(draft)`, and a notice per message is noise
        if (!draftTold) { draftTold = true; out.push(...draft(caps)); }
        if (o.messages === 'summary') return out;
        const inner = INDENT + '  ';
        const shown = body.slice(0, MAX_MESSAGE_LINES).map(l => expandTabs(l));
        for (const l of shown) for (const w of (caps.interactive ? wrap(l, Math.max(10, caps.columns - inner.length)) : [l])) out.push(inner + w);
        if (body.length > shown.length) out.push(inner + tn('activity.moreLines', body.length - shown.length));
        if (e.cut === true) out.push(inner + t('activity.messageCut'));
        return out;
      }
      if (type === 'agent.finished') {
        const out = step();
        const sum = countsLine(c, caps);
        // the counts are never cut: in a terminal they wrap (a count that is cut would be a wrong count)
        if (sum !== '') {
          const text = `${agentName(agent)} ${mark('sep', caps)} ${sum}`;
          for (const l of (caps.interactive ? wrap(text, Math.max(10, caps.columns - INDENT.length)) : [text])) out.push(paint('muted', INDENT + l, caps));
        }
        return out;
      }
      return step();
    },
  };
}

/**
 * Lines written at most once per `intervalMs` (the console redraws its squad block around every write: a burst of
 * gestures becomes one write, so at most one redraw per interval). `urgent` lines (a step line) go out at once, after
 * whatever was waiting, so the order of the lines is the order of the events.
 */
export function lineBatcher(write: (lines: string[]) => void, o: { intervalMs?: number; now?: () => number; setTimeout?: (f: () => void, ms: number) => unknown; clearTimeout?: (h: unknown) => void } = {}) {
  const interval = o.intervalMs ?? 100; const now = o.now ?? Date.now;
  const later = o.setTimeout ?? ((f: () => void, ms: number): unknown => { const h = setTimeout(f, ms); h.unref?.(); return h; });
  const cancel = o.clearTimeout ?? ((h: unknown): void => { clearTimeout(h as NodeJS.Timeout); });
  let waiting: string[] = []; let timer: unknown; let last = -Infinity;
  const flush = (): void => {
    if (timer !== undefined) { cancel(timer); timer = undefined; }
    if (waiting.length === 0) return;
    const lines = waiting; waiting = []; last = now();
    write(lines);
  };
  return {
    push(lines: string[], urgent = false): void {
      if (lines.length === 0) return;
      waiting.push(...lines);
      if (urgent || now() - last >= interval) { flush(); return; }
      if (timer === undefined) timer = later(flush, Math.max(1, interval - (now() - last)));
    },
    flush,
  };
}
