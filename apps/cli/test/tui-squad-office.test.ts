/**
 * PROVES:
 *  - the squad's office picks its variant by room and capability (small mascots at their desks — never the large desk
 *    scenes —, cards only, plain list) and
 *    every line fits the width at 40..200 columns in en/fr/ja/ar, utf8/ascii, colour 24/8/4/0; no escape without colour;
 *  - it shows no percentage and no bar: the step line is the step of the state machine, one mark per step;
 *  - hostile model, file, branch, command and event texts come out as visible markers;
 *  - the run's state (glyph + word) is never dropped from the status boxes; a card keeps its +/− counts when the file
 *    name is cut; without motion the frame is still, with motion Bino types and Pipo smokes while they work;
 *  - only the escape sequences of the design system are written (SGR, at most 20 characters of parameters);
 *  - the Dashboard's office comes from the control store only: cards from the steps, a running step whose process is not
 *    known alive is `?` "not running?" (a real lock — pid, then start time — is read as its pid), the log leaves the
 *    transitions out; `s` shows it, exactly `rows` lines.
 * DOES NOT PROVE: how it looks — see the preview recordings.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoStore, type RepoStore } from '@taskquoin/store-fs';
import { createWatcher, officeLog, officeOfDashboard, type DashStatic } from '../src/dashboard-data.ts';
import { onKey } from '../src/dashboard.ts';
import { displayWidth } from '../src/i18n/width.ts';
import { initialUi, renderDashboard } from '../src/tui/components/dashboard-frame.ts';
import { DESK_ROWS, sprite, SPRITE_ROWS, spriteRow } from '../src/tui/components/mascots.ts';
import { OFFICE_ROWS, officeVariant, renderOffice, type OfficeModel } from '../src/tui/components/squad-office.ts';
import { keyDecoder, type KeyChunk } from '../src/tui/keys.ts';
import { caps as mkCaps, FORBIDDEN, LANGS, SGR, withLang } from './support/tui-fixtures.ts';

process.env.TZ = 'UTC';
const root = mkdtempSync(join(tmpdir(), 'tq-office-'));
after(() => rmSync(root, { recursive: true, force: true }));

const visible = (s: string): string => s.replace(SGR, '');
const HOSTILE = 'src/\x1b[31mevil\u202e.php';
const NOW = Date.parse('2026-11-22T10:21:30.000Z');

const office = (o: Partial<OfficeModel> = {}): OfficeModel => ({
  version: '2026.11.0', where: '~/shop', command: 'taskquoin run "add the total"',
  run: { short: 'c393d2', branch: 'feat/total', elapsedMs: 33_000, state: 'running', word: 'running' },
  cards: [
    { mascot: 'archi', role: 'Architect', mood: 'done', state: { name: 'done', word: 'done' }, model: 'claude-opus', durationMs: 6400, last: { label: 'Output', value: 'plan' } },
    { mascot: 'bino', role: 'Developer', mood: 'working', state: { name: 'running', word: 'writing the code…' }, model: 'claude', since: NOW - 17_000, last: { label: 'File', value: 'TotalCalculator.php', add: 32, del: 0 } },
    { mascot: 'pipo', role: 'Reviewer', mood: 'waiting', state: { name: 'pending', word: 'waiting for its turn' }, model: 'codex', last: { label: 'Target' } },
  ],
  step: { index: 4, label: 'Implementation', marks: ['done', 'done', 'done', 'running', 'pending', 'pending', 'pending', 'pending', 'pending'] },
  log: [{ at: '2026-11-22T10:21:03.000Z', who: 'archi', text: 'drafting the plan…' }, { at: '2026-11-22T10:21:10.000Z', subject: 'Taskquoin', text: 'tests passed (attempt 1)', tone: 'green' }],
  ...o,
});

test('the variant follows the room and the colours: small mascots at their desks, cards only, plain list', () => {
  const c = mkCaps({ columns: 120, rows: 48 });
  assert.equal(officeVariant(c, 119, 44), 'sprites');
  assert.equal(officeVariant(c, 200, 80), 'sprites', 'however large the terminal, the mascots stay small');
  assert.equal(officeVariant(c, 80, OFFICE_ROWS.sprites), 'sprites');
  assert.equal(OFFICE_ROWS.sprites, 31);
  assert.equal(officeVariant(c, 119, OFFICE_ROWS.sprites - 1), 'cards');
  assert.equal(officeVariant(mkCaps({ colorDepth: 4 }), 119, 44), 'cards', '16 colours: no pixel art');
  assert.equal(officeVariant(mkCaps({ charset: 'ascii' }), 119, 44), 'cards');
  assert.equal(officeVariant(c, 79, 44), 'list');
  assert.equal(officeVariant(c, 119, OFFICE_ROWS.cards - 1), 'list');
  assert.equal(officeVariant(mkCaps({ plain: true }), 119, 44), 'list');
  assert.equal(renderOffice(office(), c, { width: 119, height: 44 }, NOW).length, OFFICE_ROWS.sprites);
  assert.equal(OFFICE_ROWS.sprites - OFFICE_ROWS.cards, SPRITE_ROWS + DESK_ROWS, 'ten rows of mascot, one row of desk');
  assert.equal(renderOffice(office(), c, { width: 119, height: 50, fill: true }, NOW).length, 50, 'fill: exactly the rows given');
});

test('every line fits, 40..200 columns, en/fr/ja/ar, utf8/ascii, colour 24/8/4/0; no escape without colour; only SGR', () => {
  const m = office({ where: HOSTILE, command: HOSTILE, run: { short: HOSTILE, branch: HOSTILE.repeat(4), elapsedMs: 1000, state: 'waiting', word: 'waiting for you' } });
  m.cards[1]!.model = HOSTILE; m.cards[1]!.last = { label: 'File', value: HOSTILE, add: 12, del: 3 }; m.cards[2]!.role = HOSTILE;
  m.log.push({ at: 'x', subject: HOSTILE, text: HOSTILE });
  for (const lang of LANGS) withLang(lang, () => {
    for (const charset of ['utf8', 'ascii'] as const) for (const colorDepth of [24, 8, 4, 0] as const) for (const width of [40, 60, 79, 80, 99, 100, 120, 200]) for (const height of [undefined, 12, 24, 34, 44, 60]) {
      const lines = renderOffice(m, mkCaps({ charset, colorDepth, motion: true }), { width, ...(height !== undefined ? { height, fill: true } : {}) }, NOW, 3);
      const tag = `${lang} ${charset} c${colorDepth} ${width}x${height}`;
      if (height !== undefined) assert.equal(lines.length, height, tag);
      for (const l of lines) assert.ok(displayWidth(visible(l)) <= width, `${tag}: ${displayWidth(visible(l))} > ${width}: ${JSON.stringify(visible(l))}`);
      const all = lines.join('\n');
      if (colorDepth === 0) assert.ok(!all.includes('\x1b'), `${tag}: no escape without colour`);
      assert.ok(!FORBIDDEN.test(visible(all).replace(/\n/g, '')), `${tag}: hostile text is neutralised`);
      assert.ok(!/\x1b\[31mevil/.test(all), tag);
      assert.equal(all.replace(/\x1b\[[0-9;]{0,20}m/g, '').includes('\x1b'), false, `${tag}: only SGR, at most 20 characters`);
      assert.ok(!/\d\s*%|[█▓▒░▏▎▍▌▋▊▉]|\[#+\s*\]/.test(all), `${tag}: no percentage, no bar`);
    }
  });
});

test('the content: header, command, status boxes, cards, the step with one mark per step, the log; state never dropped', () => {
  const c = mkCaps({ columns: 120, rows: 48, colorDepth: 0 });
  const flat = renderOffice(office(), c, { width: 119, height: 30 }, NOW).join('\n');
  assert.match(flat, /Taskquoin │ Secure AI Coding Control for Developers +v2026\.11\.0/);
  assert.match(flat, /~\/shop \$ taskquoin run "add the total"/);
  assert.match(flat, /│ run c393d2 │ │ ⎇ feat\/total │ │ ◷ 33 s │ +│ ◉ running │/);
  assert.match(flat, /╭─ Archi — Architect ✔ ─+╮ ╭─ Bino — Developer ◉ ─+╮ ╭─ Pipo — Reviewer · ─+╮/);
  assert.match(flat, /Model +claude-opus/); assert.match(flat, /State +◉ writing the code…/); assert.match(flat, /Time +17 s/); assert.match(flat, /Time +6 s/);
  assert.match(flat, /File +TotalCalculator\.php {2}\+32 −0/); assert.match(flat, /Output +plan/); assert.match(flat, /Target +—/);
  assert.match(flat, /Step 4\/9 · Implementation +✔ ✔ ✔ ◉ · · · · · │/);
  assert.match(flat, /\[10:21:03\] Archi +▸ drafting the plan…/); assert.match(flat, /\[10:21:10\] Taskquoin ▸ tests passed/);
  assert.match(renderOffice(office({ where: '/tmp/a-very-long/path-to/some/deep/place/of-the-disk/shop' }), c, { width: 99, height: 30 }, NOW).join('\n'), / …\/deep\/place\/of-the-disk\/shop \$ taskquoin run "add the total"/, 'a long path keeps its end, the command stays');
  // a narrow office keeps the state's glyph and word, and a long file name keeps its counts
  const narrow = renderOffice(office({ run: { short: 'c393d2', branch: 'a-very-long-branch-name/with-many-parts/and-more-and-more-and-more-and-more-and-more', elapsedMs: 1, state: 'waiting', word: 'waiting for you' } }), c, { width: 80, height: 24 }, NOW).join('\n');
  assert.match(narrow, /◆ waiting for you │/);
  const long = office(); long.cards[1]!.last = { label: 'File', value: 'AVeryLongFileNameThatDoesNotFitInTheCardAtAll.php', add: 120, del: 45 };
  assert.match(renderOffice(long, c, { width: 99, height: 24 }, NOW).join('\n'), /File +AVery\S*… {2}\+120 −45/);
  const ascii = renderOffice(office(), mkCaps({ charset: 'ascii', colorDepth: 0 }), { width: 100, height: 24 }, NOW).join('\n');
  assert.ok(/^[\x20-\x7e\n]*$/.test(ascii), 'ASCII terminals get ASCII only');
  assert.match(ascii, /\+- Archi - Architect \[v\] -+\+/);
  // the list keeps every state in words
  const list = renderOffice(office(), c, { width: 60, height: 12, fill: true }, NOW).join('\n');
  assert.match(list, /run c393d2 · feat\/total · 33 s +◉ running/); assert.match(list, /Bino — ◉ writing the code… 17 s/); assert.match(list, /Step 4\/9 · Implementation/);
});

test('without motion the decoration is still; with motion it moves; the pixel art writes colour only where it changes', () => {
  const still = mkCaps({ columns: 120, rows: 48, motion: false }), moving = mkCaps({ columns: 120, rows: 48, motion: true });
  const f = (c: typeof still, frame: number) => renderOffice(office(), c, { width: 119, height: 44 }, NOW, frame).join('\n');
  assert.equal(f(still, 0), f(still, 1));
  assert.notEqual(f(moving, 0), f(moving, 1));
  assert.ok(f(moving, 1).length < 30_000, `a frame stays small: ${f(moving, 1).length} bytes`);
  // Bino types and Pipo smokes on odd frames, only while they work; Archi reads still
  const slot = (mascot: 'archi' | 'bino' | 'pipo', mood: 'working' | 'waiting') => [{ x: 0, width: 30, mascot, mood }];
  for (const who of ['bino', 'pipo'] as const) {
    assert.notDeepEqual(spriteRow(slot(who, 'working'), 30, moving, 0), spriteRow(slot(who, 'working'), 30, moving, 1), `${who} moves while working`);
    assert.deepEqual(spriteRow(slot(who, 'waiting'), 30, moving, 0), spriteRow(slot(who, 'waiting'), 30, moving, 1), `${who} is still while waiting`);
    assert.notDeepEqual(sprite(who, moving, 0), sprite(who, moving, 1));
  }
  assert.deepEqual(sprite('archi', moving, 0), sprite('archi', moving, 1));
  assert.equal(spriteRow(slot('bino', 'working'), 30, moving, 0).length, SPRITE_ROWS + DESK_ROWS);
  for (const l of spriteRow(slot('pipo', 'working'), 30, moving, 1)) assert.equal(displayWidth(visible(l)), 30);
  const idx = renderOffice(office(), mkCaps({ columns: 120, rows: 48, colorDepth: 8 }), { width: 119, height: 44 }, NOW).join('\n');
  assert.ok(/\x1b\[48;5;\d+m/.test(idx) && !/\x1b\[[34]8;2;/.test(idx), '256 colours: indexed codes only');
});

// ---- the Dashboard ------------------------------------------------------------------------------------------------

const at = (k: number) => new Date(Date.parse('2026-11-22T10:15:00.000Z') + k * 10_000).toISOString();
const fixed: DashStatic = {
  version: '2026.11.1', repo: '~/shop-api', branch: 'main', acceptedRisks: [], checkedAt: at(0), runtimeVersions: { claude: '2.1.330' },
  squad: [
    { role: 'Planner', who: 'planner · claude', state: 'ready', agent: 'planner', runtime: 'claude' },
    { role: 'Implementer', who: 'implementer · claude', state: 'ready', agent: 'implementer', runtime: 'claude' },
    { role: 'Challenger', who: 'challenger · codex', state: 'ready', agent: 'challenger', runtime: 'codex' },
  ],
} as DashStatic;
const ID = 'run-20261122T101500-ab12c3';
const fresh = (): RepoStore => repoStore(mkdtempSync(join(root, 'repo-')), mkdtempSync(join(root, 'state-')));
function dash(o: { alive?: boolean; state?: Record<string, unknown>; model?: string } = {}) {
  const s = fresh(); const dir = join(s.runs, ID); mkdirSync(dir, { recursive: true });
  const state = {
    runId: ID, workflow: 'feature-governed', request: 'add a sum function', status: 'running', current: 'implement', revision: 1, attempts: 1, branch: 'taskquoin/sum',
    artifacts: { plan: 'a'.repeat(64), challenge: 'b'.repeat(64) }, approvals: {},
    history: [{ node: 'recall', outcome: 'no-memory', at: at(1) }, { node: 'plan', outcome: 'planned', at: at(2) }, { node: 'challenge', outcome: 'challenged:APPROVE', at: at(3) }, { node: 'approve-plan', outcome: 'approved-by:Alice', at: at(4) }],
    ...o.state,
  };
  const ev = (k: number, type: string, x: Record<string, unknown> = {}) => ({ type, ts: at(k), runId: ID, ...x });
  const events = [
    ev(1, 'node.transition', { node: 'recall', outcome: 'no-memory', next: 'plan' }), ev(1, 'agent.started', { agent: 'planner', runtime: 'claude', label: 'Claude Code' }),
    ev(2, 'agent.finished', { agent: 'planner', runtime: 'claude', label: 'Claude Code', status: 'completed', durationMs: 6400, model: o.model ?? 'claude-opus' }),
    ev(2, 'node.transition', { node: 'plan', outcome: 'planned', next: 'challenge' }), ev(2, 'agent.started', { agent: 'challenger', runtime: 'codex', label: 'Codex' }),
    ev(3, 'agent.finished', { agent: 'challenger', runtime: 'codex', label: 'Codex', status: 'completed', durationMs: 8100, model: 'gpt-codex' }),
    ev(3, 'node.transition', { node: 'challenge', outcome: 'challenged:APPROVE', next: 'approve-plan' }), ev(3, 'run.waiting-approval', { node: 'approve-plan' }),
    ev(4, 'approval', { node: 'approve-plan', approvedBy: 'Alice' }), ev(4, 'node.transition', { node: 'approve-plan', outcome: 'approved-by:Alice', next: 'implement' }),
    ev(5, 'agent.started', { agent: 'implementer', runtime: 'claude', label: 'Claude Code' }),
  ];
  writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
  writeFileSync(join(dir, 'events.jsonl'), events.map((e) => JSON.stringify(e) + '\n').join(''));
  writeFileSync(join(dir, 'lock'), `${process.pid}\n123456789\n`); // as `taskquoin run` writes it: the pid, then the process's start time
  return createWatcher(s, fixed, { runId: ID, now: () => new Date(at(6)), isAlive: (pid) => (pid === process.pid ? o.alive ?? true : false) }).model();
}

test('the Dashboard\'s office comes from the control store: cards from the steps, the real step, the log without transitions', () => {
  const m = dash(); const now = Date.parse(at(7));
  const o = officeOfDashboard(m, now);
  assert.equal(o.command, 'taskquoin run "add a sum function"');
  assert.deepEqual({ ...o.run, elapsedMs: undefined }, { short: 'ab12c3', branch: 'taskquoin/sum', state: 'running', word: 'running', elapsedMs: undefined, startedAt: m.selected!.view.startedAt });
  assert.ok(o.run!.elapsedMs !== undefined && o.run!.elapsedMs >= 0);
  assert.deepEqual(o.cards.map(c => [c.mascot, c.mood, c.state.name, c.model, c.last?.value]), [['archi', 'done', 'done', 'claude-opus', 'plan'], ['bino', 'working', 'running', 'claude', undefined], ['pipo', 'done', 'done', 'gpt-codex', 'plan']]);
  assert.equal(o.cards[1]!.last!.label, 'Output', 'no git in the Dashboard: no file, no +/−');
  assert.equal(o.cards[1]!.last!.add, undefined);
  assert.deepEqual(o.step, { index: 4, label: 'Implementation', marks: ['done', 'done', 'done', 'running', 'pending', 'pending', 'pending', 'pending', 'pending'] });
  assert.deepEqual(o.log.map(l => [l.who ?? l.subject, l.text]), [
    ['archi', 'drafting the plan… · Claude Code'], ['archi', 'done in 6 s'], ['pipo', 'reviewing… · Codex'], ['pipo', 'done in 8 s'], ['Taskquoin', 'run waiting-approval at approve-plan'], ['Taskquoin', 'approved by Alice'], ['bino', 'writing the code… · Claude Code'],
  ]);
  // a process that is not known alive is never shown working
  const dead = officeOfDashboard(dash({ alive: false }), now);
  assert.deepEqual([dead.cards[1]!.mood, dead.cards[1]!.state.name, dead.cards[1]!.state.word, dead.run!.state, dead.run!.elapsedMs], ['waiting', 'unknown', 'not running?', 'unknown', undefined]);
  assert.equal(dead.step!.marks[3], 'unknown');
  assert.equal(officeLog({ type: 'node.transition', node: 'a', next: 'b' }), undefined);
  assert.equal(officeLog({ type: 'agent.finished', agent: 'implementer', status: 'timeout\x1b[2J' })!.text.includes('\x1b'), false);
  assert.deepEqual(officeOfDashboard({ ...m, selected: undefined } as never, now).cards, [], 'no run: no cards');
});

const keys = (s: string): KeyChunk => { const d = keyDecoder(); return [...d.feed(s), ...d.flush()].reduce((a, c) => ({ keys: [...a.keys, ...c.keys], multi: a.multi || c.multi }), { keys: [], multi: false } as KeyChunk); };

test('s shows the office and s or Esc the panels again; r a l p Tab leave it; nothing moves unseen; the frame is exactly rows lines', () => {
  const m = dash({ model: HOSTILE }); const now = Date.parse(at(7));
  let ui = onKey(initialUi(), keys('s'), m).ui;
  assert.equal(ui.squad, true);
  assert.deepEqual(onKey(ui, keys('j'), m).ui, ui, 'no cursor in the office');
  assert.equal(onKey(ui, keys('S'), m).ui.squad, false);
  assert.equal(onKey(ui, keys('\x1b'), m).ui.squad, false);
  assert.equal(onKey({ ...ui, help: true }, keys('\x1b'), m).ui.squad, true, 'Esc closes the help first');
  for (const k of ['r', 'a', 'l', 'p', '\t']) assert.equal(onKey(ui, keys(k), m).ui.squad, false, k);
  assert.deepEqual(onKey(ui, keys('q'), m).effects, [{ kind: 'quit' }]);
  assert.deepEqual(onKey(ui, keys('d'), m).effects, [{ kind: 'open-viewer', which: 'review' }]);
  assert.equal(onKey(initialUi(), keys('r'), m).ui.squad, undefined, 'the panels\' state is unchanged by the new key');
  for (const lang of LANGS) withLang(lang, () => {
    for (const [columns, rows] of [[120, 48], [120, 40], [100, 34], [80, 24], [60, 20], [40, 12], [200, 60]] as const) for (const colorDepth of [24, 0] as const) for (const charset of ['utf8', 'ascii'] as const) {
      const lines = renderDashboard(m, ui, mkCaps({ columns, rows, colorDepth, charset }), now);
      const tag = `${lang} ${columns}x${rows} c${colorDepth} ${charset}`;
      assert.equal(lines.length, rows, tag);
      for (const l of lines) assert.ok(displayWidth(visible(l)) <= columns, `${tag}: ${JSON.stringify(visible(l))}`);
      if (colorDepth === 0) assert.ok(!lines.join('').includes('\x1b'), tag);
      assert.ok(!FORBIDDEN.test(visible(lines.join(''))), `${tag}: the hostile model name is neutralised`);
    }
  });
  const frame = renderDashboard(m, ui, mkCaps({ columns: 120, rows: 48, colorDepth: 0 }), now);
  assert.match(frame.join('\n'), /Bino — Developer/); assert.match(frame.join('\n'), /Step 4\/9 · Implementation/);
  assert.match(frame.at(-1)!, /s squad .*read-only/);
  assert.match(renderDashboard(m, ui, mkCaps({ columns: 36, rows: 10 }), now).join(' '), /taskquoin status/, 'too small stays too small');
  // the same model and clock: the same frame (nothing to draw when nothing changed)
  assert.deepEqual(renderDashboard(m, ui, mkCaps({ columns: 120, rows: 48, motion: true }), now), renderDashboard(m, ui, mkCaps({ columns: 120, rows: 48, motion: true }), now));
});
