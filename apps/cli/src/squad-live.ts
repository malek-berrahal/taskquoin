/**
 * The squad at work, live in the console during a run: one card per agent — its mascot and what it is doing now —,
 * the files the implementer is changing (+/−, read from the working tree, never written) and the clean room. Drawn as
 * a block below the run's lines and redrawn in place; without cursor control nothing is drawn and the console keeps
 * its plain lines. The moods come only from the run's own events; the block is decoration around them.
 */
import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Caps } from './tui/caps.ts';
import { face, mascotOf, mascotToken, pixelArt, scene, sceneWidth, sprite, spriteWidth, type Mood } from './tui/components/mascots.ts';
import { paint } from './tui/tokens.ts';
import { clip, duration, fit } from './tui/text.ts';
import { n as nz } from './tui/neutral.ts';
import { t } from './i18n/index.ts';

export interface Member { id: string; mood: Mood; since?: number; note: string }
export interface Edit { file: string; add: number; del: number; files: number }
export interface SquadState { members: Member[]; edit?: Edit; clean?: 'running' | 'green' | 'red'; startedAt: number }

const NAMES = { archi: 'Archi', bino: 'Bino', pipo: 'Pipo' } as const;
const CARD = 22; const BIG = 33;

export function initialSquad(ids: string[], now: number): SquadState {
  return { startedAt: now, members: [...new Set(ids)].map(id => ({ id, mood: 'waiting' as Mood, note: t('squad.waiting') })) };
}

/** The squad after one run event (pure). Unknown events change nothing. */
export function onSquadEvent(s: SquadState, e: Record<string, unknown>, now: number): SquadState {
  const id = typeof e.agent === 'string' ? e.agent : undefined;
  const set = (m: Partial<Member>) => ({ ...s, members: s.members.map(x => (x.id === id ? { ...x, ...m } : x)) });
  switch (e.type) {
    case 'agent.started': {
      if (!id || !s.members.some(x => x.id === id)) return s;
      const doing = id === 'planner' ? t('squad.planning') : id === 'implementer' ? t('squad.coding') : t('squad.reviewing');
      return { ...set({ mood: 'working', since: now, note: doing }), ...(id === 'implementer' ? { clean: undefined } : {}) };
    }
    case 'agent.finished': {
      if (!id || !s.members.some(x => x.id === id)) return s;
      const ok = e.status === 'completed';
      const next = set({ mood: ok ? 'done' : 'failed', note: ok ? t('squad.done') : t('squad.failed') });
      return id === 'implementer' && ok ? { ...next, clean: 'running' } : next;
    }
    case 'verify.result': return { ...s, clean: e.passed === true ? 'green' : 'red' };
    default: return s;
  }
}

/** The block's lines, each within `columns` display columns: pixel cards when they fit, one text line per agent else. */
export function renderSquad(s: SquadState, caps: Caps, columns: number, now: number, frame: number): string[] {
  const head = paint('muted', fit(`── ${t('squad.title')} · ${duration(now - s.startedAt)} ──`, Math.max(10, columns - 1)), caps);
  const note = (m: Member) => {
    return m.id === 'implementer' && m.mood === 'working' && s.edit
      ? t('squad.editing', { file: nz(s.edit.file.split('/').pop() ?? ''), add: s.edit.add, del: s.edit.del }) : m.note;
  };
  const since = (m: Member) => (m.mood === 'working' && m.since !== undefined ? ` ${duration(now - m.since)}` : '');
  const name = (m: Member) => { const k = mascotOf(m.id); return `${NAMES[k]}${m.id === 'planner' || m.id === 'implementer' || m.id === 'challenger' ? '' : ` · ${nz(m.id)}`}`; };
  const cleanLine = s.clean ? [paint(s.clean === 'red' ? 'red' : s.clean === 'green' ? 'mint' : 'cyan', fit(t(`squad.clean.${s.clean}`), columns - 1), caps)] : [];
  const cards = s.members.slice(0, Math.floor((columns - 1) / CARD));
  if (pixelArt(caps) && cards.length === s.members.length && cards.length) {
    // The desk scenes from the owner's pixel art when the terminal has room for them, the small mascots otherwise.
    const big = (columns - 1) >= s.members.length * BIG && caps.rows >= 32;
    const card = big ? BIG : CARD;
    const rows: string[] = [];
    const sprites = cards.map(m => (big ? scene(mascotOf(m.id), m.mood, caps, frame) : sprite(mascotOf(m.id), caps, m.mood === 'working' ? frame : 0)));
    const width = (m: Member) => (big ? sceneWidth(mascotOf(m.id)) : spriteWidth(mascotOf(m.id)));
    for (let r = 0; r < sprites[0].length; r++) rows.push(cards.map((m, i) => (sprites[i][r] ?? '') + ' '.repeat(card - width(m))).join(''));
    const glyph = (m: Member) => (m.mood === 'done' ? '✔' : m.mood === 'failed' ? '✖' : m.mood === 'working' ? '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[frame % 10] : 'z');
    rows.push(cards.map(m => paint(mascotToken(mascotOf(m.id)), fit(`${name(m)} ${glyph(m)}${since(m)}`, card - 1), caps) + ' ').join(''));
    rows.push(cards.map(m => paint(m.mood === 'failed' ? 'red' : 'muted', fit(note(m), card - 1), caps) + ' ').join(''));
    return [head, ...rows, ...cleanLine].map(l => clip(l, columns - 1));
  }
  return [head, ...s.members.map(m => `${face(mascotOf(m.id), m.mood, caps)} ${paint(mascotToken(mascotOf(m.id)), name(m), caps)} — ${note(m)}${since(m)}`), ...cleanLine].map(l => clip(l, columns - 1));
}

/** The implementer's work so far, read from the working tree (tracked changes and new files); never writes. */
function readEdit(root: string): Promise<Edit | undefined> {
  const git = (args: string[]) => new Promise<string>(res => execFile('git', ['-C', root, ...args], { maxBuffer: 4 << 20 }, (_e, out) => res(out ?? '')));
  return Promise.all([git(['diff', '--numstat', 'HEAD']), git(['ls-files', '--others', '--exclude-standard'])]).then(([num, others]) => {
    const rows = num.split('\n').filter(Boolean).map(l => l.split('\t')).map(([a, d, f]) => ({ f, a: Number(a) || 0, d: Number(d) || 0 }));
    for (const f of others.split('\n').filter(Boolean)) {
      let lines = 0; try { if (statSync(join(root, f)).size < 1 << 20) lines = readFileSync(join(root, f), 'utf8').split('\n').length - 1; } catch { /* gone */ }
      rows.push({ f, a: lines, d: 0 });
    }
    if (!rows.length) return undefined;
    const mtime = (f: string) => { try { return statSync(join(root, f)).mtimeMs; } catch { return 0; } };
    const last = rows.reduce((x, y) => (mtime(y.f) > mtime(x.f) ? y : x));
    return { file: last.f, add: rows.reduce((n, r) => n + r.a, 0), del: rows.reduce((n, r) => n + r.d, 0), files: rows.length };
  });
}

type Stream = { write(chunk: unknown, ...rest: unknown[]): boolean; columns?: number };

/**
 * Runs `f` with the squad drawn below everything it prints. Writes to `out` and `err` first erase the block, and a
 * finished line brings it back; a timer animates it. Disabled (plain pass-through) without cursor control.
 */
export function liveSquad(o: { ids: string[]; caps: Caps; root: string; out: Stream; err: Stream; now?: () => number }) {
  const now = o.now ?? Date.now;
  let state = initialSquad(o.ids, now());
  return {
    event(e: Record<string, unknown>): void { state = onSquadEvent(state, e, now()); },
    async during<T>(f: () => Promise<T>): Promise<T> {
      if (!o.caps.cursor || o.caps.plain) return f();
      state = initialSquad(o.ids, now());
      const origOut = o.out.write; const origErr = o.err.write;
      const raw = (s: string) => origOut.call(o.out, s);
      let shown = 0; let frame = 0; let atLineStart = true; let polling = false;
      const erase = () => { if (shown) { raw(`\x1b[${shown}A\x1b[G\x1b[0J`); shown = 0; } };
      const draw = () => { if (!atLineStart) return; const lines = renderSquad(state, o.caps, o.out.columns ?? 80, now(), frame); raw(lines.join('\n') + '\n'); shown = lines.length; };
      const wrap = (orig: Stream['write'], target: Stream) => (chunk: unknown, ...rest: unknown[]) => {
        erase(); const r = orig.call(target, chunk, ...rest); atLineStart = String(chunk).endsWith('\n'); draw(); return r;
      };
      o.out.write = wrap(origOut, o.out); o.err.write = wrap(origErr, o.err);
      const tick = setInterval(() => {
        frame++;
        if (!polling && state.members.some(m => m.id === 'implementer' && m.mood === 'working')) {
          polling = true; void readEdit(o.root).then(edit => { state = { ...state, edit }; polling = false; }, () => { polling = false; });
        }
        erase(); draw();
      }, 300);
      try { draw(); return await f(); } finally { clearInterval(tick); erase(); o.out.write = origOut; o.err.write = origErr; }
    },
  };
}
