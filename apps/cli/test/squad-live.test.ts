/**
 * PROVES:
 *  - the squad's moods come from the run's events only (started → working, finished → done or failed, verify → clean room);
 *  - the block fits the terminal at 40..200 columns, with pixel art (24-bit and 256) or text faces (16 colours, ASCII,
 *    no colour), and writes no escape at all without colour; a hostile file name is shown as markers;
 *  - liveSquad erases its block before anything is printed and redraws it after, restores the streams, and draws
 *    nothing without cursor control.
 * DOES NOT PROVE: how it looks — see the docs screen.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialSquad, liveSquad, onSquadEvent, renderSquad } from '../src/squad-live.ts';
import { SCENE_ROWS, SPRITE_ROWS } from '../src/tui/components/mascots.ts';
import { displayWidth } from '../src/i18n/width.ts';
import type { Caps } from '../src/tui/caps.ts';

const caps = (o: Partial<Caps> = {}): Caps => ({ interactive: true, cursor: true, colorDepth: 24, charset: 'utf8', theme: 'dark', motion: true, plain: false, columns: 100, rows: 40, ...o });
const visible = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const IDS = ['planner', 'implementer', 'challenger'];

test('moods follow the events: started, finished, failed, clean room', () => {
  let s = initialSquad(IDS, 0);
  assert.deepEqual(s.members.map(m => m.mood), ['waiting', 'waiting', 'waiting']);
  s = onSquadEvent(s, { type: 'agent.started', agent: 'planner' }, 1000);
  s = onSquadEvent(s, { type: 'agent.finished', agent: 'planner', status: 'completed' }, 2000);
  s = onSquadEvent(s, { type: 'agent.started', agent: 'challenger' }, 3000);
  s = onSquadEvent(s, { type: 'agent.finished', agent: 'challenger', status: 'failed' }, 4000);
  s = onSquadEvent(s, { type: 'agent.started', agent: 'implementer' }, 5000);
  assert.deepEqual(s.members.map(m => m.mood), ['done', 'working', 'failed']);
  s = onSquadEvent(s, { type: 'agent.finished', agent: 'implementer', status: 'completed' }, 6000);
  assert.equal(s.clean, 'running');
  assert.equal(onSquadEvent(s, { type: 'verify.result', passed: true }, 7000).clean, 'green');
  assert.equal(onSquadEvent(s, { type: 'verify.result', passed: false }, 7000).clean, 'red');
  assert.equal(onSquadEvent(s, { type: 'agent.started', agent: 'ghost' }, 1), s, 'an unknown agent changes nothing');
});

test('the block fits every width, pixel art or text faces, no escape without colour, hostile file names marked', () => {
  let s = onSquadEvent(initialSquad(IDS, 0), { type: 'agent.started', agent: 'implementer' }, 0);
  s = { ...s, edit: { file: 'src/\x1b[31mevil\u202e.php', add: 12, del: 3, files: 2 } };
  for (const c of [caps(), caps({ colorDepth: 8 }), caps({ colorDepth: 4 }), caps({ charset: 'ascii' }), caps({ colorDepth: 0 })]) {
    for (const cols of [40, 60, 80, 100, 200]) {
      const lines = renderSquad(s, c, cols, 42_000, 3);
      for (const l of lines) assert.ok(displayWidth(visible(l)) <= cols - 1, `${cols} cols, depth ${c.colorDepth}: ${JSON.stringify(visible(l))}`);
      const all = lines.join('\n');
      assert.ok(!/\u202e/.test(all) && !/\x1b\[31mevil/.test(all), 'the file name is neutralised');
      if (c.colorDepth === 0) assert.ok(!all.includes('\x1b'), 'no escape without colour');
    }
  }
  assert.equal(renderSquad(s, caps(), 100, 0, 0).length, 1 + SCENE_ROWS + 2, 'room enough: the desk scenes from the pixel art');
  assert.equal(renderSquad(s, caps({ rows: 24 }), 100, 0, 0).length, 1 + SPRITE_ROWS + 2, 'a short terminal: the small mascots');
  assert.equal(renderSquad(s, caps(), 80, 0, 0).length, 1 + SPRITE_ROWS + 2, 'a narrower one too');
  assert.match(visible(renderSquad(s, caps({ colorDepth: 0 }), 100, 0, 0).join('\n')), /Bino — .*evil/);
});

test('liveSquad erases the block before each print, redraws it after, restores the streams; none without cursor', async () => {
  const written: string[] = []; const out = { columns: 100, write(c: unknown) { written.push(String(c)); return true; } };
  const err = { write(c: unknown) { written.push(String(c)); return true; } };
  const origOut = out.write; const live = liveSquad({ ids: IDS, caps: caps(), root: '/nonexistent', out, err, now: () => 0 });
  await live.during(async () => { out.write('line one\n'); err.write('an error\n'); });
  const joined = written.join('');
  assert.ok(joined.includes('line one\n') && joined.includes('an error\n'));
  assert.ok(/\x1b\[\d+A\x1b\[G\x1b\[0J/.test(joined), 'the block is erased in place');
  assert.equal(out.write, origOut, 'the stream is restored');
  assert.ok(joined.endsWith('an error\n') || /\x1b\[\d+A\x1b\[G\x1b\[0J$/.test(joined), 'nothing left drawn after the run');
  const plain: string[] = []; const o2 = { columns: 100, write(c: unknown) { plain.push(String(c)); return true; } };
  await liveSquad({ ids: IDS, caps: caps({ cursor: false }), root: '/x', out: o2, err: o2, now: () => 0 }).during(async () => { o2.write('only this\n'); });
  assert.deepEqual(plain, ['only this\n'], 'TERM=dumb or a pipe: no block at all');
});
