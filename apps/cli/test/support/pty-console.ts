/**
 * Drives `taskquoin console` in a PTY: one line at a time, in sync through the console's own answer to a stray line —
 * free text asks "Start this run?", and Enter alone answers No (the default starts nothing), which the console
 * writes as one line. Works with the arrows and with the typed form (TERM=dumb, plain mode) alike.
 */
import type { Pty } from './pty.ts';

const SENTINEL = 'zz-sync';
const ASKED = /Start this run\?/g;
const SYNC = /Start this run\? (?:›|>) No/g;

export async function consoleSession(p: Pty): Promise<{ run(line: string, o?: { replies?: string[]; until?: RegExp; viewer?: boolean }): Promise<void>; quit(): Promise<{ code: number | null; out: string }> }> {
  await p.waitFor(/Taskquoin console/);
  let seen = 0;
  const count = (re: RegExp, from: number): number => (p.out.slice(from).match(re) ?? []).length;
  const until = async (done: () => boolean): Promise<void> => {
    const t0 = Date.now();
    while (!done()) {
      if (Date.now() - t0 > 30_000) throw new Error('console did not answer; output:\n' + JSON.stringify(p.out.slice(-800)));
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  const sync = async (): Promise<void> => {
    const from = p.out.length;
    p.write(SENTINEL + '\r');
    await until(() => count(ASKED, from) >= 1); // the question is on screen: Enter now answers it, never before
    await new Promise((r) => setTimeout(r, 30));
    p.write('\r'); seen++;
    await until(() => count(SYNC, 0) >= seen);
  };
  return {
    async run(line, o = {}) {
      const from = p.out.length; p.write(line + '\r');
      if (o.until) await p.waitFor(o.until, { from, timeout: 60_000 });
      if (o.viewer) {
        await p.waitFor(/Diff · run [0-9a-f]{6}/, { from });
        p.write('q');
        await p.waitFor(/✔ diff-\d+ read to the end/, { from });
      }
      for (const r of o.replies ?? []) { await new Promise((x) => setTimeout(x, 400)); p.write(r + '\r'); }
      await new Promise((x) => setTimeout(x, 150));
      // A run that stopped at a gate asks what to do: with the arrows, Esc answers "Later" (typed, the sentinel does).
      const tail = p.out.slice(from);
      if (/What do you want to do\?/.test(tail) && !/Your choice \[/.test(tail)) { p.write('\x1b'); await new Promise((x) => setTimeout(x, 250)); }
      await sync();
    },
    async quit() { p.write('/quit\r'); return p.finish(); },
  };
}
