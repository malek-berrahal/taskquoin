/**
 * PROVES (novice UX wave 3a): `onStdoutLine` receives each complete stdout line AS IT ARRIVES (before the process
 * ends); a line split across chunks or across a multi-byte character arrives whole; the last unterminated line is
 * delivered at the end; the returned stdout is still the whole output; a callback that throws changes nothing; and
 * nothing beyond the byte budget is delivered.
 * DOES NOT PROVE: any timing guarantee beyond "before the process ends".
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runProcess } from '../src/runner.ts';

const node = process.execPath;
const base = { cwd: process.cwd(), env: { PATH: process.env.PATH ?? '' }, timeoutMs: 5000, maxOutputBytes: 10_000 };

test('onStdoutLine: lines as they arrive, whole, and the final buffer unchanged', async () => {
  const seen: { line: string; at: number }[] = []; const t0 = Date.now();
  const script = `const w = (s) => process.stdout.write(s);
    w('{"a":1}\\n{"b":'); setTimeout(() => { w('2}\\r\\n'); w(Buffer.from([0xc3])); setTimeout(() => { w(Buffer.from([0xa9, 0x0a])); w('tail'); }, 30); }, 300);`;
  const r = await runProcess({ ...base, bin: node, args: ['-e', script], onStdoutLine: (line) => { seen.push({ line, at: Date.now() - t0 }); } });
  assert.equal(r.status, 'completed');
  assert.deepEqual(seen.map(s => s.line), ['{"a":1}', '{"b":2}', 'é', 'tail']);
  assert.equal(r.stdout, '{"a":1}\n{"b":2}\r\né\ntail');
  assert.ok(seen[1]!.at - seen[0]!.at >= 200, `the first line came before the second was written (${seen[0]!.at} ms, ${seen[1]!.at} ms)`);
});

test('onStdoutLine: a throwing callback is ignored; nothing past the byte budget is delivered', async () => {
  const r = await runProcess({ ...base, bin: node, args: ['-e', 'process.stdout.write("one\\ntwo\\n")'], onStdoutLine: () => { throw new Error('boom'); } });
  assert.equal(r.status, 'completed'); assert.equal(r.stdout, 'one\ntwo\n');
  const seen: string[] = [];
  const cut = await runProcess({ ...base, maxOutputBytes: 6, bin: node, args: ['-e', 'process.stdout.write("one\\ntwo\\nthree\\n")'], onStdoutLine: (l) => { seen.push(l); } });
  assert.equal(cut.truncated, true); assert.equal(cut.stdout, 'one\ntw');
  assert.deepEqual(seen, ['one']);
});

test('without the callback nothing changes', async () => {
  const r = await runProcess({ ...base, bin: node, args: ['-e', 'process.stdout.write("x\\ny")'] });
  assert.equal(r.stdout, 'x\ny');
});


test('oversized UTF-8 records are dropped; the next stdout record still arrives', async () => {
  const script = 'process.stdout.write("é".repeat(2049)); process.stdout.write("\\nnext\\n"); process.stderr.write("hidden\\n")';
  const seen: string[] = [];
  const result = await runProcess({ ...base, bin: node, args: ['-e', script], onStdoutLine: (line) => seen.push(line) });
  assert.deepEqual(seen, ['next']);
  assert.equal(result.stdout, 'é'.repeat(2049) + '\nnext\n');
  assert.equal(result.stderr, 'hidden\n');
});
