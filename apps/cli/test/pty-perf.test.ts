/**
 * PROVES (R5-1, AC-11 to AC-13, AC-15), measured through a real pseudo-terminal on a store of 10 000 events:
 * the dashboard's first frame is written within a loose bound of its start (the numbers are printed: node boot and the
 * sandbox probe are included); idle for 5 s writes at most a handful of chunks; with a run appending an event every
 * 10 ms, 100 keys reach the screen with p95 < 50 ms (loose CI bound: 150 ms); after 100 000 more event lines the
 * resident set grew by less than a loose 80 MB and the screen still answers.
 * DOES NOT PROVE: the render cost of one frame (AC-11 proper, in-process: tui-dashboard-frame tests) nor the exact heap (heap-events test).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ESC, ptyUnavailable, startPty, type Pty } from './support/pty.ts';
import { appendEvents, eventOf, makeWorld, putRun, stateOf, RUN } from './support/pty-world.ts';

const skip = ptyUnavailable();
const base = mkdtempSync(join(tmpdir(), 'tq-pty-perf-'));
const live: Pty[] = [];
after(() => { for (const p of live) p.dispose(); rmSync(base, { recursive: true, force: true }); });

const evs = (n: number, from = 0) => Array.from({ length: n }, (_, i) => eventOf(i % 2 ? 'agent.finished' : 'agent.started', { agent: 'implementer', runtime: 'claude', model: 'm', seq: from + i }));
const p95 = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(xs.length * 0.95) - 1)]!;
const rssMb = (pid: number): number => Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))![1]) / 1024;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One real-terminal session over 10 000 events, with every bound asserted. */
async function session(): Promise<void> {
  const w = makeWorld(base);
  putRun(w.store, RUN(0), stateOf(RUN(0)), evs(10_000), process.pid);
  putRun(w.store, RUN(1), stateOf(RUN(1), { status: 'completed', current: 'done' }), evs(10_000, 10_000));
  putRun(w.store, RUN(2), stateOf(RUN(2), { status: 'failed', reason: 'tests are red' }), evs(50));
  const bootStart = performance.now();
  const boot = await startPty({ cmd: `${process.execPath} -e 0`, cwd: w.repo, env: w.env });
  await boot.finish();
  const bareNodeMs = performance.now() - bootStart; // script + a bare node: what any program costs here

  const p = await startPty({ cmd: `${w.cli} dashboard`, cwd: w.repo, env: { ...w.env, TERM: 'xterm-256color' }, cols: 120, rows: 40 });
  live.push(p);
  await p.waitFor(`${ESC}[1;1H`);
  const first = p.chunks.find((c) => c.text.includes(`${ESC}[1;1H`))!.at;
  const spawnToPid = p.chunks[0]!.at;
  await sleep(1500);

  // AC-15: idle
  const n0 = p.chunks.length;
  await sleep(5000);
  const idle = p.chunks.length - n0;

  // AC-12: keys with a writer appending an event every 10 ms
  p.write('r'); await sleep(200);
  let seq = 0;
  const writer = setInterval(() => appendFileSync(join(w.store.runs, RUN(0), 'events.jsonl'), JSON.stringify(eventOf('verify.result', { attempt: ++seq, passed: false, exitCode: 1 })) + '\n'), 10);
  const lat: number[] = [];
  try {
    for (let i = 0; i < 100; i++) {
      const before = p.chunks.length, t0 = performance.now();
      p.write(i % 2 ? 'k' : 'j');
      for (;;) {
        const hit = p.chunks.slice(before).find((c) => c.text.includes(`${ESC}[`) && /\x1b\[\d+;1H/.test(c.text));
        if (hit) { lat.push(performance.now() - t0); break; }
        if (performance.now() - t0 > 3000) throw new Error(`key ${i} never reached the screen`);
        await sleep(1);
      }
      await sleep(30);
    }
  } finally { clearInterval(writer); }

  // AC-13: memory after 100 000 more lines
  await sleep(600);
  const rss0 = rssMb(p.pid);
  for (let k = 0; k < 10; k++) appendEvents(w.store, RUN(0), evs(10_000, 100_000 + k * 10_000));
  await sleep(2500);
  const rss1 = rssMb(p.pid);
  const before = p.chunks.length;
  p.write('j'); await sleep(500);
  const answered = p.chunks.length > before;
  p.write('q');
  const r = await p.finish();

  const med = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
  const report = { bareNodeUnderScriptMs: Math.round(bareNodeMs), firstFrameMsFromSpawn: Math.round(first), spawnToShellMs: Math.round(spawnToPid), idleChunksIn5s: idle,
    keyLatencyMs: { p50: Math.round(med(lat)), p95: Math.round(p95(lat)), max: Math.round(Math.max(...lat)) },
    rssMb: { before: Math.round(rss0), after100kLines: Math.round(rss1), growth: Math.round(rss1 - rss0) } };
  console.log('PTY perf (10 000 events):', JSON.stringify(report));
  assert.equal(r.code, 0);
  assert.ok(first < 3000, `first frame ${first} ms`);
  assert.ok(idle <= 5, `idle wrote ${idle} chunks in 5 s`);
  assert.ok(p95(lat) < 150, `key to frame p95 ${p95(lat)} ms`);
  assert.ok(rss1 - rss0 < 80, `rss grew ${rss1 - rss0} MB`);
  assert.ok(answered, 'still answers after 100 000 lines');
}

test('AC-11 to AC-13, AC-15: first frame, idle, key latency under a live writer, memory - 10 000 events', { skip, timeout: 240_000 }, async () => {
  // One retry: the full suite runs files in parallel, and another file can starve this real-terminal session. The
  // bounds are unchanged; a failure in both sessions still fails.
  try { await session(); } catch (e) { if (!(e instanceof assert.AssertionError)) throw e; console.log('PTY perf: one retry after', (e as Error).message); await session(); }
});
