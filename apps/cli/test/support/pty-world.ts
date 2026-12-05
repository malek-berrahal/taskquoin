/** A demo world for the PTY tests: the docs-screens demo repository (real CLI, fake agents) plus seeded runs. */
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { putArtifact, repoStore, type RepoStore } from '@taskquoin/store-fs';
import { createDemo } from '../../../../scripts/docs-screens/demo.mjs';

export interface World {
  root: string; repo: string; env: Record<string, string>; store: RepoStore;
  git(...a: string[]): string;
  /** Runs `taskquoin <args>` synchronously (no terminal). */
  tq(args: string[]): { code: number | null; out: string };
  /** The shell command line for `taskquoin <args>`. */
  cli: string;
}

export const CLI = new URL('../../src/main.ts', import.meta.url).pathname;
const at = (k: number) => new Date(Date.parse('2026-11-22T10:15:00.000Z') + k * 10_000).toISOString();
export const RUN = (k: number) => `run-20261122T10${String(10 + k).padStart(2, '0')}00-ab12c${k}`;

export function makeWorld(base: string): World {
  const demo = createDemo(base);
  demo.init('en');
  // Codex claims connector.write without a measured mechanism: like every test world, the fixture accepts that risk.
  demo.tq(['accept-risk', 'challenger', 'connector.write', '--reason', 'PTY fixture', '--expires', '2099-12-31', '--as', 'test-owner']);
  const store = repoStore(demo.repo, join(demo.env.XDG_STATE_HOME, 'taskquoin'));
  return { root: demo.root, repo: demo.repo, env: demo.env, store, git: demo.git, tq: demo.tq, cli: `${process.execPath} ${CLI}` };
}

export const stateOf = (id: string, o: Record<string, unknown> = {}) => ({
  runId: id, workflow: 'feature-governed', request: 'add a sum function', status: 'running', current: 'implement', revision: 1, attempts: 1,
  artifacts: {}, approvals: {}, history: [{ node: 'recall', outcome: 'ok', at: at(1) }, { node: 'plan', outcome: 'planned', at: at(2) }], ...o,
});
export const eventOf = (type: string, o: Record<string, unknown> = {}) => ({ type, ts: at(3), ...o });
export const artifactOf = (s: RepoStore, name: string, text: string): string => putArtifact(s, Buffer.from(text), { mediaType: 'text/plain', producer: name }).sha256;

export function putRun(s: RepoStore, id: string, st: unknown, events: unknown[] = [], lock?: number): void {
  const dir = join(s.runs, id); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'state.json'), JSON.stringify(st));
  writeFileSync(join(dir, 'events.jsonl'), events.map((e) => JSON.stringify(e) + '\n').join(''));
  if (lock !== undefined) writeFileSync(join(dir, 'lock'), String(lock));
}
export const appendEvents = (s: RepoStore, id: string, events: unknown[]): void => appendFileSync(join(s.runs, id, 'events.jsonl'), events.map((e) => JSON.stringify(e) + '\n').join(''));
