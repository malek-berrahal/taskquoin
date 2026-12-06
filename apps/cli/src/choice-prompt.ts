/**
 * A choice question asked by a plain command (`taskquoin init`, with no readline in the way): the arrows where the
 * cursor may move, the typed form otherwise (TERM=dumb, plain mode). IO is injected, so every path is tested without a
 * terminal. The rules are the component's (choice.ts): neither default has an effect, Enter must come alone, and what
 * was typed BEFORE the question is thrown away — the input is read for a moment before anything is drawn.
 * The terminal is given back (raw mode off, input paused) on every way out.
 */
import type { Caps } from './tui/caps.ts';
import { keyDecoder, type Key } from './tui/keys.ts';
import { choiceAnswer, choiceKey, choiceStart, choiceSummary, choiceTyped, drawChoice, FRAME_MS, redrawChoice, renderChoice, type ChoiceKey, type ChoiceModel } from './tui/components/choice.ts';

export interface ChoiceIO {
  write(s: string): void;
  setRawMode(on: boolean): void;
  /** Subscribes to the raw input; returns the way to stop (which also pauses the input). */
  onData(f: (chunk: string) => void): () => void;
  /** One typed line (the typed form), undefined at the end of input. */
  askLine(question: string): Promise<string | undefined>;
  timers?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout; setInterval?: typeof setInterval; clearInterval?: typeof clearInterval };
}

/** Input received this long after raw mode began was typed before the question: it never answers it. */
export const SETTLE_MS = 60;
const FLUSH_MS = 50;

const keyOf = (k: Key): ChoiceKey => {
  switch (k.name) {
    case 'up': case 'down': case 'enter': return { name: k.name };
    case 'esc': case 'ctrl-c': return { name: 'cancel' };
    case 'char': return k.ch === 'k' ? { name: 'up' } : k.ch === 'j' ? { name: 'down' } : /^[1-9]$/.test(k.ch) ? { name: 'digit', n: Number(k.ch) } : { name: 'other' };
    default: return { name: 'other' };
  }
};

export async function askChoice(m: ChoiceModel, caps: Caps, io: ChoiceIO): Promise<number> {
  if (!caps.cursor || caps.plain) {
    const typed = choiceTyped(m, caps);
    io.write(typed.lines.map((l) => l + '\n').join(''));
    const index = choiceAnswer(m, await io.askLine(typed.prompt)) ?? m.cancel;
    io.write(choiceSummary(m, index, caps) + '\n');
    return index;
  }
  const timers = io.timers ?? { setTimeout, clearTimeout, setInterval, clearInterval };
  const decoder = keyDecoder();
  let state = choiceStart(m), drawn: string[] = [], armed = false, frame = 0;
  let flush: ReturnType<typeof setTimeout> | undefined; let tick: ReturnType<typeof setInterval> | undefined;
  let stop: () => void = () => {};
  // a key redraws the question; a frame rewrites only the lines that changed (the squad above it)
  const paint = (frameOnly = false): void => { const lines = renderChoice(m, state, caps, frame); io.write(frameOnly ? redrawChoice(drawn, lines) : drawChoice(lines, drawn.length)); drawn = lines; };
  const ticks = caps.motion && m.frames ? m.frames - 1 : 0;
  const index = await new Promise<number>((resolve) => {
    const feed = (chunks: ReturnType<typeof decoder.feed>): void => {
      for (const chunk of chunks) for (const key of chunk.keys) {
        const next = choiceKey(m, state, keyOf(key), !chunk.multi && chunks.length === 1);
        if (next.done !== undefined) { resolve(next.done); return; }
        if (next.at !== state.at) { state = next; paint(); }
      }
    };
    const off = io.onData((chunk) => {
      if (!armed) return; // typed before the question was shown
      if (flush !== undefined) timers.clearTimeout(flush);
      feed(decoder.feed(chunk));
      flush = timers.setTimeout(() => { flush = undefined; feed(decoder.flush()); }, FLUSH_MS); // a lone ESC is the Esc key
    });
    const still = (): void => { if (tick !== undefined) timers.clearInterval?.(tick); tick = undefined; };
    stop = (): void => { if (flush !== undefined) timers.clearTimeout(flush); still(); off(); };
    try { io.setRawMode(true); } catch { /* not a terminal after all: the keys still arrive line by line */ }
    timers.setTimeout(() => {
      armed = true; paint();
      // the squad above the question moves for `frames` frames, then stays still
      if (ticks > 0) tick = timers.setInterval?.(() => { frame++; paint(true); if (frame >= ticks) still(); }, FRAME_MS);
    }, SETTLE_MS);
  }).finally(() => { stop(); try { io.setRawMode(false); } catch { /* terminal already gone */ } });
  io.write(drawChoice([], drawn.length) + choiceSummary(m, index, caps) + '\n');
  return index;
}

/** The real process. */
export function nodeChoiceIO(stdin: NodeJS.ReadStream, stdout: NodeJS.WriteStream, askLine: (q: string) => Promise<string | undefined>): ChoiceIO {
  return {
    write: (s) => { stdout.write(s); },
    setRawMode: (on) => { if (stdin.isTTY) stdin.setRawMode(on); },
    onData(f) {
      const onChunk = (c: string | Buffer): void => f(typeof c === 'string' ? c : c.toString('utf8'));
      stdin.on('data', onChunk); stdin.resume();
      return () => { stdin.off('data', onChunk); stdin.pause(); };
    },
    askLine,
  };
}
