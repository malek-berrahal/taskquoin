/**
 * PROVES (novice UX wave 3a): claudeLive, fed stream-json lines one by one (the event shapes of stream.test.ts,
 * observed on Claude Code 2.1.325/2.1.327), emits
 *  - one gesture per tool call, when the call is announced: the tool's family, its name, and its target only (a path
 *    relative to the workspace, a command, a pattern) — never the content written, never a prompt given to a sub-agent;
 *  - a follow-up (`ok: false`, `followUp`) when the result says the call failed or was refused, and nothing for a
 *    success; the RESULT's text is never emitted;
 *  - one message per non-empty text block of an assistant message; nothing from `user` events, thinking blocks, the
 *    init event, the terminal `result` event (the final text was already a message) or a sub-agent's text;
 *  - everything neutralised at the source: escape sequences, C1 and bidi controls in a path, a command or a message
 *    become visible markers and are counted; no raw control character leaves the parser.
 * DOES NOT PROVE: the event shapes of other Claude Code versions; letter-by-letter text (not requested: the measured
 * command line has no `--include-partial-messages`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentProgress } from '@taskquoin/application';
import { claudeLive } from '../src/stream.ts';

const J = JSON.stringify;
const init = { type: 'system', subtype: 'init', tools: ['Read', 'Bash'], mcp_servers: [], plugins: [], skills: [], agents: ['af-planner'], model: 'm' };
const assistant = (...content: unknown[]) => ({ type: 'assistant', message: { content } });
const result = (id: string, is_error: boolean, text: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content: [{ type: 'text', text }] }] } });
const use = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
const feed = (lines: unknown[], cwd = '/work/repo'): AgentProgress[] => {
  const out: AgentProgress[] = []; const line = claudeLive(p => out.push(p), { cwd });
  for (const l of lines) line(typeof l === 'string' ? l : J(l));
  return out;
};
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

test('a turn: gestures with their targets, whole messages, and never a result', () => {
  const out = feed([
    init, 'not json', 'null',
    assistant({ type: 'thinking', thinking: 'SECRET-THOUGHT' }, { type: 'text', text: 'I will read the manifest.' }, use('t1', 'Read', { file_path: '/work/repo/composer.json' })),
    result('t1', false, 'FILE-CONTENT-NEVER-SHOWN'),
    assistant(use('t2', 'Grep', { pattern: 'Dockerfile', path: '/work/repo' }), use('t3', 'Bash', { command: 'npm test', description: 'run the tests' })),
    result('t2', false, 'no match'), result('t3', true, 'COMMAND-OUTPUT-NEVER-SHOWN'),
    assistant(use('t4', 'Write', { file_path: '/work/repo/src/a.ts', content: 'WRITTEN-CONTENT-NEVER-SHOWN' }), use('t5', 'Task', { prompt: 'INTERNAL-PROMPT', description: 'sub' }), use('t6', 'Read', { file_path: '/etc/hostname' })),
    { type: 'assistant', parent_tool_use_id: 't5', message: { content: [{ type: 'text', text: 'SUB-AGENT-TEXT' }, use('s1', 'Glob', { pattern: '**/*.md' })] } },
    assistant({ type: 'text', text: 'PLAN\n- Goal: add a Dockerfile' }, { type: 'text', text: '   ' }),
    { type: 'result', subtype: 'success', is_error: false, result: 'PLAN\n- Goal: add a Dockerfile', permission_denials: [] },
  ]);
  assert.deepEqual(out.map(p => p.kind === 'gesture' ? [p.tool, p.name, p.target, p.ok, p.followUp] : ['message', p.text]), [
    ['message', 'I will read the manifest.'],
    ['read', 'Read', 'composer.json', undefined, undefined],
    ['search', 'Grep', 'Dockerfile', undefined, undefined],
    ['run', 'Bash', 'npm test', undefined, undefined],
    ['run', 'Bash', 'npm test', false, true],
    ['write', 'Write', 'src/a.ts', undefined, undefined],
    ['other', 'Task', undefined, undefined, undefined],
    ['read', 'Read', undefined, undefined, undefined],
    ['search', 'Glob', '**/*.md', undefined, undefined],
    ['message', 'PLAN\n- Goal: add a Dockerfile'],
  ]);
  const all = J(out);
  for (const never of ['FILE-CONTENT', 'COMMAND-OUTPUT', 'WRITTEN-CONTENT', 'INTERNAL-PROMPT', 'SECRET-THOUGHT', 'SUB-AGENT-TEXT', 'run the tests']) assert.ok(!all.includes(never), never);
});

test('hostile text: a path, a command and a message with escape sequences and bidi controls come out inert, marked and counted', () => {
  const path = '/work/repo/a\u001b[2Jb\u202etxt.exe\u009b1A';
  const out = feed([
    assistant(use('t1', 'Read', { file_path: path }), use('t2', 'Bash', { command: 'echo \u001b]52;c;ZXZpbA==\u0007\nrm -rf x\rok' }), use('t3\u001b[1m', 'Evil\u001b[31mTool\u2066', {})),
    assistant({ type: 'text', text: 'line one\r\nline two \u001b[1A\u001b[2K\u202egnp.exe\u2069 \u200b end\ttab' }),
  ]);
  assert.equal(out.length, 4);
  for (const p of out) assert.doesNotMatch(J(p).replace(/\\n|\\t/g, ''), /\\u00|\\u20[026]|\\r/, 'no control character survives, even escaped in JSON');
  const [read, bash, evil, msg] = out as [Extract<AgentProgress, { kind: 'gesture' }>, Extract<AgentProgress, { kind: 'gesture' }>, Extract<AgentProgress, { kind: 'gesture' }>, Extract<AgentProgress, { kind: 'message' }>];
  assert.equal(read.target, 'a‹ESC›[2Jb‹U+202E›txt.exe‹CSI›1A'); assert.equal(read.marked, 3);
  assert.equal(bash.target, 'echo ‹ESC›]52;c;ZXZpbA==‹BEL›‹LF›rm -rf x‹CR›ok'); assert.equal(bash.marked, 4);
  assert.equal(evil.name, 'Evil‹ESC›[31mTool‹U+2066›'); assert.equal(evil.marked, 2);
  assert.equal(msg.text, 'line one\nline two ‹ESC›[1A‹ESC›[2K‹U+202E›gnp.exe‹U+2069› ‹U+200B› end\ttab'); assert.equal(msg.marked, 5);
  for (const p of out) assert.doesNotMatch(p.kind === 'gesture' ? p.name + (p.target ?? '') : p.text.replace(/[\n\t]/g, ''), CONTROL);
});

test('bounds: a long target and a long message are cut (and say so); malformed events are ignored', () => {
  const out = feed([
    assistant(use('t1', 'Bash', { command: 'echo ' + 'word '.repeat(1000) }), use('t2', 'Read', { file_path: 42 }), { type: 'tool_use', id: 7, name: 'Read' }, 'junk', null),
    assistant({ type: 'text', text: 'y'.repeat(40_000) }),
    { type: 'assistant', message: 'nope' }, { type: 'assistant' }, result('unknown-id', true, 'x'),
  ]);
  assert.equal(out.length, 3);
  const [bash, read, msg] = out;
  assert.ok(bash!.kind === 'gesture' && bash.target!.length === 80 && bash.target!.endsWith('…'));
  assert.ok(read!.kind === 'gesture' && read.target === undefined && read.tool === 'read');
  assert.ok(msg!.kind === 'message' && msg.text.length === 16_000 && msg.cut === true);
});

test('command previews redact credentials before reaching the progress callback', () => {
  const events = feed([assistant(use('t1', 'Bash', {
    command: 'TOKEN="private value" curl -H "Authorization: Bearer abc123" --password shortsecret',
  }))]);
  assert.match(J(events), /TOKEN=\[redacted\]/);
  assert.doesNotMatch(J(events), /private value|abc123|shortsecret/);
});
