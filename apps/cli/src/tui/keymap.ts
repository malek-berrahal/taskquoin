/**
 * ONE key table per page: the help overlay (`?`), the key bar at the bottom of the page and the tests of the loops all
 * read it, so a bar or a help text cannot name a key its page ignores. Pure.
 *
 * An entry is in the help of its page; with `bar` it is also in the key bar, in `bar.order` (the most useful first),
 * under `bar.label` when the bar needs a shorter word than the help. `when` keeps an entry for one state of the page
 * (the console while an approval waits, the approval centre while its form is open…).
 */
import { t } from '../i18n/index.ts';
import type { Caps } from './caps.ts';

export type Page = 'main' | 'squad' | 'viewer' | 'reader' | 'center' | 'console' | 'agent';
export interface KeyEntry {
  keys: string;
  /** The same key where the terminal has no UTF-8 (arrows). */
  ascii?: string;
  label: () => string;
  bar?: { order: number; label?: () => string };
  /** The page states the entry belongs to; absent: every state. */
  when?: readonly string[];
}

const help = (): string => t('dashboard.frame.key.help');
const quit = (): string => t('dashboard.frame.key.quit');

export const KEYMAP: Record<Page, readonly KeyEntry[]> = {
  /** Every key the dashboard acts on. Upper case equals lower case except `G`. */
  main: [
    { keys: 'r', label: () => t('dashboard.frame.key.runs'), bar: { order: 1 } },
    { keys: 'a', label: () => t('dashboard.frame.key.agents'), bar: { order: 2 } },
    { keys: 'l', label: () => t('dashboard.frame.key.log'), bar: { order: 4 } },
    { keys: 'd', label: () => t('dashboard.frame.key.diff'), bar: { order: 3 } },
    { keys: 'v', label: () => t('dashboard.frame.key.verify'), bar: { order: 5 } },
    { keys: 'p', label: () => t('dashboard.frame.key.approvals'), bar: { order: 6 } },
    { keys: 's', label: () => t('dashboard.frame.key.squad'), bar: { order: 7 } },
    { keys: '?', label: help, bar: { order: 8 } },
    { keys: 'q', label: quit, bar: { order: 9 } },
    { keys: 'Tab', label: () => t('dashboard.help.next') },
    { keys: 'Shift+Tab', label: () => t('dashboard.help.prev') },
    { keys: 'j k', label: () => t('dashboard.help.move') },
    { keys: 'g G', label: () => t('dashboard.help.ends') },
    { keys: 'PgUp PgDn', label: () => t('dashboard.help.page') },
    { keys: 'Esc', label: () => t('dashboard.help.close') },
    // wave 3a: the view of one agent (read-only); Enter on the Agents panel too, said by the footer there (help fits 40 × 12)
    { keys: '1 2 3', label: () => t('agentView.key.open') },
  ],
  /** The squad's office (`s`): no cursor there, so no movement key; a panel key goes back to that panel. */
  squad: [
    { keys: 's', label: () => t('dashboard.help.back'), bar: { order: 1 } },
    { keys: 'd', label: () => t('dashboard.frame.key.diff'), bar: { order: 2 } },
    { keys: 'v', label: () => t('dashboard.frame.key.verify'), bar: { order: 3 } },
    { keys: 'p', label: () => t('dashboard.frame.key.approvals'), bar: { order: 4 } },
    { keys: 'r', label: () => t('dashboard.frame.key.runs'), bar: { order: 5 } },
    { keys: 'a', label: () => t('dashboard.frame.key.agents'), bar: { order: 6 } },
    { keys: 'l', label: () => t('dashboard.frame.key.log'), bar: { order: 7 } },
    { keys: '?', label: help, bar: { order: 8 } },
    { keys: 'q', label: quit, bar: { order: 9 } },
    { keys: 'Esc', label: () => t('dashboard.help.back') },
  ],
  /** The diff and artifact viewer; the loop and the viewer act on exactly these. */
  viewer: [
    { keys: 'j k', label: () => t('dashboard.help.move'), bar: { order: 1, label: () => t('dashboard.viewer.key.scroll') } },
    { keys: 'g G', label: () => t('dashboard.help.ends') },
    { keys: 'PgUp PgDn', label: () => t('dashboard.help.page') },
    { keys: '/', label: () => t('dashboard.help.search'), bar: { order: 3, label: () => t('dashboard.viewer.key.search') } },
    { keys: 'n N', label: () => t('dashboard.help.fileMatch'), bar: { order: 2, label: () => t('dashboard.viewer.key.file') }, when: ['reading'] },
    { keys: 'n N', label: () => t('dashboard.help.fileMatch'), bar: { order: 2, label: () => t('dashboard.viewer.key.match') }, when: ['searching'] },
    { keys: 'w', label: () => t('dashboard.help.wrap'), bar: { order: 4, label: () => t('dashboard.viewer.key.wrap') } },
    { keys: 'd', label: () => t('dashboard.frame.key.diff') },
    { keys: 'v', label: () => t('dashboard.frame.key.verify') },
    { keys: 'p', label: () => t('dashboard.frame.key.approvals'), bar: { order: 5, label: () => t('dashboard.viewer.key.approval') } },
    { keys: '?', label: help, bar: { order: 6 } },
    { keys: 'q Esc', label: () => t('dashboard.help.back'), bar: { order: 7, label: () => t('dashboard.viewer.key.back') } },
  ],
  /** The view of one agent (wave 3a): read-only — no key acts on the run. An extra judge takes the next digit. */
  agent: [
    { keys: '1 2 3', label: () => t('agentView.key.agent'), bar: { order: 1 } },
    { keys: 'Tab', label: () => t('agentView.key.next'), bar: { order: 2 } },
    { keys: 'Shift+Tab', label: () => t('dashboard.help.prev') },
    { keys: 'j k', label: () => t('dashboard.help.move'), bar: { order: 3, label: () => t('agentView.key.scroll') } },
    { keys: 'g G', label: () => t('dashboard.help.ends') },
    { keys: 'PgUp PgDn', label: () => t('dashboard.help.page') },
    { keys: 'f', label: () => t('agentView.key.follow'), bar: { order: 4 } },
    { keys: '?', label: help, bar: { order: 5 } },
    { keys: '0 q Esc', label: () => t('agentView.key.main'), bar: { order: 6 } },
  ],
  /** The reader opened by `/plan`, `/diff` and `taskquoin view` (its own process): the viewer's keys without the dashboard's `d` and `v`; `p` closes it and opens the approval form. */
  reader: [
    { keys: 'j k', label: () => t('dashboard.help.move'), bar: { order: 1, label: () => t('dashboard.viewer.key.scroll') } },
    { keys: 'g G', label: () => t('dashboard.help.ends') },
    { keys: 'PgUp PgDn', label: () => t('dashboard.help.page') },
    { keys: '/', label: () => t('dashboard.help.search'), bar: { order: 3, label: () => t('dashboard.viewer.key.search') } },
    { keys: 'n N', label: () => t('dashboard.help.fileMatch'), bar: { order: 2, label: () => t('dashboard.viewer.key.file') }, when: ['reading'] },
    { keys: 'n N', label: () => t('dashboard.help.fileMatch'), bar: { order: 2, label: () => t('dashboard.viewer.key.match') }, when: ['searching'] },
    { keys: 'w', label: () => t('dashboard.help.wrap'), bar: { order: 4, label: () => t('dashboard.viewer.key.wrap') } },
    { keys: 'p', label: () => t('reading.key.approve'), bar: { order: 5, label: () => t('dashboard.viewer.key.approval') } },
    { keys: '?', label: help, bar: { order: 6 } },
    { keys: 'q Esc', label: () => t('dashboard.help.back'), bar: { order: 7, label: () => t('dashboard.viewer.key.back') } },
  ],
  /**
   * The approval centre: no single key approves. `unread`: the artifact was not read to the end here, `d` opens it;
   * `choice`: the plan was read, the arrows choose and Enter alone confirms; `form`: a name or the code word is typed.
   */
  center: [
    { keys: 'd', label: () => t('keymap.read'), bar: { order: 1 }, when: ['unread'] },
    { keys: 'Esc', label: () => t('console.gate.later'), bar: { order: 2 }, when: ['unread'] },
    { keys: '↑↓', ascii: 'Up Down', label: () => t('keymap.choose'), bar: { order: 1 }, when: ['choice'] },
    { keys: 'Enter', label: () => t('keymap.confirm'), bar: { order: 2 }, when: ['choice'] },
    { keys: 'Esc', label: () => t('console.gate.later'), bar: { order: 3 }, when: ['choice'] },
    { keys: 'Enter', label: () => t('keymap.send'), bar: { order: 1 }, when: ['form'] },
    { keys: 'Esc', label: () => t('keymap.cancel'), bar: { order: 2 }, when: ['form'] },
    { keys: 'd', label: () => t('dashboard.frame.key.diff'), bar: { order: 1 }, when: ['stale'] },
    { keys: 'q Esc', label: () => t('dashboard.help.back'), bar: { order: 2 }, when: ['stale', 'closed'] },
  ],
  /** The console's prompt: what to type next, the action that waits first. */
  console: [
    { keys: '/plan', label: () => t('keymap.read'), bar: { order: 1 }, when: ['plan'] },
    { keys: '/diff', label: () => t('keymap.read'), bar: { order: 1 }, when: ['commit'] },
    { keys: '/approve', label: () => t('keymap.approve'), bar: { order: 2 }, when: ['plan', 'commit'] },
    { keys: '/dashboard', label: () => t('keymap.follow'), bar: { order: 3 }, when: ['plan', 'commit'] },
    { keys: '/', label: () => t('keymap.commands'), bar: { order: 1 }, when: ['idle'] },
    { keys: 'Tab', label: () => t('keymap.complete'), bar: { order: 2 }, when: ['idle'] },
    { keys: '↑↓', ascii: 'Up Down', label: () => t('keymap.history'), bar: { order: 3 }, when: ['idle'] },
    { keys: '/help', label: help, bar: { order: 8 } },
    { keys: '/quit', label: quit, bar: { order: 9 } },
  ],
};

const inState = (e: KeyEntry, state: string | undefined): boolean => !e.when || (state !== undefined && e.when.includes(state));

/** What the help of `page` lists (one line per distinct key). */
export function helpKeys(page: Page, state?: string): { keys: string; label: () => string }[] {
  const seen = new Set<string>();
  return KEYMAP[page].filter((e) => (state === undefined || inState(e, state)) && !seen.has(e.keys) && !!seen.add(e.keys)).map((e) => ({ keys: e.keys, label: e.label }));
}

/** The `[key, label]` pairs of the key bar of `page` in `state`, the most useful first (for `renderFooter`). */
export function barKeys(page: Page, caps: Caps, state?: string): [string, string][] {
  return KEYMAP[page].filter((e) => e.bar && inState(e, state)).sort((a, b) => a.bar!.order - b.bar!.order)
    .map((e) => [caps.charset === 'utf8' ? e.keys : e.ascii ?? e.keys, (e.bar!.label ?? e.label)()]);
}
