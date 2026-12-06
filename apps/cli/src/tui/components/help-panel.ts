/**
 * The help overlay (`?`): the dashboard's key table and the reminder that no key approves. The table lives here and
 * the loop (dashboard.ts) is tested against it, so help cannot name a key the loop ignores. Pure.
 */
import { t } from '../../i18n/index.ts';
import { displayWidth } from '../../i18n/width.ts';
import type { Caps } from '../caps.ts';
import { bold } from '../tokens.ts';
import { wrap } from '../text.ts';
import { panel } from './panel.ts';
import { helpKeys, type Page } from '../keymap.ts';

/** Every key the dashboard acts on; `label` is what help says it does (a view of the one table, keymap.ts). */
export const KEY_TABLE: readonly { keys: string; label: () => string }[] = helpKeys('main');
/** The reader's keys (`/plan`, `/diff`, `taskquoin view`); its loop acts on exactly these. */
export const READER_KEY_TABLE: readonly { keys: string; label: () => string }[] = helpKeys('reader');
/** The viewer's keys (the diff and artifact viewer); the loop and the viewer act on exactly these. */
export const VIEWER_KEY_TABLE: readonly { keys: string; label: () => string }[] = helpKeys('viewer');

/** The overlay box, at most `width` columns wide (52 at most); its height is its content. */
export function renderHelp(page: Page, width: number, caps: Caps, here = false): string[] {
  const w = Math.max(1, Math.min(width, 52)), inner = Math.max(1, w - 4);
  const entries = helpKeys(page).map((e) => ({ plain: `${e.keys} ${e.label()}`, styled: `${bold(e.keys, caps)} ${e.label()}` }));
  const body: string[] = [];
  let line = { plain: '', styled: '' };
  const flush = (): void => { if (line.plain !== '') body.push(line.styled); line = { plain: '', styled: '' }; };
  for (const e of entries) {
    if (line.plain !== '' && displayWidth(line.plain) + 3 + displayWidth(e.plain) > inner) flush();
    line = line.plain === '' ? e : { plain: `${line.plain}   ${e.plain}`, styled: `${line.styled}   ${e.styled}` };
  }
  flush();
  if (w >= 48) body.push('');
  if (page === 'reader') body.push(...wrap(t('reading.help.note'), inner));
  else body.push(...wrap(t('reading.help.noKey'), inner), ...wrap(t(here ? 'dashboard.help.readBeforeApprove' : 'dashboard.help.route'), inner));
  return panel({ title: t('dashboard.help.title'), body, width: w, height: body.length + 2, focused: true }, caps);
}
