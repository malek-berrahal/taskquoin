/**
 * PROVES (novice UX wave 3a): codexLive, fed `codex exec --json` lines one by one (the `command_execution` shapes of
 * stream.test.ts, observed on 0.157.1), emits
 *  - a gesture when a command starts; when it completes, nothing more if it succeeded, a follow-up (`ok: false`) for a
 *    non-zero exit code; a command whose start was not seen is one gesture, with its outcome;
 *  - NEVER `aggregated_output` (unreliable, and a tool result is never shown);
 *  - a message for a completed `agent_message` item and a gesture per file of a `file_change` item (shapes read
 *    defensively: NOT measured in this repository);
 *  - everything neutralised at the source.
 * DOES NOT PROVE: that Codex 0.157.1 emits `agent_message` / `file_change` items, nor the shapes of other versions.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentProgress } from '@taskquoin/application';
import { codexLive } from '../src/stream.ts';

const feed = (lines: unknown[]): AgentProgress[] => {
  const out: AgentProgress[] = []; const line = codexLive(p => out.push(p), { cwd: '/work/repo' });
  for (const l of lines) line(typeof l === 'string' ? l : JSON.stringify(l));
  return out;
};
const cmd = (type: string, id: string | undefined, command: string, exit_code: number | null, aggregated_output = '') =>
  ({ type, item: { ...(id ? { id } : {}), type: 'command_execution', command, aggregated_output, exit_code, status: exit_code === null ? 'in_progress' : 'completed' } });
const shape = (out: AgentProgress[]) => out.map(p => p.kind === 'gesture' ? [p.tool, p.target, p.ok, p.followUp] : ['message', p.text]);

test('commands: started, then only a failure is told again; the output field is never read', () => {
  const out = feed([
    { type: 'thread.started', thread_id: 'x' }, 'garbage', 'null',
    cmd('item.started', 'item_1', "/bin/bash -lc 'sh probe.sh'", null),
    cmd('item.completed', 'item_1', "/bin/bash -lc 'sh probe.sh'", 0, 'PROBE-OUTPUT-NEVER-SHOWN'),
    cmd('item.started', 'item_2', "/bin/bash -lc 'npm test'", null),
    cmd('item.completed', 'item_2', "/bin/bash -lc 'npm test'", 1, 'FAILING-OUTPUT-NEVER-SHOWN'),
    cmd('item.completed', undefined, 'sh probe.sh', 0, 'PROBE x 0\n'),
    cmd('item.completed', 'item_9', 'sh other.sh', null),
    { type: 'item.completed', item: { id: 'item_3', type: 'reasoning', text: 'SECRET-REASONING' } },
    { type: 'item.completed', item: { id: 'item_4', type: 'agent_message', text: 'Review: plan checked.\nVERDICT: APPROVE' } },
    { type: 'item.completed', item: { id: 'item_5', type: 'file_change', changes: [{ path: '/work/repo/src/a.ts', kind: 'update' }, { path: 7 }, 'x'] } },
    { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } },
  ]);
  assert.deepEqual(shape(out), [
    ['run', "/bin/bash -lc 'sh probe.sh'", undefined, undefined],
    ['run', "/bin/bash -lc 'npm test'", undefined, undefined],
    ['run', "/bin/bash -lc 'npm test'", false, true],
    ['run', 'sh probe.sh', true, undefined],
    ['run', 'sh other.sh', undefined, undefined],
    ['message', 'Review: plan checked.\nVERDICT: APPROVE'],
    ['write', 'src/a.ts', undefined, undefined],
  ]);
  assert.doesNotMatch(JSON.stringify(out), /NEVER-SHOWN|PROBE x|SECRET-REASONING/);
});

test('hostile text: a command and a message with escape sequences and bidi controls come out inert and counted', () => {
  const out = feed([
    cmd('item.completed', undefined, 'cat a\u001b[2K\u202eb\u009d0;title\u0007', 0),
    { type: 'item.completed', item: { type: 'agent_message', text: 'ok \u001b[31mred\u2067 \u061c' } },
  ]);
  const [g, m] = out;
  assert.ok(g!.kind === 'gesture' && g.target === 'cat a‹ESC›[2K‹U+202E›b‹OSC›0;title‹BEL›' && g.marked === 4);
  assert.ok(m!.kind === 'message' && m.text === 'ok ‹ESC›[31mred‹U+2067› ‹U+061C›' && m.marked === 3);
});
