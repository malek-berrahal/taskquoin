/** Drives `taskquoin console` in a PTY: one line at a time, in sync through the console's own answer to a stray line. */
import type { Pty } from './pty.ts';

const SENTINEL = 'zz-sync';
const SYNC = /Nothing starts without a command/g;

export async function consoleSession(p: Pty): Promise<{ run(line: string, o?: { replies?: string[]; until?: RegExp }): Promise<void>; quit(): Promise<{ code: number | null; out: string }> }> {
  await p.waitFor(/Taskquoin console/);
  let seen = 0;
  const sync = async (): Promise<void> => {
    p.write(SENTINEL + '\r'); seen++;
    const t0 = Date.now();
    for (;;) {
      if ((p.out.match(SYNC) ?? []).length >= seen) return;
      if (Date.now() - t0 > 30_000) throw new Error('console did not answer; output:\n' + JSON.stringify(p.out.slice(-800)));
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  return {
    async run(line, o = {}) { const from = p.out.length; p.write(line + '\r'); if (o.until) await p.waitFor(o.until, { from, timeout: 60_000 }); for (const r of o.replies ?? []) { await new Promise((x) => setTimeout(x, 400)); p.write(r + '\r'); } await new Promise((x) => setTimeout(x, 150)); await sync(); },
    async quit() { p.write('/quit\r'); return p.finish(); },
  };
}
