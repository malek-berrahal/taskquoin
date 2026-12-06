/**
 * Untrusted text made inert and visible (reference: .claude/skills/tui-design-expert/untrusted-text.md).
 * A terminal executes what it prints: every string from an agent, a process, a file name, an artifact, the network
 * or a config value goes through here before a human sees it. Each hostile character becomes a visible marker
 * and is counted; nothing is stripped silently. `strict` is for what a human judges, `log` keeps ZWJ/ZWNJ.
 * This file holds no literal control or bidi character: ranges are written as escapes.
 */
import { displayWidth } from '../i18n/width.ts';

import { neutralize, NEUTRAL_CLOSE as CLOSE, NEUTRAL_OPEN as OPEN, type Neutral } from '@taskquoin/application';

/** The neutraliser itself lives in the application layer: adapters neutralise live agent events at the source. */
export { neutralize, type Neutral };

/** One-line contexts (a name, a reason, a table cell): newlines and tabs are marked too. */
export const n = (text: string): Neutral => neutralize(text, { singleLine: true }).text;
/** A unit a cut never splits: a whole marker, or one code point. */
const UNIT = new RegExp(`${OPEN}(?:[A-Z]{2,3}|U\\+[0-9A-F]{4,6})${CLOSE}|[\\s\\S]`, 'gu');
/**
 * An already neutral text cut to `max` display columns: what fits is returned as is; otherwise the text ends with `…`
 * (`...` in ASCII) within `max`, and a marker is never split — the cut backs off to the marker's start, so a half
 * marker never hides which character was sent and the ellipsis says that something was cut.
 */
export function cutNeutral(text: Neutral, max: number, o: { ascii?: boolean } = {}): Neutral {
  if (displayWidth(text) <= max) return text;
  const more = o.ascii ? '...' : '\u2026', room = max - displayWidth(more);
  if (room < 0) return '' as Neutral;
  let out = '', w = 0;
  for (const [unit] of text.matchAll(UNIT)) { const uw = displayWidth(unit); if (w + uw > room) break; out += unit; w += uw; }
  return (out + more) as Neutral;
}
/** One-line, then cut to `max` display columns AFTER neutralising: a hostile text cannot overflow its column. */
export function nCut(text: string, max: number, o: { ascii?: boolean } = {}): Neutral {
  return cutNeutral(neutralize(text, { singleLine: true }).text, max, o);
}
/** Whole messages from outside (a thrown error): `log` profile, so Taskquoin's own ZWNJ/ZWJ are not marked. */
export const nLog = (text: string): Neutral => neutralize(text, { profile: 'log', singleLine: true }).text;
/**
 * What `--json` escapes beyond JSON.stringify (which escapes C0, ESC included): only what can act on a terminal or
 * reorder what it displays — DEL and C1, the Bidi_Control characters, and U+2028/U+2029 (line breaks that measuring
 * code does not see). Invisible characters (ZWNJ, ZWJ, variation selectors, tags…) stay: they are data a JSON consumer
 * parses, inert on a terminal, and legitimate in Persian, Hindi and emoji.
 */
const JSON_UNSAFE = /[\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/g;
/** `--json` output made inert: the parsed value is identical, and the bytes too for any output without those characters. */
export function jsonOut(value: unknown, space: number | string = 2): string {
  return JSON.stringify(value, null, space).replace(JSON_UNSAFE, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}
/** Multi-line content (an artifact): line breaks and tabs kept, everything else neutralised. */
export const nBlock = (text: string): Neutral => neutralize(text).text;
