/**
 * A choice prompt: a question, one option per line, the highlighted one marked by a glyph AND bold on the selection
 * background (never colour alone), a help line that says the keys in words. Pure: a model, a state and the caps in,
 * lines out; `choiceKey` is the key reducer.
 *
 * Rules the component holds for every caller:
 * - `initial` (highlighted first, what Enter gives when nothing was moved) and `cancel` (Esc, Ctrl+C, end of input) are
 *   options WITHOUT effect: they spend nothing, sign nothing and change nothing. The caller declares them; the
 *   component never invents a default.
 * - a choice never signs except “Approve the plan” after a read to the end (ADR-0020).
 *   An option that opens another form or asks again ends with an ellipsis.
 * - Enter validates only when it came alone: an Enter inside a paste or with type-ahead never answers.
 * - a digit moves the highlight, it does not validate.
 * Where the cursor may not move (TERM=dumb, plain mode, a pipe) the same question is asked in appended lines and the
 * answer is typed: `choiceTyped` / `choiceAnswer`.
 */
import { t } from '../../i18n/index.ts';
import { displayWidth } from '../../i18n/width.ts';
import type { Caps } from '../caps.ts';
import { cut } from '../text.ts';
import { bold, ellipsis, mark, paint, selected } from '../tokens.ts';

export interface ChoiceModel {
  question: string;
  options: readonly string[];
  /** Highlighted first; an option without effect. */
  initial: number;
  /** What Esc, Ctrl+C and the end of input answer; an option without effect. */
  cancel: number;
  /** Lines drawn above the question (the first-run squad), for the highlighted option and the animation frame. */
  above?(at: number, frame: number): string[];
  /** How many animation frames `above` has (one every FRAME_MS where the caps allow motion); absent: it is static. */
  frames?: number;
}
/** One animation frame, like the console's squad. */
export const FRAME_MS = 280;
export interface ChoiceState { at: number; done?: number }
export type ChoiceKey = { name: 'up' | 'down' | 'enter' | 'cancel' | 'other' } | { name: 'digit'; n: number };

const inside = (m: ChoiceModel, i: number): number => Math.max(0, Math.min(m.options.length - 1, i));

export function choiceStart(m: ChoiceModel): ChoiceState {
  return { at: inside(m, m.initial) };
}

/** The next state for one key; `alone`: the key was the only one of its input chunk. */
export function choiceKey(m: ChoiceModel, s: ChoiceState, key: ChoiceKey, alone: boolean): ChoiceState {
  if (s.done !== undefined) return s;
  const count = m.options.length;
  switch (key.name) {
    case 'up': return { at: (s.at + count - 1) % count };
    case 'down': return { at: (s.at + 1) % count };
    case 'digit': return key.n >= 1 && key.n <= count ? { at: key.n - 1 } : s;
    case 'enter': return alone ? { at: s.at, done: s.at } : s;
    case 'cancel': return { at: s.at, done: inside(m, m.cancel) };
    default: return s;
  }
}

/** What `above` draws, the question, the options and the help line; every line fits `caps.columns`. */
export function renderChoice(m: ChoiceModel, s: ChoiceState, caps: Caps, frame = 0): string[] {
  const cols = Math.max(8, caps.columns), more = ellipsis(caps), utf8 = caps.charset === 'utf8';
  const lines = [...(m.above?.(s.at, frame) ?? []), `  ${bold(cut(m.question, cols - 2, more), caps)}`];
  m.options.forEach((label, i) => {
    const on = i === s.at;
    const lead = `  ${on ? mark('cursor', caps) : ' '} ${i + 1}. `;
    const text = lead + cut(label, cols - displayWidth(lead), more);
    lines.push(on ? selected(bold(text, caps), caps) : text);
  });
  const keys = t(utf8 ? 'choice.keys' : 'choice.keysAscii', { cancel: m.options[inside(m, m.cancel)]! });
  lines.push('  ' + paint('muted', cut(keys, cols - 2, more), caps));
  return lines;
}

/** One line once answered: `question › answer` (it stays in the scrollback). */
export function choiceSummary(m: ChoiceModel, index: number, caps: Caps): string {
  const sep = caps.charset === 'utf8' ? '›' : '>';
  return cut(`  ${m.question} ${sep} ${m.options[inside(m, index)]!}`, Math.max(8, caps.columns), ellipsis(caps));
}

/** The typed form: the lines to append, then the prompt whose answer `choiceAnswer` reads. */
export function choiceTyped(m: ChoiceModel, caps: Caps): { lines: string[]; prompt: string } {
  const cols = Math.max(8, caps.columns), more = ellipsis(caps);
  return {
    lines: [cut(`  ${m.question}`, cols, more), ...m.options.map((label, i) => cut(`    ${i + 1}. ${label}`, cols, more))],
    prompt: `  ${t('choice.typed', { max: m.options.length, initial: inside(m, m.initial) + 1 })} `,
  };
}

/**
 * The option a typed answer names: empty is `initial`, a number is that option, the end of input is `cancel`.
 * Anything else names nothing (undefined): the caller answers `cancel` and may read the line as a new command.
 */
export function choiceAnswer(m: ChoiceModel, typed: string | undefined): number | undefined {
  if (typed === undefined) return inside(m, m.cancel);
  const s = typed.trim();
  if (s === '') return inside(m, m.initial);
  if (!/^[0-9]{1,2}$/.test(s)) return undefined;
  const k = Number(s);
  return k >= 1 && k <= m.options.length ? k - 1 : undefined;
}

/**
 * Terminal escapes that draw `lines` at the cursor and leave the cursor after them; `previous` is the number of lines
 * drawn before (they are erased first). Only CSI A, G and J, like the "/" menu. With no lines it only erases.
 */
export function drawChoice(lines: readonly string[], previous: number): string {
  const back = previous > 0 ? `\x1b[${previous}A\x1b[1G\x1b[J` : '';
  return back + lines.map((l) => l + '\n').join('');
}
/** The same move for a new frame of lines already drawn: only from the first line that changed (nothing when none did). */
export function redrawChoice(prev: readonly string[], next: readonly string[]): string {
  if (prev.length !== next.length) return drawChoice(next, prev.length);
  const i = next.findIndex((l, k) => l !== prev[k]);
  return i < 0 ? '' : `\x1b[${prev.length - i}A\x1b[1G` + next.slice(i).map((l) => l + '\x1b[K\n').join('');
}
