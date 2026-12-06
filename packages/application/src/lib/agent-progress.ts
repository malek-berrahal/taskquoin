/**
 * What an agent is seen doing DURING its turn (novice UX wave 3a): its gestures (a tool and its target) and its
 * whole messages. Built by the runtime adapters from the lines their CLI streams, and neutralised here, at the
 * source: nothing downstream (the engine event, the run journal, a screen) ever holds the raw text.
 *
 * Never part of it: a tool's RESULT (file content, command output), the instructions Taskquoin gave the agent, a
 * ticket. A gesture says the tool, its target, and — when the runtime said so — that it failed or was refused.
 * None of this is evidence: what a human approves is the final artifact, re-read from the control store.
 */
import { isAbsolute, relative, resolve } from 'node:path';
import { neutralize, type Neutral } from './neutral.ts';

/** read a file or a folder · write a file · run a command · search (names, content, the web) · anything else. */
export type GestureTool = 'read' | 'write' | 'run' | 'search' | 'other';

export interface AgentGesture {
  kind: 'gesture'; tool: GestureTool;
  /** The runtime's own tool name (`Read`, `apply_patch`, `command_execution`), neutralised, at most 64 characters. */
  name: Neutral;
  /** A path, a command, a pattern; absent when the tool has none worth showing (or one that could hold a prompt). */
  target?: Neutral;
  /** true: the runtime said it succeeded · false: failed or refused · absent: not known (yet). */
  ok?: boolean;
  /** The outcome of a gesture already emitted (same tool and target): it is not a new gesture and is not counted. */
  followUp?: true;
  /** How many characters the neutraliser marked in `name` and `target`. */
  marked: number;
}
export interface AgentMessage {
  kind: 'message';
  /** The whole message, neutralised (line breaks and tabs kept), at most MAX_MESSAGE_CHARS of the original. */
  text: Neutral;
  marked: number;
  /** The message was longer than MAX_MESSAGE_CHARS: only its beginning is here. */
  cut?: true;
}
export type AgentProgress = AgentGesture | AgentMessage;

export const MAX_TARGET_CHARS = 200;
export const MAX_MESSAGE_CHARS = 16_000;
const MAX_NAME_CHARS = 64;

/** The first `max` code points (never half a surrogate pair). */
function head(s: string, max: number): { text: string; cut: boolean } {
  if (s.length <= max) return { text: s, cut: false };
  const cps = Array.from(s.slice(0, max * 2));
  return cps.length <= max ? { text: s, cut: false } : { text: cps.slice(0, max).join(''), cut: true };
}

/** A path inside `cwd` is shown relative to it (the human knows the repository, not the sandbox's mount point). */
export function relativeTarget(path: string, cwd?: string): string | undefined {
  if (!cwd || !path.trim()) return undefined;
  const local = relative(cwd, resolve(cwd, path));
  return local === '..' || local.startsWith('../') || local.startsWith('..\\') || isAbsolute(local) ? undefined : local || '.';
}

/** Keep common credential assignments, CLI options and opaque token strings out of command previews. */
function redactCommand(command: string): string {
  return command
    .replace(/((?:[\w-]*(?:token|secret|password|passwd|api[_-]?key|authorization)[\w-]*)(?:=|\s+))(?:"[^"]*"|'[^']*'|[^\s;&|]+)/gi, '$1[redacted]')
    .replace(/(\bBearer\s+)[^\s"';&|]+/gi, '$1[redacted]')
    .replace(/\b(?:sk-[\w-]{8,}|(?:gh[pousr]_|github_pat_)[\w]+|[a-z0-9_+/-]{24,}(?:\.[a-z0-9_+/-]{8,})*)/gi, '[redacted]');
}

export function gestureOf(tool: GestureTool, name: string, target?: string, o: { ok?: boolean; followUp?: true } = {}): AgentGesture {
  const nm = neutralize(head(name, MAX_NAME_CHARS).text, { singleLine: true });
  let marked = nm.marked; let tg: Neutral | undefined;
  if (typeof target === 'string' && target.trim() !== '') {
    const command = tool === 'run';
    const raw = command ? redactCommand(target.trim()) : target.trim();
    const h = head(raw, MAX_TARGET_CHARS);
    const r = neutralize(h.text, { singleLine: true });
    const bounded = head(r.text, command ? 80 : MAX_TARGET_CHARS);
    marked += r.marked;
    const cut = h.cut || bounded.cut;
    tg = (cut ? head(bounded.text, (command ? 80 : MAX_TARGET_CHARS) - 1).text + '…' : bounded.text) as Neutral;
  }
  return { kind: 'gesture', tool, name: nm.text, ...(tg !== undefined ? { target: tg } : {}), ...(o.ok !== undefined ? { ok: o.ok } : {}), ...(o.followUp ? { followUp: true } : {}), marked };
}

export function messageOf(text: string): AgentMessage {
  const h = head(text, MAX_MESSAGE_CHARS);
  const r = neutralize(h.text);
  return { kind: 'message', text: r.text, marked: r.marked, ...(h.cut ? { cut: true } : {}) };
}

/** A live callback never breaks a turn: whatever it throws is dropped (the turn's result does not depend on it). */
export function safeProgress(f: ((p: AgentProgress) => void) | undefined): (p: AgentProgress) => void {
  return (p) => { try { f?.(p); } catch { /* the live view is best effort */ } };
}
