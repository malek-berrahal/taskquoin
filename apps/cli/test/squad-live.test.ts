/**
 * PROVES:
 *  - the squad's moods come from the run's events only (started → working, finished → done or failed, verify → clean room);
 *  - the block fits the terminal at 40..200 columns, with pixel art (24-bit and 256) or text faces (16 colours, ASCII,
 *    no colour), and writes no escape at all without colour; a hostile file name is shown as markers;
 *  - with room (100 columns, 35 rows, pixel art) and a context the block is the squad's office with the small mascots
 *    at their desks; cards, step and log come from the events (model, time, file and +/−, target, run id);
 *    another run's event starts a fresh squad; an approval of the same run keeps what the squad did;
 *  - liveSquad erases its block before anything is printed and redraws it after, restores the streams, and draws
 *    nothing without cursor control.
 * DOES NOT PROVE: how it looks — see the docs screen.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialSquad, liveSquad, officeOfSquad, onSquadEvent, renderSquad, type SquadContext } from '../src/squad-live.ts';
import { OFFICE_ROWS } from '../src/tui/components/squad-office.ts';
import { SPRITE_ROWS } from '../src/tui/components/mascots.ts';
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

test('live (wave 3a): a gesture is the working desk\'s note, in the run lines\' words; gestures and messages never fill the office log', () => {
  let s = onSquadEvent(initialSquad(IDS, 0), { type: 'agent.started', runId: 'r', agent: 'planner' }, 1000);
  const logged = s.log?.length ?? 0;
  s = onSquadEvent(s, { type: 'agent.gesture', runId: 'r', agent: 'planner', tool: 'read', name: 'Read', target: 'composer\u001b[2J.json', marked: 1 }, 1100);
  assert.equal(s.members[0]!.note, 'reads composer‹ESC›[2J.json');
  s = onSquadEvent(s, { type: 'agent.gesture', runId: 'r', agent: 'planner', tool: 'run', name: 'Bash', target: 'npm test', ok: false, followUp: true, marked: 0 }, 1200);
  assert.equal(s.members[0]!.note, 'reads composer‹ESC›[2J.json', 'a follow-up is not a new gesture');
  s = onSquadEvent(s, { type: 'agent.message', runId: 'r', agent: 'planner', text: 'PLAN', marked: 0 }, 1300);
  assert.equal(s.log?.length ?? 0, logged, 'the office log keeps the run\'s own events');
  const idle = onSquadEvent(s, { type: 'agent.gesture', runId: 'r', agent: 'implementer', tool: 'read', name: 'Read', target: 'x', marked: 0 }, 1400);
  assert.equal(idle.members[1]!.note, s.members[1]!.note, 'a desk that is not working keeps its note');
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

const CTX: SquadContext = { version: '2026.11.0', where: '~/shop', command: 'taskquoin run "add the total"', branch: 'taskquoin/total', agents: { planner: { runtime: 'claude' }, implementer: { runtime: 'claude', model: 'configured-model' }, challenger: { runtime: 'codex' } } };
const RUN = 'run-20261122T101500-ab12c3'; const T0 = Date.parse('2026-11-22T10:15:00.000Z');

function played() {
  let s = initialSquad(IDS, T0);
  const ev = (dt: number, o: Record<string, unknown>) => { s = onSquadEvent(s, { runId: RUN, ts: new Date(T0 + dt).toISOString(), ...o }, T0 + dt); };
  ev(100, { type: 'node.transition', node: 'recall', next: 'plan' });
  ev(200, { type: 'agent.started', agent: 'planner', runtime: 'claude', label: 'Claude Code' });
  ev(6600, { type: 'agent.finished', agent: 'planner', status: 'completed', durationMs: 6400, model: 'claude-opus' });
  ev(6700, { type: 'node.transition', node: 'plan', next: 'challenge' });
  ev(6800, { type: 'agent.started', agent: 'challenger', runtime: 'codex', label: 'Codex' });
  ev(15000, { type: 'agent.finished', agent: 'challenger', status: 'completed', model: 'gpt-\x1b[31mcodex' });
  ev(16000, { type: 'node.transition', node: 'approve-plan', next: 'implement' });
  ev(16200, { type: 'agent.started', agent: 'implementer', runtime: 'claude', label: 'Claude Code' });
  return s;
}

test('the office: events → cards (model, state, time, file and +/−, target), the real step, the log, the run id', () => {
  let s = played();
  s = { ...s, edit: { file: 'src/Total\u202eCalculator.php', add: 32, del: 0, files: 1 } };
  const o = officeOfSquad(s, CTX, T0 + 33_000);
  assert.deepEqual(o.run, { short: 'ab12c3', branch: 'taskquoin/total', state: 'running', word: 'running', elapsedMs: 33_000 });
  assert.deepEqual(o.cards.map(c => [c.mascot, c.mood, c.model, c.durationMs, c.since]), [
    ['archi', 'done', 'claude-opus', 6400, undefined], ['bino', 'working', 'configured-model', undefined, T0 + 16200], ['pipo', 'done', 'gpt-‹ESC›[31mcodex', 8200, undefined],
  ]);
  assert.deepEqual(o.cards[0]!.last, { label: 'Output', value: 'plan' });
  assert.deepEqual(o.cards[1]!.last, { label: 'File', value: 'Total‹U+202E›Calculator.php', add: 32, del: 0 });
  assert.deepEqual(o.cards[2]!.last, { label: 'Target', value: 'plan' });
  assert.deepEqual(o.step, { index: 4, label: 'Implementation', marks: ['done', 'done', 'done', 'running', 'pending', 'pending', 'pending', 'pending', 'pending'] });
  assert.deepEqual(o.log.map(l => l.who), ['archi', 'archi', 'pipo', 'pipo', 'bino']);
  // the run stops at a gate: the step waits, the pill says so
  const waiting = officeOfSquad(onSquadEvent(s, { type: 'run.waiting-approval', runId: RUN, node: 'approve-commit' }, T0 + 40_000), CTX, T0 + 40_000);
  assert.deepEqual([waiting.step!.index, waiting.step!.marks[7], waiting.run!.state], [8, 'waiting', 'waiting']);
  // the critic then reviews the diff: its target is the +/− of the working tree
  let r = onSquadEvent(s, { type: 'node.transition', runId: RUN, node: 'red-check', next: 'review' }, T0 + 50_000);
  r = onSquadEvent(r, { type: 'agent.started', runId: RUN, agent: 'challenger', runtime: 'codex' }, T0 + 50_100);
  assert.deepEqual(officeOfSquad(r, CTX, T0 + 51_000).cards[2]!.last, { label: 'Target', add: 32, del: 0 });
  // another run: a fresh squad
  const other = onSquadEvent(s, { type: 'node.transition', runId: 'run-20261122T111500-ffffff', node: 'recall', next: 'plan' }, T0 + 60_000);
  assert.deepEqual([other.runId, other.members.map(m => m.mood), other.log?.length ?? 0], ['run-20261122T111500-ffffff', ['waiting', 'waiting', 'waiting'], 0]);
  assert.equal(officeOfSquad(initialSquad(IDS, 0), CTX, 0).run, undefined, 'no run id before the first event: none invented');
});

test('the tiers: the office from 100 × 35 (small mascots, whatever the room), the compact block below, text faces without pixel art', () => {
  const s = played();
  const n = (c: Caps, cols: number) => renderSquad(s, c, cols, T0 + 33_000, 1, CTX).length;
  assert.equal(n(caps({ rows: 80 }), 200), OFFICE_ROWS.sprites);
  assert.equal(n(caps({ rows: 48 }), 120), OFFICE_ROWS.sprites);
  assert.equal(n(caps({ rows: 35 }), 100), OFFICE_ROWS.sprites);
  assert.equal(n(caps({ rows: 34 }), 100), 1 + SPRITE_ROWS + 2, 'too short: the compact block');
  assert.equal(n(caps({ rows: 48 }), 99), 1 + SPRITE_ROWS + 2, 'too narrow: the compact block');
  assert.equal(n(caps({ rows: 48, colorDepth: 4 }), 120), 1 + IDS.length, '16 colours: text faces');
  assert.equal(n(caps({ rows: 48, charset: 'ascii' }), 120), 1 + IDS.length);
  assert.equal(n(caps({ rows: 48, plain: true }), 120), 1 + IDS.length);
  assert.equal(n(caps({ rows: 48, colorDepth: 0 }), 120), 1 + IDS.length);
  for (const cols of [100, 120, 160, 200]) for (const rows of [35, 42, 60]) for (const depth of [24, 8] as const) {
    const lines = renderSquad(s, caps({ rows, colorDepth: depth }), cols, T0 + 33_000, 1, CTX);
    assert.ok(lines.length <= rows - 4, `${cols}x${rows}: the block leaves room above it`);
    for (const l of lines) assert.ok(displayWidth(visible(l)) <= cols - 1, `${cols}x${rows}`);
    assert.ok(!/\d\s*%|[█▓▒░]/.test(lines.join('')), 'no percentage, no bar');
    assert.equal(lines.join('').replace(/\x1b\[[0-9;]{0,20}m/g, '').includes('\x1b'), false, 'only SGR');
  }
});

test('liveSquad with a context: the office is drawn, repainted in place only when it changed, and an approval of the same run keeps the squad', async () => {
  const written: string[] = []; const out = { columns: 120, rows: 48, write(c: unknown) { written.push(String(c)); return true; } };
  let clock = T0;
  const live = liveSquad({ ids: IDS, caps: caps({ columns: 120, rows: 48, motion: false }), root: '/nonexistent', out, err: out, now: () => clock, context: { version: '2026.11.0', where: '~/shop' }, branch: (id) => (id === RUN ? 'taskquoin/total' : undefined) });
  await live.during(async () => {
    live.event({ type: 'node.transition', runId: RUN, node: 'recall', next: 'plan' });
    live.event({ type: 'agent.started', runId: RUN, agent: 'planner', runtime: 'claude' });
    out.write('a line\n');
    const before = written.length;
    await new Promise(r => setTimeout(r, 700)); // two ticks, the clock stands still, no motion: nothing to repaint
    assert.equal(written.length, before, 'nothing is written when nothing changed');
    clock += 5000;
    await new Promise(r => setTimeout(r, 400));
    assert.ok(written.length > before, 'the elapsed time changed: repainted');
    assert.ok(/^\x1b\[\d+A\x1b\[G/.test(written.at(-1)!) && written.at(-1)!.includes('\x1b[K') && !written.at(-1)!.includes('\x1b[0J'), 'in place, line by line');
    live.event({ type: 'agent.finished', runId: RUN, agent: 'planner', status: 'completed', durationMs: 5000 });
  }, { command: 'taskquoin run "add the total"' });
  const first = visible(written.join(''));
  assert.match(first, /~\/shop \$ taskquoin run "add the total"/); assert.match(first, /run ab12c3/); assert.match(first, /taskquoin\/total/); assert.match(first, /Step 1\/9/);
  const bytes = written.join('').replace(/\x1b\[[0-9;]{0,20}m/g, '').replace(/\x1b\[\d*[GAK]/g, '').replace(/\x1b\[0J/g, '');
  assert.equal(bytes.includes('\x1b'), false, 'only the allowed sequences'); assert.equal(/\r/.test(bytes), false);
  written.length = 0;
  await live.during(async () => { out.write('approved\n'); }, { command: 'taskquoin approve ab12c3 plan', runId: RUN });
  assert.match(visible(written.join('')), /Archi — Architect ✔/, 'the same run: Archi is still done');
  // a console that did not see the run (restarted since): the squad is rebuilt from the run's stored events
  const w2: string[] = []; const out2 = { columns: 120, rows: 48, write(c: unknown) { w2.push(String(c)); return true; } };
  const later = liveSquad({ ids: IDS, caps: caps({ columns: 120, rows: 48, motion: false }), root: '/nonexistent', out: out2, err: out2, now: () => T0 + 60_000, context: { version: '2026.11.0', where: '~/shop' },
    history: (id) => (id === RUN ? [
      { type: 'agent.started', runId: RUN, ts: new Date(T0).toISOString(), agent: 'planner', runtime: 'claude' }, { type: 'agent.finished', runId: RUN, ts: new Date(T0 + 7000).toISOString(), agent: 'planner', status: 'completed', durationMs: 7000 },
      { type: 'node.transition', runId: RUN, ts: new Date(T0 + 7000).toISOString(), node: 'plan', next: 'challenge' }, { type: 'agent.started', runId: RUN, ts: new Date(T0 + 7100).toISOString(), agent: 'challenger', runtime: 'codex' },
    ] : []) });
  await later.during(async () => { out2.write('x\n'); }, { command: 'taskquoin resume ab12c3', runId: RUN });
  const seen = visible(w2.join(''));
  assert.match(seen, /Archi — Architect ✔/); assert.match(seen, /Time +7 s/); assert.match(seen, /\[\d\d:15:00\] Archi/);
  assert.match(seen, /Pipo — Reviewer ·/, 'an agent the stored events left working is not shown working before this command says so');
  written.length = 0;
  await live.during(async () => { out.write('new\n'); }, { command: 'taskquoin run "x"' });
  assert.ok(!/Architect ✔/.test(visible(written.join(''))), 'a new run: a fresh squad');
});
