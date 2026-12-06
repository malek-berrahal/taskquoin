/**
 * PROVES (novice UX wave 3a, the main view's activity lines — pure):
 *  - a gesture is one appended line under the step line, indented, `Archi › reads composer.json`; the step lines stay
 *    what timelineLine prints; when the turn ends, a line gives REAL counts (distinct files read, calls of each kind,
 *    failures), after the step's own line;
 *  - below 70 columns in a terminal the gestures are grouped: one line per run of the same kind (`Archi › 3 reads`),
 *    written when the kind changes, a message arrives or the turn ends; every line fits the width at 40 to 69 columns;
 *  - a message: one line with its length, `(draft)`, and the draft label once per printer (never repeated: noise);
 *    in `full` mode (a pipe) then the whole message, indented, at most MAX_MESSAGE_LINES lines then a count;
 *  - without colour there is no escape sequence at all; with colour only Taskquoin's own SGR codes;
 *  - hostile text (escape sequences, C1, bidi controls) in a target, a tool name, an agent id or a message is inert:
 *    visible markers, counted on the turn's last line — even when an event arrives raw (read back from a file);
 *  - French says it in French; an extra judge is `Pipo · <id>`;
 *  - lineBatcher writes at most once per 100 ms, keeps the order, and an urgent line flushes what waits.
 * DOES NOT PROVE: the console's and the CLI's wiring (cli-live-run.test.ts), the per-agent view (tui-agent-view.test.ts).
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../src/i18n/index.ts';
import { displayWidth } from '../src/i18n/width.ts';
import type { Caps } from '../src/tui/caps.ts';
import { activityPrinter, agentName, gesturePhrase, lineBatcher, MAX_MESSAGE_LINES } from '../src/tui/components/agent-activity.ts';

afterEach(() => setLanguage('en'));
const PIPE: Caps = { interactive: false, cursor: false, colorDepth: 0, charset: 'utf8', theme: 'dark', motion: false, plain: true, columns: 80, rows: 24 };
const term = (columns: number, colorDepth: Caps['colorDepth'] = 0): Caps => ({ ...PIPE, interactive: true, cursor: true, plain: false, columns, colorDepth });
const ts = '2026-12-05T20:47:51.000Z';
const started = (agent: string) => ({ ts, type: 'agent.started', runId: 'run-x', agent, runtime: 'claude', label: 'claude' });
const finished = (agent: string) => ({ ts, type: 'agent.finished', runId: 'run-x', agent, runtime: 'claude', status: 'completed', durationMs: 81_000 });
const g = (agent: string, tool: string, target?: string, extra: Record<string, unknown> = {}) => ({ ts, type: 'agent.gesture', runId: 'run-x', agent, runtime: 'claude', tool, name: tool, ...(target !== undefined ? { target } : {}), ok: null, marked: 0, ...extra });
const msg = (agent: string, text: string, extra: Record<string, unknown> = {}) => ({ ts, type: 'agent.message', runId: 'run-x', agent, runtime: 'claude', text, marked: 0, ...extra });
const ESC = String.fromCharCode(0x1b);
const all = (p: ReturnType<typeof activityPrinter>, events: Record<string, unknown>[], caps: Caps): string[] => events.flatMap(e => p.lines(e, caps));

test('wide: one line per gesture under the step line, then real counts after the finished line', () => {
  const p = activityPrinter({ messages: 'summary' });
  const out = all(p, [
    started('planner'), g('planner', 'read', 'composer.json'), g('planner', 'read', 'config/doctrine.yaml'), g('planner', 'read', 'composer.json'),
    g('planner', 'search', 'Dockerfile'), g('planner', 'run', 'npm test'), g('planner', 'run', 'npm test', { ok: false, followUp: true }),
    g('planner', 'other', undefined, { name: 'TodoWrite' }), msg('planner', 'PLAN\n- Goal\n- Step\n'), finished('planner'),
    { ts, type: 'node.transition', runId: 'run-x', node: 'plan', outcome: 'ok', next: 'challenge', attempts: 0 },
  ], term(120));
  assert.match(out[0]!, /^ {2}\S+ \d\d:\d\d:\d\d {2}started: planner · claude$/);
  assert.deepEqual(out.slice(1, 8), [
    '     Archi › reads composer.json', '     Archi › reads config/doctrine.yaml', '     Archi › reads composer.json', '     Archi › searches “Dockerfile”',
    '     Archi › runs npm test', '     Archi › runs npm test — failed or refused', '     Archi › uses the tool TodoWrite',
  ]);
  assert.equal(out[8], '     Archi › writes a message (draft) · 3 lines');
  assert.equal(out[9], '     draft in progress — what you will approve is the final text, with its fingerprint');
  assert.match(out[10]!, /finished: planner · claude {2}1 min 21 s$/);
  assert.equal(out[11], '     Archi · 2 files read · 1 command run · 1 search · 1 other tool call · 1 message · 1 failed or refused');
  assert.match(out[12]!, /plan {2}ok/);
  assert.equal(out.length, 13);
  assert.deepEqual(p.counts('planner'), { read: 2, write: 0, run: 1, search: 1, other: 1, messages: 1, failed: 1, marked: 0 });
  for (const l of out) assert.ok(!l.includes(ESC), 'no escape sequence without colour');
});

test('the draft label is said once per printer, in a terminal and in a pipe; an agent that did nothing seen has no count line', () => {
  for (const [messages, caps] of [['summary', term(100)], ['full', PIPE]] as const) {
    const p = activityPrinter({ messages });
    const out = all(p, [started('planner'), msg('planner', 'a'), msg('planner', 'b\nc'), finished('planner'), started('challenger'), msg('challenger', 'd'), finished('challenger')], caps);
    assert.equal(out.filter(l => l.includes('draft in progress')).length, 1, messages);
    assert.equal(out.filter(l => l.includes('writes a message (draft) · 1 line')).length, 2, 'each message still says (draft)');
  }
  const quiet = all(activityPrinter({ messages: 'summary' }), [started('challenger'), finished('challenger')], term(100));
  assert.equal(quiet.filter(l => l.includes('Pipo')).length, 0);
});

test('narrow (< 70 columns): gestures grouped into counts; every line fits from 40 to 69 columns', () => {
  const events = [
    started('planner'), g('planner', 'read', 'a'), g('planner', 'read', 'b'), g('planner', 'read', 'c/' + 'x'.repeat(120)), g('planner', 'search', 'Dockerfile'),
    g('planner', 'read', 'd'), g('planner', 'read', 'd', { ok: false, followUp: true }), msg('planner', 'PLAN ' + 'y'.repeat(200)), g('planner', 'run', 'npm test'), finished('planner'),
  ];
  const out = all(activityPrinter({ messages: 'summary' }), events, term(60));
  const activity = out.filter(l => l.startsWith('     '));
  assert.equal(activity[0], '     Archi › writes a message (draft) · 1 line');
  assert.ok(out.every(l => !/reads a$|reads b$|runs npm test|Archi › [0-9]/.test(l)), 'no single gesture or intermediate count line');
  assert.equal(out.slice(out.findIndex(l => l.includes('finished:')) + 1).map(l => l.trim()).join(' '), 'Archi · 4 files read · 1 command run · 1 search · 1 message · 1 failed or refused', 'the counts wrap, never cut');
  for (const columns of [40, 47, 55, 69]) {
    for (const l of all(activityPrinter({ messages: 'summary' }), events, term(columns))) assert.ok(displayWidth(l) <= columns, `${columns}: ${displayWidth(l)} "${l}"`);
  }
  // 70 columns is not narrow: single lines, each cut to the width
  const wide = all(activityPrinter({ messages: 'summary' }), events, term(70));
  assert.ok(wide.includes('     Archi › reads a'));
  for (const l of wide) assert.ok(displayWidth(l) <= 70, l);
});

test('a pipe: never grouped, never cut; a message is printed whole under the draft label, bounded', () => {
  const long = 'src/' + 'd/'.repeat(60) + 'file.ts';
  const p = activityPrinter({ messages: 'full' });
  const out = all(p, [started('implementer'), g('implementer', 'write', long), msg('implementer', 'Line one\n\tindented\n\nlast ' + 'z'.repeat(150) + '\n\n'), finished('implementer')], { ...PIPE, columns: 40 });
  assert.equal(out[1], `     Bino › writes ${long}`);
  assert.deepEqual(out.slice(2, 8), [
    '     Bino › writes a message (draft) · 4 lines', '     draft in progress — what you will approve is the final text, with its fingerprint',
    '       Line one', '           indented', '       ', '       last ' + 'z'.repeat(150),
  ]);
  const big = all(activityPrinter({ messages: 'full' }), [msg('planner', Array.from({ length: MAX_MESSAGE_LINES + 7 }, (_, i) => `l${i}`).join('\n'), { cut: true })], PIPE);
  assert.equal(big.length, 2 + MAX_MESSAGE_LINES + 2);
  assert.equal(big.at(-2), '       … 7 more lines'); assert.match(big.at(-1)!, /cut here: the live view keeps only the start/);
});

test('hostile text is inert: markers, counted; raw events (read back from a file) are neutralised again; colour is ours only', () => {
  const evil = 'a\u001b[2J\u202eb\u009b1A\u0007';
  const p = activityPrinter({ messages: 'full' });
  const events = [
    started('planner'), g('planner', 'read', evil, { marked: 4 }), g('planner', 'other', undefined, { name: 'Evil\u001b]52;c;eA==\u0007' }),
    msg('planner', 'ok\r\n\u001b[1A\u001b[2Kfake \u2066line\u2069 \u200b', { marked: 5 }), g('judge\u001b[31m', 'run', 'x'), finished('planner'),
  ];
  for (const caps of [PIPE, term(100), term(50), term(100, 24), term(50, 8)]) {
    const out = all(activityPrinter({ messages: 'full' }), events, caps);
    const text = out.join('\n');
    assert.doesNotMatch(text.replace(/\u001b\[[0-9;]*m/g, ''), /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/, `no control or bidi character reaches the terminal (${caps.columns}/${caps.colorDepth})`);
    if (caps.colorDepth === 0) assert.ok(!text.includes(ESC));
  }
  const out = all(p, events, PIPE);
  assert.equal(out[1], '     Archi › reads a‹ESC›[2J‹U+202E›b‹CSI›1A‹BEL›');
  assert.equal(out[2], '     Archi › uses the tool Evil‹ESC›]52;c;eA==‹BEL›');
  assert.ok(out.includes('       ‹ESC›[1A‹ESC›[2Kfake ‹U+2066›line‹U+2069› ‹U+200B›'));
  assert.ok(out.some(l => l.startsWith('     Pipo · judge‹ESC›[31m › runs x')));
  assert.match(out.at(-1)!, /9 characters neutralised$/);
  assert.equal(agentName('planner'), 'Archi'); assert.equal(agentName('implementer'), 'Bino'); assert.equal(agentName('security'), 'Pipo · security');
});

test('French: plain words; ASCII terminals get ASCII marks', () => {
  setLanguage('fr');
  assert.equal(gesturePhrase(g('planner', 'read', 'composer.json')), 'lit composer.json');
  assert.equal(gesturePhrase(g('planner', 'run', 'npm test')), 'lance npm test');
  assert.equal(gesturePhrase(g('planner', 'search', 'Dockerfile')), 'cherche « Dockerfile »');
  assert.equal(gesturePhrase(g('planner', 'write', 'a.ts', { ok: false })), 'écrit a.ts — échec ou refus');
  const out = all(activityPrinter({ messages: 'summary' }), [started('planner'), ...Array.from({ length: 14 }, (_, i) => g('planner', 'read', `f${i}`)), msg('planner', 'PLAN'), finished('planner')], term(100));
  assert.ok(out.includes('     brouillon en cours — ce que vous approuverez est le texte final, avec son empreinte'));
  assert.equal(out.at(-1), '     Archi · 14 fichiers lus · 1 message');
  const narrow = all(activityPrinter({ messages: 'summary' }), [started('planner'), ...Array.from({ length: 14 }, (_, i) => g('planner', 'read', `f${i}`)), finished('planner')], term(60));
  assert.equal(narrow.at(-1), '     Archi · 14 fichiers lus');
  assert.equal(narrow.filter((line) => line.includes('fichiers lus')).length, 1, 'one count after the turn');
  setLanguage('en');
  const ascii = all(activityPrinter({ messages: 'summary' }), [started('planner'), g('planner', 'read', 'a'), msg('planner', 'x'), finished('planner')], { ...term(100), charset: 'ascii' });
  assert.ok(ascii.includes('     Archi > reads a'));
  assert.ok(ascii.some(l => l.includes('draft in progress - what you will approve')));
});

test('lineBatcher: at most one write per 100 ms, in order; an urgent line flushes what waits', () => {
  let now = 1000; const writes: string[][] = []; const timers: { f: () => void; ms: number }[] = [];
  const b = lineBatcher(l => writes.push(l), { now: () => now, setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout: () => { timers.length = 0; } });
  b.push(['a']); assert.deepEqual(writes, [['a']], 'the first line goes out at once');
  now += 10; b.push(['b']); now += 10; b.push(['c', 'd']); b.push([]);
  assert.equal(writes.length, 1); assert.equal(timers.length, 1); assert.equal(timers[0]!.ms, 90);
  now += 90; timers[0]!.f();
  assert.deepEqual(writes, [['a'], ['b', 'c', 'd']]);
  now += 5; b.push(['e']); b.push(['STEP'], true);
  assert.deepEqual(writes.at(-1), ['e', 'STEP'], 'order kept, written at once');
  now += 500; b.push(['f']); assert.deepEqual(writes.at(-1), ['f']);
  b.flush(); assert.equal(writes.length, 4);
});
