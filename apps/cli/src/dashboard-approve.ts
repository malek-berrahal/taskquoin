/**
 * The dashboard's approval form (ADR-0020, approve by reading; skill rule 1). No key approves: the form only collects
 * what the human does and hands it, once, to the existing `approve` path — the whole pending hash goes to `--expect`,
 * the name is recorded as `<name> (via taskquoin dashboard)`.
 *  - The gate's artifact must have been read TO THE END in this dashboard's viewer, bound to the hash that waits now
 *    (`readMark`): else the form says so (`unread`, or `changed` when it was read for another hash) and `d` opens it.
 *  - The plan: a choice whose first option, "Later", has no effect; "Approve the plan" + an Enter that came alone.
 *    The commit: the code word derived from the hash (code-word.ts), or 12 to 64 characters that begin it, typed, then
 *    an Enter that came alone.
 *  - Nothing typed before the form is on screen counts: `typeAhead()` drops it, `key()` before `open()` too, and so
 *    does every chunk received in the first `SETTLE_MS` after a step that takes keys was shown.
 *  - Each `key(chunk)` is one input event. Only a chunk holding a single Enter, at least `GAP_MS` after the chunk
 *    before it, submits; a paste or a chunk of several keys (type-ahead, an unbracketed paste) never submits; Esc + Enter
 *    in one chunk cancels.
 *  - The binding is read again when the form opens, when a step starts and after the last keystroke (the submitting
 *    Enter): absent, another gate or another hash refuses (`stale`), and so does a reading bound to another hash.
 *  - Esc and Ctrl+C cancel while something is being typed or chosen; after `sent` they only close the view (an
 *    approval may already be recorded: the screen never says "nothing was approved" then).
 * The name is trimmed and capped at 64 characters, never starts with `/` or `-`, kept in memory by the caller (`onName`), never read from the OS.
 *
 * The approval itself is the existing CLI path, in its own process (spec §6): `spawnApprove` starts
 * `taskquoin approve <run> <gate> --expect=<hash> --as="<name> (via taskquoin dashboard)"` detached, its output in a
 * private log file (never a pipe: quitting the dashboard must not kill the run with EPIPE). Whether it approved is
 * what the control store records (`approvalRecorded`), never its exit code.
 */
import type { ReadMark } from './approve-reading.ts';
import { spawn as nodeSpawn } from 'node:child_process';
import { closeSync, fstatSync, mkdtempSync, openSync, readSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunState, RunView } from '@taskquoin/application';
import type { Caps } from './tui/caps.ts';
import { keyDecoder, type Key } from './tui/keys.ts';
import { neutralize } from './tui/neutral.ts';
import { renderApprovalCenter, type Outcome } from './tui/components/approval-center.ts';
import { matchesGesture } from './code-word.ts';

export type Gate = 'plan' | 'commit';
/** What the store says the run waits for, read now. `at`: when it started waiting (the last history entry). */
export interface Pending { gate: Gate; binding: string; at?: string }
export type Shown = { binding: string; at: string };
/**
 * `unread`: the artifact was not read to the end here for the hash that waits (`changed`: it was, for another hash);
 * `choice`: the plan, read — `at` is the highlighted option (0 Later, 1 Approve the plan); `hash`: the commit's code
 * word (or the beginning of the hash) being typed.
 */
export type FormStep = { step: 'not-waiting' } | { step: 'name'; text: string; error?: 'slash' | 'dash' | 'controls' }
  | { step: 'unread'; changed?: boolean }
  | { step: 'choice'; shown: Shown; at: number; changed?: boolean }
  | { step: 'hash'; shown: Shown; text: string; error?: 'mismatch' | 'controls' | 'enterAlone'; changed?: boolean }
  | { step: 'stale'; shown: Shown; now?: Pending } | { step: 'cancelled' } | { step: 'sent'; shown: Shown; as: string };
/** What the centre shows around the form: the run (neutral), its request, what was read this session, the risks in force, how many runs wait. */
export interface CenterContext { view: RunView; request: string; read: Set<string>; acceptedRisks: string[]; waiting: number }

export const VIA_DASHBOARD = ' (via taskquoin dashboard)';
export const NAME_MAX = 64;
/** The shortest beginning of the hash accepted, and the longest text the word field holds (a whole sha256). */
export const HASH_LEN = 12;
export const FIELD_MAX = 64;
/** Chunks received this soon after a step that takes keys was shown were typed before it: dropped. */
export const SETTLE_MS = 60;
/** An Enter validates only when the chunk before it is at least this old (never the Enter of a paste or of type-ahead). */
export const GAP_MS = 50;

const PASTE_START = '\x1b[200~', PASTE_END = '\x1b[201~';
const chars = (s: string): string[] => [...s];
/** The name as recorded: trimmed, at most 64 characters (code points). */
export const cleanName = (s: string): string => chars(s.trim()).slice(0, NAME_MAX).join('').trim();

export interface ApprovalForm {
  open(): void;
  typeAhead(chunk: string): void;
  key(chunk: string): Promise<void>;
  refresh(): void;
  state(): FormStep;
  /** The approver this form records (undefined until the name step is done). */
  approver(): string | undefined;
  render(caps: Caps, height?: number, outcome?: Outcome): string[];
}

export function approvalForm(o: {
  runId: string; gate: Gate; approver?: string;
  pending: () => Pending | undefined;
  /** The hash the gate's artifact was read TO THE END for, in this session's viewer (undefined: not read). */
  readMark?: () => string | undefined;
  approve: (runId: string, gate: Gate, expect: string, as: string) => unknown;
  onName?: (name: string) => void;
  context: () => CenterContext;
  now?: () => Date;
  /** Milliseconds, for the key guards (when a step was shown, how far apart two chunks came). */
  clock?: () => number;
}): ApprovalForm {
  const now = o.now ?? ((): Date => new Date());
  const clock = o.clock ?? ((): number => performance.now());
  const decoder = keyDecoder();
  let opened = false;
  let step: FormStep = { step: 'not-waiting' };
  // A name the session kept: only one that could have been typed (no control, bidi or invisible character); else asked again.
  const given = o.approver !== undefined && neutralize(o.approver, { singleLine: true }).marked === 0 ? cleanName(o.approver) : '';
  let name = given !== '' && !given.startsWith('/') && !given.startsWith('-') ? given : undefined;
  let reReadAt: string | undefined;
  let sentOnce = false;
  let dropPaste = false; // a bracketed paste begun before the form was on screen: its end is dropped too
  let shownAt = -Infinity, lastChunk = -Infinity; // the guards' clock: when the step that takes keys was shown, the last chunk

  const same = (p: Pending | undefined, shown: Shown): boolean => p !== undefined && p.gate === o.gate && p.binding === shown.binding;
  /** The step after the name, from a binding read now: read to the end for this hash, else `unread`. */
  const gateStep = (): FormStep => {
    const p = o.pending();
    reReadAt = now().toISOString();
    if (!p || p.gate !== o.gate) return { step: 'not-waiting' };
    const mark = o.readMark?.();
    if (mark !== p.binding) return { step: 'unread', ...(mark !== undefined ? { changed: true } : {}) };
    shownAt = clock();
    const shown = { binding: p.binding, at: reReadAt };
    return o.gate === 'plan' ? { step: 'choice', shown, at: 0 } : { step: 'hash', shown, text: '' };
  };
  /** After the last keystroke: what waits now must be what was read and shown, or nothing is sent. */
  const submit = (shown: Shown, expect: string): FormStep | undefined => {
    const p = o.pending();
    reReadAt = now().toISOString();
    if (!same(p, shown) || o.readMark?.() !== p!.binding) return { step: 'stale', shown, ...(p ? { now: p } : {}) };
    if (sentOnce || name === undefined) return undefined;
    sentOnce = true;
    const as = name + VIA_DASHBOARD;
    step = { step: 'sent', shown, as };
    handed = o.approve(o.runId, o.gate, expect, as);
    return step;
  };

  const nameKey = (s: Extract<FormStep, { step: 'name' }>, k: Key, alone: boolean): FormStep => {
    const { error: _e, ...plain } = s;
    // the field never starts with a space and holds at most 64 characters: what is kept is what is recorded
    const append = (text: string): FormStep => ({ ...plain, text: chars((s.text + text).trimStart()).slice(0, NAME_MAX).join('') });
    switch (k.name) {
      case 'char': return append(k.ch);
      case 'paste': {
        if (dropPaste) { dropPaste = false; return s; }
        if (neutralize(k.text, { singleLine: true }).marked > 0) return { ...plain, error: 'controls' };
        return append(k.text);
      }
      case 'backspace': return { ...plain, text: chars(s.text).slice(0, -1).join('') };
      case 'unknown': return k.seq.startsWith('\x1b') ? s : { ...plain, error: 'controls' };
      case 'enter': {
        if (!alone) return s; // an Enter inside a chunk of several keys never submits
        const typed = cleanName(s.text);
        if (typed === '') return { step: 'cancelled' };
        if (typed.startsWith('/')) return { step: 'name', text: '', error: 'slash' };
        if (typed.startsWith('-')) return { step: 'name', text: '', error: 'dash' }; // never read as an option by taskquoin approve
        name = typed;
        o.onName?.(typed);
        return gateStep();
      }
      default: return s;
    }
  };

  let handed: unknown; // what approve() returned, awaited by key() once the state is `sent`
  const hashKey = (s: Extract<FormStep, { step: 'hash' }>, k: Key, alone: boolean): FormStep => {
    const { error: _e, ...plain } = s;
    const append = (text: string): FormStep => ({ ...plain, text: chars(s.text + text).slice(0, FIELD_MAX).join('') });
    switch (k.name) {
      case 'char': return append(k.ch);
      case 'paste': {
        if (dropPaste) { dropPaste = false; return s; }
        const text = k.text.replace(/[\r\n]/g, '').trim();
        if (neutralize(text, { singleLine: true }).marked > 0) return { ...plain, error: 'controls' };
        return append(text);
      }
      case 'backspace': return { ...plain, text: chars(s.text).slice(0, -1).join('') };
      case 'unknown': return k.seq.startsWith('\x1b') ? s : { ...plain, error: 'controls' };
      case 'enter': {
        if (!alone) return s.text.trim() === '' ? s : { ...plain, error: 'enterAlone' }; // the Enter of a paste or of type-ahead
        if (s.text.trim() === '') return { step: 'cancelled' };
        // the word of the hash that waits, or 12 to 64 characters that begin it; checked against the hash re-read now
        const p = o.pending();
        const expect = p && same(p, s.shown) ? matchesGesture(s.text, p.binding) : undefined;
        if (p && same(p, s.shown) && expect === undefined) return { ...plain, text: '', error: 'mismatch' };
        return submit(s.shown, expect ?? s.shown.binding) ?? s;
      }
      default: return s;
    }
  };

  const choiceKey = (s: Extract<FormStep, { step: 'choice' }>, k: Key, alone: boolean): FormStep => {
    switch (k.name) {
      case 'up': case 'down': return { ...s, at: s.at === 0 ? 1 : 0 };
      case 'char':
        if (k.ch === 'k' || k.ch === 'j') return { ...s, at: s.at === 0 ? 1 : 0 };
        if (k.ch === '1' || k.ch === '2') return { ...s, at: Number(k.ch) - 1 }; // a digit moves, it never validates
        return s;
      case 'enter':
        if (!alone) return s;
        if (s.at !== 1) return { step: 'cancelled' }; // "Later", the default: nothing
        return submit(s.shown, s.shown.binding) ?? s;
      default: return s;
    }
  };

  /** Dropped. The decoder still reads it, so a bracketed paste it began is known, and dropped whole when it ends. */
  const typeAhead = (chunk: string): void => {
    decoder.feed(chunk); decoder.flush();
    const start = chunk.lastIndexOf(PASTE_START), end = chunk.lastIndexOf(PASTE_END);
    if (start > end) dropPaste = true;
    else if (end >= 0) dropPaste = false;
  };

  return {
    open(): void {
      opened = true;
      const p = o.pending();
      reReadAt = now().toISOString();
      if (!p || p.gate !== o.gate) { step = { step: 'not-waiting' }; return; }
      const mark = o.readMark?.();
      if (mark !== p.binding) { step = { step: 'unread', ...(mark !== undefined ? { changed: true } : {}) }; return; }
      if (name === undefined) { shownAt = clock(); step = { step: 'name', text: '' }; return; }
      step = gateStep();
    },
    typeAhead,
    async key(chunk: string): Promise<void> {
      const at = clock(), gap = at - lastChunk;
      lastChunk = at;
      if (!opened || at - shownAt < SETTLE_MS) { typeAhead(chunk); return; } // typed before the step was on screen
      const keys = [...decoder.feed(chunk), ...decoder.flush()].flatMap((c) => c.keys);
      const alone = keys.length === 1 && gap >= GAP_MS;
      for (const k of keys) {
        const s = step;
        if (s.step !== 'name' && s.step !== 'hash' && s.step !== 'choice') return; // after the form: the caller closes the view, nothing is re-sent
        // Esc, Ctrl+C and the Enter of an Esc + Enter (one ESC CR) cancel: they never confirm
        if (k.name === 'esc' || k.name === 'ctrl-c' || (k.name === 'unknown' && /^\x1b[\r\n]$/.test(k.seq))) { step = { step: 'cancelled' }; return; }
        step = s.step === 'name' ? nameKey(s, k, alone) : s.step === 'hash' ? hashKey(s, k, alone) : choiceKey(s, k, alone);
      }
      // every state change above is synchronous; only what approve() returned is waited for
      if (handed !== undefined) { const h = handed; handed = undefined; await h; }
    },
    refresh(): void {
      if (step.step !== 'hash' && step.step !== 'choice') return;
      const p = o.pending();
      reReadAt = now().toISOString();
      step = { ...step, changed: !same(p, step.shown) || o.readMark?.() !== p!.binding };
    },
    state: (): FormStep => structuredClone(step),
    approver: (): string | undefined => name,
    render(caps: Caps, height = caps.rows, outcome?: Outcome): string[] {
      return renderApprovalCenter(step, { ...o.context(), gate: o.gate, ...(name !== undefined ? { approver: name } : {}), ...(reReadAt !== undefined ? { reReadAt } : {}), ...(outcome ? { outcome } : {}) }, caps, height);
    },
  };
}

// ---- the separate `taskquoin approve` process --------------------------------------------------------------------

export interface ApproveChild { pid: number; logPath: string; exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>; tail(maxBytes?: number): string }

/** The last bytes of a log, cut at a line start, each line neutralised (log profile, one line each). */
function tailOf(path: string, maxBytes: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size, len = Math.min(size, Math.max(0, maxBytes));
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    let lines = buf.toString('utf8').split(/\r?\n/);
    if (len < size) lines = lines.slice(1); // the first line was cut
    while (lines.length && lines.at(-1)!.trim() === '') lines.pop();
    return lines.map((l) => neutralize(l, { profile: 'log', singleLine: true }).text).join('\n');
  } catch { return ''; } finally { if (fd !== undefined) closeSync(fd); }
}

/**
 * Starts `taskquoin approve` in its own process: argv exactly `[entry, 'approve', runId, gate, '--expect=<expect>',
 * '--as=<as>']` (one element per option, so a value is never read as an option; no shell), detached, stdin ignored, stdout and stderr to `approve.log` (0600, `wx`) in a fresh 0700
 * directory; the descriptor is closed here once the child has it; `unref()` so the dashboard can quit while it runs.
 */
export function spawnApprove(o: { node: string; entry: string; cwd: string; env: NodeJS.ProcessEnv; runId: string; gate: Gate; expect: string; as: string; read?: ReadMark | undefined; spawn?: typeof nodeSpawn }): ApproveChild {
  const dir = mkdtempSync(join(tmpdir(), 'taskquoin-approve-'));
  const logPath = join(dir, 'approve.log');
  const fd = openSync(logPath, 'wx', 0o600);
  let child: ReturnType<typeof nodeSpawn>;
  try {
    child = (o.spawn ?? nodeSpawn)(o.node, [o.entry, 'approve', o.runId, o.gate, `--expect=${o.expect}`, `--as=${o.as}`],
      { cwd: o.cwd, detached: true, stdio: ['ignore', fd, fd], env: { ...o.env, NO_COLOR: '1', TASKQUOIN_NO_SETUP: '1', ...(o.read ? { TASKQUOIN_VIEW_APPROVAL: JSON.stringify(o.read) } : {}) } });
  } finally { closeSync(fd); }
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => { resolve({ code, signal }); });
    child.once('error', () => { resolve({ code: null, signal: null }); });
  });
  child.unref();
  if (child.pid === undefined) throw new Error('taskquoin approve could not be started');
  return { pid: child.pid, logPath, exited, tail: (maxBytes = 4096) => tailOf(logPath, maxBytes) };
}

type Approvals = Record<string, { approvedBy?: unknown; binding?: unknown; at?: unknown } | undefined>;

/** The approval the store holds for this send, when there is one: its time. Records already there before (`before`) do not count. */
export function approvalRecord(state: RunState | undefined, events: Record<string, unknown>[], sent: { gate: Gate; binding: string; as: string },
  before?: { state?: RunState; events: Record<string, unknown>[] }): { at?: string } | undefined {
  const node = sent.gate === 'plan' ? 'approve-plan' : 'approve-commit';
  const as = sent.as.trim();
  const byUs = (by: unknown): boolean => typeof by === 'string' && by.trim() === as;
  const match = (e: Record<string, unknown>): boolean => e.type === 'approval' && e.node === node && e.binding === sent.binding && byUs(e.approvedBy);
  const found = events.filter(match), old = before ? before.events.filter(match).length : 0;
  if (found.length > old) { const ts = found.at(-1)!.ts; return typeof ts === 'string' ? { at: ts } : {}; }
  const rec = (state?.approvals as Approvals | undefined)?.[node];
  if (!rec || rec.binding !== sent.binding || !byUs(rec.approvedBy)) return undefined;
  const prev = (before?.state?.approvals as Approvals | undefined)?.[node];
  if (prev && prev.binding === rec.binding && prev.approvedBy === rec.approvedBy && prev.at === rec.at) return undefined;
  return typeof rec.at === 'string' ? { at: rec.at } : {};
}

/** True when the store records this approval: an `approval` event for the gate's node, the binding and `approvedBy === as`, or `state.approvals[node]` with both. */
export function approvalRecorded(state: RunState | undefined, events: Record<string, unknown>[], sent: { gate: Gate; binding: string; as: string },
  before?: { state?: RunState; events: Record<string, unknown>[] }): boolean {
  return approvalRecord(state, events, sent, before) !== undefined;
}
