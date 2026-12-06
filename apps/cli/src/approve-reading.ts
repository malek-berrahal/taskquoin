/**
 * Approve by reading (ADR-0020): the one sequence the console's `/approve` and `taskquoin approve` (at a terminal, with
 * no `--expect`) both follow. IO is injected, so every path is tested without a terminal.
 *
 *  1. the pending hash H0 is read; the artifact must have been read TO THE END in the reader in this session, bound to
 *     H0 — else one sentence says so and the only offers are "Read" (opens the reader) and "Later";
 *  2. the plan: a choice whose default is "Later"; the commit (and the plan where the arrows are not available): the
 *     code word derived from the hash, or the 12-to-64 character beginning of the hash, typed, then Enter BY ITSELF;
 *  3. after the last keystroke the pending hash H1 is read again: the hash that was read must be H1 (else refused,
 *     "it changed since you read it") and the word must be H1's;
 *  4. only then the existing approve path is called, with the whole H1 as the expected hash.
 * No single key approves, and neither does a paste: `confirm` and `askWord` are given by the caller with the guards of
 * `enterGuard` (keys before the question are dropped, an Enter in a burst never validates, Esc + Enter cancels).
 */
import { t } from './i18n/index.ts';
import { codeWord, matchesGesture } from './code-word.ts';
import { n } from './tui/neutral.ts';
import type { ChoiceModel } from './tui/components/choice.ts';

export type Gate = 'plan' | 'commit';
/** What the reader reported for an artifact read to the end: the pending hash it was bound to. */
export interface ReadRecord { name: string; sha: string; binding?: string; state: 'read' | 'displayed' | 'unread' }
export type ReadMark = ReadRecord & { state: 'read'; binding: string };
export type ReadingOutcome = 'approved' | 'refused' | 'later' | 'eof';

export interface ReadingDeps {
  gate: Gate;
  /** The gate that waits and its hash, read NOW. */
  pending(): { gate: Gate; binding: string } | undefined;
  /** The gate's artifact read to the end in this session, if it was. */
  mark(): ReadMark | undefined;
  /** Opens the reader (its own process) and records what it reports; 'eof' when the input ended. */
  read(): Promise<'eof' | void>;
  /** A choice that only routes (read, later). */
  choose(m: ChoiceModel): Promise<number>;
  /** The choice that approves the plan, with the arrows and the Enter guards; absent: the word is typed instead. */
  confirm?: (m: ChoiceModel) => Promise<number>;
  /** One typed line; `alone`: its Enter came by itself (not in the burst of a paste). `text` undefined: the input ended. */
  askWord(question: string): Promise<{ text: string | undefined; alone: boolean }>;
  /** The approval screen's body for this hash (what is bound, what was read, who signs). */
  form(binding: string): void;
  out(s: string): void;
  fail(s: string): void;
  /** The existing approve path, with the whole hash as the expected hash. */
  approve(expect: string, mark: ReadMark): Promise<number>;
}

const MAX_BURSTS = 3;

/** `fingerprint 909645eeb0a1 · word: tiger-blue` (the hash short, for the record; the word to type). */
export const wordLine = (binding: string, ascii = false): string => {
  const line = t('reading.word.line', { hash: n(binding.slice(0, 12)), word: codeWord(binding) });
  return ascii ? line.replaceAll('·', '-') : line;
};

export async function approveByReading(d: ReadingDeps): Promise<ReadingOutcome> {
  const plan = d.gate === 'plan';
  const gone = (): ReadingOutcome => { d.fail(t('reading.notWaiting', { gate: d.gate })); return 'refused'; };
  // 1. read to the end, bound to the hash that waits now
  let first: { gate: Gate; binding: string } | undefined;
  for (;;) {
    first = d.pending();
    if (!first || first.gate !== d.gate) return gone();
    const m = d.mark();
    if (m && m.binding === first.binding) break;
    d.out(m ? t(plan ? 'reading.changed.plan' : 'reading.changed.commit') : t(plan ? 'reading.unread.plan' : 'reading.unread.commit'));
    const pick = await d.choose({ question: t('reading.unread.question'), options: [t(plan ? 'console.gate.readPlan' : 'console.gate.readDiff'), t('console.gate.later')], initial: 0, cancel: 1 });
    if (pick !== 0) return 'later';
    if ((await d.read()) === 'eof') return 'eof';
  }
  d.form(first.binding);
  // 2. the human's gesture
  let typed: string | undefined;
  if (plan && d.confirm) {
    const pick = await d.confirm({ question: t('reading.confirm.plan'), options: [t('console.gate.later'), t('reading.confirm.approvePlan')], initial: 0, cancel: 0 });
    if (pick !== 1) return 'later';
  } else {
    d.out(wordLine(first.binding));
    d.out(t('reading.word.intro'));
    for (let bursts = 0; ; ) {
      const a = await d.askWord(t('reading.word.prompt'));
      if (a.text === undefined) return 'eof';
      if (a.text.trim() === '') { d.out(t('console.cancelled')); return 'later'; }
      if (a.alone) { typed = a.text; break; }
      // a paste that carried its Enter: nothing is submitted
      if (++bursts >= MAX_BURSTS) { d.fail(t('reading.word.burstRefused')); return 'refused'; }
      d.out(t('reading.word.enterAlone'));
    }
  }
  // 3. after the last keystroke: what waits now must be what was read, and what was typed must be its word
  const now = d.pending();
  if (!now || now.gate !== d.gate) return gone();
  const read = d.mark();
  if (!read || read.binding !== now.binding) { d.fail(t(plan ? 'reading.changed.plan' : 'reading.changed.commit')); return 'refused'; }
  if (typed !== undefined && matchesGesture(typed, now.binding) === undefined) { d.fail(t('reading.word.mismatch')); return 'refused'; }
  // 4. the existing approve path, bound to the whole hash
  return (await d.approve(now.binding, read)) === 0 ? 'approved' : 'refused';
}

/**
 * The guards of a prompt that can approve, for a caller that sees the raw input chunks (the console's readline hook).
 * Pure: the caller gives the clock. `chunk()` is told every input chunk; `shown()` is told when the prompt was drawn.
 *  - keys within `settleMs` after the prompt was drawn are discarded (`armed`); a typed line that got some of them is
 *    tainted (`typedEarly`): its Enter never validates;
 *  - an Enter validates only when it is the whole chunk, the chunk before it is at least `gapMs` old, and it is not
 *    the Enter of an Esc + Enter (readline reports that one with `meta`) — `enterAlone`.
 */
export function enterGuard(o: { settleMs?: number; gapMs?: number } = {}): {
  shown(now: number): void; chunk(data: string, now: number): void; armed(now: number): boolean; typedEarly(): boolean; enterAlone(now: number, meta?: boolean): boolean;
} {
  const settle = o.settleMs ?? 60, gap = o.gapMs ?? 50;
  let shownAt: number | undefined, last = '', lastAt = -Infinity, prevAt = -Infinity, early = false;
  const armed = (now: number): boolean => shownAt !== undefined && now - shownAt >= settle;
  return {
    shown(now) { shownAt = now; early = false; },
    chunk(data, now) { prevAt = lastAt; lastAt = now; last = data; if (shownAt !== undefined && !armed(now)) early = true; },
    armed,
    typedEarly: () => early,
    enterAlone: (now, meta = false) => !meta && armed(now) && (last === '\r' || last === '\n') && lastAt - prevAt >= gap,
  };
}
