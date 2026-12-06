/**
 * `taskquoin view [<run>] [plan|diff]` — the full-screen reader, in its OWN process (ADR-0020 §1). The console opens it
 * for `/plan` and `/diff`, and `taskquoin approve` opens it before asking anything: in the same process readline would
 * receive the reader's keys. Read-only: it opens the control store read-only, writes nothing, starts nothing.
 *
 * With `--result-fd 3`, the child writes one versioned JSON result. It carries the gate binding, artifact
 * fingerprints and read states. Pressing p closes the reader and asks the parent to open the form.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { writeSync } from 'node:fs';
import type { RepoStore } from '@taskquoin/store-fs';
import { artifactSha, freshPending, loadReading } from './dashboard-data.ts';
import { t } from './i18n/index.ts';
import type { Caps } from './tui/caps.ts';
import { n } from './tui/neutral.ts';
import { wrap } from './tui/text.ts';
import { keyDecoder, type KeyChunk } from './tui/keys.ts';
import { withTerminal, type Signals, type TtyIO } from './tui/screen.ts';
import { geometry, openViewer, readProgress, recordFrame, renderViewer, settle, sized, viewerKey, type ViewerState } from './tui/components/diff-viewer.ts';
import { boxOver } from './tui/components/dashboard-frame.ts';
import { renderHelp } from './tui/components/help-panel.ts';

export type Reading = 'plan' | 'diff';
export interface ViewResult {
  artifact: string; hash: string; readToEnd: boolean; files: [number, number];
  /** The pending approval's hash the artifact was bound to (absent: nothing waits for it, or it changed while it was open). */
  binding?: string;
  next?: 'approve';
  shown?: true;
}

export const VIEW_MIN = { columns: 40, rows: 12 } as const;
const POLL_MS = 500, FLUSH_MS = 50;
const HEX = /^[0-9a-f]{40,64}$/;

/** The reader needs a terminal where the cursor may move, not plain mode, at least 40 × 12. */
export const canView = (caps: Caps): boolean => caps.interactive && caps.cursor && !caps.plain && caps.columns >= VIEW_MIN.columns && caps.rows >= VIEW_MIN.rows;

type ViewReport = {
  v: 1;
  gate: 'plan' | 'commit' | null;
  binding: string | null;
  artifacts: Record<string, string>;
  readToEnd: Record<string, boolean>;
  action: 'approve' | null;
  files: [number, number];
  shown?: true;
};

export function viewReport(r: ViewResult): ViewReport {
  return {
    v: 1,
    gate: r.binding ? (r.artifact === 'plan' ? 'plan' : 'commit') : null,
    binding: r.binding ?? null,
    artifacts: { [r.artifact]: r.hash },
    readToEnd: { [r.artifact]: r.readToEnd },
    action: r.next ?? null,
    files: r.files,
    ...(r.shown ? { shown: true } : {}),
  };
}

export function parseViewResult(line: string): ViewResult | undefined {
  let v: unknown;
  try { v = JSON.parse(line); } catch { return undefined; }
  const object = (o: unknown): o is Record<string, unknown> => typeof o === 'object' && o !== null && !Array.isArray(o);
  if (!object(v) || v.v !== 1 || !object(v.artifacts) || !object(v.readToEnd)) return undefined;
  const entries = Object.entries(v.artifacts);
  if (entries.length !== 1 || Object.keys(v.readToEnd).length !== 1) return undefined;
  const [artifact, hash] = entries[0]!;
  if (!/^(plan|diff-\d{1,6})$/.test(artifact) || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return undefined;
  const readToEnd = v.readToEnd[artifact];
  if (typeof readToEnd !== 'boolean') return undefined;
  const f = v.files;
  if (!Array.isArray(f) || f.length !== 2 || !f.every((x) => Number.isSafeInteger(x) && x >= 0) || f[0] > f[1]) return undefined;
  const expectedGate = artifact === 'plan' ? 'plan' : 'commit';
  if (v.binding === null ? v.gate !== null : typeof v.binding !== 'string' || !HEX.test(v.binding) || v.gate !== expectedGate) return undefined;
  if ((v.action !== null && v.action !== 'approve') || (v.shown !== undefined && v.shown !== true)) return undefined;
  if (readToEnd !== (f[0] === f[1] && f[1] > 0) || (v.shown && (readToEnd || v.binding !== null || v.action !== null))) return undefined;
  return { artifact, hash, readToEnd, files: [f[0], f[1]],
    ...(typeof v.binding === 'string' ? { binding: v.binding } : {}),
    ...(v.action === 'approve' ? { next: 'approve' } : {}),
    ...(v.shown ? { shown: true } : {}) };
}

export function resultWriter(raw: string | undefined, write: (fd: number, s: string) => void = (fd, s) => { writeSync(fd, s); }): (r: ViewResult) => void {
  const fd = raw !== undefined && /^[3-9]$/.test(raw) ? Number(raw) : undefined;
  return (r) => {
    if (fd === undefined) return;
    try { write(fd, JSON.stringify(viewReport(r)) + '\n'); } catch { /* the parent closed the pipe */ }
  };
}

export interface ViewDeps {
  store: RepoStore; runId: string; what: Reading;
  tty: TtyIO; signals: Signals; caps: (size?: { columns: number; rows: number }) => Caps;
  /** The plain text of an artifact, as `taskquoin show` prints it (the route when the reader cannot open). */
  show: (artifact: string) => number;
  out: (s: string) => void; err: (s: string) => void;
  report: (r: ViewResult) => void;
  timers?: { setInterval: typeof setInterval; clearInterval: typeof clearInterval };
}

/** One key chunk in the reader. `p` asks for the approval form only when it came alone (never type-ahead, never a paste). */
export function readerKey(v: ViewerState, help: boolean, chunk: KeyChunk, rows: number): { v: ViewerState; help: boolean; close?: 'back' | 'approve' } {
  let cur = v, h = help;
  for (const key of chunk.keys) {
    if (key.name === 'ctrl-c') { if (h) { h = false; continue; } return { v: cur, help: h, close: 'back' }; }
    const isChar = key.name === 'char';
    if (h) { if (key.name === 'esc' || (isChar && (key.ch === '?' || key.ch === 'q'))) h = false; continue; }
    if (!cur.search?.typing && isChar) {
      if (key.ch === '?') { h = true; continue; }
      if (key.ch === 'p') { if (!chunk.multi && cur.binding) return { v: cur, help: h, close: 'approve' }; continue; }
    }
    const r = viewerKey(cur, { keys: [key], multi: false }, rows);
    if (r.close) return { v: cur, help: h, close: 'back' };
    const { notice: _n, ...nv } = r.v;
    cur = nv;
  }
  return { v: cur, help: h };
}

export async function cmdView(d: ViewDeps): Promise<number> {
  const r = loadReading(d.store, d.runId, d.what);
  if ('error' in r) { d.err(r.error); return 1; }
  const total = Math.min(r.required ?? r.docs.length, r.docs.length);
  if (!canView(d.caps())) {
    // TERM=dumb, a pipe, plain mode or a terminal under 40 × 12: the plain text, with a line that says so
    d.out(t('reading.fallback', { artifact: n(r.artifact) }));
    const code = d.show(r.artifact);
    if (code === 0 && artifactSha(d.store, d.runId, r.artifact) === r.sha) d.report({ artifact: r.artifact, hash: r.sha, readToEnd: false, files: [0, total], shown: true });
    return code;
  }
  const isCurrent = (v: ViewerState): boolean => {
    const pending = freshPending(d.store, d.runId);
    return pending !== undefined && pending.binding === v.binding?.hash && pending.artifact === v.artifact
      && artifactSha(d.store, d.runId, v.artifact) === v.sha;
  };
  const timers = d.timers ?? { setInterval: (...a: Parameters<typeof setInterval>) => setInterval(...a), clearInterval: (h: Parameters<typeof clearInterval>[0]) => { clearInterval(h); } } as NonNullable<ViewDeps['timers']>;
  let next: 'approve' | undefined;
  const last = await withTerminal(d.tty, d.signals, async (screen) => {
    let caps = d.caps(d.tty.size());
    const rowsOf = (): number => geometry(caps, caps.rows).rows;
    let v = sized(openViewer({ ...r, page: 'reader' }, rowsOf()), caps, caps.rows);
    let help = false;
    const decoder = keyDecoder();
    const offs: (() => void)[] = [];
    let poll: ReturnType<typeof setInterval> | undefined, flush: ReturnType<typeof setInterval> | undefined;
    const fit = (): void => { v = settle(sized(v, caps, caps.rows), rowsOf()); };
    const draw = (): void => {
      if (!canView(caps)) { screen.draw(wrap(t('reading.tooSmall', { cols: caps.columns, rows: caps.rows }), Math.max(1, caps.columns))); return; }
      if (!help) v = recordFrame(v, rowsOf());
      const frame = renderViewer(v, caps, caps.rows);
      screen.draw(help ? boxOver(frame, renderHelp('reader', caps.columns, caps), caps) : frame);
    };
    const clearFlush = (): void => { if (flush !== undefined) { timers.clearInterval(flush); flush = undefined; } };
    try {
      draw();
      await new Promise<void>((resolve) => {
        const apply = (chunks: KeyChunk[]): void => {
          for (const chunk of chunks) {
            if (!canView(caps)) { // too small: nothing is read blind; q, Esc and Ctrl+C still leave
              if (chunk.keys.some((k) => k.name === 'ctrl-c' || k.name === 'esc' || (k.name === 'char' && k.ch === 'q'))) { resolve(); return; }
              continue;
            }
            const k = readerKey(v, help, chunk, rowsOf());
            v = k.v; help = k.help;
            if (k.close) { if (k.close === 'approve') next = 'approve'; resolve(); return; }
            fit();
          }
          draw();
        };
        poll = timers.setInterval(() => {
          // is what is on screen still what waits for the approval?
          if (!v.binding) return;
          const current = isCurrent(v);
          if (current !== v.binding.current) { v = { ...v, binding: { ...v.binding, current } }; draw(); }
        }, POLL_MS);
        offs.push(d.tty.onData((chunk) => {
          clearFlush();
          apply(decoder.feed(chunk));
          flush = timers.setInterval(() => { clearFlush(); apply(decoder.flush()); }, FLUSH_MS); // a lone ESC is the Esc key
        }));
        offs.push(d.tty.onResize(() => { caps = d.caps(d.tty.size()); fit(); screen.invalidate(); draw(); }));
      });
    } finally {
      for (const off of offs) { try { off(); } catch { /* nothing to undo */ } }
      if (poll !== undefined) timers.clearInterval(poll);
      clearFlush();
    }
    return v;
  });
  const p = readProgress(last);
  d.report({ artifact: last.artifact, hash: last.sha, readToEnd: p.readToEnd, files: p.files,
    ...(last.binding ? { binding: last.binding.hash } : {}), ...(next ? { next } : {}) });
  return 0;
}

// ---- the parent's side --------------------------------------------------------------------------------------------

export interface ViewOutcome { code: number; result?: ViewResult }

/**
 * Starts `taskquoin view <run> <plan|diff>` with the terminal (stdin, stdout, stderr inherited) and a pipe as its
 * descriptor 3; resolves when it ends, with the one line it wrote there (checked by `parseViewResult`). Never throws.
 */
export function spawnView(o: { node: string; entry: string; cwd: string; env: NodeJS.ProcessEnv; runId: string; what: Reading; spawn?: typeof nodeSpawn }): Promise<ViewOutcome> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof nodeSpawn>;
    try {
      child = (o.spawn ?? nodeSpawn)(o.node, [o.entry, 'view', o.runId, o.what, '--result-fd', '3'], { cwd: o.cwd, stdio: ['inherit', 'inherit', 'inherit', 'pipe'], env: { ...o.env, TASKQUOIN_NO_SETUP: '1' } });
    } catch { resolve({ code: 127 }); return; }
    let buf = '';
    const pipe = child.stdio[3] as NodeJS.ReadableStream | null | undefined;
    pipe?.on('data', (c: Buffer | string) => { if (buf.length <= 4096) buf = (buf + c.toString()).slice(0, 4097); });
    pipe?.on('error', () => { /* a closed pipe is no result */ });
    child.once('error', () => resolve({ code: 127 }));
    child.once('close', (code) => {
      const result = code === 0 && buf.length <= 4096 && /^[^\n]+\n$/.test(buf) ? parseViewResult(buf) : undefined;
      resolve({ code: code ?? 1, ...(result ? { result } : {}) });
    });
  });
}

/** `✔ plan read to the end` / `· diff-1 opened, 1/2 files read to the end` / `▤ plan displayed`: the one line after the reader. */
export function readLine(r: ViewResult, caps: Caps): string {
  const utf8 = caps.charset === 'utf8';
  const artifact = n(r.artifact);
  if (r.shown) return `${utf8 ? '▤' : '[~]'} ${t('reading.line.shown', { artifact })}`;
  if (r.readToEnd) return `${utf8 ? '✔' : '[v]'} ${t(r.files[1] > 1 ? 'reading.line.readFiles' : 'reading.line.read', { artifact, k: r.files[0], n: r.files[1] })}`;
  return `${utf8 ? '·' : '[ ]'} ${t(r.files[1] > 1 ? 'reading.line.openedFiles' : 'reading.line.opened', { artifact, k: r.files[0], n: r.files[1] })}`;
}
