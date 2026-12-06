/**
 * PROVES (ADR-0020, approve by reading; pure, fakes for every IO): `approveByReading` — the sequence the console and
 * `taskquoin approve` share — calls the existing approve path ONLY after the gate's artifact was read to the end for
 * the hash that waits, and then only with the whole hash re-read after the last keystroke:
 *  - no sequence of answers (choices, typed lines, pastes) approves without a read-to-end, nor with a reading bound
 *    to another hash ("it changed since you read it, read it again");
 *  - the plan: a choice whose default is "Later"; the commit: the code word of the hash (or 12 to 64 characters that
 *    begin it), typed; another word refuses; an Enter that came with the text never validates, three times refuses;
 *  - the pending hash changing between the word shown and the last keystroke refuses, and approves nothing.
 * `enterGuard` (the console's guards): keys in the first 60 ms are dropped and taint a typed line; an Enter validates
 * only alone in its chunk, at least 50 ms after the chunk before it, and never with `meta` (Esc + Enter).
 * DOES NOT PROVE: the terminal wiring (the PTY tests do) nor the reader itself (view-cli.test.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approveByReading, enterGuard, type ReadingDeps, type ReadMark } from '../src/approve-reading.ts';
import { codeWord } from '../src/code-word.ts';
import type { ChoiceModel } from '../src/tui/components/choice.ts';

const H0 = '9c1e04b7aa31d2f04c11aa0b3e2e5f9d8c7b6a51', H1 = '77d0e2c41f95aa00000000000000000000000000';
const PLAN = 'ab'.repeat(32);

interface W { pending: { gate: 'plan' | 'commit'; binding: string } | undefined; mark: ReadMark | undefined; approved: string[]; out: string[]; fails: string[]; reads: number; asked: string[] }
/** A scripted human: `picks` answer the choices in order, `words` the typed lines; `onRead` is what reading does. */
function world(o: { gate: 'plan' | 'commit'; binding?: string; mark?: ReadMark; picks?: number[]; confirms?: number[]; words?: { text: string | undefined; alone: boolean }[]; onRead?: (w: W) => void; confirm?: boolean; afterGesture?: (w: W) => void }) {
  const w: W = { pending: { gate: o.gate, binding: o.binding ?? (o.gate === 'plan' ? PLAN : H0) }, mark: o.mark, approved: [], out: [], fails: [], reads: 0, asked: [] };
  const picks = [...(o.picks ?? [])], confirms = [...(o.confirms ?? [])], words = [...(o.words ?? [])];
  const deps: ReadingDeps = {
    gate: o.gate,
    pending: () => w.pending,
    mark: () => w.mark,
    read: async () => { w.reads++; o.onRead?.(w); },
    choose: async (m: ChoiceModel) => { w.asked.push(m.question); return picks.shift() ?? m.cancel; },
    ...(o.confirm === false ? {} : { confirm: async (m: ChoiceModel) => { w.asked.push(m.question); const i = confirms.shift() ?? m.cancel; o.afterGesture?.(w); return i; } }),
    askWord: async () => { const a = words.shift() ?? { text: undefined, alone: true }; o.afterGesture?.(w); return a; },
    form: () => {},
    out: (s) => { w.out.push(s); },
    fail: (s) => { w.fails.push(s); },
    approve: async (expect) => { w.approved.push(expect); return 0; },
  };
  return { w, run: () => approveByReading(deps) };
}

test('the plan, read to the end for the hash that waits: "Later" is the default (no effect); "Approve the plan" approves the whole hash', async () => {
  const later = world({ gate: 'plan', mark: { name: 'plan', binding: PLAN, sha: PLAN, state: 'read' }, confirms: [0] });
  assert.equal(await later.run(), 'later');
  assert.deepEqual(later.w.approved, []);
  const esc = world({ gate: 'plan', mark: { name: 'plan', binding: PLAN, sha: PLAN, state: 'read' } }); // no answer: the cancel option, Later
  assert.equal(await esc.run(), 'later'); assert.deepEqual(esc.w.approved, []);
  const yes = world({ gate: 'plan', mark: { name: 'plan', binding: PLAN, sha: PLAN, state: 'read' }, confirms: [1] });
  assert.equal(await yes.run(), 'approved');
  assert.deepEqual(yes.w.approved, [PLAN]);
  assert.deepEqual(yes.w.asked, ['You read the plan to the end. Approve it?']);
});

test('not read to the end: one sentence, then "Read" or "Later" — no choice and no word approves; reading to the end then opens the form', async () => {
  const later = world({ gate: 'plan', picks: [1], confirms: [1, 1, 1] });
  assert.equal(await later.run(), 'later');
  assert.deepEqual(later.w.approved, []);
  assert.match(later.w.out.join('\n'), /To approve the plan, first read it to the end/);
  // read, but never to the end: asked again, never approved
  const never = world({ gate: 'commit', picks: [0, 0, 0, 1], words: [{ text: codeWord(H0), alone: true }] });
  assert.equal(await never.run(), 'later');
  assert.equal(never.w.reads, 3); assert.deepEqual(never.w.approved, []);
  // read to the end on the second offer: the word is asked, then approved with the whole hash
  const ok = world({ gate: 'commit', picks: [0], words: [{ text: codeWord(H0), alone: true }], onRead: (w) => { w.mark = { name: 'diff-1', binding: H0, sha: PLAN, state: 'read' }; } });
  assert.equal(await ok.run(), 'approved');
  assert.deepEqual(ok.w.approved, [H0]);
  assert.match(ok.w.out.join('\n'), new RegExp(`fingerprint 9c1e04b7aa31 · word: ${codeWord(H0)}`));
});

test('PROPERTY: no sequence of answers approves without a read-to-end for the hash that waits', async () => {
  let seed = 7;
  const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const texts = [codeWord(H0), H0, H0.slice(0, 12), H0.toUpperCase(), '', 'y', 'yes', 'approve', codeWord(H1), H1];
  for (let i = 0; i < 400; i++) {
    const gate = rnd(2) ? 'plan' : 'commit';
    const binding = gate === 'plan' ? PLAN : H0;
    const marks: (ReadMark | undefined)[] = [undefined, { name: 'x', binding: H1, sha: PLAN, state: 'read' }];
    const w = world({ gate, mark: marks[rnd(2)], picks: Array.from({ length: 8 }, () => rnd(2)), confirms: Array.from({ length: 8 }, () => rnd(2)),
      words: Array.from({ length: 8 }, () => ({ text: texts[rnd(texts.length)], alone: rnd(2) === 0 })), confirm: rnd(2) === 0,
      onRead: (x) => { x.mark = marks[rnd(2)]; } });
    await w.run();
    assert.deepEqual(w.w.approved, [], `case ${i}: ${gate}, approved ${w.w.approved.join()} (binding ${binding})`);
  }
});

test('a reading bound to another hash: "it changed since you read it" — read again; the hash changing after the last keystroke refuses', async () => {
  const before = world({ gate: 'commit', mark: { name: 'diff-1', binding: H1, sha: PLAN, state: 'read' }, picks: [1] });
  assert.equal(await before.run(), 'later');
  assert.match(before.w.out.join('\n'), /The code changed since you read it: read it again\. Nothing was approved\./);
  assert.deepEqual(before.w.approved, []);
  // the tree changes while the word is typed: the word is H0's, H1 waits after the last keystroke
  const during = world({ gate: 'commit', mark: { name: 'diff-1', binding: H0, sha: PLAN, state: 'read' }, words: [{ text: codeWord(H0), alone: true }], afterGesture: (w) => { w.pending = { gate: 'commit', binding: H1 }; } });
  assert.equal(await during.run(), 'refused');
  assert.match(during.w.fails.join('\n'), /The code changed since you read it/);
  assert.deepEqual(during.w.approved, []);
  const plan = world({ gate: 'plan', mark: { name: 'plan', binding: PLAN, sha: PLAN, state: 'read' }, confirms: [1], afterGesture: (w) => { w.pending = { gate: 'plan', binding: 'cd'.repeat(32) }; } });
  assert.equal(await plan.run(), 'refused');
  assert.match(plan.w.fails.join('\n'), /The plan changed since you read it: read it again/);
  assert.deepEqual(plan.w.approved, []);
  const gone = world({ gate: 'plan', mark: { name: 'plan', binding: PLAN, sha: PLAN, state: 'read' }, confirms: [1], afterGesture: (w) => { w.pending = undefined; } });
  assert.equal(await gone.run(), 'refused');
  assert.match(gone.w.fails.join('\n'), /no longer waiting/);
  assert.deepEqual(gone.w.approved, []);
});

test('the commit word: case, spaces and a space for the hyphen forgiven; the hash beginning (12 to 64) too; another word refuses; empty cancels', async () => {
  for (const text of [codeWord(H0), `  ${codeWord(H0).toUpperCase().replace('-', ' ')}  `, H0.slice(0, 12), H0]) {
    const w = world({ gate: 'commit', mark: { name: 'diff-1', binding: H0, sha: PLAN, state: 'read' }, words: [{ text, alone: true }] });
    assert.equal(await w.run(), 'approved', text);
    assert.deepEqual(w.w.approved, [H0], 'the whole hash, whatever was typed');
  }
  for (const text of [codeWord(H1), H0.slice(0, 11), 'yes']) {
    const w = world({ gate: 'commit', mark: { name: 'diff-1', binding: H0, sha: PLAN, state: 'read' }, words: [{ text, alone: true }] });
    assert.equal(await w.run(), 'refused', text);
    assert.match(w.w.fails.join('\n'), /That is not the word shown, so nothing was approved/);
    assert.deepEqual(w.w.approved, []);
  }
  const empty = world({ gate: 'commit', mark: { name: 'diff-1', binding: H0, sha: PLAN, state: 'read' }, words: [{ text: '  ', alone: true }] });
  assert.equal(await empty.run(), 'later'); assert.deepEqual(empty.w.approved, []);
  const eof = world({ gate: 'commit', mark: { name: 'diff-1', binding: H0, sha: PLAN, state: 'read' } });
  assert.equal(await eof.run(), 'eof'); assert.deepEqual(eof.w.approved, []);
  // where the arrows cannot be drawn the plan is approved by its word too
  const plan = world({ gate: 'plan', mark: { name: 'plan', binding: PLAN, sha: PLAN, state: 'read' }, confirm: false, words: [{ text: codeWord(PLAN), alone: true }] });
  assert.equal(await plan.run(), 'approved'); assert.deepEqual(plan.w.approved, [PLAN]);
});

test('an Enter that came with the text (a paste, type-ahead) submits nothing: asked again, refused the third time', async () => {
  const again = world({ gate: 'commit', mark: { name: 'diff-1', binding: H0, sha: PLAN, state: 'read' }, words: [{ text: codeWord(H0), alone: false }, { text: codeWord(H0), alone: true }] });
  assert.equal(await again.run(), 'approved');
  assert.match(again.w.out.join('\n'), /That Enter came with the text, so nothing was sent\. Type it again, then Enter alone\./);
  const burst = world({ gate: 'commit', mark: { name: 'diff-1', binding: H0, sha: PLAN, state: 'read' }, words: Array.from({ length: 5 }, () => ({ text: codeWord(H0), alone: false })) });
  assert.equal(await burst.run(), 'refused');
  assert.match(burst.w.fails.join('\n'), /Enter came with the text three times, so nothing was approved/);
  assert.deepEqual(burst.w.approved, []);
});

test('enterGuard: dropped before 60 ms (and the line is tainted), Enter alone only as its own chunk 50 ms after the one before, never with meta', () => {
  const g = enterGuard();
  g.shown(1000);
  assert.equal(g.armed(1030), false); assert.equal(g.armed(1060), true);
  g.chunk('t', 1010); // typed before the question could be read
  assert.equal(g.typedEarly(), true);
  g.chunk('\r', 1200);
  assert.equal(g.enterAlone(1200), true, 'the Enter itself came alone, long after');
  const p = enterGuard(); p.shown(0);
  p.chunk('tiger-blue\r', 500);
  assert.equal(p.enterAlone(500), false, 'an Enter inside a paste');
  p.chunk('tiger-blue', 1000); p.chunk('\r', 1020);
  assert.equal(p.enterAlone(1020), false, 'a paste the terminal split: the Enter 20 ms after the text');
  p.chunk('\r', 1200);
  assert.equal(p.enterAlone(1200), true);
  assert.equal(p.enterAlone(1200, true), false, 'Esc + Enter (meta) never validates');
  assert.equal(p.typedEarly(), false);
  const n = enterGuard(); n.chunk('\r', 5);
  assert.equal(n.enterAlone(5), false, 'before the prompt was shown nothing is armed');
});
