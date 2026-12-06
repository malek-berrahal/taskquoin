/**
 * PROVES: the character sheet's bubbles (zzz, thinking, ✔, ✖) are drawn as pixels at x = sprite width − 3 in the rows
 * kept above the head, only when a caller asks for them (the office and the console squad are unchanged); zzz moves one
 * pixel on odd frames; `lift` raises the sprite; 256 colours draw the same pixels as 24-bit; the text faces have a
 * thinking face (ASCII without the ellipsis character).
 * The snapshots are the half-block rows decoded back to pixels, so they read like the maps in mascots.ts.
 * DOES NOT PROVE: how a given terminal draws half blocks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUBBLE_ROWS, face, spriteRow, SPRITE_ROWS, type Mascot, type Mood } from '../src/tui/components/mascots.ts';
import type { Caps } from '../src/tui/caps.ts';

const caps = (o: Partial<Caps> = {}): Caps => ({ interactive: true, cursor: true, colorDepth: 24, charset: 'utf8', theme: 'dark', motion: true, plain: false, columns: 100, rows: 40, ...o });
/** The bubbles' colours as letters (the maps' own); any other colour is '#'. */
const NAMES: Record<string, string> = { '2;184;179;230': 'z', '2;238;241;248': 'W', '2;18;18;26': 'K', '2;63;184;113': 'G', '2;255;255;255': 'W', '2;229;72;77': 'R' };
/** Half-block rows back to pixel rows ('.' transparent); `any` names every colour '#'. */
function pixels(lines: string[], any = false): string[] {
  const rows: string[] = [];
  const name = (c: string) => (any ? '#' : NAMES[c] ?? '#');
  for (const line of lines) {
    let fg = '', bg = '', top = '', low = '';
    for (const m of line.matchAll(/\x1b\[([0-9;]*)m|([^\x1b])/g)) {
      if (m[1] !== undefined) {
        if (m[1].startsWith('38;')) fg = m[1].slice(3); else if (m[1].startsWith('48;')) bg = m[1].slice(3); else if (m[1] === '49') bg = ''; else if (m[1] === '0') { fg = ''; bg = ''; }
        continue;
      }
      if (m[2] === '▀') { top += name(fg); low += bg ? name(bg) : '.'; } else if (m[2] === '▄') { top += '.'; low += name(fg); } else { top += '.'; low += '.'; }
    }
    rows.push(top, low);
  }
  return rows;
}
const row = (mood: Mood, o: { frame?: number; mascot?: Mascot; depth?: 8 | 24; lift?: number } = {}) =>
  spriteRow([{ x: 0, width: 16, mascot: o.mascot ?? 'archi', mood }], 26, caps({ colorDepth: o.depth ?? 24 }), o.frame ?? 0, { bubbles: true, desk: false, ...(o.lift ? { lift: o.lift } : {}) });

test('each bubble is drawn at x = width − 3 in the 8 pixel rows kept above the head (snapshots, 24-bit)', () => {
  const bubble = (mood: Mood, frame = 0) => pixels(row(mood, { frame })).slice(0, BUBBLE_ROWS * 2).map((r) => r.slice(13));
  assert.deepEqual(bubble('sleeping'), ['.......zzz...', '........z....', '.......zzz...', '.............', '...zz........', '....z........', '...zz........', '.............']);
  assert.deepEqual(bubble('sleeping', 1), ['.............', '.......zzz...', '........z....', '.......zzz...', '.............', '...zz........', '....z........', '...zz........'], 'zzz moves one pixel on odd frames');
  assert.deepEqual(bubble('thinking'), ['.WWWWWWWWW.', 'WWWWWWWWWWW', 'WWKWWKWWKWW', 'WWWWWWWWWWW', '.WWWWWWWWW.', '..WW.......', '.W.........', '...........'].map((r) => r + '..'));
  assert.deepEqual(bubble('done'), ['..GGGGG..', '.GGGGGGG.', 'GGGGGGGWG', 'GGGGGGWGG', 'GWGGGWGGG', 'GGWGWGGGG', '.GGWGGGG.', '..GGGGG..'].map((r) => r + '....'));
  assert.deepEqual(bubble('failed'), ['..RRRRR..', '.RRRRRRR.', 'RRWRRRWRR', 'RRRWRWRRR', 'RRRRWRRRR', 'RRRWRWRRR', '.RWRRRWR.', '..RRRRR..'].map((r) => r + '....'));
  for (const mood of ['waiting', 'working'] as const) assert.ok(bubble(mood).every((r) => /^\.+$/.test(r)), `${mood}: no bubble`);
  const all = pixels(row('done'));
  assert.equal(all.length, (BUBBLE_ROWS + SPRITE_ROWS) * 2, 'bubble rows + sprite rows, no desk');
  assert.ok(all.slice(0, 8).every((r) => /^\.{13}/.test(r)), 'nothing left of the bubble in the kept rows');
  assert.match(all[8]!, /^\.{5}[^.]{5}\./, 'the sprite starts right under them');
});

test('256 colours draw the same pixels as 24-bit, with 256-colour codes only', () => {
  for (const mood of ['sleeping', 'thinking', 'done', 'failed'] as const) {
    const deep = row(mood); const c256 = row(mood, { depth: 8 });
    assert.deepEqual(pixels(c256, true), pixels(deep, true), mood);
    assert.ok(c256.every((l) => ![...l.matchAll(/\x1b\[(3|4)8;2;/g)].length), `${mood}: no 24-bit code`);
  }
});

test('lift raises the sprite into the kept rows; the office (no option) keeps its desk and draws no bubble', () => {
  const still = pixels(row('done')); const up = pixels(row('done', { lift: 1 }));
  assert.equal(up[7]!.slice(0, 13), still[8]!.slice(0, 13), 'the first sprite row moved up one pixel');
  const office = spriteRow([{ x: 0, width: 26, mascot: 'bino', mood: 'done' }], 26, caps());
  assert.equal(office.length, SPRITE_ROWS + 1, 'sprite + desk, nothing kept above');
  assert.ok(!pixels(office).join('').includes('G'), 'no ✔ bubble outside the first-run flow');
});

test('text faces: a thinking face for each mascot, sleeping reads as zzz; ASCII has no ellipsis character', () => {
  const plain = caps({ colorDepth: 0 });
  assert.deepEqual((['archi', 'bino', 'pipo'] as const).map((m) => face(m, 'thinking', plain)), ['[=](o_o) …', '[O-O] …', '(-_-)=o …']);
  assert.deepEqual((['archi', 'bino', 'pipo'] as const).map((m) => face(m, 'sleeping', plain)), ['[=](-_-) zzz', '[O-O] zzz', '(-_-)=o zzz']);
  assert.equal(face('bino', 'thinking', caps({ colorDepth: 0, charset: 'ascii' })), '[O-O] ...');
});
