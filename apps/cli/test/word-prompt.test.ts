/**
 * PROVES (ADR-0020, `taskquoin approve` at a terminal; fake input, a fake clock): the two prompts that can approve
 * read their keys with the guards — keys in the first 60 ms are dropped; an Enter validates only alone in its chunk and
 * at least 50 ms after the chunk before it (a paste, a split paste, type-ahead: never); Esc, Ctrl+C, Ctrl+D and
 * Esc + Enter cancel; only printable ASCII is echoed; the plan's choice starts on its first option and a digit only
 * moves; raw mode is given back on every way out.
 * DOES NOT PROVE: a real terminal (the PTY tests do).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askConfirm, askWordLine, type RawIO } from '../src/word-prompt.ts';
import { caps } from './support/tui-fixtures.ts';

/** Input chunks at given times (ms); the clock and the timers are fake and run in order. */
function rawIO(script: [number, string][]) {
  let now = 0, raw = false;
  const writes: string[] = [];
  const timers: { at: number; f: () => void; id: number }[] = [];
  let ids = 0, handler: ((c: string) => void) | undefined;
  const io: RawIO & { writes: string[]; raw(): boolean; play(): void } = {
    writes, raw: () => raw,
    write: (s) => { writes.push(s); },
    setRawMode: (on) => { raw = on; },
    onData: (f) => { handler = f; return () => { handler = undefined; }; },
    now: () => now,
    timers: {
      setTimeout: ((f: () => void, ms: number) => { const id = ++ids; timers.push({ at: now + ms, f, id }); return id; }) as unknown as typeof setTimeout,
      clearTimeout: ((id: number) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); }) as unknown as typeof clearTimeout,
    },
    play() {
      for (const [at, chunk] of script) {
        for (;;) { timers.sort((a, b) => a.at - b.at); const t0 = timers[0]; if (!t0 || t0.at > at) break; timers.shift(); now = t0.at; t0.f(); }
        now = at; handler?.(chunk);
      }
      for (let k = 0; k < 20 && timers.length; k++) { timers.sort((a, b) => a.at - b.at); const t0 = timers.shift()!; now = t0.at; t0.f(); }
    },
  };
  return io;
}
async function word(script: [number, string][]) { const io = rawIO(script); const p = askWordLine('Word: ', io); io.play(); return { r: await p, io }; }
async function choice(script: [number, string][]) {
  const io = rawIO(script);
  const p = askConfirm({ question: 'Approve it?', options: ['Later', 'Approve the plan'], initial: 0, cancel: 0 }, caps({ colorDepth: 0 }), io);
  io.play(); return { i: await p, io };
}

test('the word: typed then a lone Enter is alone; the text is echoed; raw mode is given back', async () => {
  const { r, io } = await word([[100, 't'], [200, 'i'], [300, 'g'], [400, '\r']]);
  assert.deepEqual(r, { text: 'tig', alone: true });
  assert.ok(io.writes.join('').startsWith('Word: tig'));
  assert.equal(io.raw(), false);
});

test('the word accepts printable ASCII after NFKC normalization', async () => {
  const { r, io } = await word([[100, 'ａｍｂｅｒ＿ｔｏｗｅｒ'], [200, '\r']]);
  assert.deepEqual(r, { text: 'amber_tower', alone: true });
  assert.match(io.writes.join(''), /Word: amber_tower/);
});

test('the word: keys in the first 60 ms are dropped; a paste with its Enter, a split paste and an Enter 20 ms after a key are not alone', async () => {
  assert.deepEqual((await word([[10, 'x'], [100, 'a'], [200, '\r']])).r, { text: 'a', alone: true }, 'typed before the question: dropped');
  assert.deepEqual((await word([[100, 'tiger-blue\r']])).r, { text: 'tiger-blue', alone: false });
  assert.deepEqual((await word([[100, 'tiger-blue'], [120, '\r']])).r, { text: 'tiger-blue', alone: false });
  assert.deepEqual((await word([[100, 'a'], [200, 'b'], [215, '\r']])).r, { text: 'ab', alone: false });
  assert.deepEqual((await word([[100, '\x1b[200~tiger-blue\r\n\x1b[201~'], [400, '\r']])).r, { text: 'tiger-blue', alone: true }, 'a bracketed paste keeps its text, drops its newline; the separate Enter submits');
});

test('the word: Esc, Ctrl+C, Ctrl+D and Esc + Enter give an empty line (cancel); controls are never echoed', async () => {
  for (const k of ['\x1b\r', '\x03', '\x04']) assert.deepEqual((await word([[100, 'ab'], [300, k]])).r, { text: '', alone: true }, JSON.stringify(k));
  assert.deepEqual((await word([[100, 'ab'], [300, '\x1b']])).r, { text: '', alone: true }, 'a lone Esc after its delay');
  const { r, io } = await word([[100, 'a\u202eb\u0007'], [300, '\r']]);
  assert.equal(r.text, 'ab');
  assert.ok(!io.writes.join('').includes('\u202e') && !io.writes.join('').includes('\u0007'));
});

test('the plan\'s choice: Enter alone on the first option is "Later"; down then a lone Enter is "Approve"; a digit only moves', async () => {
  assert.equal((await choice([[100, '\r']])).i, 0);
  assert.equal((await choice([[100, '\x1b[B'], [300, '\r']])).i, 1);
  const d = await choice([[100, '2'], [300, '\x1b']]);
  assert.equal(d.i, 0, 'a digit moved, Esc answered Later');
  assert.match(d.io.writes.join(''), /Approve it\? › Later/);
});

test('the plan\'s choice: an Enter in a burst, 20 ms after a key, or after Esc in one chunk never approves', async () => {
  assert.equal((await choice([[10, '\x1b[B'], [100, '\r']])).i, 0, 'the arrow typed before the question was dropped');
  assert.equal((await choice([[100, '\x1b[B\r'], [400, '\x03']])).i, 0, 'down + Enter in one chunk');
  assert.equal((await choice([[100, '\x1b[B'], [120, '\r'], [400, '\x1b']])).i, 0, 'Enter 20 ms after the arrow');
  assert.equal((await choice([[100, '\x1b[B'], [400, '\x1b\r']])).i, 0, 'Esc + Enter cancels');
  assert.equal((await choice([[100, '2\r'], [400, '\x04']])).i, 0, 'a pasted "2⏎"');
});
