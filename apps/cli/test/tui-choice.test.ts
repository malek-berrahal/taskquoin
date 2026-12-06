/**
 * PROVES (pure, fakes): the choice prompt. Its reducer: the arrows (and j k) move and wrap, a digit moves without
 * answering, Enter answers only when it came alone, Esc and Ctrl+C answer the `cancel` option whatever is highlighted.
 * Its rendering: one option per line, numbered, the highlighted one carried by a glyph AND bold on the selection
 * background (the glyph alone without colour, `>` without UTF-8), a help line in words, every line within 40 to 200
 * columns in en, fr, ja and ar; the typed form for a terminal that cannot move its cursor. `askChoice` (fake IO):
 * what was typed before the question never answers it, a pasted `2⏎` moves the highlight and answers nothing, raw mode
 * is always given back, and TERM=dumb / plain mode get the typed question with no escape sequence at all.
 * DOES NOT PROVE: a real terminal's key bytes and timing (apps/cli/test/pty-novice.test.ts does).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choiceAnswer, choiceKey, choiceStart, choiceSummary, choiceTyped, drawChoice, FRAME_MS, redrawChoice, renderChoice, type ChoiceKey, type ChoiceModel } from '../src/tui/components/choice.ts';
import { askChoice, SETTLE_MS, type ChoiceIO } from '../src/choice-prompt.ts';
import { displayWidth } from '../src/i18n/width.ts';
import { caps, LANGS, SGR, withLang } from './support/tui-fixtures.ts';
import { liveBytes } from './support/pty.ts';

const START: ChoiceModel = { question: 'Start this run?', options: ['No', 'Yes'], initial: 0, cancel: 0 };
const GATE: ChoiceModel = { question: 'The plan is ready. What do you want to do?', options: ['Read the plan', 'Approve…', 'Later'], initial: 0, cancel: 2 };
const k = (name: 'up' | 'down' | 'enter' | 'cancel' | 'other'): ChoiceKey => ({ name });
const plain = (lines: string[]): string[] => lines.map((l) => l.replace(SGR, ''));

test('reducer: arrows move and wrap, a digit moves without answering, Enter answers only alone, Esc answers the cancel option', () => {
  let s = choiceStart(GATE);
  assert.deepEqual(s, { at: 0 }, 'the declared initial option is highlighted');
  s = choiceKey(GATE, s, k('down'), true); assert.equal(s.at, 1);
  s = choiceKey(GATE, s, k('down'), true); s = choiceKey(GATE, s, k('down'), true); assert.equal(s.at, 0, 'wraps down');
  assert.equal(choiceKey(GATE, s, k('up'), true).at, 2, 'wraps up');
  const two = choiceKey(GATE, s, { name: 'digit', n: 2 }, true);
  assert.deepEqual(two, { at: 1 }, 'a digit highlights, it does not answer');
  assert.deepEqual(choiceKey(GATE, s, { name: 'digit', n: 9 }, true), s, 'a digit with no option does nothing');
  assert.deepEqual(choiceKey(GATE, two, k('enter'), false), two, 'Enter in a chunk with other keys (a paste, type-ahead) never answers');
  assert.deepEqual(choiceKey(GATE, two, k('enter'), true), { at: 1, done: 1 });
  assert.deepEqual(choiceKey(GATE, two, k('cancel'), true), { at: 1, done: 2 }, 'Esc is the cancel option, not the highlighted one');
  assert.deepEqual(choiceKey(START, { at: 1 }, k('cancel'), false), { at: 1, done: 0 }, 'even with Yes highlighted, Esc is No');
  assert.deepEqual(choiceKey(GATE, s, k('other'), true), s);
  const done = { at: 1, done: 1 };
  assert.equal(choiceKey(GATE, done, k('down'), true), done, 'nothing moves once answered');
});

test('CONTRACT: Enter alone on a fresh question, Esc and the end of input all give an option the caller declared without effect', () => {
  for (const m of [START, GATE]) {
    assert.equal(choiceKey(m, choiceStart(m), k('enter'), true).done, m.initial);
    assert.equal(choiceKey(m, choiceStart(m), k('cancel'), true).done, m.cancel);
    assert.equal(choiceAnswer(m, undefined), m.cancel, 'end of input');
    assert.equal(choiceAnswer(m, ''), m.initial, 'typed: Enter alone');
  }
  assert.equal(choiceStart({ ...START, initial: 7 }).at, 1, 'an initial outside the options is clamped, never undefined');
});

test('rendering: the highlight is a glyph AND bold on the selection background; one option per line; the keys in words', () => {
  const lines = renderChoice(GATE, { at: 1 }, caps({ columns: 80 }));
  assert.deepEqual(plain(lines), ['  The plan is ready. What do you want to do?', '    1. Read the plan', '  ▸ 2. Approve…', '    3. Later', '  ↑↓ choose · Enter confirm · Esc: Later']);
  assert.ok(lines[2]!.startsWith('\x1b[48;2;43;49;80m\x1b[1m  ▸ 2. Approve…'), JSON.stringify(lines[2]));
  assert.ok(!lines[1]!.includes('\x1b[48'), 'only the highlighted option has the selection background');
  const none = renderChoice(GATE, { at: 1 }, caps({ columns: 80, colorDepth: 0 }));
  assert.ok(none.every((l) => !l.includes('\x1b')), 'no colour: no escape at all');
  assert.equal(none[2], '  ▸ 2. Approve…', 'the glyph alone carries the highlight');
  const ascii = renderChoice(GATE, { at: 1 }, caps({ columns: 80, colorDepth: 0, charset: 'ascii' }));
  assert.equal(ascii[2], '  > 2. Approve…');
  assert.equal(ascii.at(-1), '  Up/Down choose - Enter confirm - Esc: Later');
  const sixteen = renderChoice(START, { at: 0 }, caps({ columns: 80, colorDepth: 4 }));
  assert.ok(sixteen[1]!.startsWith('\x1b[7m\x1b[1m'), '16 colours: reverse video and bold');
  for (const l of [...lines, ...sixteen]) assert.deepEqual(liveBytes(l), [], 'only the allowed colour sequences');
  assert.equal(choiceSummary(GATE, 2, caps()), '  The plan is ready. What do you want to do? › Later');
  assert.equal(choiceSummary(START, 0, caps({ charset: 'ascii' })), '  Start this run? > No');
});

test('every line fits 40 to 200 columns in en, fr, ja and ar; a long option is cut, never its number', () => {
  const long: ChoiceModel = { question: 'Q '.repeat(150), options: ['a very long option '.repeat(20), 'short', '日本語'.repeat(80)], initial: 0, cancel: 1 };
  for (const lang of LANGS) withLang(lang, () => {
    for (const columns of [40, 41, 60, 80, 120, 200]) for (const m of [START, GATE, long]) for (let at = 0; at < m.options.length; at++) {
      const c = caps({ columns, colorDepth: 0 });
      const lines = [...renderChoice(m, { at }, c), choiceSummary(m, at, c), ...choiceTyped(m, c).lines];
      for (const l of lines) assert.ok(displayWidth(l) <= columns, `${lang} ${columns}: "${l}"`);
      assert.match(renderChoice(m, { at }, c)[at + 1]!, new RegExp(`^  ▸ ${at + 1}\\. `), 'the number and the glyph stay');
    }
  });
});

test('typed form: the question and the numbered options in lines, a prompt that says the range and what Enter means; only a number answers', () => {
  const typed = choiceTyped(GATE, caps({ columns: 80, colorDepth: 0 }));
  assert.deepEqual(typed.lines, ['  The plan is ready. What do you want to do?', '    1. Read the plan', '    2. Approve…', '    3. Later']);
  assert.equal(typed.prompt, '  Your choice [1-3, Enter = 1]: ');
  assert.equal(choiceAnswer(GATE, '2'), 1); assert.equal(choiceAnswer(GATE, ' 3 '), 2);
  for (const bad of ['0', '4', 'yes', 'y', '/approve', '2x', '-1', '1.0']) assert.equal(choiceAnswer(GATE, bad), undefined, bad);
});

test('drawChoice: redraws in place with relative moves only (CSI A, G, J), erases with no lines', () => {
  assert.equal(drawChoice(['a', 'b'], 0), 'a\nb\n');
  assert.equal(drawChoice(['a', 'c'], 2), '\x1b[2A\x1b[1G\x1b[Ja\nc\n');
  assert.equal(drawChoice([], 3), '\x1b[3A\x1b[1G\x1b[J');
  assert.equal(drawChoice([], 0), '');
  assert.deepEqual(liveBytes(drawChoice(['a'], 2)), []);
});

// ---- askChoice with a fake terminal -------------------------------------------------------------------------------

function fakeIO(typedLine?: string) {
  const written: string[] = []; const raw: boolean[] = []; let feed: ((chunk: string) => void) | undefined; let off = 0;
  const pending: { at: number; f: () => void }[] = []; let now = 0;
  const io: ChoiceIO = {
    write: (s) => { written.push(s); },
    setRawMode: (on) => { raw.push(on); },
    onData: (f) => { feed = f; return () => { feed = undefined; off++; }; },
    askLine: async (q) => { written.push(q); return typedLine; },
    timers: { setTimeout: ((f: () => void, ms: number) => { const t = { at: now + ms, f }; pending.push(t); return t; }) as never, clearTimeout: ((t: unknown) => { const i = pending.indexOf(t as never); if (i >= 0) pending.splice(i, 1); }) as never,
      // an interval re-arms itself after each run, until cleared
      setInterval: ((f: () => void, ms: number) => { const t = { at: now + ms, f: () => { t.at += ms; pending.push(t); f(); } }; pending.push(t); return t; }) as never,
      clearInterval: ((t: unknown) => { const i = pending.indexOf(t as never); if (i >= 0) pending.splice(i, 1); }) as never },
  };
  /** Lets `ms` pass: the timers due fire in order. */
  const tick = (ms: number): void => { now += ms; for (;;) { const due = pending.filter((t) => t.at <= now).sort((a, b) => a.at - b.at)[0]; if (!due) return; pending.splice(pending.indexOf(due), 1); due.f(); } };
  return { io, written, raw, key: (chunk: string) => feed?.(chunk), tick, offs: () => off, text: () => written.join('') };
}

test('askChoice: the question is drawn after the input settled; the arrows move, Enter alone answers; raw mode is given back', async () => {
  const f = fakeIO();
  const p = askChoice(START, caps({ columns: 80, colorDepth: 0 }), f.io);
  assert.equal(f.text(), '', 'nothing is drawn before the settle delay');
  f.tick(SETTLE_MS);
  assert.match(f.text(), /Start this run\?\n  ▸ 1\. No\n    2\. Yes\n/);
  f.key('\x1b[B');
  assert.match(f.text(), /\x1b\[4A\x1b\[1G\x1b\[J  Start this run\?\n    1\. No\n  ▸ 2\. Yes\n/, 'redrawn in place');
  f.key('\r');
  assert.equal(await p, 1);
  assert.deepEqual(f.raw, [true, false], 'raw mode on, then given back');
  assert.equal(f.offs(), 1, 'the input is released');
  assert.ok(f.text().endsWith('\x1b[4A\x1b[1G\x1b[J  Start this run? › Yes\n'), 'the question folds into one line');
  assert.deepEqual(liveBytes(f.text()), []);
});

test('askChoice with lines above (the first-run squad): drawn with the question; a frame rewrites only the lines that changed, `frames` frames then still; no frame without motion', async () => {
  const m: ChoiceModel = { ...START, above: (at, frame) => [`squad ${at}`, `frame ${frame}`], frames: 3 };
  const f = fakeIO();
  const p = askChoice(m, caps({ columns: 80, colorDepth: 0, motion: true }), f.io);
  f.tick(SETTLE_MS);
  assert.match(f.text(), /^squad 0\nframe 0\n {2}Start this run\?\n/);
  let n = f.written.length;
  f.tick(FRAME_MS);
  const frame1 = f.written.slice(n).join('');
  assert.ok(frame1.startsWith('\x1b[5A\x1b[1Gframe 1\x1b[K\n  Start this run?\x1b[K\n'), JSON.stringify(frame1));
  assert.ok(!frame1.includes('squad') && !frame1.includes('\x1b[J'), 'from the first changed line down, nothing erased');
  f.tick(FRAME_MS * 5); n = f.written.length; f.tick(FRAME_MS * 5);
  assert.match(f.text(), /frame 2/); assert.doesNotMatch(f.text(), /frame 3/, 'frames − 1 ticks, then still');
  assert.equal(f.written.length, n, 'the interval is cleared');
  f.key('\x1b[B');
  assert.match(f.written.at(-1)!, /^\x1b\[6A\x1b\[1G\x1b\[Jsquad 1\n/, 'a key redraws everything');
  f.key('\r');
  assert.equal(await p, 1);
  assert.ok(f.text().endsWith('\x1b[6A\x1b[1G\x1b[J  Start this run? › Yes\n'), 'the squad folds away with the question');
  assert.deepEqual(liveBytes(f.text()), []);
  const still = fakeIO();
  const q = askChoice(m, caps({ columns: 80, colorDepth: 0, motion: false }), still.io);
  still.tick(SETTLE_MS); const k = still.written.length; still.tick(FRAME_MS * 3);
  assert.equal(still.written.length, k, 'reduced motion: no frame');
  still.key('\x1b'); still.tick(1000); await q;
  assert.equal(redrawChoice(['a', 'b'], ['a', 'b']), '', 'nothing changed, nothing written');
  assert.equal(redrawChoice(['a'], ['a', 'b']), drawChoice(['a', 'b'], 1), 'another height: a full redraw');
});

test('askChoice: keys typed BEFORE the question never answer it; a paste with Enter moves the highlight and answers nothing', async () => {
  const f = fakeIO();
  const p = askChoice(START, caps({ columns: 80, colorDepth: 0 }), f.io);
  f.key('2\r'); f.key('\r'); f.key('\x1b[B'); // type-ahead while nothing is shown
  f.tick(SETTLE_MS);
  assert.match(f.written.at(-1)!, /▸ 1\. No/, 'the question opens on its initial option: the type-ahead was dropped');
  f.key('2\r'); // a paste: the digit highlights, its Enter does not answer
  let done = false; void p.then(() => { done = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(done, false, 'an Enter that did not come alone answers nothing');
  assert.match(f.written.at(-1)!, /▸ 2\. Yes/);
  f.key('\r');
  assert.equal(await p, 1, 'the human then pressed Enter, alone');
});

test('askChoice: Esc (a lone ESC, after the flush delay) and Ctrl+C answer the cancel option; an arrow split in two chunks is still an arrow', async () => {
  for (const cancel of ['\x1b', '\x03']) {
    const f = fakeIO();
    const p = askChoice(GATE, caps({ columns: 80, colorDepth: 0 }), f.io);
    f.tick(SETTLE_MS);
    f.key('\x1b['); f.key('B'); // split escape sequence: down, not Esc
    assert.match(f.written.at(-1)!, /▸ 2\. Approve…/);
    f.key(cancel); f.tick(60);
    assert.equal(await p, 2, 'Later, although "Approve…" was highlighted');
    assert.deepEqual(f.raw, [true, false]);
  }
});

test('askChoice: TERM=dumb and plain mode ask in appended lines, answered by typing; no escape sequence, no raw mode', async () => {
  for (const c of [caps({ cursor: false, colorDepth: 0 }), caps({ plain: true, colorDepth: 0 })]) {
    const yes = fakeIO('2');
    assert.equal(await askChoice(START, c, yes.io), 1);
    assert.equal(yes.text(), '  Start this run?\n    1. No\n    2. Yes\n  Your choice [1-2, Enter = 1]:   Start this run? › Yes\n');
    assert.deepEqual(yes.raw, [], 'the terminal mode is never touched');
    assert.ok(!yes.text().includes('\x1b'));
    assert.equal(await askChoice(START, c, fakeIO('').io), 0, 'Enter alone: the initial option');
    assert.equal(await askChoice(GATE, c, fakeIO(undefined).io), 2, 'end of input: the cancel option');
    assert.equal(await askChoice(GATE, c, fakeIO('approve').io), 2, 'anything that is not a number: the cancel option');
  }
});
