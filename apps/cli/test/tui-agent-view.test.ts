/**
 * PROVES (novice UX wave 3a, the view of one agent — pure):
 *  - the squad's order: Archi, Bino, Pipo, then the extra judges as configured (at most 9 digits);
 *  - the lanes come from the run's own records only (agent.started / agent.finished, the gestures and messages of the
 *    activity journal), merged by time; each lane's state is the events' (pending, running, done, failed); every
 *    string is neutralised when the lanes are built (escape sequences, C1, bidi controls in a target, a message, a
 *    runtime label become visible markers) and a lane keeps at most MAX_ITEMS items;
 *  - the keys: 1 2 3 … choose an agent that exists, Tab / Shift+Tab cycle, 0 q Esc close, f toggles following the end,
 *    j k g G PgUp PgDn scroll (clamped) and leave the end; nothing else does anything — the reducer has no effect to
 *    return, so no key can act on the run (y, p, Enter, d are ignored);
 *  - fitAgentView pins a following view to the end as lines arrive and leaves a scrolled view where it is;
 *  - the screen: exactly `height` lines within the width from 40 to 200 columns; the agents' column (glyph and word)
 *    from 70 columns, none below (the header names the agent); the draft notice whenever a message is shown; a
 *    running agent of a run whose process is not known alive is `?`, never at work; no escape at all without colour,
 *    only Taskquoin's SGR with colour; French in plain words; ASCII marks without UTF-8.
 * DOES NOT PROVE: the Dashboard's wiring (dashboard.test.ts), a real terminal (PTY tests).
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../src/i18n/index.ts';
import { displayWidth } from '../src/i18n/width.ts';
import { keyDecoder, type KeyChunk } from '../src/tui/keys.ts';
import { agentLanes, agentOrder, agentViewKey, fitAgentView, MAX_ITEMS, openAgentView, renderAgentView, type AgentViewModel, type AgentViewState } from '../src/tui/components/agent-view.ts';
import { caps as mkCaps, FORBIDDEN, SGR } from './support/tui-fixtures.ts';

process.env.TZ = 'UTC';
afterEach(() => setLanguage('en'));
const at = (s: number): string => new Date(Date.parse('2026-12-05T20:47:51.000Z') + s * 1000).toISOString();
const NOW = Date.parse(at(155));
const keys = (s: string): KeyChunk => { const d = keyDecoder(); return [...d.feed(s), ...d.flush()].reduce((a, c) => ({ keys: [...a.keys, ...c.keys], multi: a.multi || c.multi }), { keys: [], multi: false } as KeyChunk); };
const ESC = String.fromCharCode(0x1b);
const SQUAD = [{ agent: 'planner', role: 'Architect', runtime: 'claude' }, { agent: 'implementer', role: 'Developer', runtime: 'claude' }, { agent: 'challenger', role: 'Reviewer', runtime: 'codex' }, { role: 'Tester', runtime: 'bubblewrap' }];
const ORDER = agentOrder(['planner', 'implementer', 'challenger']);

const events = [
  { ts: at(0), type: 'agent.started', agent: 'planner', runtime: 'claude', label: 'claude' },
  { ts: at(81), type: 'agent.finished', agent: 'planner', runtime: 'claude', status: 'completed', durationMs: 81_000 },
  { ts: at(82), type: 'agent.started', agent: 'challenger', runtime: 'codex', label: 'codex' },
  { ts: at(83), type: 'node.transition', node: 'plan', outcome: 'ok', next: 'challenge' },
];
const activity = [
  { ts: at(1), type: 'agent.gesture', agent: 'planner', tool: 'read', name: 'Read', target: 'composer.json', ok: null, marked: 0 },
  { ts: at(4), type: 'agent.gesture', agent: 'planner', tool: 'read', name: 'Read', target: 'config/packages/doctrine.yaml', ok: null, marked: 0 },
  { ts: at(29), type: 'agent.gesture', agent: 'planner', tool: 'search', name: 'Grep', target: 'Dockerfile', ok: null, marked: 0 },
  { ts: at(50), type: 'agent.gesture', agent: 'planner', tool: 'run', name: 'Bash', target: 'npm test', ok: false, followUp: true, marked: 0 },
  { ts: at(80), type: 'agent.message', agent: 'planner', text: 'PLAN\n- Goal: add a Dockerfile for PHP 8.3\n- Test first: …\n\n', marked: 0 },
  { ts: at(84), type: 'agent.gesture', agent: 'challenger', tool: 'run', name: 'command_execution', target: "/bin/bash -lc 'cat plan.md'", ok: null, marked: 0 },
  { ts: at(85), type: 'agent.gesture', agent: 'ghost', tool: 'read', name: 'Read', target: 'x', ok: null, marked: 0 },
];
const model = (live = true, o: Partial<AgentViewModel> = {}): AgentViewModel => ({ lanes: agentLanes(ORDER, events, activity, SQUAD), run: { short: '9d78cb' as never, live }, ...o });
const visible = (lines: string[]): string => lines.map((l) => l.replace(SGR, '')).join('\n');

test('the order on screen and for the digits: Archi, Bino, Pipo, then the extra judges (including agents beyond the digit shortcuts)', () => {
  assert.deepEqual(agentOrder(['challenger', 'security', 'implementer', 'planner', 'challenger']), ['planner', 'implementer', 'challenger', 'security']);
  assert.deepEqual(agentOrder(['planner', 'implementer']), ['planner', 'implementer']);
  assert.equal(agentOrder(Array.from({ length: 12 }, (_, i) => `judge${i}`)).length, 12);
});

test('lanes: the run\'s records merged by time; states from the events; another agent\'s lines stay out', () => {
  const lanes = agentLanes(ORDER, events, [...activity].reverse(), SQUAD);
  assert.deepEqual(lanes.map((l) => [l.name, l.role, l.state]), [['Archi', 'Architect', 'done'], ['Bino', 'Developer', 'pending'], ['Pipo', 'Reviewer', 'running']]);
  const archi = lanes[0]!;
  assert.deepEqual(archi.items.map((i) => i.kind), ['started', 'gesture', 'gesture', 'gesture', 'gesture', 'message', 'finished']);
  assert.equal(archi.durationMs, 81_000);
  const msg = archi.items[5]!;
  assert.ok(msg.kind === 'message' && msg.lines.length === 3 && msg.lines[0] === 'PLAN', 'trailing blank lines dropped');
  assert.ok(archi.items[4]!.kind === 'gesture' && archi.items[4]!.failed);
  assert.equal(lanes[2]!.since, at(82));
  const many = agentLanes(['planner'], [], Array.from({ length: MAX_ITEMS + 5 }, (_, i) => ({ ts: at(i), type: 'agent.gesture', agent: 'planner', tool: 'read', target: `f${i}` })));
  assert.equal(many[0]!.items.length, MAX_ITEMS);
  assert.ok(many[0]!.items[0]!.kind === 'gesture' && many[0]!.items[0]!.text.endsWith('f5'), 'the oldest go first');
});

test('hostile text is inert once the lanes are built: markers, nothing raw, whatever the screen', () => {
  const evil = 'a\u001b[2J\u202eb\u009b1A\u0007';
  const lanes = agentLanes(['planner', 'judge\u001b[31m'], [{ ts: at(0), type: 'agent.started', agent: 'planner', label: 'claude\u001b]0;x\u0007' }], [
    { ts: at(1), type: 'agent.gesture', agent: 'planner', tool: 'read', target: evil },
    { ts: at(2), type: 'agent.message', agent: 'planner', text: 'ok\r\n\u001b[1A\u001b[2Kfake \u2066line\u2069 \u200b\tTAB' },
    { ts: at(3), type: 'agent.gesture', agent: 'planner', tool: 'other', name: 'Evil\u001b]52;c;eA==\u0007' },
  ]);
  const m: AgentViewModel = { lanes, run: { short: 'r\u001b[2J' as never, live: true } };
  for (const c of [mkCaps({ columns: 120, rows: 30 }), mkCaps({ columns: 60, rows: 20, colorDepth: 0 }), mkCaps({ columns: 100, rows: 24, colorDepth: 8, charset: 'ascii' })]) {
    for (const at of [0, 1]) {
      const lines = renderAgentView(m, { ...openAgentView(at), follow: false, top: 0 }, c, c.rows, NOW);
      assert.doesNotMatch(visible(lines), FORBIDDEN, `${c.columns}: no control or bidi character reaches the terminal`);
      if (c.colorDepth === 0) assert.ok(!lines.join('').includes(ESC));
    }
  }
  const text = visible(renderAgentView(m, { ...openAgentView(0), follow: false, top: 0 }, mkCaps({ columns: 140, rows: 30, colorDepth: 0 }), 30, NOW));
  assert.match(text, /reads a‹ESC›\[2J‹U\+202E›b‹CSI›1A‹BEL›/);
  assert.match(text, /‹ESC›\[1A‹ESC›\[2Kfake ‹U\+2066›line‹U\+2069› ‹U\+200B› {2,}TAB/);
  assert.match(text, /uses the tool Evil‹ESC›\]52;c;eA==‹BEL›/);
  assert.match(text, /starts its turn \(claude‹ESC›\]0;x‹BEL›\)/);
  assert.match(renderAgentView(m, openAgentView(1), mkCaps({ columns: 140, rows: 10, colorDepth: 0 }), 10, NOW)[0]!, /│ Pipo · judge‹ESC›\[31m │/);
});

test('keys: digits choose an agent that exists, Tab cycles, 0 q Esc go back, f follows, scrolling leaves the end; nothing else acts', () => {
  const v0: AgentViewState = { at: 0, top: 5, maxTop: 20, follow: false };
  assert.equal(agentViewKey(v0, keys('3'), 3).v.at, 2);
  assert.equal(agentViewKey(v0, keys('3'), 3).v.follow, true, 'another agent opens at its end');
  assert.deepEqual(agentViewKey(v0, keys('4'), 3), { v: v0 }, 'no fourth agent: nothing moves');
  assert.deepEqual(agentViewKey(v0, keys('1'), 3), { v: v0 }, 'the agent already shown');
  assert.equal(agentViewKey(v0, keys('\t'), 3).v.at, 1);
  assert.equal(agentViewKey({ ...v0, at: 2 }, keys('\t'), 3).v.at, 0);
  assert.equal(agentViewKey(v0, keys('\x1b[Z'), 3).v.at, 2, 'Shift+Tab goes back');
  for (const k of ['0', 'q', 'Q', '\x1b']) assert.equal(agentViewKey(v0, keys(k), 3).close, true, JSON.stringify(k));
  assert.deepEqual(agentViewKey(v0, keys('f'), 3).v, { ...v0, follow: true, top: 20 });
  assert.deepEqual(agentViewKey({ ...v0, follow: true, top: 20 }, keys('f'), 3).v, { ...v0, follow: false, top: 20 });
  assert.equal(agentViewKey(v0, keys('j'), 3).v.top, 6);
  assert.equal(agentViewKey(v0, keys('kk'), 3).v.top, 3);
  assert.equal(agentViewKey(v0, keys('g'), 3).v.top, 0);
  assert.equal(agentViewKey(v0, keys('G'), 3).v.top, 20);
  assert.equal(agentViewKey(v0, keys('\x1b[6~\x1b[6~\x1b[6~'), 3).v.top, 20, 'clamped');
  assert.equal(agentViewKey({ ...v0, follow: true, top: 20 }, keys('k'), 3).v.follow, false, 'scrolling up leaves the end');
  assert.equal(agentViewKey({ ...v0, follow: true, top: 20 }, keys('j'), 3).v.follow, true, 'at the end it still follows');
  assert.equal(agentViewKey(v0, keys('q3'), 3).close, true, 'a close ends the chunk');
  for (const k of ['y', 'p', 'd', 'v', 'a', '\r', ' ', 'x', '\x04', '\x1b[200~13q\x1b[201~']) assert.deepEqual(agentViewKey(v0, keys(k), 3), { v: v0 }, JSON.stringify(k));
});

test('following the end: new lines move a following view, never a scrolled one', () => {
  const c = mkCaps({ columns: 100, rows: 8 });
  const m1 = model();
  let v = fitAgentView(openAgentView(0), m1, c, 8);
  assert.equal(v.top, v.maxTop); assert.ok(v.maxTop > 0);
  const more = { ...m1, lanes: agentLanes(ORDER, events, [...activity, ...Array.from({ length: 6 }, (_, i) => ({ ts: at(90 + i), type: 'agent.gesture', agent: 'planner', tool: 'read', target: `late${i}` }))], SQUAD) };
  const followed = fitAgentView(v, more, c, 8);
  assert.equal(followed.top, v.top + 6, 'six new lines, six lines further');
  v = fitAgentView({ ...v, follow: false, top: 1 }, more, c, 8);
  assert.equal(v.top, 1);
  assert.deepEqual(fitAgentView(v, more, c, 8), v, 'unchanged: the same object');
  assert.match(visible(renderAgentView(more, followed, c, 8, NOW)), /reads late5/);
});

test('the screen: exact height, every line within the width (40 to 200 columns); the agents\' column from 70; the draft notice', () => {
  const m = model();
  for (const columns of [40, 55, 69, 70, 80, 100, 120, 200]) {
    for (const rows of [8, 12, 30]) {
      for (const at of [0, 1, 2]) {
        const lines = renderAgentView(m, { ...openAgentView(at), follow: false, top: 0 }, mkCaps({ columns, rows }), rows, NOW);
        assert.equal(lines.length, rows, `${columns}×${rows}`);
        for (const l of lines) assert.ok(displayWidth(l.replace(SGR, '')) <= columns, `${columns}: ${displayWidth(l.replace(SGR, ''))} "${l}"`);
      }
    }
  }
  const c = mkCaps({ columns: 120, rows: 24, colorDepth: 0 });
  const wide = renderAgentView(m, { ...openAgentView(0), follow: false, top: 0 }, c, 24, NOW);
  assert.match(wide[0]!, /^ Taskquoin │ Archi · Architect · claude │ run 9d78cb │ ✔ done · 1 min 21 s$/);
  assert.match(wide[1]!, /^Agents +│ draft in progress/);
  assert.match(wide[2]!, /^▸ 1 ✔ Archi {2}done +│/);
  assert.match(wide[3]!, /^ {2}2 · Bino {2}waiting +│/);
  assert.match(wide[4]!, /^ {2}3 ◉ Pipo {2}at work +│/);
  const activity = wide.slice(2, 9).map((line) => line.split('│')[1]?.trimStart());
  assert.deepEqual(activity, [
    '20:47:51  ◉ starts its turn (claude)',
    '20:47:52  reads composer.json',
    '20:47:55  reads config/packages/doctrine.yaml',
    '20:48:20  searches “Dockerfile”',
    '20:48:41  runs npm test — failed or refused',
    '20:49:11  wrote:',
    'PLAN',
  ]);
  assert.match(wide.at(-1)!, /^ 1 2 3 agent {2}Tab next agent {2}j k scroll {2}f follow the end {2}\? help {2}0 q Esc main view {2,}read-only$/);
  // below 70 columns: no column, the header says whom we look at, the notice opens the body
  const narrow = renderAgentView(m, { ...openAgentView(0), follow: false, top: 0 }, mkCaps({ columns: 60, rows: 20, colorDepth: 0 }), 20, NOW);
  assert.match(narrow[0]!, /Archi · Architect/);
  assert.ok(!narrow.slice(1, -1).some((l) => l.includes('│')), 'no column');
  assert.match(narrow.slice(1, 4).join(' '), /draft in progress — what you will approve is the final text, with its fingerprint/);
  // following: the footer says so
  assert.match(renderAgentView(m, fitAgentView(openAgentView(2), m, c, 24), c, 24, NOW).at(-1)!, /◉ following the end$/);
  // no message yet: no notice; nothing yet: the empty state says what will come
  const bino = visible(renderAgentView(m, { ...openAgentView(1), follow: false, top: 0 }, c, 24, NOW));
  assert.ok(!bino.includes('draft in progress'));
  assert.match(bino, /Nothing from this agent yet\. Its actions show here once its turn starts\./);
  assert.match(visible(renderAgentView({ lanes: [] }, openAgentView(0), c, 24, NOW)), /No run selected\. Choose one in the Runs panel \(r\), then come back\./);
});

test('a running agent of a run whose process is not known alive is `?` "not running?", never at work; the cap and the cut are said', () => {
  const c = mkCaps({ columns: 120, rows: 24, colorDepth: 0 });
  const dead = visible(renderAgentView(model(false, { capped: 4 * 1024 * 1024, cut: true }), { ...openAgentView(2), follow: false, top: 0 }, c, 24, NOW));
  assert.match(dead.split('\n')[0]!, /│ \? not running\?$/);
  assert.match(dead, /3 \? Pipo {2}not running\?/);
  assert.ok(!dead.includes('at work'));
  assert.match(dead, /Older actions are not shown: only the end of the journal is read\./);
  assert.match(dead, /This run's activity journal is full \(4 MiB\)\. Later actions are not saved; the run goes on\./);
  const live = visible(renderAgentView(model(true), { ...openAgentView(2), follow: false, top: 0 }, c, 24, NOW));
  assert.match(live.split('\n')[0]!, /│ ◉ at work · 1 min 13 s$/);
});

test('colour: only Taskquoin\'s own SGR; French in plain words; ASCII marks without UTF-8', () => {
  const colour = renderAgentView(model(), openAgentView(0), mkCaps({ columns: 120, rows: 24 }), 24, NOW).join('\n');
  assert.equal(colour.replace(SGR, '').includes(ESC), false);
  setLanguage('fr');
  const fr = visible(renderAgentView(model(), { ...openAgentView(0), follow: false, top: 0 }, mkCaps({ columns: 120, rows: 24, colorDepth: 0 }), 24, NOW));
  assert.match(fr, /lit composer\.json/); assert.match(fr, /cherche « Dockerfile »/); assert.match(fr, /a écrit :/);
  assert.match(fr, /brouillon en cours/); assert.match(fr, /terminé/); assert.match(fr, /au travail/);
  assert.match(fr, /1 2 3 agent {2}Tab agent suivant/);
  setLanguage('en');
  const ascii = visible(renderAgentView(model(), { ...openAgentView(0), follow: false, top: 0 }, mkCaps({ columns: 120, rows: 24, colorDepth: 0, charset: 'ascii' }), 24, NOW));
  assert.match(ascii, /^ Taskquoin \| Archi - Architect - claude \| run 9d78cb \| \[v\] done - 1 min 21 s$/m);
  assert.match(ascii, /^> 1 \[v\] Archi {2}done +\| /m);
  assert.match(ascii, /searches "Dockerfile"/);
  assert.match(ascii, /runs npm test - failed or refused/);
  const ours = ascii.split('\n').filter((l) => !/Test first/.test(l)).join('\n'); // the agent's own text is shown as it came (neutralised)
  assert.doesNotMatch(ours, /[^\x20-\x7e\n]/, 'ASCII only');
});
