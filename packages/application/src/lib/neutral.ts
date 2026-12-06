/**
 * Untrusted text made inert and visible (reference: .claude/skills/tui-design-expert/untrusted-text.md).
 * A terminal executes what it prints: every string from an agent, a process, a file name, an artifact, the network
 * or a config value goes through here before a human sees it. Each hostile character becomes a visible marker
 * and is counted; nothing is stripped silently. `strict` is for what a human judges, `log` keeps ZWJ/ZWNJ.
 * It lives in the application layer so that an adapter can neutralise what an agent says AT THE SOURCE (the live
 * events of a turn); the CLI's `tui/neutral.ts` re-exports it and adds the display helpers.
 * This file holds no literal control or bidi character: ranges are written as escapes.
 */

/**
 * Text that went through `neutralize()`: the only type a renderer accepts for content from outside.
 * It is a subtype of `string`, so it prints and concatenates like one; a raw `string` is not assignable to it.
 */
export type Neutral = string & { readonly __neutral: unique symbol };

const NAMES: Record<number, string> = { 0x07: 'BEL', 0x08: 'BS', 0x0a: 'LF', 0x09: 'TAB', 0x0d: 'CR', 0x1b: 'ESC', 0x7f: 'DEL', 0x9b: 'CSI', 0x9d: 'OSC', 0x90: 'DCS' };
const STRICT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb]|[\u{1bca0}-\u{1bca3}\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;
const LOG = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0d\ufeff\uffa0\ufff9-\ufffb]|[\u{1bca0}-\u{1bca3}\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;
export const NEUTRAL_OPEN = String.fromCharCode(0x2039), NEUTRAL_CLOSE = String.fromCharCode(0x203a);

export function neutralize(text: string, o: { profile?: 'strict' | 'log'; singleLine?: boolean } = {}): { text: Neutral; marked: number } {
  let marked = 0;
  const mark = (ch: string): string => {
    marked++;
    const cp = ch.codePointAt(0)!;
    return `${NEUTRAL_OPEN}${NAMES[cp] ?? 'U+' + cp.toString(16).toUpperCase().padStart(4, '0')}${NEUTRAL_CLOSE}`;
  };
  let s = text.replace(/\r\n/g, '\n').replace(o.profile === 'log' ? LOG : STRICT, mark);
  if (o.singleLine) s = s.replace(/[\n\t]/g, mark);
  return { text: s as Neutral, marked };
}
