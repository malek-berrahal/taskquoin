/**
 * The squad's office: the live view of a run, shared by the console (below a run's lines) and the Dashboard (`s`).
 * From top to bottom: the header, the command, the run's status boxes, the mascots at their desks, one card per
 * mascot, the step of the state machine, and the last events. Pure: a model (already neutral) and the caps in, lines
 * out, each within `width` columns.
 *
 * What is real and what is decoration: every word and number comes from the model (events, state, config, working
 * tree); the faces, the desks, the decor and the animation are decoration. There is no percentage and no bar: the
 * step line shows the position in the state machine, one mark per step.
 *
 * It degrades by room and by capability: the small mascots at their desks (pixel art, 80 columns, 31 rows), cards only
 * (80 columns, 20 rows, any charset), then a plain list with text faces. The mascots are the 16 × 20 sprites of the
 * character sheet, drawn at their own size; the desk is one row and there is no other decor, so the view stays compact.
 */
import { t } from '../../i18n/index.ts';
import { displayWidth } from '../../i18n/width.ts';
import type { Caps } from '../caps.ts';
import { cutNeutral, n, type Neutral } from '../neutral.ts';
import { clip, clock, duration } from '../text.ts';
import { bold, BRAND_NAME, glyph, mark, paint, stateToken, type StateName, type Token } from '../tokens.ts';
import { DESK_ROWS, face, mascotToken, pixelArt, SPRITE_ROWS, spriteRow, type Mascot, type Mood, type Slot } from './mascots.ts';

export interface DeskCard {
  mascot: Mascot; role: string; mood: Mood;
  /** Glyph and word, always together. */ state: { name: StateName; word: string };
  model?: string;
  /** Working since (ms): the time shown ticks. */ since?: number;
  /** Its reported or measured time once it finished. */ durationMs?: number;
  /** The last row: an artifact, the file being written, the target of a review; `add` / `del` are line counts. */
  last?: { label: string; value?: string; add?: number; del?: number };
}
export interface OfficeLog { at?: string; who?: Mascot; subject?: string; text: string; tone?: Token }
export interface OfficeModel {
  version: string;
  /** The repository, as the prompt shows it. */ where: string;
  /** The command this view follows. */ command: string;
  run?: { short: string; branch?: string; elapsedMs?: number; startedAt?: string; state: StateName; word: string };
  cards: DeskCard[];
  /** `index` is 1-based; one mark per step of the state machine. */
  step?: { index: number; label: string; marks: StateName[] };
  /** Oldest first. */ log: OfficeLog[];
}
export type OfficeVariant = 'sprites' | 'cards' | 'list';

export const MASCOT_NAME: Record<Mascot, string> = { archi: 'Archi', bino: 'Bino', pipo: 'Pipo' };
const HEAD = 3, STATUS = 3, CARDS = 6, STEP = 3, LOG_MIN = 5;
/** The rows each variant needs with a three-line log. */
export const OFFICE_ROWS: Record<Exclude<OfficeVariant, 'list'>, number> = {
  sprites: HEAD + STATUS + SPRITE_ROWS + DESK_ROWS + CARDS + STEP + LOG_MIN, cards: HEAD + STATUS + CARDS + STEP + LOG_MIN,
};

/** The richest variant the terminal has room and colours for (`height` undefined: no limit on rows). */
export function officeVariant(caps: Caps, width: number, height?: number): OfficeVariant {
  const rows = height ?? Infinity;
  if (pixelArt(caps) && width >= 80 && rows >= OFFICE_ROWS.sprites) return 'sprites';
  if (!caps.plain && width >= 80 && rows >= OFFICE_ROWS.cards) return 'cards';
  return 'list';
}

type Seg = [text: string, token?: Token, bold?: boolean];
const widthOf = (segs: Seg[]): number => segs.reduce((a, [s]) => a + displayWidth(s), 0);
/** The translated texts' typographic marks, for a terminal that only has ASCII (the neutraliser's markers are kept). */
const fold = (s: string): string => s.replaceAll('…', '...').replaceAll('—', '-').replaceAll('−', '-').replaceAll('·', '-').replaceAll('✎', '*');

/** Segments cut (the tail first, with an ellipsis) and padded to exactly `width` columns, then painted. */
function row(segs: Seg[], width: number, caps: Caps): string {
  let left = Math.max(0, width), out = '';
  for (const [raw, token, strong] of segs) {
    const text = caps.charset === 'utf8' ? raw : fold(raw);
    if (!text || left <= 0) continue;
    const shown = displayWidth(text) <= left ? text : cutNeutral(text as Neutral, left, { ascii: caps.charset === 'ascii' });
    left -= displayWidth(shown);
    let painted = token ? paint(token, shown, caps) : shown;
    if (strong) painted = bold(painted, caps);
    out += painted;
  }
  return out + ' '.repeat(left);
}
/** `left` then `right` at the right edge, exactly `width` columns: the right part is kept, the left one cut. */
function spread(left: Seg[], right: Seg[], width: number, caps: Caps): string {
  const rw = widthOf(right);
  if (rw + 2 > width) return row(left, width, caps);
  return row(left, width - rw, caps) + row(right, rw, caps);
}

interface Chars { h: string; v: string; tl: string; tr: string; bl: string; br: string }
const chars = (caps: Caps): Chars => (caps.charset === 'utf8' ? { h: '─', v: '│', tl: '╭', tr: '╮', bl: '╰', br: '╯' } : { h: '-', v: '|', tl: '+', tr: '+', bl: '+', br: '+' });

/** A rounded box `width` columns wide around body lines (each exactly `width - 4` columns), a title in its top rule. */
function box(body: string[], width: number, token: Token, caps: Caps, title?: Seg[]): string[] {
  const c = chars(caps), edge = (s: string): string => paint(token, s, caps), inner = width - 2;
  let top = edge(c.h.repeat(inner));
  if (title && inner >= 8) {
    const room = Math.min(widthOf(title), inner - 4);
    top = edge(c.h) + ' ' + row(title, room, caps) + ' ' + edge(c.h.repeat(inner - room - 3));
  }
  return [edge(c.tl) + top + edge(c.tr), ...body.map(l => `${edge(c.v)} ${l} ${edge(c.v)}`), edge(c.bl) + edge(c.h.repeat(inner)) + edge(c.br)];
}

const dash = (caps: Caps): string => (caps.charset === 'utf8' ? '—' : '-');
const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
/** The state's glyph; a working agent spins when the terminal allows motion (a still frame otherwise). */
const stateGlyph = (c: DeskCard, caps: Caps, frame: number): string =>
  (c.mood === 'working' && c.state.name === 'running' && caps.motion && caps.charset === 'utf8' ? SPIN[frame % SPIN.length]! : glyph(c.state.name, caps));

/** A long path keeps its end (the repository), whole segments only: the command after it must stay readable. */
function tail(path: string, max: number, caps: Caps): string {
  if (displayWidth(path) <= max) return path;
  const more = caps.charset === 'utf8' ? '…' : '...', parts = path.split('/');
  let out = parts.pop() ?? '';
  while (parts.length && displayWidth(`${more}/${parts.at(-1)}/${out}`) <= max) out = `${parts.pop()}/${out}`;
  return displayWidth(`${more}/${out}`) <= max ? `${more}/${out}` : cutNeutral(out as Neutral, max, { ascii: caps.charset === 'ascii' });
}

function header(m: OfficeModel, width: number, caps: Caps): string[] {
  const utf = caps.charset === 'utf8', dot = utf ? '●' : 'o';
  // the brand mark (tokens.ts brandMark): no dots without colour
  const dots: Seg[] = caps.colorDepth === 0 ? [] : [[dot, 'orange'], [dot, 'mint'], [dot, 'violet'], [' ']];
  const left: Seg[] = [[' '], ...dots, [BRAND_NAME, undefined, true], [utf ? ' │ ' : ' | ', 'line'], [t('squad.tagline'), 'muted']];
  const head = spread(left, m.version ? [[`v${n(m.version)} `, 'mint']] : [], width, caps);
  const command = row([[' '], [tail(n(m.where), Math.max(12, Math.floor(width / 3)), caps), 'cyan'], [' $ ', 'muted'], [n(m.command), undefined, true]], width, caps);
  return [head, paint('line', chars(caps).h.repeat(width), caps), command];
}

const runTime = (run: NonNullable<OfficeModel['run']>): string => (run.elapsedMs !== undefined ? duration(run.elapsedMs) : clock(run.startedAt));

/** The run's boxes: its id, its branch, its time, and — at the right edge, never dropped — its state. */
function statusBoxes(m: OfficeModel, width: number, caps: Caps): string[] {
  const utf = caps.charset === 'utf8';
  if (!m.run) return box([row([[t('squad.noRun'), 'muted']], width - 4, caps)], width, 'line', caps);
  const run = m.run;
  const state: { segs: Seg[]; token: Token } = { segs: [[`${glyph(run.state, caps)} ${run.word}`, stateToken(run.state)]], token: stateToken(run.state) };
  const items: { segs: Seg[]; token: Token }[] = [{ segs: [[t('dashboard.top.run', { short: n(run.short) }), undefined, true]], token: 'mint' }];
  if (run.branch) items.push({ segs: [[utf ? '⎇ ' : '', 'muted'], [n(run.branch)]], token: 'line' });
  items.push({ segs: [[utf ? '◷ ' : '', 'muted'], [runTime(run)]], token: 'line' });
  const need = (list: typeof items): number => list.reduce((a, i) => a + widthOf(i.segs) + 4 + 1, 0) + widthOf(state.segs) + 4;
  // What does not fit goes: the branch is cut first, then dropped, then the time; the id and the state stay.
  let shown = items;
  const branchAt = run.branch ? 1 : -1;
  if (need(shown) > width && branchAt === 1) {
    const over = need(shown) - width, bw = widthOf(shown[1]!.segs);
    shown = bw - over >= 6 ? shown.map((it, i) => (i === 1 ? { ...it, segs: [[cutNeutral(`${utf ? '⎇ ' : ''}${n(run.branch!)}` as Neutral, bw - over, { ascii: !utf })] as Seg] } : it)) : [shown[0]!, shown[2]!];
  }
  if (need(shown) > width) shown = [shown[0]!];
  if (need(shown) > width) return box([row(state.segs, width - 4, caps)], width, state.token, caps);
  const boxes = shown.map(i => box([row(i.segs, widthOf(i.segs), caps)], widthOf(i.segs) + 4, i.token, caps));
  const last = box([row(state.segs, widthOf(state.segs), caps)], widthOf(state.segs) + 4, state.token, caps);
  const gap = ' '.repeat(width - need(shown) + 1);
  return [0, 1, 2].map(r => boxes.map(b => b[r]!).join(' ') + gap + last[r]!);
}

function cardLines(c: DeskCard, width: number, caps: Caps, now: number, frame: number): string[] {
  const inner = width - 4, token = mascotToken(c.mascot), none = dash(caps);
  const time = c.mood === 'working' && c.since !== undefined ? duration(now - c.since) : c.durationMs !== undefined ? duration(c.durationMs) : undefined;
  const last = c.last;
  const rows0 = [t('squad.row.model'), t('squad.row.state'), t('squad.row.time'), last?.label ?? t('squad.row.output')];
  const lw = Math.min(Math.max(...rows0.map(l => displayWidth(l))), Math.max(0, inner - 8));
  // The counts are kept whole; the name before them is what gets cut.
  const counts: Seg[] = [];
  if (last?.add !== undefined) counts.push([`+${last.add}`, 'green']);
  if (last?.del !== undefined) counts.push([`${counts.length ? ' ' : ''}${caps.charset === 'utf8' ? '−' : '-'}${last.del}`, 'red']);
  const lastSegs: Seg[] = [];
  if (last?.value) {
    const room = inner - lw - 2 - (counts.length ? widthOf(counts) + 2 : 0);
    const name = n(last.value);
    lastSegs.push([displayWidth(name) <= room ? name : cutNeutral(name, Math.max(1, room), { ascii: caps.charset === 'ascii' })]);
    if (counts.length) lastSegs.push(['  ']);
  }
  lastSegs.push(...counts);
  const rows: [string, Seg[]][] = [
    [t('squad.row.model'), c.model ? [[n(c.model)]] : [[none, 'muted']]],
    [t('squad.row.state'), [[`${glyph(c.state.name, caps)} ${c.state.word}`, stateToken(c.state.name)]]],
    [t('squad.row.time'), time !== undefined ? [[time]] : [[none, 'muted']]],
    [last?.label ?? t('squad.row.output'), lastSegs.length ? lastSegs : [[none, 'muted']]],
  ];
  const body = rows.map(([label, value]) => row([[row([[label]], lw, caps), 'muted'], ['  '], ...value], inner, caps));
  const title: Seg[] = [[MASCOT_NAME[c.mascot], token, true], [` ${dash(caps)} ${n(c.role)}`], [` ${stateGlyph(c, caps, frame)}`, stateToken(c.state.name)]];
  return box(body, width, token, caps, title);
}

/** Where each card goes: equal widths, one column between two cards. */
function slots(m: OfficeModel, width: number): { x: number; width: number }[] {
  const k = Math.max(1, m.cards.length), cw = Math.floor((width - (k - 1)) / k);
  return m.cards.map((_, i) => ({ x: i * (cw + 1), width: cw }));
}

function stepBox(m: OfficeModel, width: number, caps: Caps): string[] {
  const inner = width - 4, s = m.step;
  if (!s) return box([row([[dash(caps), 'muted']], inner, caps)], width, 'line', caps);
  const marks: Seg[] = s.marks.flatMap((name, i): Seg[] => [[(i ? ' ' : '') + glyph(name, caps), stateToken(name)]]);
  const left: Seg[] = [[t('squad.step', { index: s.index, total: s.marks.length }), undefined, true], [` ${mark('sep', caps)} `, 'muted'], [n(s.label)]];
  return box([spread(left, marks, inner, caps)], width, 'line', caps);
}

function logRows(m: OfficeModel, count: number, width: number, caps: Caps): string[] {
  const shown = m.log.slice(-count);
  const names = shown.map(l => (l.who ? MASCOT_NAME[l.who] : n(l.subject ?? '')));
  const nw = Math.min(10, Math.max(0, ...names.map(x => displayWidth(x))));
  const out = shown.map((l, i) => row([
    [`[${clock(l.at)}] `, 'muted'], [names[i]! + ' '.repeat(Math.max(0, nw - displayWidth(names[i]!))), l.who ? mascotToken(l.who) : 'cyan', true],
    [` ${mark('cursor', caps)} `, 'muted'], [n(l.text), l.tone],
  ], width, caps));
  while (out.length < count) out.push(' '.repeat(Math.max(0, width)));
  return out;
}

/** The plain list: one line per mascot (text face, name, state, time), the step in words, the last events. */
function list(m: OfficeModel, caps: Caps, width: number, height: number | undefined, now: number): string[] {
  const sep = ` ${mark('sep', caps)} `;
  const dot = caps.charset === 'utf8' ? '●' : 'o';
  const dots: Seg[] = caps.colorDepth === 0 ? [] : [[dot, 'orange'], [dot, 'mint'], [dot, 'violet'], [' ']];
  const out: string[] = [row([[' '], ...dots, [BRAND_NAME, undefined, true], ...(m.version ? [[` v${n(m.version)}`, 'muted'] as Seg] : [])], width, caps)];
  if (m.run) {
    const left: Seg[] = [[' ' + t('dashboard.top.run', { short: n(m.run.short) })], ...(m.run.branch ? [[sep + n(m.run.branch), 'muted'] as Seg] : []), [sep + runTime(m.run), 'muted']];
    out.push(spread(left, [[`${glyph(m.run.state, caps)} ${m.run.word}`, stateToken(m.run.state)]], width, caps));
  } else out.push(row([[' ' + t('squad.noRun'), 'muted']], width, caps));
  for (const c of m.cards) {
    const time = c.mood === 'working' && c.since !== undefined ? ` ${duration(now - c.since)}` : '';
    const f = face(c.mascot, c.mood, caps), fw = displayWidth(f);
    if (fw + 12 > width) out.push(row([[MASCOT_NAME[c.mascot], mascotToken(c.mascot)], [` ${glyph(c.state.name, caps)} ${c.state.word}${time}`]], width, caps));
    else out.push(f + row([[` ${MASCOT_NAME[c.mascot]}`, mascotToken(c.mascot)], [` ${dash(caps)} ${glyph(c.state.name, caps)} ${c.state.word}${time}`]], width - fw, caps));
  }
  if (m.step) out.push(row([[' ' + t('squad.step', { index: m.step.index, total: m.step.marks.length }), undefined, true], [sep, 'muted'], [n(m.step.label)]], width, caps));
  const room = height === undefined ? 3 : Math.max(0, height - out.length);
  return [...out, ...logRows(m, Math.min(room, height === undefined ? m.log.length : room), width, caps)].slice(0, height ?? Infinity);
}

/**
 * The office's lines, each within `width` columns. `height`: the rows available (the variant is chosen to fit; with
 * `fill`, the event log takes the rows left, so the result is exactly `height` lines). `frame` animates the decoration.
 */
export function renderOffice(m: OfficeModel, caps: Caps, o: { width: number; height?: number; fill?: boolean }, now: number, frame = 0): string[] {
  const { width, height } = o;
  const variant = officeVariant(caps, width, height);
  const still = caps.motion ? frame : 0;
  let lines: string[];
  if (variant === 'list') lines = list(m, caps, width, height, now);
  else {
    const place = slots(m, width);
    const desk: Slot[] = m.cards.map((c, i) => ({ ...place[i]!, mascot: c.mascot, mood: c.mood }));
    const art = variant === 'sprites' ? spriteRow(desk, width, caps, still) : [];
    const cards = m.cards.map((c, i) => cardLines(c, place[i]!.width, caps, now, still));
    const cardRows = cards.length ? cards[0]!.map((_, r) => cards.map(c => c[r]!).join(' ')) : [];
    const fixed = OFFICE_ROWS[variant] - LOG_MIN;
    const logCount = o.fill && height !== undefined ? Math.max(3, height - fixed - 2) : 3;
    const log = box(logRows(m, logCount, width - 4, caps), width, 'line', caps, [[t('dashboard.frame.events'), 'muted']]);
    lines = [...header(m, width, caps), ...statusBoxes(m, width, caps), ...art, ...cardRows, ...stepBox(m, width, caps), ...log];
  }
  if (o.fill && height !== undefined) { lines = lines.slice(0, height); while (lines.length < height) lines.push(''); }
  return lines.map(l => clip(l, width));
}
