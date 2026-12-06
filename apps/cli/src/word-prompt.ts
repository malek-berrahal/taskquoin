/**
 * The two prompts that can approve, for `taskquoin approve` at a terminal (no readline in the way; ADR-0020): the code
 * word typed after the diff was read (`askWordLine`), and the plan's choice "Later · Approve the plan"
 * (`askConfirm`). Both read the keys themselves, in raw mode, with the guards of every approving prompt:
 *  - keys received in the first moment after the question was drawn were typed before it: they are dropped;
 *  - an Enter validates only when it came BY ITSELF: alone in its input chunk, and the chunk before it at least
 *    `GAP_MS` older (a paste, type-ahead or a terminal that split a paste never validates);
 *  - Esc, Ctrl+C, Ctrl+D and the Enter of an Esc + Enter (one `ESC CR` sequence) cancel: they never confirm.
 * Only printable ASCII is taken and echoed by the word prompt, so nothing typed can move the cursor. The terminal is
 * given back (raw mode off, input paused) on every way out.
 */
import type { Caps } from './tui/caps.ts';
import type { ChoiceIO } from './choice-prompt.ts';
import { keyDecoder, type Key, type KeyChunk } from './tui/keys.ts';
import { choiceKey, choiceStart, choiceSummary, drawChoice, renderChoice, type ChoiceKey, type ChoiceModel } from './tui/components/choice.ts';

export const WORD_SETTLE_MS = 60;
export const GAP_MS = 50;
const FLUSH_MS = 50, MAX = 80;

export type RawIO = Pick<ChoiceIO, 'write' | 'setRawMode' | 'onData' | 'timers'> & { now?: () => number };

/** `ESC CR` (Esc then Enter within the escape delay): a cancel, never an Enter. */
const escEnter = (k: Key): boolean => k.name === 'unknown' && /^\x1b[\r\n]$/.test(k.seq);
const cancels = (k: Key): boolean => k.name === 'esc' || k.name === 'ctrl-c' || escEnter(k) || (k.name === 'unknown' && k.seq === '\x04');

/**
 * Reads the keys of one question: `feed` gets the decoded chunks of each input event with `alone` (the event was one
 * key and the one before it is at least GAP_MS old); it calls `done` to end. Everything before WORD_SETTLE_MS is dropped.
 */
function rawQuestion<T>(io: RawIO, start: () => void, feed: (chunks: KeyChunk[], alone: boolean, done: (v: T) => void) => void): Promise<T> {
  const timers = io.timers ?? { setTimeout, clearTimeout };
  const now = io.now ?? (() => performance.now());
  const decoder = keyDecoder();
  let armed = false, last = -Infinity;
  let flush: ReturnType<typeof setTimeout> | undefined;
  let stop: () => void = () => {};
  return new Promise<T>((resolve) => {
    let ended = false;
    const done = (v: T): void => { if (!ended) { ended = true; resolve(v); } };
    const off = io.onData((chunk) => {
      const at = now(), gap = at - last;
      last = at;
      if (!armed || ended) return; // typed before the question was shown
      if (flush !== undefined) timers.clearTimeout(flush);
      const chunks = decoder.feed(chunk);
      feed(chunks, chunks.length === 1 && !chunks[0]!.multi && gap >= GAP_MS, done);
      flush = timers.setTimeout(() => { flush = undefined; if (!ended) feed(decoder.flush(), false, done); }, FLUSH_MS); // a lone ESC is the Esc key
    });
    stop = (): void => { if (flush !== undefined) timers.clearTimeout(flush); off(); };
    try { io.setRawMode(true); } catch { /* not a terminal after all */ }
    start();
    timers.setTimeout(() => { armed = true; }, WORD_SETTLE_MS);
  }).finally(() => { stop(); try { io.setRawMode(false); } catch { /* terminal already gone */ } });
}

/**
 * One typed line: the code word or the beginning of the fingerprint. An Enter that did not come by itself ends the
 * line with `alone: false` (the caller submits nothing); the newlines of a bracketed paste are dropped (a paste never
 * submits). Esc, Ctrl+C, Ctrl+D and Esc + Enter give an empty line (the caller cancels).
 */
export async function askWordLine(question: string, io: RawIO): Promise<{ text: string; alone: boolean }> {
  let text = '';
  const append = (input: string): void => {
    const safe = input.normalize('NFKC').replace(/[^ -~]/g, '').slice(0, MAX - text.length);
    text += safe;
    if (safe) io.write(safe);
  };
  const answer = await rawQuestion<{ text: string; alone: boolean }>(io, () => io.write(question), (chunks, alone, done) => {
    for (const chunk of chunks) for (const key of chunk.keys) {
      if (cancels(key)) { done({ text: '', alone: true }); return; }
      switch (key.name) {
        case 'enter': done({ text, alone }); return;
        case 'backspace': if (text !== '') { text = text.slice(0, -1); io.write('\b \b'); } break;
        case 'char': append(key.ch); break;
        case 'paste': append(key.text); break;
        default: break;
      }
    }
  });
  io.write('\n');
  return answer;
}

/**
 * The choice that approves the plan, with the arrows: the component's rules (choice.ts: the first option and the Esc
 * option have no effect, a digit only moves) plus the guards above. Returns the index chosen.
 */
export async function askConfirm(m: ChoiceModel, caps: Caps, io: RawIO): Promise<number> {
  let state = choiceStart(m), drawn = 0;
  const paint = (): void => { const lines = renderChoice(m, state, caps); io.write(drawChoice(lines, drawn)); drawn = lines.length; };
  const keyOf = (k: Key): ChoiceKey => {
    if (cancels(k)) return { name: 'cancel' };
    switch (k.name) {
      case 'up': case 'down': case 'enter': return { name: k.name };
      case 'char': return k.ch === 'k' ? { name: 'up' } : k.ch === 'j' ? { name: 'down' } : /^[1-9]$/.test(k.ch) ? { name: 'digit', n: Number(k.ch) } : { name: 'other' };
      default: return { name: 'other' };
    }
  };
  const index = await rawQuestion<number>(io, paint, (chunks, alone, done) => {
    for (const chunk of chunks) for (const key of chunk.keys) {
      const next = choiceKey(m, state, keyOf(key), alone);
      if (next.done !== undefined) { done(next.done); return; }
      if (next.at !== state.at) { state = next; paint(); }
    }
  });
  io.write(drawChoice([], drawn) + choiceSummary(m, index, caps) + '\n');
  return index;
}
