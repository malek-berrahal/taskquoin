/**
 * The squad's mascots, from the owner's character sheet (2026-12): Archi the planner (hard hat), Bino the implementer
 * (glasses), Pipo the critic (pipe). Pixel art drawn with half blocks — one cell holds two pixels, in 24-bit or 256
 * colours; with fewer colours, ASCII or plain mode, a text face. Decorative only: the mood comes from the real run.
 */
import type { Caps } from '../caps.ts';
import { paint } from '../tokens.ts';

export type Mascot = 'archi' | 'bino' | 'pipo';
/** `sleeping` and `thinking` come from the character sheet's poses; only the first-run flow uses them for now. */
export type Mood = 'working' | 'waiting' | 'done' | 'failed' | 'sleeping' | 'thinking';

const PALETTE: Record<string, [number, number, number]> = {
  K: [18, 18, 26], Y: [245, 195, 70], y: [210, 150, 45], O: [255, 160, 105], o: [225, 120, 75], M: [100, 240, 195], m: [55, 185, 150],
  W: [228, 238, 250], L: [140, 180, 235], V: [185, 150, 245], v: [140, 105, 210], G: [75, 80, 105], g: [135, 140, 165], B: [180, 95, 45], S: [205, 205, 215],
};

/** 16 to 18 pixels wide, 20 high ('.' is transparent). Smoke ('S') rises one row on odd frames. */
const SPRITES: Record<Mascot, string[]> = {
  archi: [
    '.....KKKKK......', '...KKKYYYKKK....', '..KOYKYYYKYKK...', '.KYYYKYYYKYYYK..', '.KyyyKYYYKYyyKK.', 'KYYYYYYYYYYYYYY.',
    'KYKKKKKKKKKKKKK.', 'KKOOOOOOOOOOOKK.', '.KOOKKOOOOKOOO..', '.KOOOKOOOOKOOK..', '..KOOOOKKOOOOK..', '...KOOOOOOOKKWKK',
    '...KOoKKKBBKWWWK', '..KOOOOOOOKKLLW.', '.KOOKOOOOOKSLLK.', '..OOKOOOOKLLKK..', '..KKKOOOOKKKOOK.', '....OOOKKOOKKK..',
    '....OOOKKOOK....', '....KKKKKKKK....',
  ],
  bino: [
    '.....KKKKK.....', '...KKMMMMMKK...', '..KMMMMMMMMMK..', '.KMMMMMMMMMMMK.', 'KMKKKKMMMKKKKMK', 'KMKWWWKKKWWWKMK',
    'KMKWKWKMKWKWKMK', 'KMKWWWKMKWWWKMK', 'KMMKKKMMMKKKMMK', '.KMMMMMMMMMMMK.', '..KMMMKKKMMMK..', '..KKMKKKKKKKK..',
    '.KKMMKgggggggK.', '.KMMKKGGGGGGGK.', '.KMMMKGGMMGMGK.', '..KMMKGGGGGGGK.', '...KKKKKKKKKGK.', '...KMMKKKMMK...',
    '...KMMMKMMMK...', '...KKKKKKKKK...',
  ],
  pipo: [
    '.....KKKKK........', '...KKVVVVVKK......', '..KVVVVVVVVVK..SS.', '.KVVVVVVVVVVVK.SS.', 'KVVVVVVVVKKKVK..SS', 'KVVVVVVVVVVVVK..SS',
    'KVVVVKVVVVKVVK.S..', 'KVVVVKVVVVKVVK....', '.KVVVVVVVVVVVKBBK.', '.KVVVVVVVVKKBBBBK.', '..KVVVVVVVKKKKKK..', '...KVVKKKK.GKK....',
    '..KVVVVVKgGGGK....', '..VVVVVVKLGGGK....', '..VVKVVKKKGGLK....', '..VVKVVKgKKgK.....', '..KKVVVKKVKK......', '...KVVVVVVVK......',
    '...KVVV.KVVK......', '....KKK.KKKK......',
  ],
};

/** The sprite's width in cells (one pixel per column). */
export const spriteWidth = (m: Mascot): number => SPRITES[m][0].length;
/** The sprite's height in terminal rows (two pixels per row). */
export const SPRITE_ROWS = 10;

/** True when the terminal can show the pixel art: 256 or 24-bit colours, UTF-8, not plain. */
export const pixelArt = (caps: Caps): boolean => caps.colorDepth >= 8 && caps.charset === 'utf8' && !caps.plain;

const to256 = ([r, g, b]: [number, number, number]) => 16 + 36 * Math.round(r / 51) + 6 * Math.round(g / 51) + Math.round(b / 51);
const sgr = (layer: 38 | 48, c: RGB, caps: Caps) => (caps.colorDepth === 24 ? `\x1b[${layer};2;${c.join(';')}m` : `\x1b[${layer};5;${to256(c)}m`);

type RGB = [number, number, number];
type Grid = (RGB | undefined)[][];

/**
 * A pixel grid as half-block terminal rows: the upper pixel is the foreground of `▀`, the lower one its background.
 * A colour code is written only where the colour changes, so a frame stays small; every row ends with a reset.
 */
function blocks(grid: Grid, caps: Caps): string[] {
  const out: string[] = [];
  const same = (x: RGB | undefined, y: RGB | undefined) => (x === y) || (!!x && !!y && x[0] === y[0] && x[1] === y[1] && x[2] === y[2]);
  for (let r = 0; r < grid.length; r += 2) {
    let line = ''; let fg: RGB | undefined; let bg: RGB | undefined; const up = grid[r]; const low = grid[r + 1] ?? [];
    for (let c = 0; c < up.length; c++) {
      const top = up[c]; const bottom = low[c];
      const wantBg = top && bottom ? bottom : undefined; const wantFg = top ?? bottom;
      if (!same(bg, wantBg)) { line += wantBg ? sgr(48, wantBg, caps) : '\x1b[49m'; bg = wantBg; }
      if (wantFg && !same(fg, wantFg)) { line += sgr(38, wantFg, caps); fg = wantFg; }
      line += !top && !bottom ? ' ' : top ? '▀' : '▄';
    }
    out.push(line + '\x1b[0m');
  }
  return out;
}

/** Pixel rows (one character per pixel) to half-block terminal rows. */
function halfBlocks(px: string[], color: (ch: string) => RGB | undefined, caps: Caps): string[] {
  return blocks(px.map(row => [...row].map(color)), caps);
}

/**
 * A mascot's pixels for a frame: on odd frames the smoke ('S') rises one row, and Bino types — the text on his
 * screen changes and two sparks fly beside the laptop.
 */
function pose(m: Mascot, frame: number): string[] {
  const px = SPRITES[m];
  if (frame % 2 === 0 || m === 'archi') return px; // Archi reads: nothing of his moves
  const moved = px.map((row, r) => [...row].map((ch, c) => (ch === 'S' ? '.' : ch === '.' && px[r + 1]?.[c] === 'S' ? 'S' : ch)).join(''));
  if (m !== 'bino') return moved;
  const set = (r: number, c: number, ch: string): void => { moved[r] = moved[r]!.slice(0, c) + ch + moved[r]!.slice(c + 1); };
  set(14, 7, 'M'); set(14, 8, 'G'); set(14, 10, 'G'); set(14, 11, 'M'); set(15, 8, 'M'); set(11, 13, 'M'); set(12, 14, 'M');
  return moved;
}

/** The rows of one small mascot, or [] when the terminal cannot show pixel art. Odd frames move it (smoke, typing). */
export function sprite(m: Mascot, caps: Caps, frame = 0): string[] {
  if (!pixelArt(caps)) return [];
  return halfBlocks(pose(m, frame), (ch) => PALETTE[ch], caps);
}

/** The desk scenes from the owner's pixel art (36 pixels high, one frame per pose), and their palette. */
const SCENE_PALETTE: [number, number, number][] = [[8, 8, 8], [88, 248, 200], [184, 136, 248], [200, 120, 104], [248, 152, 88], [56, 56, 72], [248, 200, 72], [168, 104, 88], [248, 248, 248], [216, 216, 232], [168, 88, 56], [168, 168, 184], [136, 88, 72], [168, 200, 248], [88, 152, 248], [136, 152, 168], [88, 88, 104], [120, 152, 216], [136, 72, 40]];
const SCENES: Record<Mascot, string[][]> = {
  archi: [
    ['...........000000..........', '..........00666660.........', '.........0006666600........', '.......00660666660400......', '......0666606666606660.....', '.....066666066666066660....', '.....066666066666066660....', '....00000000666660000000...', '....00666666666666666600...', '...0666600666660000066660..', '..066000000000000000000660.', '..060044404444444440440060.', '...0044440044444400044400..', '....04444440444440044440...', '....04444400444440044440...', '....00444400444440044440...', '..0080044444444440444440...', '.0800804444440004444440....', '080bg004004444444444400....', '0888880088044444444440.....', '.088888ee8044444000000000..', '.00h8ee8e80000000000000000.', '..08888eee004440555555f550.', '..440eee8e8044405555155550.', '.04440e8ee804405511515150..', '.04440e888804405551515150..', '..00088000000005555555550..', '.00000000000555000000000000', '.03333333333333333333333330', '.03333333333333333333333330', '..000000000000000000000000.', '...0cc0c044440444440c0700..', '...07707044440444400c0770..', '...0770.044440444440.0770..', '...0700..0444004440..0770..', '...0000...000..0000..0000..'],
  ],
  bino: [
    ['.........................', '.........................', '.........................', '.........................', '.........0000000.........', '.......00000000100.......', '......0001111111110......', '.....001111111111110.....', '....01110011111111110....', '...0111100011111111110...', '...0111000011111000010...', '..011001110011101110010..', '..010011111001011111000..', '..010011100000010011000..', '..000011100000010011000..', '..010011100001010111000..', '..011001110011001110000..', '...0110000011111000010...', '....011000100001111100...', '....01111111101111110....', '.....0011111110000000....', '.......00111100000000000.', '.....0011000005555555550.', '....01101111105555555550.', '...01111011105515155150..', '...01111001105511151550..', '...00110000005555555550..', '0000000000555000000000000', '0333333333333333333333330', '0333333333333333333333330', '.00000000000000000000000.', '..07c0c01111011110c0c70..', '..0cc0c0111101111070cc0..', '..7700.01111011110..077..', '..770...111000110...077..', '..000...000...000...0000.'],
    ['..........................', '..........................', '..........................', '..........................', '.........0000000..........', '.......00111111100........', '.....00111111111110.......', '....01111111111111100.....', '...011100011111111110.....', '...0111111011111111100....', '...0110000111111000110....', '..011001110011001110000...', '..010111111001011111000...', '..010111100000010011000...', '..000111100010010011000...', '..010011111011011111000...', '...0100111001110111000....', '...0110000111111000100.1..', '....01111110001111100.1...', '.....011111111111100.....1', '......0001111000000000001.', '......000000005550ffff00..', '.....0111001055555555550..', '....01101101005555515550..', '...01111010005515151150...', '...01111010005511151550...', '...01100000005555555550...', '0000000005550000000000000.', '0333333333333333333333330.', '0333333333333333333333330.', '.00000000000000000000000..', '..0c70c01111011110c0770...', '..0770c01111011110c0c70...', '..770000111101111000077...', '..770...011000110...077...', '..000...0000.0000...000...'],
    ['...........................', '...........................', '...........................', '...........................', '.........0000000...........', '.......00111111100.........', '.....00111111111110........', '....0111111111111110.......', '...011100011111111110......', '...011111101111111110......', '...0110000111111000110.....', '..011001110011001110000....', '..010111111001011111000....', '..010111100000010011000....', '..000111100000010011000....', '..010111111000011111000....', '...0100111001110111000.....', '...0110000111111000000.1.1.', '....0111111000111110..1.1..', '.....011111111111100......1', '......000111110000000000.1.', '.......0000000g55ffffff0...', '.....0.11001005555555550...', '....011011.0105555515550...', '...01111011005515155150....', '...01111011005551151550....', '...00100000005555555550....', '000000000555.000000000000..', '0333333333333333333333330..', '0333333333333333333333330..', '.00000000000000000000000...', '..0770c01111011110c0770....', '..0770c01111011110c0770....', '..7700001111011110000770...', '..770...011000110...077....', '..000...000...000...000....'],
  ],
  pipo: [
    ['............................', '............................', '............................', '............................', '.........00000000...........', '.......000222222000.........', '......00222222222200........', '.....0022222222222200.......', '....00222222222222220.....9.', '...0022222222222002220....98', '...0022222222220222220..999.', '..022222222202222222220.99..', '..022220000002222222220.....', '..022222220022220022220.....', '..0022222200222200222200....', '..00000222002222202200aa0...', '.00000b02222222200000aaa0...', '.0b00d0022222200000i0aaa0...', '0b0d88d0022222222220aaa0....', '0b0ddddb022222222220000.....', '.000dd0b02222200000000......', '.00000b00000000000000000....', '..0b0b022222205555555550....', '...000022222205555155550....', '..0222202222055515151550....', '..022220222205551515150.....', '..0222202200055555555550....', '00000000000550000000000000..', '00333333333333333333333330..', '03333333333333333333333330..', '.000000000000000000000000...', '...c70c022220222220c0c0.....', '..0770c022220222220c070.....', '..0700.022220222220.0770....', '..070...0222002220..0070....', '..000....000..0000..0000....'],
    ['..............................', '..............................', '..............................', '..............................', '.........00000000.............', '.......000222222200.......999.', '......02222222222220........99', '....00222222222222220....99999', '....022222222222202220..99999.', '...0022222222220022220..99....', '...02222222222202222220..999..', '...22222222202222222220..99...', '..002220000022222222220.9.....', '..0222222200222200222209......', '..00002222002222002200000.....', '..0bbb022222222222220aaa0.....', '.0b000b02222222200000aaa0.....', '0b0d8d0b02222220220aaaaa0.....', '0b0dd8d0022222222220a000......', '0b0dddd002222222222000........', '.0b0dd0b0022220000000000......', '..0b00b02000000gg5fbfff00.....', '...0000222222055555555500.....', '...0000022222055551515500.....', '..0222202222055515151150......', '..0222202222005515151550......', '..0022002200055555555550......', '.0000000000550000000000000....', '.0333333333333333333333330....', '.0333333333333333333333330....', '..00000000000000000000000.....', '...070c02222022222070c70......', '...070c022220222220c0770......', '..0770002222022222000070......', '..0770..0222002220..0070......', '..0000...000..0000..0000......'],
  ],
};

/** A desk scene's width in cells, and its height in terminal rows. */
export const sceneWidth = (m: Mascot): number => Math.max(...SCENES[m].map(f => f[0].length));
export const SCENE_ROWS = 18;

/** The mascot at its desk, as drawn on the owner's sheet: Bino types (two frames) and Pipo's pipe smokes while they work. */
export function scene(m: Mascot, mood: Mood, caps: Caps, frame = 0): string[] {
  if (!pixelArt(caps)) return [];
  const fs = SCENES[m]; const w = sceneWidth(m);
  const pick = mood !== 'working' || fs.length === 1 ? fs[0] : m === 'bino' ? fs[1 + (frame % 2)] : fs[frame % fs.length];
  return halfBlocks(pick.map(r => r.padEnd(w, '.')), (ch) => (ch === '.' ? undefined : SCENE_PALETTE[parseInt(ch, 36)]), caps);
}

/** Where a mascot goes in the office row: its first cell and the cells it may use. */
export interface Slot { x: number; width: number; mascot: Mascot; mood: Mood }
/** The desk under each mascot of the office row: one terminal row. */
export const DESK_ROWS = 1;
const DESK: RGB[] = [[200, 120, 104], [136, 88, 72]];

/**
 * The character sheet's bubbles (owner, 2026-12-06), drawn as pixels at x = sprite width − 3 in the rows kept above the
 * head: zzz (sleeping, it moves one pixel on odd frames), a speech bubble (thinking), a green ✔ (done), a red ✖ (failed).
 */
const BUBBLES: Partial<Record<Mood, { px: string[]; colors: Record<string, RGB> }>> = {
  sleeping: { colors: { z: [184, 179, 230] }, px: ['.......zzz', '........z.', '.......zzz', '..........', '...zz.....', '....z.....', '...zz.....'] },
  thinking: { colors: { W: [238, 241, 248], K: [18, 18, 26] }, px: ['.WWWWWWWWW.', 'WWWWWWWWWWW', 'WWKWWKWWKWW', 'WWWWWWWWWWW', '.WWWWWWWWW.', '..WW.......', '.W.........'] },
  done: { colors: { G: [63, 184, 113], W: [255, 255, 255] }, px: ['..GGGGG..', '.GGGGGGG.', 'GGGGGGGWG', 'GGGGGGWGG', 'GWGGGWGGG', 'GGWGWGGGG', '.GGWGGGG.', '..GGGGG..'] },
  failed: { colors: { R: [229, 72, 77], W: [255, 255, 255] }, px: ['..RRRRR..', '.RRRRRRR.', 'RRWRRRWRR', 'RRRWRWRRR', 'RRRRWRRRR', 'RRRWRWRRR', '.RWRRRWR.', '..RRRRR..'] },
};
/** The terminal rows kept above a sprite for its bubble (8 pixels), whatever the mood: the layout never jumps. */
export const BUBBLE_ROWS = 4;
/** How far a bubble reaches right of its sprite, in cells (the widest bubble starts 3 cells inside it). */
export const BUBBLE_REACH = Math.max(...Object.values(BUBBLES).map(b => b!.px[0]!.length)) - 3;

/**
 * The small mascots, each centred in its slot, on one canvas exactly `width` columns wide: SPRITE_ROWS lines, plus
 * DESK_ROWS for a desk under each (unless `desk` is false), plus BUBBLE_ROWS above for the bubbles (`bubbles`).
 * A working mascot moves with `frame` (Bino types, Pipo's pipe smokes); `lift` raises every sprite by that many pixels.
 */
export function spriteRow(slots: Slot[], width: number, caps: Caps, frame = 0, o: { bubbles?: boolean; desk?: boolean; lift?: number } = {}): string[] {
  if (!pixelArt(caps) || width <= 0) return [];
  const H = SPRITE_ROWS * 2; const top = o.bubbles ? BUBBLE_ROWS * 2 : 0; const desk = o.desk === false ? 0 : DESK_ROWS * 2;
  const grid: Grid = Array.from({ length: top + H + desk }, () => new Array<RGB | undefined>(width).fill(undefined));
  const put = (x: number, y: number, col: RGB | undefined): void => { if (col && x >= 0 && x < width && y >= 0) grid[y]![x] = col; };
  for (const s of slots) {
    const px = pose(s.mascot, s.mood === 'working' ? frame : 0); const w = spriteWidth(s.mascot); const x = s.x + Math.max(0, Math.floor((s.width - w) / 2));
    px.forEach((row, r) => [...row].forEach((ch, c) => put(x + c, top - (o.lift ?? 0) + r, PALETTE[ch])));
    if (desk) for (let c = Math.max(s.x, x - 3); c < Math.min(s.x + s.width, x + w + 3, width); c++) { grid[top + H]![c] = DESK[0]; grid[top + H + 1]![c] = DESK[1]; }
    const b = o.bubbles ? BUBBLES[s.mood] : undefined;
    const dy = s.mood === 'sleeping' ? frame % 2 : 0;
    b?.px.forEach((row, r) => [...row].forEach((ch, c) => put(x + w - 3 + c, dy + r, b.colors[ch])));
  }
  return blocks(grid, caps);
}

/** A mascot's name in its body colour (the sprite's own pixels where they show, its token otherwise). */
export function tint(m: Mascot, text: string, caps: Caps): string {
  return pixelArt(caps) ? `${sgr(38, PALETTE[BODY[m]]!, caps)}${text}\x1b[39m` : paint(TOKEN[m], text, caps);
}
const BODY: Record<Mascot, string> = { archi: 'O', bino: 'M', pipo: 'V' };

const FACES: Record<Mascot, Record<Mood, string>> = {
  archi: { working: '[=](o_o)', waiting: '[=](-_-) zzz', done: '[=](^_^)', failed: '[=](>_<)', sleeping: '[=](-_-) zzz', thinking: '[=](o_o) …' },
  bino: { working: '[O-O] tac tac', waiting: '[O-O] zzz', done: '[^O^]', failed: '[x_x]', sleeping: '[O-O] zzz', thinking: '[O-O] …' },
  pipo: { working: '(-_-)=o ~', waiting: '(-_-)=o zzz', done: '(^_^)=o', failed: '(-_o)=o', sleeping: '(-_-)=o zzz', thinking: '(-_-)=o …' },
};
const TOKEN: Record<Mascot, 'orange' | 'mint' | 'violet'> = { archi: 'orange', bino: 'mint', pipo: 'violet' };

/** A one-line text face for terminals without pixel art (ASCII, coloured when the caps allow). */
export const face = (m: Mascot, mood: Mood, caps: Caps): string => paint(TOKEN[m], caps.charset === 'ascii' ? FACES[m][mood].replace('…', '...') : FACES[m][mood], caps);
/** The mascot's colour token, for its name. */
export const mascotToken = (m: Mascot): 'orange' | 'mint' | 'violet' => TOKEN[m];
/** Which mascot an agent gets: the planner Archi, the implementer Bino, every critic or reviewer Pipo. */
export const mascotOf = (agentId: string): Mascot => (agentId === 'planner' ? 'archi' : agentId === 'implementer' ? 'bino' : 'pipo');
