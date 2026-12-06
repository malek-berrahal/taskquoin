#!/usr/bin/env node
/**
 * taskquoin — composition root (architecture §3). Commands: init, doctor, check <agent> [--json], uninstall [--purge-state].
 * Exit codes: 0 ok · 1 refused / failed check · 2 usage error.
 */
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseDocument } from 'yaml';
import { parseArgs } from 'node:util';
import { validateCapabilityMatrix, type CapabilityMatrix, type HostFacts, type RuntimeId } from '@taskquoin/domain';
import { API_RUNTIME_VERSION } from '@taskquoin/runtime-api';
import { failureDigest, isReady, isRealDate, pendingApproval, prepareRun, projectRun, type GateResult, type OwnerException, type RunState } from '@taskquoin/application';
import { defaultConfig, keyEnvName, KNOWN_KEY_VARS, MAX_CONFIG_BYTES, parseConfig, testCommand, providerOf, renderConfig, workflowOf, type Stack, type TaskquoinConfig } from '@taskquoin/config';
import { findOnPath, probeHost, probeOllama, type HostReport } from '@taskquoin/host-probe';
import { CHATGPT_LOGIN, connectedProviders, connectEnv, LOCAL_PROVIDERS, LOGIN_ARGS, MEASURED_CONNECTIONS, measuredHosts, OPENCODE_VERSION, userOpenCodeDirs, userOpenCodePaths } from '@taskquoin/runtime-opencode';
import { ensureTrustedDir, listRuns, loadRiskAcceptances, loadRunState, openRepoStoreReadOnly, readEvents, repoStore, saveRiskAcceptance, stateBase, type RepoStore } from '@taskquoin/store-fs';
import { codexSandboxFor } from '@taskquoin/runtime-codex';
import { ClaudeMemMemory } from '@taskquoin/memory-claude-mem';
import { GitWorkspace } from '@taskquoin/git';
import { liveSquad } from './squad-live.ts';
import { cmdApprove, cmdResume, resolveRun, cmdRun, requestFrom, cmdShow, cmdStatus, configDigest, EDITOR_EXCLUDES, afterCommit, isActivity, plainFailure, printerOf, runtimeName, type CliContext } from './workflow-cli.ts';
import { jsonOut, n as nz, nLog } from './tui/neutral.ts';
import { animateLogo, completeCommand, consoleSurface, drawBelow, lineReader, menuAfter, menuKey, menuStart, paintMenu, runConsole, slashMenuView, squadOf, withTerminalReleased, type ConsoleCommands, type ConsoleIO, type ConsoleStart, type SquadMember } from './console.ts';
import { askChoice, nodeChoiceIO } from './choice-prompt.ts';
import { doctorTests, phpunitCommands, phpunitSuggestionLines, testerState, testsIdentity } from './doctor-tests.ts';
import { choiceKey, choiceStart, drawChoice, FRAME_MS, redrawChoice, renderChoice, type ChoiceKey, type ChoiceModel } from './tui/components/choice.ts';
import { aiSetup, needsSetup, nextStep, SIGN_IN, TOOL_NAME, type Ai, type Facts, type SetupIO, type SetupOutcome, type Tool } from './ai-setup.ts';
import { glyph, paint, stateToken } from './tui/tokens.ts';
import { clip } from './tui/text.ts';
import { sandboxedToolAvailable } from '@taskquoin/local-tool';
import { installShortcut, removeShortcut, type ShortcutEnv } from './shortcut.ts';
import { runtimeNotices } from './runtime-notices.ts';
import { layoutOf } from './layout.ts';
import { detectCaps, type Caps } from './tui/caps.ts';
import { nodeTty } from './tui/screen.ts';
import { runDashboard } from './dashboard.ts';
import { squadOrder, type DashStatic } from './dashboard-data.ts';
import { fileURLToPath } from 'node:url';
import { homeMode, LOGO_ROWS, renderHome, type HomeModel } from './tui/components/home.ts';
import { shownRun } from './tui/view.ts';
import { lineBatcher } from './tui/components/agent-activity.ts';
import { en, english, ENGLISH_ONLY, loadPreferences, resolveLanguage, setLanguage, t, tn, translate, type ParamNames, type Params } from './i18n/index.ts';
import { alignColumns, padEndDisplay } from './i18n/width.ts';
import { createInterface } from 'node:readline';
import { appendHistory, loadHistory, scrubReadlineHistory } from './history.ts';
import { displayWidth } from './i18n/width.ts';

import { cmdSkills, resolveAgentSkills } from './skills-cli.ts';
import { artifactSha, freshPending } from './dashboard-data.ts';
import { approveByReading, enterGuard, type Gate, type ReadMark } from './approve-reading.ts';
import { canView, cmdView, readLine, resultWriter, spawnView, type Reading } from './view-cli.ts';
import { askConfirm, askWordLine } from './word-prompt.ts';
import { processSignals } from './tui/screen.ts';
import { cmdUpgrade, installCommand, type UpgradeEnv } from './upgrade-cli.ts';
import { fetchLatest } from './upgrade-check.ts';
import { absoluteHome } from './home.ts';
import { savePreferences } from './preferences.ts';

const CONFIG = 'taskquoin.yaml';
const out = (s = '') => process.stdout.write(s + '\n');
const err = (s: string) => process.stderr.write(s + '\n');
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const LAYOUT = layoutOf(import.meta.url);
const HOOK_ENTRY = LAYOUT.hookEntry;

function loadMatrix(rt: RuntimeId): CapabilityMatrix {
  return validateCapabilityMatrix(JSON.parse(readFileSync(new URL(`../../../adapters/runtime-${rt}/src/capabilities.json`, import.meta.url), 'utf8')));
}

function detectStack(root: string): Stack {
  const has = (f: string) => existsSync(join(root, f));
  if (has('package.json')) return 'node';
  if (has('composer.json')) return 'php';
  if (has('pyproject.toml') || has('requirements.txt') || has('setup.py')) return 'python';
  if (has('go.mod')) return 'go';
  if (has('pom.xml')) return 'java-maven';
  if (has('build.gradle') || has('build.gradle.kts')) return 'java-gradle';
  return 'unknown';
}

async function host(): Promise<HostReport> {
  // No absolute home: '' (the probe then never looks for the measured file, and nothing resolves against the cwd).
  return probeHost({ cwd: process.cwd(), PATH: process.env.PATH ?? '', HOME: absoluteHome() ?? '',
    claude: { measured: loadMatrix('claude').runtimeVersion, selection: loadPreferences(stateBase()).runtimeSelection?.claude ?? 'auto' } });
}
function requireRepo(h: HostReport): string {
  if (!h.gitRoot) { err(t('cli.notGit')); process.exit(1); }
  return h.gitRoot;
}
/** git user.name of the repository (the default approver), or undefined. */
function gitUserName(): string | undefined { const r = spawnSync('git', ['config', 'user.name'], { encoding: 'utf8' }); return (r.stdout ?? '').trim() || undefined; }

function readConfig(root: string): TaskquoinConfig {
  const p = join(root, CONFIG);
  if (!existsSync(p)) throw new Error(t('cli.configMissing', { config: CONFIG }));
  if (statSync(p).size > MAX_CONFIG_BYTES) throw new Error(t('cli.configTooLarge', { config: CONFIG }));
  try { return parseConfig(readFileSync(p, 'utf8')); }
  catch (e) { throw new Error(`taskquoin: ${nz((e as Error).message)}`); } // i18n-ok: config parser message
}

function loadConfig(root: string): TaskquoinConfig {
  try { return readConfig(root); }
  catch (e) { err((e as Error).message); process.exit(1); }
}

function gate(cfg: TaskquoinConfig, h: HostReport, agentId: string, store: RepoStore = repoStore(h.gitRoot!)): GateResult & { runtimeFound: boolean } {
  const a = cfg.agents[agentId];
  if (a.runtime === 'api') {
    // A text-only judge: certified by construction (no tool path); runnable only when its provider key is present.
    const g = prepareRun({ agentId, agent: a, mandatory: cfg.policy.mandatory, exceptions: [], matrix: loadMatrix('api'), facts: { runtimeVersion: API_RUNTIME_VERSION, satisfied: ['landing-gate'] }, now: new Date() });
    const name = keyEnvName(cfg.providers![a.provider!]);
    if (name && !process.env[name]?.trim()) return { ...g, ok: false, ticket: undefined, runtimeFound: true,
      failures: [...g.failures, { capability: 'net.egress', class: 'UNSUPPORTED', message: english('cli.apiKeyMissing', { name }) }] };
    return { ...g, runtimeFound: true };
  }
  const matrix = loadMatrix(a.runtime);
  const probe = h.runtimes[a.runtime];
  const facts: HostFacts = {
    runtimeVersion: probe?.version ?? 'not-installed',
    // landing-gate: the only execution path is the Taskquoin workflow, which enforces it.
    satisfied: [...(a.runtime === 'claude' && h.bashSandbox ? ['bash-sandbox' as const] : []), ...(a.runtime === 'opencode' && h.fileSandbox ? ['file-sandbox' as const] : []), 'landing-gate' as const],
    ...(a.runtime === 'codex' ? { sandbox: codexSandboxFor(a.capabilities) } : {}),
  };
  const exceptions = loadRiskAcceptances(store) as OwnerException[];
  const g = { ...prepareRun({ agentId, agent: a, mandatory: cfg.policy.mandatory, exceptions, matrix, facts, now: new Date() }), runtimeFound: !!probe };
  if (a.runtime === 'opencode') {
    // Taskquoin's own OpenCode connection (spec §5.2) must hold the model's provider — checked without reading any secret.
    const provider = providerOf(a.model!); const conn = connectedProviders(userOpenCodePaths()).find(p => p.id === provider);
    const refuse = (message: string) => ({ ...g, ok: false, ticket: undefined, failures: [...g.failures, { capability: 'net.egress' as const, class: 'UNSUPPORTED' as const, message }] });
    if (agentId === 'implementer' && !testCommand(cfg)) return refuse(t('cli.init.unknownStackOpencode', { config: CONFIG }));
    if (!conn) return refuse(english('cli.opencode.notConnected', { provider }));
    // Only measured provider/sign-in pairs are certified: their hosts are known (spec §5.4, final review C1).
    if (!measuredHosts(provider, conn.type)) return refuse(english('cli.opencode.unmeasured', { provider, type: conn.type, version: OPENCODE_VERSION, measured: MEASURED_CONNECTIONS.join(', ') }));
  }
  return g;
}

/** A terminal where the first-run flow may ask (never with --yes, in a pipe or in CI: they get the exact commands). */
const askingTerminal = (yes = false): boolean => !!process.stdin.isTTY && !!process.stdout.isTTY && !yes && !process.env.CI;

// The foreground process group receives Ctrl+C. Keep Taskquoin alive while the child owns the terminal.
async function withChildSigint<T>(run: () => Promise<T>): Promise<T> {
  const ignore = () => {};
  process.on('SIGINT', ignore);
  try { return await run(); }
  finally { process.off('SIGINT', ignore); }
}

async function cmdInit(yes = false, o: { next?: boolean; surface?: 'console' | 'cli' } = {}): Promise<number> {
  const h = await host(); const root = requireRepo(h);
  const p = join(root, CONFIG);
  // An existing config is never overwritten and that is not an error: the file is kept, the onboarding still runs
  // (a repository initialised before it existed, or `taskquoin init` typed again to finish it).
  if (existsSync(p)) { out(t('cli.init.exists', { config: CONFIG })); await onboard(h, root, yes); if (o.next !== false) out(t('cli.init.next')); return 0; }
  // No AI assistant can run (ADR-0022): choose one, install it, sign in — then this init writes the config for that choice.
  if (askingTerminal(yes) && needsSetup(await aiFacts(h))) {
    const caps = detectCaps({ stdinTTY: true, stdout: process.stdout, env: process.env });
    const r = await firstRun({ h, root, surface: o.surface ?? 'cli', header: true, choose: (m) => askChoice(m, caps, nodeChoiceIO(process.stdin, process.stdout, askStdin)),
      release: withChildSigint, configure: (ai, h2) => writeInit(h2, root, false, { claude: ai === 'claude', codex: ai === 'chatgpt', opencode: ai === 'chatgpt' }) });
    return r.outcome === 'failed' ? 1 : 0;
  }
  await writeInit(h, root, yes);
  if (o.next !== false) out(t('cli.init.next'));
  return 0;
}

/** taskquoin.yaml for these tools (default: the ones installed), then the onboarding. */
async function writeInit(h: HostReport, root: string, yes: boolean, tools = { claude: !!h.runtimes.claude, codex: !!h.runtimes.codex, opencode: !!h.runtimes.opencode }): Promise<void | false> {
  const p = join(root, CONFIG);
  const stack = detectStack(root);
  const cfg0 = defaultConfig(stack, tools);
  // Detection is LOCAL only: which key variables exist (their values are never read into the file), and a local Ollama.
  const detected = { env: KNOWN_KEY_VARS.filter(n => !!process.env[n]), ollamaModels: (await probeOllama()) ?? [] };
  const text = renderConfig(cfg0, detected);
  const kept = () => { out(t('cli.init.exists', { config: CONFIG })); return false as const; };
  if (existsSync(p)) return kept();

  // Validate the store before writing. The exclusive config write decides which init owns the manifest.
  const store = repoStore(root);
  try { writeFileSync(p, text, { flag: 'wx' }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return kept(); throw e; }
  const mf = join(store.root, 'manifest.json');
  try {
    writeFileSync(mf, JSON.stringify({ version: 1, createdAt: new Date().toISOString(), files: [{ path: CONFIG, sha256: sha(text) }] }, null, 2), { mode: 0o600 });
  } catch (e) {
    if (existsSync(p) && readFileSync(p, 'utf8') === text) rmSync(p);
    throw e;
  }
  out(t('cli.init.created', { config: CONFIG, stack, agents: Object.entries(cfg0.agents).map(([id, a]) => `${nz(id)} (${a.runtime})`).join(', ') }));
  out(t('cli.init.store', { path: nz(store.root) }));
  if (detected.env.length || detected.ollamaModels.length) out(t('cli.init.detected', { list: [...detected.env, ...(detected.ollamaModels.length ? [t('cli.init.ollama', { models: detected.ollamaModels.map(nz).join(', ') })] : [])].join(', '), config: CONFIG }));
  if (!tools.claude && tools.opencode) {
    const ps = connectedProviders(userOpenCodePaths()).map(p => p.id);
    out(t('cli.init.opencodeOnly', { config: CONFIG, providers: ps.length ? ps.map(nz).join(', ') : t('cli.init.noProvider') }));
  } else if (!tools.claude) { out(t('setup.init.none')); out(`  ${arrow()} ${nextFor(h, askingTerminal(yes), cfg0)('claude')}`); }
  else if (!tools.codex) out(t('cli.init.claudeOnly'));
  // OpenCode has no commands (the parser refuses shell.run for it): Taskquoin runs the tests with verify.command alone.
  if (stack === 'unknown') out(cfg0.agents.implementer?.runtime === 'opencode' ? t('cli.init.unknownStackOpencode', { config: CONFIG }) : t('cli.init.unknownStack', { config: CONFIG }));
  await onboard(h, root, yes);
}
const arrow = (): string => (detectCaps({ stdinTTY: !!process.stdin.isTTY, stdout: process.stdout, env: process.env }).charset === 'utf8' ? '→' : '->');

const isTool = (runtime: string): runtime is Tool => runtime === 'claude' || runtime === 'codex' || runtime === 'opencode';
const configuredTools = (cfg: TaskquoinConfig): Tool[] => [...new Set(Object.values(cfg.agents).map(a => a.runtime).filter(isTool))];

/** The console offers setup for a configured tool it can see is missing or signed out. */
function nextFor(h: HostReport, terminal: boolean, cfg: TaskquoinConfig, facts?: Facts): (runtime: string) => string {
  const required = configuredTools(cfg);
  return (runtime) => {
    if (!isTool(runtime)) return t('plain.missing.action', { runtime: runtimeName(runtime) });
    const c = installCommand(runtime, h, loadMatrix(runtime).runtimeVersion, absoluteHome() ?? '');
    const offered = terminal && required.includes(runtime) && (!h.runtimes[runtime] || facts?.signedIn[runtime] === false);
    return nextStep(runtime, { terminal: offered, install: 'unsafe' in c ? c.unsafe : c.shown });
  };
}

/** `Taskquoin <version> · <repo> (<branch>)`, the home screen's first line. */
function headerLine(root: string): string {
  const home = process.env.HOME ?? homedir();
  const where = root === home ? '~' : root.startsWith(home + '/') ? '~' + root.slice(home.length) : root;
  const branch = spawnSync('git', ['-C', root, 'branch', '--show-current'], { encoding: 'utf8' }).stdout?.trim();
  return `Taskquoin ${LAYOUT.version} · ${nz(where)}${branch ? ` (${nz(branch)})` : ''}`; // i18n-ok: names and version
}

/** Exit code 0 of a status command (stdin closed, no output kept, 5 s at most); undefined when it could not tell. */
const exitsZero = (bin: string, args: string[]): Promise<boolean | undefined> => new Promise((res) => {
  let child;
  try { child = spawn(bin, args, { stdio: 'ignore', cwd: tmpdir(), env: process.env, timeout: 5000 }); } catch { res(undefined); return; }
  child.once('error', () => res(undefined));
  child.once('close', (code) => res(code === null ? undefined : code === 0));
});
/**
 * What the first-run flow needs: the tools installed, and signed in where the tool says so by its exit code (no
 * secret read, no output kept). An API key in the environment makes Claude Code's sign-in unknown, never a reason to ask.
 */
async function aiFacts(h: HostReport): Promise<Facts> {
  const cl = h.runtimes.claude, cx = h.runtimes.codex, oc = h.runtimes.opencode;
  const [claude, codex] = await Promise.all([
    cl && !Object.hasOwn(process.env, 'ANTHROPIC_API_KEY') && !Object.hasOwn(process.env, 'CLAUDE_CODE_OAUTH_TOKEN') ? exitsZero(cl.bin, ['auth', 'status', '--json']) : undefined,
    cx ? exitsZero(cx.bin, ['login', 'status']) : undefined]);
  const signedIn: Facts['signedIn'] = {};
  if (claude !== undefined) signedIn.claude = claude;
  if (codex !== undefined) signedIn.codex = codex;
  if (oc) signedIn.opencode = connectedProviders(userOpenCodePaths()).some(p => !!measuredHosts(p.id, p.type));
  return { installed: { claude: !!cl, opencode: !!oc, codex: !!cx }, signedIn };
}

/** Keep terminal-generated signals enabled without echoing keys into the installation animation. */
async function withInstallerInputMuted<T>(run: () => Promise<T>): Promise<T> {
  const stty = (args: string[]) => spawnSync('stty', args, { stdio: ['inherit', 'pipe', 'ignore'], encoding: 'utf8' });
  const state = process.stdin.isTTY ? stty(['-g']).stdout?.trim() : undefined;
  if (state) stty(['-echo']);
  try { return await run(); }
  finally { if (state) stty([state]); }
}

/** Runs an installer with its output kept, never shown raw: each line to `line`, the last 5 returned; never throws. */
function runPiped(bin: string, args: string[], cwd: string, line: (l: string) => void): ReturnType<SetupIO['install']> {
  return new Promise((res) => {
    const tail: string[] = []; let rest = '';
    const keep = (l: string) => { if (!l.trim()) return; tail.push(l); if (tail.length > 5) tail.shift(); line(l); };
    const take = (d: Buffer) => { const parts = (rest + d.toString('utf8')).split(/\r?\n|\r/); rest = parts.pop() ?? ''; parts.forEach(keep); };
    let child;
    try { child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: process.env }); } catch (e) { res({ code: 127, tail: [(e as Error).message] }); return; }
    child.stdout.on('data', take); child.stderr.on('data', take);
    child.once('error', (e) => res({ code: 127, tail: [...tail, e.message].slice(-5) }));
    child.once('close', (code, signal) => { keep(rest); res({ code: code ?? 1, tail, cancelled: signal === 'SIGINT' || code === 130 }); });
  });
}

/** Every agent's gate now, the agents refused, and why one is blocked in plain words with the command that lifts it (doctor, the first-run check). */
function gatesNow(cfg: TaskquoinConfig, h: HostReport, root: string, terminal: boolean, facts?: Facts) {
  const ids = Object.keys(cfg.agents);
  const signedOut = (id: string) => {
    const runtime = cfg.agents[id]?.runtime;
    return isTool(runtime) && facts?.signedIn[runtime] === false ? runtime : undefined;
  };
  const gates = new Map(ids.map(id => {
    const result = gate(cfg, h, id);
    return [id, { ...result, ok: result.ok && !signedOut(id), skillErrors: resolveAgentSkills(cfg, repoStore(root), id).errors }] as const;
  }));
  const wf = workflowOf(cfg); const readOnly = new Set<string>(['planner', ...wf.challengers, ...wf.reviewers]);
  /** Why an agent is blocked and what to type, in plain words (a skill that cannot load keeps its own message). */
  const blockedWhy = (id: string) => {
    const g = gates.get(id)!; const a = cfg.agents[id];
    const tool = signedOut(id);
    if (tool && tool !== 'opencode') return { why: t('setup.signin.later', { tool: TOOL_NAME[tool], command: SIGN_IN[tool] }), action: nextFor(h, terminal, cfg, facts)(tool) };
    if (g.ok && g.runtimeFound && g.skillErrors.length) return { why: nz(g.skillErrors[0]!), action: 'taskquoin skills list' }; // i18n-ok: command to type
    const p = plainFailure({ agent: id, runtime: a.runtime, runtimeFound: g.runtimeFound, readOnly: readOnly.has(id), hasShell: a.runtime === 'opencode' || !!(a.capabilities['shell.run']?.length),
      ...(g.failures[0] ? { failure: g.failures[0] } : {}), ...(g.runtimeFound ? {} : { next: nextFor(h, terminal, cfg, facts)(a.runtime) }) });
    return { why: p.why, ...(p.action ? { action: p.action } : {}) };
  };
  return { ids, gates, refused: ids.filter(id => !isReady(gates.get(id)!)), blockedWhy, signedOut };
}

const ROLE_KEY: Record<string, 'console.role.planner' | 'console.role.implementer' | 'console.role.challenger' | 'console.role.security'> =
  { planner: 'console.role.planner', implementer: 'console.role.implementer', challenger: 'console.role.challenger', security: 'console.role.security' };
/**
 * The first-run flow (ai-setup.ts, ADR-0022) on this machine: the installer run in $HOME (its exact command shown
 * first), the tool's own sign-in given the terminal (`release`: the console's input paused), the gates for the check.
 */
async function firstRun(o: { h: HostReport; root: string; surface: 'console' | 'cli'; header: boolean; choose: (m: ChoiceModel) => Promise<number>;
  release: <T>(f: () => Promise<T>) => Promise<T>; configure: (ai: Ai, h: HostReport) => Promise<void | false> }): Promise<{ outcome: SetupOutcome; h: HostReport }> {
  let h = o.h; let facts: Facts | undefined; const home = absoluteHome();
  const version = (tool: Tool) => loadMatrix(tool).runtimeVersion;
  const caps = detectCaps({ stdinTTY: !!process.stdin.isTTY, stdout: process.stdout, env: process.env });
  const io: SetupIO = {
    caps, surface: o.surface, out, err, write: (s) => { process.stdout.write(s); }, choose: o.choose, version,
    ...(o.header ? { header: headerLine(o.root) } : {}),
    probe: async () => { h = await host(); facts = await aiFacts(h); return facts; },
    command: (tool) => {
      if (!home) return 'no-home';
      const c = installCommand(tool, h, version(tool), home);
      return !('unsafe' in c) && c.bin === 'npm' && !findOnPath('npm', process.env.PATH ?? '') ? 'no-npm' : c;
    },
    install: (c, line) => o.release(() => withInstallerInputMuted(() => runPiped(c.bin, c.args, home!, line))),
    signIn: (tool) => o.release(() => {
      const bin = h.runtimes[tool]?.bin; if (!bin) return Promise.resolve(127);
      if (tool !== 'opencode') return runInherit(bin, tool === 'claude' ? ['auth', 'login'] : ['login'], home ?? tmpdir());
      // Taskquoin's own OpenCode connection (as `taskquoin connect opencode`), signed in to ChatGPT: the measured provider
      const d = userOpenCodeDirs(); out(t('cli.connect.intro', { dir: nz(dirname(d.config)) }));
      return runInherit(bin, [...LOGIN_ARGS, ...CHATGPT_LOGIN], tmpdir(), { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? homedir(), LANG: process.env.LANG ?? 'C.UTF-8', ...connectEnv(d) });
    }),
    configure: (ai) => o.configure(ai, h),
    check: async () => {
      h = await host();
      const incomplete = (verdict: string) => ({
        verdict, squad: [0, 1, 2].map(() => ({ ok: false, word: t('setup.word.config') })), configBlocked: true, sandbox: true,
      });
      let cfg: TaskquoinConfig;
      try { cfg = readConfig(o.root); }
      catch (e) { return incomplete(t('setup.check.config', { error: nz((e as Error).message), config: CONFIG })); }
      if (cfg.agents.implementer?.runtime === 'opencode' && !testCommand(cfg)) return incomplete(t('cli.init.unknownStackOpencode', { config: CONFIG }));
      const g = gatesNow(cfg, h, o.root, askingTerminal(), facts);
      const wf = workflowOf(cfg); const squad = ['planner', 'implementer', wf.challengers[0] ?? wf.reviewers[0] ?? 'challenger'];
      const word = (id: string): string => {
        if (g.signedOut(id)) return t('setup.word.signin');
        const v = g.gates.get(id); const f = v?.failures[0]?.message ?? '';
        return !v || !v.runtimeFound ? t('setup.word.missing') : /bash-sandbox|file-sandbox/.test(f) ? t('setup.word.sandbox') : /capability matrix measured for/.test(f) ? t('setup.word.version')
          : /the mechanism is not measured/.test(f) ? t('setup.word.risk') : v.skillErrors.length ? t('setup.word.config') : t('setup.word.blocked');
      };
      const first = g.refused[0]; const w = first ? g.blockedWhy(first) : undefined;
      return {
        verdict: first ? `${glyph('failed', caps)} ${t('cli.doctor.blocked', { ok: g.ids.length - g.refused.length, total: g.ids.length, role: ROLE_KEY[first] ? t(ROLE_KEY[first]!) : nz(first), runtime: runtimeName(cfg.agents[first].runtime) })}`
          : `${glyph('done', caps)} ${tn('cli.doctor.ready', g.ids.length)}`,
        squad: squad.map(id => (g.gates.get(id) && isReady(g.gates.get(id)!) ? { ok: true, word: '' } : { ok: false, word: word(id) })),
        sandbox: h.bashSandbox && h.fileSandbox,
        ready: !first,
        ...(w?.action ? { fix: `  ${arrow()} ${w.action}` } : {}),
      };
    },
  };
  const outcome = await aiSetup(io);
  return { outcome, h };
}

/**
 * First-run onboarding (2026-12, Sylius): editor folders never block a run (local git exclude, the project's .gitignore
 * untouched); in a terminal, taskquoin.yaml is committed and Codex's unmeasured connector.write accepted only on a yes.
 */
async function onboard(h: Awaited<ReturnType<typeof host>>, root: string, yes: boolean): Promise<void> {
  const git = (...a: string[]) => { const r = spawnSync('git', ['-C', root, ...a], { encoding: 'utf8' }); return { status: r.status, stdout: r.stdout ?? '' }; };
  const xp = git('rev-parse', '--git-path', 'info/exclude'); // git missing from PATH: nothing to onboard here
  if (xp.status !== 0) return;
  const exclude = join(root, xp.stdout.trim());
  const before = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  if (!before.includes('# taskquoin init')) {
    mkdirSync(dirname(exclude), { recursive: true });
    writeFileSync(exclude, `${before}${before && !before.endsWith('\n') ? '\n' : ''}# taskquoin init: editor folders stay out of runs (local only)\n${EDITOR_EXCLUDES.join('\n')}\n`);
    out(t('cli.init.excluded', { list: EDITOR_EXCLUDES.join(' ') }));
  }
  // A terminal asks; --yes (scripts, IDE tasks, other terminals) does it all; otherwise the exact commands are printed.
  // The questions are choices (arrows, or typed where the cursor may not move); the option under the cursor at first
  // changes nothing, so Enter alone commits nothing and accepts nothing.
  const tty = !!process.stdin.isTTY && !!process.stdout.isTTY;
  const asking = tty && !yes;
  const caps = detectCaps({ stdinTTY: !!process.stdin.isTTY, stdout: process.stdout, env: process.env });
  const pick = (m: ChoiceModel) => askChoice(m, caps, nodeChoiceIO(process.stdin, process.stdout, askStdin));
  const ask = async (q: string) => (asking ? ((await askStdin(q)) ?? '').trim() : '');
  const REASON = 'Codex reviews read-only; no connector configured (accepted at taskquoin init)';
  {
    let cfg: TaskquoinConfig; try { cfg = parseConfig(readFileSync(join(root, CONFIG), 'utf8')); } catch { return; } // incomplete (e.g. verify.command to fill): doctor and run say why
    if (cfg.stack === 'php') {
      const suite = phpunitCommands(root);
      if (asking && suite?.commands.length) {
        const picked = await pick({ question: t('cli.init.chooseSuite', { file: suite.file }), options: [t('cli.init.keepCommand'), ...suite.commands], initial: 0, cancel: 0 });
        const command = suite.commands[picked - 1];
        if (command) {
          const path = join(root, CONFIG);
          const before = readFileSync(path, 'utf8');
          const doc = parseDocument(before);
          if (!doc.has('verify')) doc.set('verify', {});
          doc.setIn(['verify', 'command'], command);
          const updated = doc.toString({ lineWidth: 0 });
          cfg = parseConfig(updated);
          writeFileSync(path, updated);
          const manifestPath = join(repoStore(root).root, 'manifest.json');
          if (existsSync(manifestPath)) {
            const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: { path: string; sha256: string }[] };
            const owned = manifest.files.find(file => file.path === CONFIG && file.sha256 === sha(before));
            if (owned) { owned.sha256 = sha(updated); writeFileSync(manifestPath, JSON.stringify(manifest, null, 2)); }
          }
        }
      } else for (const l of phpunitSuggestionLines(root)) out(l);
    }
    if (asking && testCommand(cfg) && (await pick({ question: t('cli.init.askTests'), options: [t('cli.init.testsNo'), t('cli.init.testsYes')], initial: 0, cancel: 0 })) === 1) await cmdDoctorTests(h);
    else out(t('cli.init.testsHint'));
    if (git('status', '--porcelain', '--', CONFIG).stdout.trim()) { // untracked or modified: a run needs a clean tree
      if (yes || (asking && (await pick({ question: t('cli.init.askCommit', { config: CONFIG }), options: [t('cli.init.commitNo'), t('cli.init.commitYes')], initial: 0, cancel: 0 })) === 1)) {
        if (git('add', '--', CONFIG).status === 0 && git('commit', '-q', '-m', 'taskquoin init', '--', CONFIG).status === 0) out(t('cli.init.committed', { config: CONFIG }));
        else err(t('cli.init.commitFailed', { config: CONFIG }));
      } else out(t('cli.init.commitHint', { config: CONFIG }));
    }
    const name0 = git('config', 'user.name').stdout.trim();
    for (const id of Object.keys(cfg.agents).filter(i => cfg.agents[i].runtime === 'codex')) {
      const f = gate(cfg, h, id).failures;
      if (f.length !== 1 || f[0].capability !== 'connector.write') continue;
      const until = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
      out(t('cli.init.codexRisk', { agent: nz(id) }));
      const accept = yes || (asking && (await pick({ question: t('cli.init.askRisk'), options: [t('cli.init.riskNo'), t('cli.init.riskYes')], initial: 0, cancel: 0 })) === 1);
      const name = accept ? name0 || (await ask(t('cli.init.askName'))) : '';
      if (accept && name) { await cmdAcceptRisk(id, 'connector.write', { reason: REASON, expires: until, as: name }); continue; }
      out(t('cli.init.riskHint', { agent: nz(id), until, command: `taskquoin accept-risk ${id} connector.write --reason "${REASON}" --expires ${until} --as "<name>"` })); // i18n-ok: command line to type
    }

  }
}

function printGate(id: string, cfg: TaskquoinConfig, g: GateResult & { runtimeFound: boolean }) {
  out(t('cli.gate.agent', { id: nz(id), runtime: cfg.agents[id].runtime }) + (g.runtimeFound ? '' : t('cli.gate.notInstalled')));
  const a = cfg.agents[id];
  if (a.runtime === 'api') {
    const p = cfg.providers![a.provider!]; const name = keyEnvName(p);
    out(t('cli.gate.provider', { id: nz(a.provider!), url: nz(p.url), model: nz(p.model), key: name ? t('cli.gate.key', { name: nz(name), state: process.env[name]?.trim() ? t('cli.gate.present') : t('cli.gate.absent') }) : t('cli.gate.noKey') }));
  }
  const shown = new Set<unknown>();
  for (const r of g.resolved) {
    const f = g.failures.find(x => x.capability === r.capability); const a = g.acceptedRisks.find(x => x.capability === r.capability);
    if (r.certified) out(`  ✔ ${r.capability} ${r.class} — ${nz(r.mechanism)}`);
    else if (a) out(t('cli.gate.acceptedRisk', { capability: r.capability, by: nz(a.approvedBy), until: nz(a.expires), reason: nz(a.reason), message: nz(a.message) }));
    else { out(`  ✖ ${r.capability} — ${nz(f?.message ?? r.mechanism)}`); if (f) shown.add(f); }
  }
  // Failures added outside the capability matrix (a missing api key, an unconnected OpenCode provider) are shown too.
  for (const f of g.failures) if (!shown.has(f)) out(`  ✖ ${nz(f.message)}`);
}

/** Who receives this project's code (multi-LLM A): every agent the workflow calls, grouped by destination. */
function codeDestinations(cfg: TaskquoinConfig): Map<string, { ids: string[]; local: boolean }> {
  const used = [...new Set(['planner', 'implementer', ...workflowOf(cfg).challengers, ...workflowOf(cfg).reviewers])].filter(id => cfg.agents[id]);
  const dest = new Map<string, { ids: string[]; local: boolean }>();
  for (const id of used) {
    const a = cfg.agents[id]; let where: string; let local = false;
    if (a.runtime === 'claude') where = 'Anthropic (Claude Code)'; else if (a.runtime === 'codex') where = 'OpenAI (Codex)';
    else if (a.runtime === 'opencode') {
      const provider = providerOf(a.model!); const type = connectedProviders(userOpenCodePaths()).find(p => p.id === provider)?.type;
      const hosts = measuredHosts(provider, type)?.code ?? [];
      local = LOCAL_PROVIDERS.includes(provider);
      where = `${nz(provider)} via OpenCode (${nz(a.model!)})${local ? '' : hosts.length ? t('cli.where.hosts', { hosts: hosts.join(', ') }) : t('cli.where.unmeasured')}`;
    }
    else { const p = cfg.providers![a.provider!]; const u = new URL(p.url); where = `${nz(u.host)} (${nz(p.model)})`; local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname); }
    dest.set(where, { ids: [...(dest.get(where)?.ids ?? []), id], local });
  }
  return dest;
}

/**
 * `taskquoin doctor`: the verdict FIRST, in plain words — every agent ready, or who is blocked, why, and the one
 * command that lifts it — then one line per agent and where the code goes. `--details` adds everything the engine
 * knows (runtimes, sandboxes, each rule and its mechanism): that part is the output doctor always had.
 * Every state comes from the gates computed now; nothing is remembered.
 */
async function cmdDoctor(details = false): Promise<number> {
  const h = await host(); const root = requireRepo(h); const cfg = loadConfig(root);
  const caps = detectCaps({ stdinTTY: !!process.stdin.isTTY, stdout: process.stdout, env: process.env });
  const { ids, gates, refused, blockedWhy } = gatesNow(cfg, h, root, askingTerminal(), await aiFacts(h));
  const sandbox = await sandboxedToolAvailable();
  const squad = squadOf(cfg.agents, (id) => gates.get(id)!, testerState(sandbox, repoStore(root), await testsIdentity(root, { headTree: async () => {
    const r = spawnSync(h.git ?? 'git', ['rev-parse', 'HEAD^{tree}'], { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr || String(r.status));
    return r.stdout.trim();
  } }).catch(() => undefined)));
  const role = (id: string) => squad.find(m => m.agent === id)?.role ?? nz(id);
  if (!refused.length) out(`${glyph('done', caps)} ${tn('cli.doctor.ready', ids.length)}`);
  else {
    const first = refused[0]!; const w = blockedWhy(first);
    out(`${glyph('failed', caps)} ${t('cli.doctor.blocked', { ok: ids.length - refused.length, total: ids.length, role: role(first), runtime: runtimeName(cfg.agents[first].runtime) })}`);
    out(`  ${w.why}`);
    if (w.action) out(`  ${caps.charset === 'utf8' ? '→' : '->'} ${w.action}`);
  }
  // Claude Code not measured and the measured one not used: why, and the `taskquoin upgrade` command that fixes it.
  const notices = runtimeNotices(h, loadMatrix('claude').runtimeVersion, 'cli').filter(n => n.kind === 'action');
  if (!details) {
    for (const n of notices) out(n.text);
    out();
    const version = (rt: string) => (rt === 'api' ? '' : ` ${nz(h.runtimes[rt as RuntimeId & keyof typeof h.runtimes]?.version ?? '?')}`);
    const rows = squad.map(m => [`  ${paint(stateToken(m.state), glyph(m.state, caps), caps)} ${m.role}`,
      m.agent === undefined ? t('cli.doctor.tester') : `${m.agent} · ${runtimeName(m.runtime ?? '')}${gates.get(m.agent)?.runtimeFound ? version(m.runtime ?? '') : ''}`] as const);
    const left = Math.max(...rows.map(r => displayWidth(r[0].replace(/\x1b\[[0-9;]*m/g, '')))), mid = Math.max(...rows.map(r => displayWidth(r[1])));
    squad.forEach((m, i) => {
      const word = m.state === 'ready' ? t('cli.doctor.state.ready') : m.state === 'risk' ? t('cli.doctor.state.risk') : t('cli.doctor.state.blocked');
      const lead = rows[i]![0]; const pad = ' '.repeat(left - displayWidth(lead.replace(/\x1b\[[0-9;]*m/g, '')));
      out(`${lead}${pad}  ${padEndDisplay(rows[i]![1], mid)}  ${paint(stateToken(m.state), word, caps)}`);
      if (m.agent === undefined && (m.noteKind === 'tests' || m.noteKind === 'tests-untried')) { out(`      ${m.note}`); return; }
      if (m.state !== 'blocked') return;
      if (m.agent === undefined) { out(`      ${t('plain.sandbox')}`); out(`      ${caps.charset === 'utf8' ? '→' : '->'} ${t('plain.sandbox.action')}`); return; }
      if (m.agent === refused[0]) return; // said under the verdict
      const w = blockedWhy(m.agent);
      out(`      ${w.why}`); if (w.action) out(`      ${caps.charset === 'utf8' ? '→' : '->'} ${w.action}`);
    });
    out();
    out(`  ${t('cli.doctor.sentTo', { list: [...codeDestinations(cfg)].map(([where, d]) => `${where}${d.local ? ` (${t('cli.where.stays')})` : ''}`).join(', ') })}`);
    out(`  ${t('cli.doctor.more')}`);
    return refused.length ? 1 : 0;
  }
  out();
  out(t('cli.doctor.title', { root: nz(root) }));
  for (const rt of ['claude', 'codex', 'opencode'] as const) {
    const p = h.runtimes[rt]; const m = loadMatrix(rt);
    if (p?.installed) { out(t('cli.doctor.runtimeFallback', { rt, installed: nz(p.installed.version ?? '?'), version: nz(p.version ?? '?'), bin: nz(p.bin) })); continue; }
    out(p ? t('cli.doctor.runtime', { rt, version: nz(p.version ?? '?'), bin: nz(p.bin), mark: p.version === m.runtimeVersion ? '✔' : t('cli.doctor.matrix', { version: m.runtimeVersion }) }) : t('cli.doctor.runtimeMissing', { rt }));
  }
  for (const n of notices) out(n.text);
  out(t('cli.doctor.bash', { state: h.bashSandbox ? '✔' : t('cli.doctor.bashMissing') }));
  out(t('cli.doctor.file', { state: h.fileSandbox ? '✔' : t('cli.doctor.fileMissing') }));
  out(t('cli.doctor.isolation', { state: h.localIsolation ? '✔' : t('cli.doctor.isolationMissing') }));
  out(t('cli.doctor.hook', { state: existsSync(HOOK_ENTRY) ? '✔' : t('cli.doctor.hookMissing'), path: HOOK_ENTRY }));
  const conns = Object.entries(cfg.connectors);
  const dest = codeDestinations(cfg);
  for (const id of workflowOf(cfg).reviewers) {
    const rt = cfg.agents[id]?.runtime;
    if (rt && rt !== 'api' && rt === cfg.agents.implementer?.runtime) out(t('cli.doctor.sameModel', { id: nz(id), rt, config: CONFIG }));
  }
  out(t('cli.doctor.codeGoesTo'));
  for (const [where, d] of dest) out(`  ${where} — ${d.ids.map(nz).join(', ')}${d.local ? ` (${t('cli.where.stays')})` : ''}`);
  out(t('cli.doctor.connectors', { list: conns.length ? conns.map(([id, c]) => t('cli.doctor.connector', { id: nz(id), host: nz(c.host), scope: nz(c.scope), read: c.read.length, write: c.write.length })).join('; ') : t('cli.doctor.none') }));
  if (cfg.memory.claudeMem.enabled) {
    const mem = new ClaudeMemMemory(); const lo = await mem.localOnlyCheck();
    out(t('cli.doctor.memory', { state: !lo.ok ? t('cli.doctor.memRefused', { reason: nz(lo.reason ?? '') }) : (await mem.available()) ? t('cli.doctor.memOk') : t('cli.doctor.memNoWorker') }));
  } else out(t('cli.doctor.memory', { state: t('cli.doctor.memOff') }));
  out();
  for (const id of ids) {
    printGate(id, cfg, gates.get(id)!);
    const sk = resolveAgentSkills(cfg, repoStore(root), id);
    if ((cfg.agents[id].skills ?? []).length) out(t('cli.doctor.skills', { list: [...sk.loaded.map(x => `✔ ${nz(x.name)} (${nz(x.origin)}, ${x.treeHash.slice(7, 19)})`), ...sk.errors.map(e => `✖ ${nz(e)}`)].join(' · ') }));
    out();
  }
  out(refused.length ? t('cli.doctor.verdictSome', { ok: ids.length - refused.length, total: ids.length }) : t('cli.doctor.verdictAll', { total: ids.length }));
  return refused.length ? 1 : 0;
}

async function cmdCheck(agentId: string | undefined, json: boolean): Promise<number> {
  const h = await host(); const root = requireRepo(h); const cfg = loadConfig(root);
  if (!agentId || !cfg.agents[agentId]) { err(t('cli.check.usage', { agents: Object.keys(cfg.agents).join(', ') })); return 2; }
  const g = gate(cfg, h, agentId);
  const ok = g.ok && g.runtimeFound;
  if (json) out(jsonOut({ agent: agentId, ok, runtimeFound: g.runtimeFound, failures: g.failures, acceptedRisks: g.acceptedRisks, resolved: g.resolved, warnings: g.warnings }));
  else printGate(agentId, cfg, g);
  return ok ? 0 : 1;
}

/** Record an owner risk acceptance for the CURRENT failure of (agent, capability), in the control store. */
async function cmdAcceptRisk(agentId: string | undefined, capability: string | undefined, o: { reason?: string; expires?: string; as?: string }): Promise<number> {
  const h = await host(); const root = requireRepo(h); const cfg = loadConfig(root);
  if (!agentId || !Object.hasOwn(cfg.agents, agentId) || !capability) { err(t('cli.accept.usage')); return 2; }
  if (!o.reason?.trim() || !o.as?.trim() || !o.expires || !isRealDate(o.expires)) { err(t('cli.accept.required')); return 2; }
  if (o.expires < new Date().toISOString().slice(0, 10)) { err(t('cli.accept.past')); return 2; }
  if (cfg.agents[agentId].runtime === 'api') { err(t('cli.accept.apiJudge', { agent: agentId })); return 1; }
  const g = gate(cfg, h, agentId);
  const f = g.failures.find(x => x.capability === capability);
  if (!f) { err(t('cli.accept.notFailing', { capability: nz(capability), agent: nz(agentId) })); return 1; }
  const probe = h.runtimes[cfg.agents[agentId].runtime as 'claude' | 'codex']; // api judges returned above
  saveRiskAcceptance(repoStore(root), { agent: agentId, capability, reason: o.reason.trim(), expires: o.expires, approvedBy: o.as.trim(),
    runtimeVersion: probe?.version ?? 'not-installed', failureDigest: failureDigest(f.message), createdAt: new Date().toISOString() });
  out(t('cli.accept.done', { by: nz(o.as.trim()), until: nz(o.expires), agent: nz(agentId), capability: nz(capability) }));
  out(`  ${nz(f.message)}`);
  out(t('cli.accept.stops'));
  return 0;
}

/**
 * `taskquoin accept-risk` alone, at a terminal: the rules a READ-ONLY agent claims but Taskquoin could not measure, in
 * plain words, then the reason, the date and the name with their defaults, and a typed word to record it. It records
 * exactly what the full command records (which stays for scripts). The agent that writes is never proposed here:
 * its fix is the configuration, as `run` says.
 */
async function cmdAcceptRiskGuided(): Promise<number> {
  const h = await host(); const root = requireRepo(h); const cfg = loadConfig(root);
  const wf = workflowOf(cfg); const readOnly = new Set<string>(['planner', ...wf.challengers, ...wf.reviewers]);
  const open = Object.keys(cfg.agents).filter(id => cfg.agents[id].runtime !== 'api' && readOnly.has(id) && h.runtimes[cfg.agents[id].runtime as 'claude' | 'codex' | 'opencode'])
    .flatMap(id => gate(cfg, h, id).failures.filter(f => /the mechanism is not measured/.test(f.message)).map(f => ({ id, f })));
  if (!open.length) { out(t('cli.accept.nothing')); return 0; }
  out(tn('cli.accept.guided.head', open.length));
  out();
  for (const { id, f } of open) {
    const a = cfg.agents[id];
    out(`  ${nz(id)} (${runtimeName(a.runtime)} ${nz(h.runtimes[a.runtime as 'claude' | 'codex' | 'opencode']?.version ?? '?')})`); // i18n-ok: ids and versions
    out(`  ${plainFailure({ agent: id, runtime: a.runtime, runtimeFound: true, readOnly: true, hasShell: true, failure: f }).why}`);
  }
  out();
  const line = async (q: string): Promise<string | undefined> => (await askStdin(q))?.trim();
  // The default reason is offered only where it is true: a Codex reviewer, connector.write, and no connector configured.
  const usual = open.every(({ id, f }) => cfg.agents[id].runtime === 'codex' && f.capability === 'connector.write') && !Object.keys(cfg.connectors).length
    ? 'Codex reviews read-only; no connector configured' : ''; // i18n-ok: recorded with the acceptance (data, English like the run reasons)
  const reason = (await line(usual ? t('cli.accept.guided.reason', { reason: usual }) : t('cli.accept.guided.reasonNone'))) || usual;
  if (!reason) { out(t('cli.accept.guided.cancelled')); return 1; }
  const until0 = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
  const expires = (await line(t('cli.accept.guided.until', { date: until0 }))) || until0;
  if (!isRealDate(expires)) { err(t('cli.accept.required')); return 2; }
  if (expires < new Date().toISOString().slice(0, 10)) { err(t('cli.accept.past')); return 2; }
  const git = gitUserName();
  const as = (await line(git ? t('cli.accept.guided.name', { name: nz(git) }) : t('cli.init.askName'))) || git;
  if (!as) { out(t('cli.accept.guided.cancelled')); return 1; }
  // A typed word, not y/n: a reflex or a key typed ahead must not record a risk.
  const word = t('cli.accept.guided.word');
  if (((await line(t('cli.accept.guided.confirm', { word }))) ?? '').toLowerCase() !== word.toLowerCase()) { out(t('cli.accept.guided.cancelled')); return 1; }
  let code = 0;
  for (const { id, f } of open) code = Math.max(code, await cmdAcceptRisk(id, f.capability, { reason, expires, as }));
  return code;
}

/** `connect opencode` (spec §5.2): OpenCode's own sign-in, on Taskquoin's OpenCode directory; secrets are never printed. */
function cmdConnect(target: string | undefined, remove: boolean): number {
  if (target !== 'opencode') { err(t('cli.connect.usage')); return 2; }
  const dir = join(stateBase(), 'opencode');
  if (remove) { rmSync(dir, { recursive: true, force: true }); out(t('cli.connect.removed', { dir: nz(dir) })); return 0; }
  const bin = findOnPath('opencode', process.env.PATH ?? '');
  if (!bin) { err(t('cli.connect.notInstalled')); return 1; }
  const d = userOpenCodeDirs();
  out(t('cli.connect.intro', { dir: nz(dirname(d.config)) }));
  const r = spawnSync(bin, [...LOGIN_ARGS], { stdio: 'inherit', cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? homedir(), LANG: process.env.LANG ?? 'C.UTF-8', ...connectEnv(d) } });
  const ps = connectedProviders(d);
  if (r.status !== 0) err(t('cli.connect.failed'));
  if (!ps.length) { err(t('cli.connect.none')); return 1; }
  out(t('cli.connect.connected', { list: ps.map(p => `${nz(p.id)} (${nz(p.type)})`).join(', ') }));
  return r.status === 0 ? 0 : 1;
}

async function cmdUninstall(purge: boolean): Promise<number> {
  const h = await host(); const root = requireRepo(h);
  const store = repoStore(root); const mf = join(store.root, 'manifest.json');
  if (!existsSync(mf)) {
    if (!purge) { err(t('cli.uninstall.noManifest')); return 1; }
    // A previous uninstall already removed the manifest: the purge still has to remove the store.
    if (!store.root.startsWith(stateBase() + '/')) { err(t('cli.uninstall.refusePurge', { path: nz(store.root), base: nz(stateBase()) })); return 1; }
    rmSync(store.root, { recursive: true, force: true }); out(t('cli.uninstall.purged', { path: nz(store.root) })); return 0;
  }
  // Validate before touching anything (Codex R3): known schema, only files Taskquoin can create, contained, no symlinks.
  const OWNED = new Set([CONFIG]);
  let manifest: { files: { path: string; sha256: string }[] };
  try {
    manifest = JSON.parse(readFileSync(mf, 'utf8'));
    if (!Array.isArray(manifest.files)) throw new Error(t('cli.uninstall.notList'));
    for (const f of manifest.files) {
      if (typeof f?.path !== 'string' || typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) throw new Error(t('cli.uninstall.malformed'));
      if (!OWNED.has(f.path)) throw new Error(t('cli.uninstall.notOwned', { path: nz(f.path) })); // the parameter, neutralised here
    }
    // A whole message (translated, or the JSON parser's quoting the file): the log profile, as for any thrown error.
  } catch (e) { err(t('cli.uninstall.invalid', { reason: nLog((e as Error).message) })); return 1; }
  let kept = 0;
  for (const f of manifest.files) {
    const p = join(root, f.path);
    if (!existsSync(p)) { out(t('cli.uninstall.absent', { path: nz(f.path) })); continue; }
    if (lstatSync(p).isSymbolicLink() || realpathSync(p) !== join(realpathSync(root), f.path)) { kept++; out(t('cli.uninstall.keptLink', { path: nz(f.path) })); continue; }
    if (sha(readFileSync(p)) === f.sha256) { rmSync(p); out(t('cli.uninstall.removed', { path: nz(f.path) })); }
    else { kept++; out(t('cli.uninstall.keptModified', { path: nz(f.path) })); }
  }
  if (purge) {
    if (!store.root.startsWith(stateBase() + '/')) { err(t('cli.uninstall.refusePurge', { path: nz(store.root), base: nz(stateBase()) })); return 1; }
    rmSync(store.root, { recursive: true, force: true }); out(t('cli.uninstall.purged', { path: nz(store.root) }));
  } else {
    if (!kept) rmSync(mf); // keep the manifest while a recorded file remains, so a later uninstall still knows it
    out(t('cli.uninstall.storeKept', { path: nz(store.root) }));
  }
  return kept ? 1 : 0;
}

/** Short commands are aligned in one column by display width; the long ones keep their description on the next line. */
export function help(): string {
  const col: [string, string][] = [
    ['  init', t('cli.help.init')], ['  doctor [--details]', t('cli.help.doctor')], ['  doctor --tests', t('cli.help.doctorTests')], ['  "<request>"', t('cli.help.request')], ['  check <agent> [--json]', t('cli.help.check')], ['  version', t('cli.help.version')],
    ['  upgrade [auto|path|install] [--offline]', t('cli.help.upgrade')], ['  console', t('cli.help.console')], ['  run "<request>"', t('cli.help.run')], ['  status [<run>] [--json]', t('cli.help.status')],
    ['  dashboard [<run>]', t('cli.help.dashboard')], ['  view [<run>] --agent <n|name>', t('agentView.cliHelp')], ['  view [<run>] [plan|diff]', t('cli.help.view')], ['  approve [<run>]', t('cli.help.approveReading')], ['  show <run>', t('cli.help.showList')], ['  show <run> <artifact>', t('cli.help.showOne')], ['  resume <run>', t('cli.help.resume')],
    ['  skills list', t('cli.help.skillsList')], ['  skills audit <dir>', t('cli.help.skillsAudit')],
    ['  connect opencode [--remove]', t('cli.help.connect')], ['  setup [--remove]', t('cli.help.setup2')], ['  uninstall [--purge-state]', t('cli.help.uninstall')],
  ];
  const L = alignColumns(col); const at = (cmd: string) => L[col.findIndex(([c]) => c === `  ${cmd}`)]!;
  const wrap = ' '.repeat(L[0]!.length - col[0]![1].length);
  return [
    t('cli.help.title'), '',
    t('cli.help.setup'), at('init'), at('doctor [--details]'), at('doctor --tests'), at('upgrade [auto|path|install] [--offline]'), at('check <agent> [--json]'),
    '  accept-risk <agent> <capability> --reason "<why>" --expires YYYY-MM-DD --as <name>', wrap + t('cli.help.acceptRisk'), at('version'),
    t('cli.help.workflow'), at('"<request>"'), at('console'), at('run "<request>"'), at('status [<run>] [--json]'), at('dashboard [<run>]'), at('view [<run>] [plan|diff]'), at('show <run>'), at('show <run> <artifact>'), at('approve [<run>]'),
    '  approve <run> <plan|commit> --expect <hash> --as <name>', wrap + t('cli.help.approveScript'), at('resume <run>'),
    t('cli.help.skills'), at('skills list'), at('skills audit <dir>'),
    `  skills import <dir> --source "<owner/repo@commit>"   ${t('cli.help.skillsImport')}`,
    `  skills approve <name> --as <name> [--accept-findings]   ${t('cli.help.skillsApprove')}`,
    '  skills revoke <name> --as <name>',
    t('cli.help.shortcut'), at('connect opencode [--remove]'), at('setup [--remove]'),
    t('cli.help.removal'), at('uninstall [--purge-state]'), '',
    t('cli.help.exit'),
  ].join('\n');
}

async function ctx(h0?: HostReport): Promise<{ c: CliContext; git: GitWorkspace }> {
  const h = h0 ?? await host(); const root = requireRepo(h); const cfg = loadConfig(root);
  if (!h.git) throw new Error(t('cli.gitMissing'));
  const store = repoStore(root);
  const c: CliContext = { cfg, h, root, store, gate: (id) => gate(cfg, c.h, id), hookEntry: HOOK_ENTRY, out, err, next: (rt) => nextFor(c.h, askingTerminal(), cfg)(rt),
    caps: detectCaps({ stdinTTY: !!process.stdin.isTTY, stdout: process.stdout, env: process.env }) };
  return { c, git: new GitWorkspace({ gitBin: h.git, cwd: root, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? homedir() }, scratchDir: ensureTrustedDir(join(store.root, 'scratch')) }) };
}

async function runWithConfiguredTools(c: CliContext, git: GitWorkspace, request: string | undefined, onStart?: (id: string) => void, known?: Facts): Promise<number> {
  return cmdRun(c, git, request, onStart, async () => {
    const facts = known ?? await aiFacts(c.h);
    const tool = configuredTools(c.cfg).find(tool => tool !== 'opencode' && facts.signedIn[tool] === false);
    if (!tool) return undefined;
    return {
      message: t('setup.signin.later', { tool: TOOL_NAME[tool], command: SIGN_IN[tool] }),
      hint: nextFor(c.h, askingTerminal(), c.cfg, facts)(tool),
    };
  });
}

/** `taskquoin doctor --tests`: the project's tests in Verify's clean room, with no agent (doctor-tests.ts). */
async function cmdDoctorTests(h?: HostReport): Promise<number> {
  const { c, git } = await ctx(h);
  return doctorTests({ ...c, caps: c.caps! }, git);
}

/** The end of a run asks only at a terminal (ADR-0020): a script or a pipe gets the two git commands and no question. */
const endChoice = (tty: boolean, caps: Caps) => (tty ? (m: ChoiceModel) => askChoice(m, caps, nodeChoiceIO(process.stdin, process.stdout, askStdin)) : undefined);

/** One line from stdin (a terminal or a pipe, like the console's lineReader, ADR-0015); closed input → undefined (cancel). */
function askStdin(question: string): Promise<string | undefined> {
  process.stdout.write(question);
  return new Promise((res) => {
    const rl = createInterface({ input: process.stdin, terminal: false });
    let got = false;
    rl.once('line', (l) => { got = true; res(l); rl.close(); });
    rl.once('close', () => { if (!got) res(undefined); });
  });
}

/** Starts `bin` with the user's environment and terminal; never throws: a binary that cannot start is exit code 127. */
function runInherit(bin: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  return new Promise((res) => {
    let child;
    try { child = spawn(bin, args, { cwd, stdio: 'inherit', env }); } catch (e) { err(t('upgrade.runFailed', { bin: nz(bin), reason: nz((e as Error).message) })); res(127); return; }
    child.once('error', (e) => { err(t('upgrade.runFailed', { bin: nz(bin), reason: nz(e.message) })); res(127); });
    child.once('close', (code) => res(code ?? 1));
  });
}

/** `taskquoin upgrade` and `/upgrade`: the registry is read only here, never when `offline`. */
async function cmdUpgradeWith(arg: string | undefined, o: { h: HostReport; offline: boolean; ask: UpgradeEnv['ask']; surface: UpgradeEnv['surface']; run?: UpgradeEnv['run'] }): Promise<{ code: number; h: HostReport }> {
  const measured = { claude: loadMatrix('claude').runtimeVersion, codex: loadMatrix('codex').runtimeVersion, opencode: loadMatrix('opencode').runtimeVersion };
  const e: UpgradeEnv = {
    h: o.h, measured, selection: loadPreferences(stateBase()).runtimeSelection?.claude ?? 'auto', packaged: LAYOUT.packaged, version: LAYOUT.version,
    offline: o.offline, home: absoluteHome(), surface: o.surface, out, err, ask: o.ask,
    save: (sel) => savePreferences(stateBase(), { runtimeSelection: { ...loadPreferences(stateBase()).runtimeSelection, claude: sel } }),
    reprobe: () => host(), latest: () => fetchLatest(), run: o.run ?? runInherit,
  };
  const code = await cmdUpgrade(arg || undefined, e);
  return { code, h: e.h };
}
const isOffline = (flag?: boolean) => !!flag || process.env.TASKQUOIN_OFFLINE === '1';

/** `taskquoin console`: the same commands behind `/…` lines; approvals need the hash retyped (see console.ts). */
async function cmdConsole(offline: boolean, start: ConsoleStart = {}): Promise<number> {
  const { c, git } = await ctx();
  const tty = !!process.stdin.isTTY;
  // Can an AI assistant run? (status commands, in parallel with the header; only where the setup may be offered)
  const factsNow = askingTerminal() ? aiFacts(c.h) : undefined;
  let currentRun: string | undefined; let cmdsRef: ConsoleCommands | undefined;
  const completer = (line: string) => {
    const r = currentRun; const p = r ? cmdsRef?.pending(r) : undefined;
    return completeCommand(line, { runs: cmdsRef?.runs() ?? [], artifacts: r ? cmdsRef?.artifacts?.(r) ?? [] : [], ...(p ? { pendingGate: p.gate } : {}) });
  };
  // A run in the console reports its progress as it goes: one line per event, before the gate report.
  // The squad at work (mascots, live diff, clean room) below the run's lines while an agent may run (TERM=dumb: none).
  // With room it is the squad's office (header, status boxes, desks, cards, the step, the last events): the same view as the Dashboard's `s`.
  const squadIds = [...new Set(['planner', 'implementer', ...workflowOf(c.cfg).challengers, ...workflowOf(c.cfg).reviewers])].filter(id => c.cfg.agents[id]);
  const squadHome = process.env.HOME ?? homedir();
  const team = liveSquad({ ids: squadIds, caps: c.caps!, root: c.root, out: process.stdout as never, err: process.stderr as never,
    context: { version: LAYOUT.version, where: c.root === squadHome ? '~' : c.root.startsWith(squadHome + '/') ? '~' + c.root.slice(squadHome.length) : c.root,
      agents: Object.fromEntries(squadIds.map(id => [id, { runtime: c.cfg.agents[id].runtime, ...(c.cfg.agents[id].model ? { model: c.cfg.agents[id].model } : {}) }])) },
    branch: (runId) => loadRunState<RunState>(c.store, runId)?.branch, history: (runId) => readEvents(c.store, runId).events });
  const shortRun = (r: string): string => r.split('-').at(-1) || r;
  // Under each step line, the agents' gestures as they come (wave 3a). The squad block is redrawn around every write:
  // a burst of gestures is written at most once per 100 ms; a step line goes out at once, after what was waiting.
  const liveLines = lineBatcher((lines) => { process.stdout.write(lines.join('\n') + '\n'); });
  c.onEvent = (e) => {
    team.event(e as Record<string, unknown>);
    liveLines.push(printerOf(c).lines(e, { ...c.caps!, columns: process.stdout.columns || c.caps!.columns }), !isActivity(e));
  };
  // The menu and the colours of the error lines follow the caps (AC-2): nothing drawn with TERM=dumb, in a pipe or plain mode.
  const surface = consoleSurface(c.caps!, !!process.stderr.isTTY);
  // readline's own line editing moves the cursor (CSI G/J): only where the caps allow cursor control (AC-2, PTY test).
  // escapeCodeTimeout: a lone Esc (close the menu, cancel a choice) is delivered after 50 ms, not readline's 500.
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: tty && c.caps!.cursor, escapeCodeTimeout: 50, ...(tty ? { completer, history: loadHistory(c.store).reverse(), historySize: 500 } : {}) });
  // History keeps `/` commands only: readline's in-memory copy drops names and hashes, the file never gets them.
  if (tty) rl.on('line', (l) => { scrubReadlineHistory(rl as unknown as { history?: string[] }, l); appendHistory(c.store, l); });
  // readline owns the prompt (redrawn correctly); the "/" menu and the key bar are drawn only while a prompt waits for input.
  const reader = lineReader(rl, (s) => process.stdout.write(s), { discardTypeAhead: tty, showPrompt: (q) => { rl.setPrompt(q); rl.prompt(); } });
  /**
   * Under the input line: the "/" menu while a command is typed, else the key bar of the prompt. One write per key,
   * none when nothing changed; nothing at all when the line reaches the right edge (readline then redraws by itself).
   *
   * The arrows go to the menu, and a choice question gets every key, through a wrapper of readline's `_ttyWrite` (the
   * hook Node's own REPL uses; a `keypress` listener cannot stop readline from handling the key). It is a private
   * name: when it is not a function (or TASKQUOIN_NO_ARROW_MENU=1) the menu is drawn as before, not navigable, and
   * choices are typed. A PTY test fails the day Node drops the alias.
   */
  interface RlKey { name?: string; ctrl?: boolean; meta?: boolean; shift?: boolean }
  const rlx = rl as unknown as { _ttyWrite?: (s: string, key: RlKey) => void; line: string; cursor: number };
  const navigable = surface.menu && typeof rlx._ttyWrite === 'function' && process.env.TASKQUOIN_NO_ARROW_MENU !== '1';
  const cols = () => process.stdout.columns || 80;
  const capsNow = (): Caps => ({ ...c.caps!, columns: cols(), rows: process.stdout.rows || 24 });
  let prompting = false; let bar: string | undefined; let menu = menuStart(); let shown = '';
  const viewNow = () => slashMenuView(rl.line, cols(), { ...(menu.selected !== undefined ? { selected: menu.selected } : {}), rows: process.stdout.rows || 24, keys: navigable, charset: c.caps!.charset });
  const redraw = (force = true): void => {
    if (!prompting || !surface.menu) return;
    const promptWidth = displayWidth(rl.getPrompt());
    if (promptWidth + displayWidth(rl.line) + 1 > cols()) { shown = ''; return; }
    const view = bar !== undefined && (!navigable || (menu.open && !menu.closed)) ? viewNow() : undefined;
    const lines = view?.lines.length ? paintMenu(view.lines, view.at, c.caps!) : bar ? [clip(bar, cols())] : [];
    const key = lines.join('\n');
    if ((!force && key === shown) || (key === '' && shown === '')) return;
    process.stdout.write(drawBelow({ promptWidth, line: rl.line, cursor: rl.cursor, lines }));
    shown = key;
  };
  rl.on('SIGINT', () => { if (shown !== '') { process.stdout.write('\x1b[J'); shown = ''; } out('\n' + t('cli.console.sigint')); });
  rl.on('line', () => { if (shown !== '') process.stdout.write('\x1b[J'); shown = ''; menu = menuStart(); });

  let choice: ((key: RlKey, ch: string) => void) | undefined; let endChoice: (() => void) | undefined;
  let lastChunk = ''; // Enter answers a choice only when it came alone (never inside a paste or with type-ahead)
  if (navigable) process.stdin.prependListener('data', (d: Buffer | string) => { lastChunk = typeof d === 'string' ? d : d.toString('utf8'); });
  rl.on('close', () => endChoice?.());
  // The prompts that can approve (ADR-0020) see every raw input chunk and its time: an Enter validates only when it
  // came by itself (enterGuard). Their own path: the routing questions above keep theirs.
  const guards = new Set<ReturnType<typeof enterGuard>>();
  if (tty) process.stdin.prependListener('data', (d: Buffer | string) => { const s = typeof d === 'string' ? d : d.toString('utf8'); const now = performance.now(); for (const g of guards) g.chunk(s, now); });
  const confirm = (m: ChoiceModel): Promise<number> => new Promise((resolve) => {
    reader.discard(); rlx.line = ''; rlx.cursor = 0;
    const g = enterGuard(); guards.add(g);
    let st = choiceStart(m), drawn = 0;
    const draw = (): void => { const lines = renderChoice(m, st, capsNow()); process.stdout.write(drawChoice(lines, drawn)); drawn = lines.length; };
    const end = (index: number): void => { guards.delete(g); choice = undefined; endChoice = undefined; process.stdout.write(drawChoice([], drawn)); resolve(index); };
    endChoice = () => end(m.cancel);
    choice = (k, ch) => {
      const now = performance.now();
      if (!g.armed(now)) return; // typed before the question could be read: dropped
      const enter = k.name === 'return' || k.name === 'enter';
      // Esc, and the Enter of an Esc + Enter (readline reports it with meta), cancel: they never confirm
      const key: ChoiceKey = k.ctrl ? { name: k.name === 'c' || k.name === 'd' ? 'cancel' : 'other' }
        : k.name === 'escape' || (enter && k.meta) ? { name: 'cancel' }
        : k.meta ? { name: 'other' }
        : k.name === 'up' || k.name === 'k' ? { name: 'up' } : k.name === 'down' || k.name === 'j' ? { name: 'down' }
        : enter ? { name: 'enter' } : /^[1-9]$/.test(ch ?? '') ? { name: 'digit', n: Number(ch) } : { name: 'other' };
      const next = choiceKey(m, st, key, g.enterAlone(now, !!k.meta));
      if (next.done !== undefined) { end(next.done); return; }
      if (next.at !== st.at) { st = next; draw(); }
    };
    draw(); g.shown(performance.now());
  });
  const choose = (m: ChoiceModel): Promise<number> => new Promise((resolve) => {
    reader.discard(); rlx.line = ''; rlx.cursor = 0; // what was typed before the question never answers it
    let st = choiceStart(m), drawn: string[] = [], frame = 0;
    // a key redraws the question; a frame (the first-run squad above it) rewrites only the lines that changed
    const draw = (frameOnly = false): void => { const lines = renderChoice(m, st, capsNow(), frame); process.stdout.write(frameOnly ? redrawChoice(drawn, lines) : drawChoice(lines, drawn.length)); drawn = lines; };
    const ticks = c.caps!.motion && m.frames ? m.frames - 1 : 0;
    const tick = ticks > 0 ? setInterval(() => { frame++; draw(true); if (frame >= ticks) clearInterval(tick); }, FRAME_MS) : undefined;
    const end = (index: number): void => { clearInterval(tick); choice = undefined; endChoice = undefined; process.stdout.write(drawChoice([], drawn.length)); resolve(index); };
    endChoice = () => end(m.cancel);
    choice = (k, ch) => {
      const key: ChoiceKey = k.ctrl ? { name: k.name === 'c' || k.name === 'd' ? 'cancel' : 'other' }
        : k.name === 'up' || (k.name === 'k' && !k.meta) ? { name: 'up' } : k.name === 'down' || (k.name === 'j' && !k.meta) ? { name: 'down' }
        : k.name === 'return' || k.name === 'enter' ? { name: 'enter' } : k.name === 'escape' ? { name: 'cancel' }
        : /^[1-9]$/.test(ch ?? '') ? { name: 'digit', n: Number(ch) } : { name: 'other' };
      const next = choiceKey(m, st, key, lastChunk === '\r' || lastChunk === '\n');
      if (next.done !== undefined) { end(next.done); return; }
      if (next.at !== st.at) { st = next; draw(); }
    };
    draw();
  });

  const io: ConsoleIO = {
    ask: async (q, o) => {
      prompting = true; bar = o?.bar; menu = menuStart();
      try { const answer = reader.ask(q); redraw(); return await answer; } finally { prompting = false; bar = undefined; }
    },
    setCurrent: (r) => { currentRun = r; },
    out, err: (s) => err(surface.error(s)),
    terminal: tty,
    ...(navigable ? { choose, confirm } : {}),
  };
  // Where readline reads the keys itself (raw mode), a typed word tells whether its Enter came by itself: the Enter of a paste never submits.
  // Keys typed in the first moment after the question was drawn taint the line; so does an Enter that came too soon after them.
  if (tty && c.caps!.cursor) io.askWord = async (q) => {
    rlx.line = ''; rlx.cursor = 0; // what was typed before the question never begins the word
    const g = enterGuard(); guards.add(g); g.shown(performance.now());
    try { const text = await io.ask(q); return { text, alone: text === undefined || (g.enterAlone(performance.now()) && !g.typedEarly()) }; } finally { guards.delete(g); }
  };
  if (navigable) {
    const orig = rlx._ttyWrite!.bind(rl);
    let inserting = false;
    rlx._ttyWrite = (s, key) => {
      const k = key ?? {};
      if (inserting) { orig(s, k); return; }
      if (choice) { choice(k, s); return; }
      if (!prompting || bar === undefined) { orig(s, k); return; } // a name or a hash is being typed: no menu there
      // (readline reports a lone Esc with meta set)
      const nav = k.name === 'escape' ? 'esc' : k.ctrl || k.meta ? undefined : k.name === 'up' || k.name === 'down' || k.name === 'tab' ? k.name : k.name === 'return' || k.name === 'enter' ? 'enter' : undefined;
      if (nav) {
        const r = menuKey(menu, nav, menu.open && !menu.closed ? viewNow().commands : []);
        if (r.action.kind !== 'pass') {
          menu = r.state;
          if (r.action.kind === 'insert') {
            // The chosen command is INSERTED, never run: a second Enter sends it.
            const text = r.action.text;
            inserting = true;
            try { rl.write(null, { ctrl: true, name: 'e' }); if (text.startsWith(rl.line)) rl.write(text.slice(rl.line.length)); } finally { inserting = false; }
          }
          redraw(); return;
        }
      }
      if (nav === 'enter') { orig(s, k); return; } // the line is sent: the `line` handler erases what is under it
      const before = rl.line, at = rl.cursor;
      orig(s, k);
      const history = k.name === 'up' || k.name === 'down' || (!!k.ctrl && (k.name === 'p' || k.name === 'n'));
      const moved = k.name === 'left' || k.name === 'right' || k.name === 'home' || k.name === 'end';
      if (!moved) menu = menuAfter(menu, rl.line, !history, slashMenuView(rl.line, cols()).commands);
      // a character added at the end leaves what is under the line untouched: nothing to write if it is the same
      const appended = !history && !moved && !k.ctrl && !k.meta && typeof s === 'string' && s !== '' && rl.cursor === rl.line.length && rl.line === before + s;
      const untouched = rl.line === before && rl.cursor === at; // a key readline ignored (an unknown sequence): nothing moved
      redraw(!appended && !untouched);
    };
  } else if (surface.menu) {
    process.stdin.on('keypress', (_ch, key: { name?: string } | undefined) => {
      if (key?.name === 'return' || key?.name === 'enter') return;
      setImmediate(() => redraw());
    });
  }
  // The console loaded taskquoin.yaml once: if it changes (or disappears) while the console is open, commands are
  // refused instead of running with a stale config (or a helper exiting the whole console).
  const startDigest = configDigest(c.root);
  const guard = async (f: () => Promise<number> | number): Promise<number> => {
    let now: string | undefined; try { now = configDigest(c.root); } catch { /* missing */ }
    if (now !== startDigest) { err(t('cli.console.configChanged')); return 1; }
    return f();
  };
  const cmds: ConsoleCommands = {
    run: async (r) => { let runId: string | undefined; const code = await team.during(() => guard(() => runWithConfiguredTools(c, git, r, (id) => { runId = id; }, facts)), { command: `taskquoin run "${r.split('\n')[0]}"` }); return { code, ...(runId ? { runId } : {}) }; },
    status: (r) => guard(() => cmdStatus(c, r)), show: (r, a) => guard(() => cmdShow(c, r, a)),
    approve: (r, g, e, as, mark) => team.during(() => guard(() => cmdApprove(c, git, r, g, e, as, undefined, mark)), { command: `taskquoin approve ${shortRun(r)} ${g}`, runId: r }),
    artifactSha: (r, a) => artifactSha(c.store, r, a),
    resume: (r) => team.during(() => guard(() => cmdResume(c, git, r)), { command: `taskquoin resume ${shortRun(r)}`, runId: r }),
    view: (r, what) => withTerminalReleased({ rl, stdin: process.stdin, signals: process }, () => spawnView({ node: process.execPath, entry: SELF, cwd: c.root, env: process.env, runId: r, what })),
    canView: () => canView(capsNow()),
    agent: (r, a) => guard(() => withTerminalReleased({ rl, stdin: process.stdin, signals: process },
      () => runInherit(process.execPath, [SELF, 'view', r, '--agent', a], c.root))),
    end: (r, choose) => guard(async () => { await afterCommit(c, git, r, choose); return 0; }),
    dashboard: (r) => guard(() => withTerminalReleased({ rl, stdin: process.stdin, signals: process }, () => runInherit(process.execPath, [SELF, 'dashboard', ...(r ? [r] : [])], c.root))),
    doctor: () => guard(() => cmdDoctor()), skills: () => guard(() => cmdSkills(c.store, 'list', undefined, {}, out, err)),
    agents: () => guard(() => {
      for (const [id, a] of Object.entries(c.cfg.agents)) out(`${nz(id).padEnd(12)} ${a.runtime.padEnd(7)} ${Object.keys(a.capabilities).join(', ')}${a.skills?.length ? t('cli.console.agentSkills', { list: a.skills.map(nz).join(', ') }) : ''}`);
      return 0;
    }),
    pending: (r) => freshPending(c.store, r),
    runs: () => listRuns(c.store),
    approver: () => gitUserName(),
    approval: (r) => {
      const s = loadRunState<RunState>(c.store, r); if (!s) return undefined;
      let events: Record<string, unknown>[] = []; try { events = readEvents(c.store, r).events; } catch { /* no log yet: the view shows what the state holds */ }
      const today = new Date().toISOString().slice(0, 10);
      return { run: shownRun(projectRun(s, events)).view, acceptedRisks: loadRiskAcceptances(c.store).filter(x => x.expires >= today).map(x => x.capability) };
    },
    artifacts: (r) => Object.keys(loadRunState<RunState>(c.store, r)?.artifacts ?? {}).sort(),
    // The installer gets the terminal (Ctrl+C stops it); --offline given to `taskquoin console` holds for /upgrade.
    upgrade: async (a, ask) => {
      const r = await cmdUpgradeWith(a, { h: c.h, offline, ask, surface: 'console',
        run: (bin, args, cwd) => withTerminalReleased({ rl, stdin: process.stdin, signals: process }, () => runInherit(bin, args, cwd)) });
      c.h = await host(); return r.code;
    },
  };
  // No AI assistant can run (ADR-0022): the flow, with the config that is there kept (said in one line, with the change to make if it does not match).
  let facts = await factsNow;
  const required = configuredTools(c.cfg);
  if (facts) cmds.setup = {
    needed: () => !!facts && needsSetup(facts, required),
    run: async (ask) => {
      const r = await firstRun({ h: c.h, root: c.root, surface: 'console', header: false, choose: ask,
        release: (f) => withTerminalReleased({ rl, stdin: process.stdin, signals: process }, f),
        configure: async (ai) => {
          out(t('setup.config.kept', { config: CONFIG, agents: Object.entries(c.cfg.agents).map(([id, a]) => `${nz(id)} (${runtimeName(a.runtime)})`).join(', ') }));
          const want = ai === 'claude' ? 'claude' : 'opencode';
          if (c.cfg.agents.implementer?.runtime !== want) {
            out(t('setup.config.mismatch', { tool: runtimeName(want), config: CONFIG }));
            return false;
          }
        } });
      c.h = r.h; facts = await aiFacts(c.h);
      return r.outcome === 'failed' ? 1 : 0;
    },
  };
  cmdsRef = cmds;
  // The squad as it really is: each agent's gate verdict, and Taskquoin's own sandboxed Verify as the tester.
  // Computed while the logo animation plays (terminal with colours only; TASKQUOIN_NO_ANIMATION=1 turns it off).
  const caps = c.caps!;
  const sandbox = await sandboxedToolAvailable();
  const squad = squadOf(c.cfg.agents, (id) => ({ ...gate(c.cfg, c.h, id), skillErrors: resolveAgentSkills(c.cfg, repoStore(c.root), id).errors }), testerState(sandbox, c.store, await testsIdentity(c.root, git).catch(() => undefined)));
  const model = await homeModel(c, git, squad, sandbox);
  const lines = renderHome(model, caps);
  // The logo is revealed while the screen is built (a terminal with colours, Full or Compact; TASKQUOIN_NO_ANIMATION=1 turns it off).
  const animate = caps.motion && caps.colorDepth > 0 && homeMode(caps) !== 'minimal';
  if (animate) await animateLogo((s) => process.stdout.write(s), (ms) => new Promise(r => setTimeout(r, ms)), lines.slice(0, LOGO_ROWS));
  try { return await runConsole(io, cmds, (animate ? lines.slice(LOGO_ROWS) : lines).join('\n'), caps, start); } finally { rl.close(); }
}

/**
 * `taskquoin` (or a request) in a terminal: a repository without taskquoin.yaml gets init first — through the first-run
 * flow when no AI assistant can run — then the console.
 */
async function consoleFirst(offline: boolean, start: ConsoleStart = {}): Promise<number> {
  const h = await host(); const root = requireRepo(h);
  if (existsSync(join(root, CONFIG))) return cmdConsole(offline, start);
  const code = await cmdInit(false, { next: false, surface: 'console' });
  if (code !== 0 || !existsSync(join(root, CONFIG))) return code;
  try { readConfig(root); } catch { return 0; } // the setup check has already reported the correction
  return cmdConsole(offline, { ...start, setupDone: true }); // init asked already: Later is not asked again at once
}

/** This file, for the console's `/dashboard` child process and the dashboard's `taskquoin approve` process. */
export const SELF = fileURLToPath(import.meta.url);

/**
 * `taskquoin dashboard [<run>]`: a live, read-only screen over the control store. Order: repository, config, the store
 * opened read-only, the run, THEN the terminal refusal (no probe for a message), then the squad as the banner shows it.
 */
async function cmdDashboard(runId: string | undefined, agent?: string): Promise<number> {
  const h = await host(); const root = requireRepo(h); const cfg = loadConfig(root);
  let store: RepoStore | undefined;
  try { store = openRepoStoreReadOnly(root); } catch { store = undefined; }
  if (!store) { err(t('dashboard.noStore')); return 1; }
  if (runId !== undefined) {
    let known = false; try { known = !!loadRunState<RunState>(store, runId); } catch { known = false; }
    if (!known) { err(t('workflow.unknownRun', { run: nz(runId) })); return 1; }
  }
  const capsOf = (size?: { columns: number; rows: number }) => detectCaps({ stdinTTY: !!process.stdin.isTTY,
    stdout: { isTTY: process.stdout.isTTY, columns: size?.columns ?? process.stdout.columns, rows: size?.rows ?? process.stdout.rows, getColorDepth: (e) => process.stdout.getColorDepth?.(e) ?? 1 }, env: process.env });
  const c0 = capsOf();
  if (!c0.interactive || c0.plain || process.env.TERM === 'dumb') { err(t('dashboard.needsTerminal')); return 1; }
  const sandbox = await sandboxedToolAvailable();
  const ro = store;
  const squad = squadOf(cfg.agents, (id) => ({ ...gate(cfg, h, id, ro), skillErrors: resolveAgentSkills(cfg, ro, id).errors }), sandbox);
  const home = process.env.HOME ?? homedir();
  const git = (...a: string[]): string | undefined => { try { const r = spawnSync(h.git!, ['--no-optional-locks', ...a], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: home } }); return r.status === 0 ? r.stdout : undefined; } catch { return undefined; } };
  const branch = h.git ? git('branch', '--show-current')?.trim() : undefined; const porcelain = h.git ? git('status', '--porcelain') : undefined;
  const today = new Date().toISOString().slice(0, 10);
  const fixed: DashStatic = { version: LAYOUT.version, repo: nz(root === home ? '~' : root.startsWith(home + '/') ? '~' + root.slice(home.length) : root),
    ...(branch ? { branch: nz(branch) } : {}), ...(porcelain === undefined ? {} : { clean: porcelain.trim() === '' }),
    acceptedRisks: loadRiskAcceptances(store).filter(r => r.expires >= today).map(r => nz(r.capability)), squad,
    runtimeVersions: Object.fromEntries(Object.entries(h.runtimes).flatMap(([k, v]) => (v?.version ? [[k, nz(v.version)]] : []))), checkedAt: new Date().toISOString() };
  if (agent !== undefined) {
    const ids = squadOrder(fixed);
    const index = /^[1-9]\d*$/.test(agent) ? Number(agent) - 1 : ids.indexOf(agent);
    if (index < 0 || index >= ids.length) {
      err(t('agentView.unknown', { agent: nz(agent) }));
      return 2;
    }
    return runDashboard({ tty: nodeTty(process.stdin, process.stdout), signals: process, caps: (size) => capsOf(size),
      store, fixed, ...(runId !== undefined ? { runId } : {}), initialAgent: index, err });
  }
  // approving hands the typed hash to `taskquoin approve` (this file) in its own process; runDashboard says, once the
  // terminal is back, which such process still runs and where its output is
  const approver = gitUserName();
  return runDashboard({ tty: nodeTty(process.stdin, process.stdout), signals: process, caps: (size) => capsOf(size), store, fixed, ...(runId !== undefined ? { runId } : {}), ...(approver ? { approver } : {}),
    approve: { node: process.execPath, entry: SELF, cwd: root, env: process.env }, err,
    mergeInstructions: async (runId) => {
      if (!h.git) return [];
      const workspace = new GitWorkspace({ gitBin: h.git, cwd: root, env: { PATH: process.env.PATH ?? '', HOME: home }, scratchDir: join(store.root, 'scratch') });
      const lines: string[] = [];
      await afterCommit({ store, out: (line) => { if (line) lines.push(line); } }, workspace, runId);
      return lines;
    } });
}

/**
 * `taskquoin view [<run>] [plan|diff]`: the full-screen reader (view-cli.ts), read-only. With no run: the newest run
 * that waits for an approval, else the newest. The default opens the artifact that waits, or the latest run’s plan.
 */
async function cmdViewCli(a: string | undefined, b: string | undefined, resultFd?: string): Promise<number> {
  const isWhat = (x: string | undefined): x is Reading => x === 'plan' || x === 'diff';
  const runArg = a !== undefined && !isWhat(a) ? a : undefined;
  const whatArg = runArg === undefined ? a : b;
  if ((runArg === undefined && b !== undefined) || (whatArg !== undefined && !isWhat(whatArg))) { err(t('reading.usage')); return 2; }
  // Only the repository is needed (no probe of the agents' tools): the console and `approve` open this reader often.
  let root: string | undefined;
  try { const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }); const top = r.status === 0 ? r.stdout.trim() : ''; root = top && existsSync(top) ? realpathSync(top) : undefined; } catch { root = undefined; }
  if (!root) { err(t('cli.notGit')); return 1; }
  let store: RepoStore | undefined;
  try { store = openRepoStoreReadOnly(root); } catch { store = undefined; }
  if (!store) { err(t('dashboard.noStore')); return 1; }
  const ro = store;
  const stateOf = (id: string): RunState | undefined => { try { return loadRunState<RunState>(ro, id) ?? undefined; } catch { return undefined; } };
  let runId = runArg;
  if (runId === undefined) {
    let ids: string[] = []; try { ids = listRuns(ro).slice().sort().reverse(); } catch { /* no run yet */ }
    runId = ids.find((id) => stateOf(id)?.status === 'waiting-approval') ?? ids[0];
    if (runId === undefined) { err(t('reading.noRun')); return 1; }
  }
  const state = stateOf(runId);
  if (!state) { err(t('workflow.unknownRun', { run: nz(runId) })); return 1; }
  const pending = pendingApproval(state);
  const what: Reading = isWhat(whatArg) ? whatArg : pending ? (pending.node === 'approve-plan' ? 'plan' : 'diff') : 'plan';
  const capsOf = (size?: { columns: number; rows: number }) => detectCaps({ stdinTTY: !!process.stdin.isTTY,
    stdout: { isTTY: process.stdout.isTTY, columns: size?.columns ?? process.stdout.columns, rows: size?.rows ?? process.stdout.rows, getColorDepth: (e) => process.stdout.getColorDepth?.(e) ?? 1 }, env: process.env });
  const id = runId;
  return cmdView({ store: ro, runId: id, what, tty: nodeTty(process.stdin, process.stdout), signals: processSignals, caps: capsOf,
    show: (artifact) => cmdShow({ store: ro, out, err } as unknown as CliContext, id, artifact), out, err, report: resultFd === undefined ? (result) => { if (!result.shown) out(readLine(result, capsOf())); } : resultWriter(resultFd) });
}

/**
 * `taskquoin approve` at a terminal with no `--expect` (ADR-0020): the reader first, in its own process, then the
 * choice (plan) or the code word (commit) — `approveByReading`, the console's own sequence. Where the reader cannot
 * open (TERM=dumb, plain mode, a terminal under 40 × 12) the fingerprint is typed, as before.
 */
async function approveAtTerminal(c: CliContext, git: GitWorkspace, runId: string | undefined, gateArg: string | undefined, asArg: string | undefined): Promise<number> {
  const askLine = async (q: string): Promise<string> => (await askStdin(q)) ?? '';
  const s0 = runId ? loadRunState<RunState>(c.store, runId) : undefined; const p0 = s0 ? pendingApproval(s0) : undefined;
  const gate: Gate | undefined = p0 ? (p0.node === 'approve-plan' ? 'plan' : 'commit') : undefined;
  const caps = { ...c.caps!, columns: process.stdout.columns || c.caps!.columns, rows: process.stdout.rows || c.caps!.rows };
  // nothing waits, another gate was named, or no reader can open here: the existing path (its messages, its typed fingerprint)
  if (!runId || !gate || (gateArg !== undefined && gateArg !== gate)) return cmdApprove(c, git, runId, gateArg, undefined, asArg, askLine);
  if (!canView(caps)) {
    const artifact = gate === 'plan' ? 'plan' : `diff-${s0!.attempts}`;
    const sha = artifactSha(c.store, runId, artifact);
    out(t('reading.fallback', { artifact }));
    if (!sha || cmdShow(c, runId, artifact) !== 0) return 1;
    const raw = nodeChoiceIO(process.stdin, process.stdout, askStdin);
    const ask = async (q: string): Promise<string> => {
      if (q !== t('workflow.approve.retypePrompt')) return askLine(q);
      const answer = await askWordLine(q, raw);
      return answer.alone ? answer.text : '';
    };
    return cmdApprove(c, git, runId, gate, undefined, asArg, ask, { name: artifact, sha, binding: p0!.binding, state: 'displayed' });
  }
  let as = asArg?.trim();
  if (!as) { as = (await askLine(t('workflow.approve.askName'))).trim(); if (!as) { out(t('workflow.approve.cancelled')); return 1; } }
  const pendingNow = (): { gate: Gate; binding: string } | undefined => {
    return freshPending(c.store, runId);
  };
  let mark: ReadMark | undefined;
  const read = async (): Promise<void> => {
    // the reader owns the terminal: Ctrl+C is its key there, and a signal it sends must not end this process first
    const ignore = (): void => {};
    process.on('SIGINT', ignore);
    let o: Awaited<ReturnType<typeof spawnView>>;
    out(t('reading.opening', { what: gate === 'plan' ? 'plan' : 'diff' })); // the child takes about a second to draw
    try { o = await spawnView({ node: process.execPath, entry: SELF, cwd: c.root, env: process.env, runId, what: gate === 'plan' ? 'plan' : 'diff' }); } finally { process.off('SIGINT', ignore); }
    if (!o.result) { if (o.code === 0 || o.code === 127) err(t('reading.noResult')); return; }
    if (o.result.readToEnd) mark = o.result.binding ? { name: o.result.artifact, binding: o.result.binding, sha: o.result.hash, state: 'read' } : undefined;
    out(readLine(o.result, caps));
  };
  const raw = nodeChoiceIO(process.stdin, process.stdout, askStdin);
  await read(); // the reader first: nothing is asked before the human could read
  const outcome = await approveByReading({
    gate, pending: pendingNow, mark: () => mark && freshPending(c.store, runId)?.artifact === mark.name && artifactSha(c.store, runId, mark.name) === mark.sha ? mark : undefined, read,
    choose: (m) => askChoice(m, caps, raw), confirm: (m) => askConfirm(m, caps, raw),
    askWord: (q) => askWordLine(q, raw),
    form: (binding) => out(t('reading.approve.head', { run: nz(runId), gate, hash: nz(binding.slice(0, 12)), name: nz(as!) })),
    out, fail: err,
    approve: (expect, readMark) => cmdApprove(c, git, runId, gate, expect, as, undefined, readMark),
  });
  if (outcome === 'later' || outcome === 'eof') out(t('workflow.approve.cancelled'));
  return outcome === 'approved' ? 0 : 1;
}

/** What the home screen shows about this repository, read once at start-up. Nothing here is a verdict: READY comes from the gates. */
async function homeModel(c: CliContext, git: GitWorkspace, squad: SquadMember[], bubblewrap: boolean): Promise<HomeModel> {
  const home = process.env.HOME ?? homedir();
  const repo = c.root === home ? '~' : c.root.startsWith(home + '/') ? '~' + c.root.slice(home.length) : c.root;
  let branch: string | undefined; let clean: boolean | undefined;
  try { branch = await git.currentBranch(); clean = await git.isClean(); } catch { /* a detached or broken tree: shown without */ }
  const today = new Date().toISOString().slice(0, 10);
  const acceptedRisks = loadRiskAcceptances(c.store).filter(r => r.expires >= today).map(r => ({ capability: r.capability, expires: r.expires }));
  const socat = (process.env.PATH ?? '').split(':').some(d => { try { accessSync(join(d || '.', 'socat'), constants.X_OK); return true; } catch { return false; } });
  return { version: LAYOUT.version, repo, ...(branch ? { branch } : {}), ...(clean === undefined ? {} : { clean }),
    sandbox: { bubblewrap, socat, verify: bubblewrap }, policy: { digest: configDigest(c.root).replace(/^sha256:/, ''), acceptedRisks },
    squad, notices: runtimeNotices(c.h, loadMatrix('claude').runtimeVersion) };
}

/** Source checkouts only: an npm install has no launcher to link — npm already put `taskquoin` on the PATH. */
const shortcutEnv = (launcher: string): ShortcutEnv => ({ home: process.env.HOME ?? homedir(), launcher: realpathSync(launcher), pathEnv: process.env.PATH ?? '', stateDir: stateBase() });

async function main(): Promise<number> {
  setLanguage(resolveLanguage(process.env, loadPreferences(stateBase())));
  let parsed;
  try {
    parsed = parseArgs({ allowPositionals: true, options: { json: { type: 'boolean' }, 'purge-state': { type: 'boolean' },
      reason: { type: 'string' }, expires: { type: 'string' }, as: { type: 'string' }, help: { type: 'boolean', short: 'h' },
      source: { type: 'string' }, 'accept-findings': { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, expect: { type: 'string' }, remove: { type: 'boolean' }, offline: { type: 'boolean' }, details: { type: 'boolean' }, tests: { type: 'boolean' }, agent: { type: 'string' }, 'result-fd': { type: 'string' } } });
  } catch (e) { err(`taskquoin: ${nz((e as Error).message)}\n${help()}`); return 2; } // i18n-ok: node's parseArgs message (usage errors exit 2, Codex R4)
  const { positionals, values } = parsed;
  if (values.help) { out(help()); return 0; }
  if (values.agent !== undefined) {
    const [command, selectedRun, extra] = positionals;
    if (command !== 'view' || extra !== undefined) { err(t('agentView.usage')); return 2; }
    return cmdDashboard(selectedRun, values.agent);
  }
  // First launch in a terminal: put `taskquoin` on the PATH by itself (owner's request), unless removed or disabled.
  if (LAYOUT.launcher && process.stdin.isTTY && process.stdout.isTTY && !process.env.TASKQUOIN_NO_SETUP && positionals[0] !== 'setup') {
    try { const r = installShortcut(shortcutEnv(LAYOUT.launcher), { auto: true }); if (r.status === 'installed') err(`✔ ${r.message}`); } catch { /* never blocks a command */ }
  }
  // Like `claude` or `codex`: `taskquoin` alone opens the console in a terminal (scripts still get the help).
  if (!positionals.length) { if (process.stdin.isTTY && process.stdout.isTTY) return consoleFirst(isOffline(values.offline)); out(help()); return 0; }
  const [cmd, arg, arg2] = positionals;
  switch (cmd) {
    case 'help': out(help()); return 0;
    case 'version': out(`taskquoin ${LAYOUT.version}`); return 0;
    case 'init': return cmdInit(!!values.yes);
    case 'doctor': return values.tests ? cmdDoctorTests() : cmdDoctor(!!values.details);
    case 'upgrade': return (await cmdUpgradeWith(arg, { h: await host(), offline: isOffline(values.offline), ask: askStdin, surface: 'cli' })).code;
    case 'check': return cmdCheck(arg, !!values.json);
    case 'console': return cmdConsole(isOffline(values.offline));
    case 'connect': return cmdConnect(arg, !!values.remove);
    case 'setup': {
      if (!LAYOUT.launcher) { out(t('cli.setup.npm')); return 0; }
      if (values.remove) { const r = removeShortcut(shortcutEnv(LAYOUT.launcher)); out(r.message); return 0; }
      const r = installShortcut(shortcutEnv(LAYOUT.launcher), { auto: false }); (r.status === 'conflict' ? err : out)(r.message); return r.status === 'conflict' ? 1 : 0;
    }
    case 'run': { const { c, git } = await ctx(); return runWithConfiguredTools(c, git, requestFrom(positionals)); }
    case 'approve': {
      const { c, git } = await ctx(); const [r, g] = resolveRun(c, arg, arg2, true);
      const tty = !!process.stdin.isTTY && !!process.stdout.isTTY;
      const as = values.as ?? gitUserName();
      // With --expect (scripts, CI) nothing changes. Without it, at a terminal: the reader, then the choice or the
      // code word (ADR-0020). Without it and without a terminal nothing can be shown: refused in one line, never a wait.
      const finish = async (code: number): Promise<number> => {
        if (code === 0) await afterCommit(c, git, r, endChoice(tty, c.caps!));
        return code;
      };
      if (!values.expect && tty) return finish(await approveAtTerminal(c, git, r, g, as));
      if (!values.expect) {
        const s = r ? loadRunState<RunState>(c.store, r) : undefined; const p = s ? pendingApproval(s) : undefined;
        if (r && p) { err(t('reading.approve.notTerminal', { run: nz(r), gate: p.node === 'approve-plan' ? 'plan' : 'commit' })); return 2; }
      }
      // At a terminal a missing name is asked for (no --as and no git user.name).
      const rl = tty && !as?.trim() ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
      let read: ReadMark | undefined;
      try {
        const value = JSON.parse(process.env.TASKQUOIN_VIEW_APPROVAL ?? 'null');
        if (value && value.state === 'read' && typeof value.name === 'string' && typeof value.binding === 'string' && typeof value.sha === 'string') read = value;
      } catch { /* optional metadata from the dashboard */ }
      let code: number;
      try { code = await cmdApprove(c, git, r, g, values.expect, as, rl ? (q) => new Promise(res => rl.question(q, a => res(a))) : undefined, read); } finally { rl?.close(); }
      return finish(code);
    }
    case 'resume': {
      const { c, git } = await ctx(); const r = resolveRun(c, arg, undefined, true)[0];
      const code = await cmdResume(c, git, r);
      if (code === 0) await afterCommit(c, git, r, endChoice(!!process.stdin.isTTY && !!process.stdout.isTTY, c.caps!));
      return code;
    }
    case 'dashboard': return cmdDashboard(arg);
    case 'view': return cmdViewCli(arg, arg2, values['result-fd']);
    case 'status': { const { c } = await ctx(); return cmdStatus(c, arg, !!values.json); }
    case 'show': { const { c } = await ctx(); const [r, a] = resolveRun(c, arg, arg2); return cmdShow(c, r, a); }
    case 'skills': { const h = await host(); const root = requireRepo(h); return cmdSkills(repoStore(root), arg, arg2, { source: values.source, as: values.as, acceptFindings: !!values['accept-findings'] }, out, err); }
    case 'accept-risk':
      // Alone at a terminal it is guided; with arguments (scripts) it is the full command, unchanged.
      if (!arg && !values.reason && !values.expires && !values.as && process.stdin.isTTY && process.stdout.isTTY) return cmdAcceptRiskGuided();
      return cmdAcceptRisk(arg, arg2, { reason: values.reason, expires: values.expires, as: values.as });
    case 'uninstall': return cmdUninstall(!!values['purge-state']);
    default: {
      // One command to start: `taskquoin "<request>"` — a single quoted argument that is not a command. It opens the
      // console with the request behind the "Start this run?" question (default: No); a repository that is not
      // prepared yet gets init's onboarding first. A single word is a mistyped command, never a request.
      if (positionals.length === 1 && /\s/.test(cmd.trim()) && process.stdin.isTTY && process.stdout.isTTY) return consoleFirst(isOffline(values.offline), { request: cmd });
      err(t('cli.usage')); return 2;
    }
  }
}

/** Exit only once stdout/stderr have drained: process.exit() drops whatever a pipe has not taken yet (pilot 2: `show … | grep` lost the tail). */
const exitAfterFlush = (code: number) => { process.exitCode = code; process.stdout.write('', () => process.stderr.write('', () => process.exit(code))); };
// A whole message from outside (any thrown error): the log profile, like cmdApprove / cmdResume, so a translated
// message keeps its ZWNJ/ZWJ while controls and bidi are still marked.
main().then(exitAfterFlush, e => { err(`taskquoin: ${nLog((e as Error).message)}`); exitAfterFlush(1); }); // i18n-ok: the message comes from the thrown error
