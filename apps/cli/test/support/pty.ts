/**
 * A tiny PTY harness: runs a command under util-linux `script -qfec "<cmd>" /dev/null`, so the child sees a real
 * terminal (isatty, TERM, a size set with `stty`, a controllable window). `ptyAvailable()` is false where `script`
 * is missing or does not support -e/-f (the tests then skip with that reason).
 *
 * The shell line runs `stty`, prints `TQPID <pid> <tty>` and `exec`s the program, so <pid> is the program itself:
 * signals go straight to it and a resize is `stty -F <tty>` + SIGWINCH.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { FORBIDDEN } from './tui-fixtures.ts';

export const ESC = String.fromCharCode(0x1b);
export const sh = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

let probed: string | undefined | null = null;
/** undefined when usable, else the reason to skip. */
export function ptyUnavailable(): string | undefined {
  if (probed !== null) return probed;
  const r = spawnSync('script', ['-qfec', 'echo ok', '/dev/null'], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] });
  probed = r.error ? `util-linux script is not available (${r.error.message})` : !/ok/.test(r.stdout ?? '') ? 'script -qfec is not supported here' : undefined;
  return probed;
}

export interface PtyOptions {
  cmd: string;               // program and arguments, shell syntax
  cwd: string;
  env: Record<string, string>;
  cols?: number; rows?: number;
}
export interface Pty {
  /** Everything the program wrote to the terminal, raw. */
  readonly out: string;
  /** [ms since spawn, chunk byte length, text] per read from the terminal. */
  readonly chunks: { at: number; text: string }[];
  readonly pid: number;
  readonly tty: string;
  readonly exited: Promise<{ code: number | null; signal: string | null }>;
  write(s: string): void;
  kill(sig: NodeJS.Signals): void;
  resize(cols: number, rows: number): void;
  /** Resolves when `re` matches the output after `from` (default 0); rejects with the output on timeout. */
  waitFor(re: RegExp | string, o?: { from?: number; timeout?: number }): Promise<RegExpMatchArray>;
  /** Waits for the end of the run and returns the output; kills it on timeout. */
  finish(timeout?: number): Promise<{ code: number | null; out: string }>;
  dispose(): void;
}

export function startPty(o: PtyOptions): Promise<Pty> {
  const prog = `stty cols ${o.cols ?? 100} rows ${o.rows ?? 30} 2>/dev/null; printf 'TQPID %s %s\\n' "$$" "$(tty)"; exec ${o.cmd}`;
  const t0 = performance.now();
  const child: ChildProcess = spawn('script', ['-qfec', prog, '/dev/null'], { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'] });
  const chunks: { at: number; text: string }[] = [];
  let out = '';
  const waiters = new Set<() => void>();
  child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', (d: string) => { chunks.push({ at: performance.now() - t0, text: d }); out += d; for (const w of [...waiters]) w(); });
  child.stderr!.on('data', (d: Buffer) => { out += d.toString('utf8'); });
  child.stdin!.on('error', () => {});
  const exited = new Promise<{ code: number | null; signal: string | null }>((res) => { child.on('close', (code, signal) => { for (const w of [...waiters]) w(); res({ code, signal }); }); });
  let done = false; void exited.then(() => { done = true; });

  const pty: Pty = {
    get out() { return out; },
    chunks, pid: 0, tty: '', exited,
    write: (s) => { child.stdin!.write(s); },
    kill: (sig) => { process.kill(pty.pid, sig); },
    resize(cols, rows) { spawnSync('stty', ['-F', pty.tty, 'cols', String(cols), 'rows', String(rows)]); process.kill(pty.pid, 'SIGWINCH'); },
    waitFor(re, w = {}) {
      const rx = typeof re === 'string' ? new RegExp(re.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : re;
      return new Promise((res, rej) => {
        const check = (): boolean => { const m = rx.exec(out.slice(w.from ?? 0)); if (m) { waiters.delete(check); clearTimeout(timer); res(m); return true; } return false; };
        const timer = setTimeout(() => { waiters.delete(check); rej(new Error(`timeout waiting for ${rx}; output so far:\n${JSON.stringify(out.slice(-600))}`)); }, w.timeout ?? 15_000);
        if (!check()) { waiters.add(check); if (done) { waiters.delete(check); clearTimeout(timer); rej(new Error(`exited before ${rx}; output:\n${JSON.stringify(out.slice(-600))}`)); } }
      });
    },
    async finish(timeout = 30_000) {
      const timer = setTimeout(() => { try { process.kill(pty.pid, 'SIGKILL'); } catch { /* gone */ } child.kill('SIGKILL'); }, timeout);
      const r = await exited; clearTimeout(timer);
      return { code: r.code, out };
    },
    dispose() { try { process.kill(pty.pid, 'SIGKILL'); } catch { /* gone */ } child.kill('SIGKILL'); },
  };
  return new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`no TQPID line; output:\n${JSON.stringify(out)}`)), 15_000);
    const check = (): void => {
      const m = /TQPID (\d+) (\S+)/.exec(out);
      if (m) { waiters.delete(check); clearTimeout(timer); (pty as { pid: number }).pid = Number(m[1]); (pty as { tty: string }).tty = m[2]!; res(pty); }
    };
    waiters.add(check); check();
  });
}

/** The output without the harness line, `\r` of the terminal's CRLF folded. */
export const visible = (s: string): string => s.replace(/TQPID [^\n]*\n/, '').replace(/\r+\n/g, '\n');
/** Colour (SGR) removed. */
export const noSgr = (s: string): string => s.replace(new RegExp(`${ESC}\\[[0-9;]*m`, 'g'), '');

/**
 * What a terminal could ACT on in a capture, after the renderer's own control sequences (colour, cursor, erase, the
 * alt-screen / cursor / bracketed-paste modes) are removed: any other ESC, C1, C0 (but newline, CR, tab) or STRICT-set
 * character. Also lists the escape forms the corpus uses that the renderer never emits (a bare CSI H, 6n, c, 21t,
 * a plain 3x/4x colour, OSC/DCS/APC) when they survive as a sequence. Empty when the capture is inert.
 */
export function liveBytes(raw: string, o: { allowColour?: boolean } = {}): string[] {
  const own = o.allowColour === false
    ? /\x1b\[(?:0m|\d+;1H|\d*[GAK]|[02]?J|2K|\?(?:25|1049|2004)[hl])/g
    : /\x1b\[(?:(?:0|1|2|3|4|7|22|23|24|27|39|49|38;5;\d+|48;5;\d+|38;2;\d+;\d+;\d+|48;2;\d+;\d+;\d+)(?:;(?:0|1|2|3|4|7|22|23|24|27|39|49))*m|\d+;1H|\d*[GAK]|[02]?J|2K|\?(?:25|1049|2004)[hl])/g;
  const rest = raw.replace(own, '').replace(/\r+\n/g, '\n');
  const bad: string[] = [];
  const rx = new RegExp(FORBIDDEN.source, 'gu');
  for (const m of rest.matchAll(rx)) bad.push(`U+${m[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')} at ${m.index}: ${JSON.stringify(rest.slice(Math.max(0, m.index! - 20), m.index! + 20))}`);
  return bad;
}

/** A minimal screen model for what the dashboard writes: absolute row addressing, erase line, clear, text. */
export function replay(raw: string, rows: number): string[] {
  const grid: string[] = Array.from({ length: rows }, () => '');
  let row = 0;
  const re = new RegExp(`${ESC}\\[(\\d+);1H|${ESC}\\[2K|${ESC}\\[2J|${ESC}\\[[0-9;?]*[A-Za-z]|\\n|\\r|([^${ESC}\\n\\r]+)`, 'g');
  for (const m of raw.replace(/TQPID [^\n]*\n/, '').matchAll(re)) {
    if (m[1]) row = Number(m[1]) - 1;
    else if (m[0] === `${ESC}[2K`) { if (row >= 0 && row < rows) grid[row] = ''; }
    else if (m[0] === `${ESC}[2J`) grid.fill('');
    else if (m[2] !== undefined) { if (row >= 0 && row < rows) grid[row] += m[2]; }
  }
  return grid;
}
