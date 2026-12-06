/**
 * OpenCode 1.19.5 `run --format json` events (NDJSON, measured — docs/reports/opencode-interface-1.19.5.md) → outcome.
 * Unparseable lines (a truncated last line) are skipped; completion = the last step finished with reason `stop`.
 */
import { gestureOf, messageOf, relativeTarget, type AgentProgress, type GestureTool, type RunResult, type ToolCallRecord } from '@taskquoin/application';
import { DENIAL_TEXT } from './facts.ts';

export interface OpenCodeStream {
  text?: string; toolCalls: ToolCallRecord[]; denials: { tool: string; input: unknown }[];
  usage?: RunResult['usage']; model?: string; error?: string; completed: boolean;
}
type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);
const MAX_TOOL_OUTPUT = 4000;

export function parseOpenCodeStream(lines: string[]): OpenCodeStream {
  const s: OpenCodeStream = { toolCalls: [], denials: [], completed: false };
  const texts: string[] = []; let input = 0, output = 0, cost = 0, steps = 0;
  for (const line of lines) {
    let e: unknown; try { e = JSON.parse(line); } catch { continue; }
    if (!isObj(e)) continue;
    const part: Obj = isObj(e.part) ? e.part : {};
    if (typeof part.modelID === 'string') s.model = `${typeof part.providerID === 'string' ? `${part.providerID}/` : ''}${part.modelID}`;
    switch (e.type) {
      case 'step_start': s.completed = false; break;
      case 'tool_use': {
        const st: Obj = isObj(part.state) ? part.state : {};
        const err = typeof st.error === 'string' ? st.error : undefined;
        s.toolCalls.push({ id: String(part.callID ?? part.id ?? ''), name: String(part.tool ?? ''), input: st.input, isError: st.status === 'error',
          output: (err ?? (typeof st.output === 'string' ? st.output : '')).slice(0, MAX_TOOL_OUTPUT) });
        if (st.status === 'error' && err?.startsWith(DENIAL_TEXT)) s.denials.push({ tool: String(part.tool ?? ''), input: st.input });
        s.completed = false; break;
      }
      case 'text': if (typeof part.text === 'string' && part.text.trim()) texts.push(part.text); break;
      case 'step_finish': {
        const t: Obj = isObj(part.tokens) ? part.tokens : {};
        steps++; input += num(t.input); output += num(t.output); cost += num(part.cost); s.completed = part.reason === 'stop'; break;
      }
      case 'error': {
        const er: Obj = isObj(e.error) ? e.error : {}; const d: Obj = isObj(er.data) ? er.data : {};
        s.error = `${String(er.name ?? 'error')}${typeof d.statusCode === 'number' ? ` ${d.statusCode}` : ''}: ${String(d.message ?? er.message ?? 'unknown error').slice(0, 500)}`;
        s.completed = false; break;
      }
    }
  }
  if (texts.length) s.text = texts[texts.length - 1];
  if (steps) s.usage = { inputTokens: input, outputTokens: output, numTurns: steps, ...(cost ? { costUsd: cost } : {}) };
  return s;
}

/** Which input field is a tool's target (OpenCode 1.19.5 tool names). `apply_patch` names its files in the patch headers. */
const TARGET: Record<string, { tool: GestureTool; field: string; path?: true }> = {
  read: { tool: 'read', field: 'filePath', path: true }, list: { tool: 'read', field: 'path', path: true },
  write: { tool: 'write', field: 'filePath', path: true }, edit: { tool: 'write', field: 'filePath', path: true },
  grep: { tool: 'search', field: 'pattern' }, glob: { tool: 'search', field: 'pattern' }, webfetch: { tool: 'search', field: 'url' },
  bash: { tool: 'run', field: 'command' },
};
const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;

/**
 * Incremental mode (novice UX wave 3a): feed it the NDJSON lines as they arrive. OpenCode emits a `tool_use` event
 * once the call has ended (completed or error), so a gesture carries its outcome at once; a `text` event is a whole
 * part of the answer and becomes a message. Never read: `state.output`, `state.error` and `state.metadata` (tool
 * results, diffs), the `write`/`edit` content, the body of a patch (only its `*** … File:` header lines).
 */
export function openCodeLive(emit: (p: AgentProgress) => void, o: { cwd?: string } = {}): (line: string) => void {
  return (line) => {
    let e: unknown; try { e = JSON.parse(line); } catch { return; }
    if (!isObj(e) || !isObj(e.part)) return;
    const part = e.part;
    if (e.type === 'text') { if (typeof part.text === 'string' && part.text.trim() !== '') emit(messageOf(part.text)); return; }
    if (e.type !== 'tool_use' || typeof part.tool !== 'string') return;
    const st: Obj = isObj(part.state) ? part.state : {}; const input: Obj = isObj(st.input) ? st.input : {};
    const ok = st.status === 'completed' ? true : st.status === 'error' ? false : undefined;
    const outcome = ok !== undefined ? { ok } : {};
    if (part.tool === 'apply_patch' && typeof input.patchText === 'string') {
      const files = [...input.patchText.matchAll(PATCH_FILE)].map(m => relativeTarget(m[1]!.trim(), o.cwd)).slice(0, 50);
      if (files.length === 0) emit(gestureOf('write', part.tool, undefined, outcome));
      for (const f of files) emit(gestureOf('write', part.tool, f, outcome));
      return;
    }
    const spec = TARGET[part.tool];
    const raw = spec && typeof input[spec.field] === 'string' ? input[spec.field] as string : undefined;
    emit(gestureOf(spec?.tool ?? 'other', part.tool, raw !== undefined && spec?.path ? relativeTarget(raw, o.cwd) : raw, outcome));
  };
}
