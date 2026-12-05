/**
 * The squad's mascots, from the owner's character sheet (2026-12): Archi the planner (hard hat), Bino the implementer
 * (glasses), Pipo the critic (pipe). Pixel art drawn with half blocks — one cell holds two pixels, in 24-bit or 256
 * colours; with fewer colours, ASCII or plain mode, a text face. Decorative only: the mood comes from the real run.
 */
import type { Caps } from '../caps.ts';
import { paint } from '../tokens.ts';

export type Mascot = 'archi' | 'bino' | 'pipo';
export type Mood = 'working' | 'waiting' | 'done' | 'failed';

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
const sgr = (layer: 38 | 48, c: [number, number, number], caps: Caps) => (caps.colorDepth === 24 ? `\x1b[${layer};2;${c.join(';')}m` : `\x1b[${layer};5;${to256(c)}m`);

/** The rows of one mascot, or [] when the terminal cannot show pixel art. Odd frames move the smoke up a row. */
export function sprite(m: Mascot, caps: Caps, frame = 0): string[] {
  if (!pixelArt(caps)) return [];
  let px = SPRITES[m];
  if (frame % 2 === 1) px = px.map((row, r) => [...row].map((ch, c) => (ch === 'S' ? '.' : ch === '.' && px[r + 1]?.[c] === 'S' ? 'S' : ch)).join(''));
  const out: string[] = [];
  for (let r = 0; r < px.length; r += 2) {
    let line = '';
    for (let c = 0; c < px[r].length; c++) {
      const top = PALETTE[px[r][c]]; const bottom = PALETTE[px[r + 1]?.[c] ?? '.'];
      if (!top && !bottom) line += '\x1b[0m ';
      else if (top && bottom) line += `\x1b[0m${sgr(38, top, caps)}${sgr(48, bottom, caps)}▀`;
      else line += `\x1b[0m${sgr(38, (top ?? bottom)!, caps)}${top ? '▀' : '▄'}`;
    }
    out.push(line + '\x1b[0m');
  }
  return out;
}

const FACES: Record<Mascot, Record<Mood, string>> = {
  archi: { working: '[=](o_o)', waiting: '[=](-_-) zzz', done: '[=](^_^)', failed: '[=](>_<)' },
  bino: { working: '[O-O] tac tac', waiting: '[O-O] zzz', done: '[^O^]', failed: '[x_x]' },
  pipo: { working: '(-_-)=o ~', waiting: '(-_-)=o zzz', done: '(^_^)=o', failed: '(-_o)=o' },
};
const TOKEN: Record<Mascot, 'orange' | 'mint' | 'violet'> = { archi: 'orange', bino: 'mint', pipo: 'violet' };

/** A one-line text face for terminals without pixel art (ASCII, coloured when the caps allow). */
export const face = (m: Mascot, mood: Mood, caps: Caps): string => paint(TOKEN[m], FACES[m][mood], caps);
/** The mascot's colour token, for its name. */
export const mascotToken = (m: Mascot): 'orange' | 'mint' | 'violet' => TOKEN[m];
/** Which mascot an agent gets: the planner Archi, the implementer Bino, every critic or reviewer Pipo. */
export const mascotOf = (agentId: string): Mascot => (agentId === 'planner' ? 'archi' : agentId === 'implementer' ? 'bino' : 'pipo');
