/**
 * Parse `codex exec --json` lines (shape observed on 0.157.1). Untrusted input: type-checked, malformed ignored.
 * Measured (R3): `aggregated_output` is UNRELIABLE — empty or missing lines in about 1/3 of runs. Command records are
 * for observability only; never use their output as evidence (exit codes and command strings were reliable).
 */
import { gestureOf, messageOf, relativeTarget, type AgentProgress } from '@taskquoin/application';

export interface CodexCommandExecution { command: string; exitCode: number | null; status: string; output: string }
export interface CodexStream { commandExecutions: CodexCommandExecution[]; turnCompleted: boolean; turnFailed: boolean; usage?: { inputTokens?: number; outputTokens?: number } }

const MAX_OUTPUT = 64 * 1024;
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

export function parseCodexStream(lines: readonly string[]): CodexStream {
  const commandExecutions: CodexCommandExecution[] = [];
  let turnCompleted = false; let turnFailed = false; let usage: CodexStream['usage'];
  for (const line of lines) {
    let ev: unknown;
    try { ev = JSON.parse(line); } catch { continue; }
    if (!isObj(ev)) continue;
    if (ev.type === 'item.completed' && isObj(ev.item) && ev.item.type === 'command_execution' && typeof ev.item.command === 'string') {
      const it = ev.item;
      commandExecutions.push({
        command: it.command as string, exitCode: typeof it.exit_code === 'number' ? it.exit_code : null,
        status: typeof it.status === 'string' ? it.status : 'unknown',
        output: typeof it.aggregated_output === 'string' ? it.aggregated_output.slice(0, MAX_OUTPUT) : '',
      });
    } else if (ev.type === 'turn.completed') {
      turnCompleted = true;
      if (isObj(ev.usage)) usage = {
        ...(typeof ev.usage.input_tokens === 'number' ? { inputTokens: ev.usage.input_tokens } : {}),
        ...(typeof ev.usage.output_tokens === 'number' ? { outputTokens: ev.usage.output_tokens } : {}),
      };
    } else if (ev.type === 'turn.failed' || ev.type === 'error') {
      turnFailed = true;
    }
  }
  return { commandExecutions, turnCompleted, turnFailed, usage };
}

/**
 * Incremental mode (novice UX wave 3a): feed it the `--json` lines as they arrive. It emits a gesture for a command
 * (when it starts, or when it completes if no start was seen), with a follow-up when a started command ends with a
 * non-zero exit code; a gesture per file of a `file_change` item; and a message for a completed `agent_message` item.
 * NEVER read: `aggregated_output` (unreliable, see above — and a tool result is never shown anyway), `reasoning` items.
 * Honest limits: on 0.157.1 only `command_execution` items and the end of turn were measured in this repository; the
 * `agent_message` and `file_change` shapes are read defensively (type-checked, ignored when absent) and are NOT
 * measured here. Exit codes and command strings were reliable (R3).
 */
export function codexLive(emit: (p: AgentProgress) => void, o: { cwd?: string } = {}): (line: string) => void {
  const started = new Set<string>();
  return (line) => {
    let ev: unknown;
    try { ev = JSON.parse(line); } catch { return; }
    if (!isObj(ev) || !isObj(ev.item)) return;
    const it = ev.item; const id = typeof it.id === 'string' ? it.id : undefined;
    if (it.type === 'command_execution' && typeof it.command === 'string') {
      if (ev.type === 'item.started') { if (id !== undefined && started.size < 1000) started.add(id); emit(gestureOf('run', 'command_execution', it.command)); }
      else if (ev.type === 'item.completed') {
        const ok = typeof it.exit_code === 'number' ? it.exit_code === 0 : undefined;
        const seen = id !== undefined && started.delete(id);
        if (!seen) emit(gestureOf('run', 'command_execution', it.command, ok !== undefined ? { ok } : {}));
        else if (ok === false) emit(gestureOf('run', 'command_execution', it.command, { ok: false, followUp: true }));
      }
    } else if (ev.type === 'item.completed' && it.type === 'agent_message' && typeof it.text === 'string' && it.text.trim() !== '') {
      emit(messageOf(it.text));
    } else if (ev.type === 'item.completed' && it.type === 'file_change' && Array.isArray(it.changes)) {
      for (const c of it.changes.slice(0, 50)) if (isObj(c) && typeof c.path === 'string') emit(gestureOf('write', 'file_change', relativeTarget(c.path, o.cwd)));
    }
  };
}
