/**
 * First run on a machine where no AI can run (spec 2026-12-06-first-run-ai-choice-design, ADR-0022): choose an AI,
 * install what is missing (the exact command, run in $HOME, after a choice), sign in (the tool's own sign-in owns the
 * terminal), the config (init's), the check (the gates now). Everything outside arrives through `SetupIO`, so every path
 * is tested with fakes. `renderStep` draws the squad above each step: the figurines with the character sheet's bubbles
 * where the terminal has room, the text faces otherwise, one sentence in plain mode (never frames).
 */
import { t } from './i18n/index.ts';
import { displayWidth } from './i18n/width.ts';
import type { Caps } from './tui/caps.ts';
import { drawChoice, FRAME_MS, redrawChoice, type ChoiceModel } from './tui/components/choice.ts';
import { BUBBLE_REACH, face, pixelArt, spriteRow, spriteWidth, tint, type Mascot, type Mood } from './tui/components/mascots.ts';
import { n } from './tui/neutral.ts';
import { cut, duration } from './tui/text.ts';
import { bold, glyph, mark, paint, type Token } from './tui/tokens.ts';

export type Tool = 'claude' | 'opencode' | 'codex';
export type Ai = 'claude' | 'chatgpt';
/** What runs where: Claude Code for the three; OpenCode signed in to ChatGPT for Archi and Bino, Codex for Pipo. */
export const TOOLS: Record<Ai, Tool[]> = { claude: ['claude'], chatgpt: ['opencode', 'codex'] };
export const TOOL_NAME: Record<Tool, string> = { claude: 'Claude Code', opencode: 'OpenCode', codex: 'Codex' };
/** The sign-in to type later (Taskquoin's own OpenCode connection, never the user's). */
export const SIGN_IN: Record<Tool, string> = { claude: 'claude auth login', opencode: 'taskquoin connect opencode', codex: 'codex login' };

/** The machine now. `signedIn`: known without reading a secret (undefined: could not tell, never a reason to ask). */
export interface Facts { installed: Record<Tool, boolean>; signedIn: Partial<Record<Tool, boolean>> }
/** Before init, look for a usable implementer. With a config, every configured tool must be usable. */
export const needsSetup = (f: Facts, required?: readonly Tool[]): boolean => required
  ? required.some(tool => !f.installed[tool] || f.signedIn[tool] === false)
  : !((f.installed.claude && f.signedIn.claude !== false) || (f.installed.opencode && f.signedIn.opencode === true));

export type Tone = 'dim' | 'ok' | 'accent' | 'faint' | 'err';
export interface SquadLine { mood: Mood; text: string; tone: Tone }
/** The squad above a step: Archi, Bino, Pipo; `lift` raises the figurines (the ready step's bob). */
export interface StepView { squad: readonly SquadLine[]; lift?: number }

const MASCOTS: readonly Mascot[] = ['archi', 'bino', 'pipo'];
const NAMES: Record<Mascot, string> = { archi: 'Archi', bino: 'Bino', pipo: 'Pipo' };
const TONE: Record<Tone, Token | undefined> = { dim: 'muted', ok: 'green', accent: 'amber', faint: 'line', err: 'red' };
/** The figurines need this much room besides the question. */
export const FIGURINE_ROWS = 30, FIGURINE_COLUMNS = 60;

/** Where each sprite goes on a canvas `width` cells wide: centred in its third, pushed left so its bubble fits; undefined when they cannot fit side by side. */
function places(width: number): number[] | undefined {
  const third = width / 3; const w = MASCOTS.map(spriteWidth);
  const x = w.map((wi, i) => Math.floor(third * i + (third - wi) / 2));
  x[2] = Math.min(x[2]!, width - w[2]! - BUBBLE_REACH);
  for (let i = 1; i >= 0; i--) x[i] = Math.min(x[i]!, x[i + 1]! - w[i]! - 1);
  return x[0]! >= 0 ? x : undefined;
}
/** `text` centred in `w` columns (cut with an ellipsis when longer), painted afterwards. */
const centre = (text: string, w: number, caps: Caps, paintIt: (s: string) => string = (s) => s): string => {
  const s = cut(text, w, mark('ellipsis', caps)); const left = Math.floor((w - displayWidth(s)) / 2);
  return ' '.repeat(left) + paintIt(s) + ' '.repeat(w - left - displayWidth(s));
};

/** One sentence for the squad (plain mode, screen readers, a dumb terminal): said once per change, never animated. */
export function squadSentence(v: StepView): string {
  const [a, b, c] = v.squad.map((l) => l.text);
  return a === b && b === c ? t('setup.squad.all', { state: a! }) : t('setup.squad.each', { archi: a!, bino: b!, pipo: c! });
}

/**
 * The squad above a step, every line within `caps.columns - 1`: the figurines with their bubbles (pixel art, at least
 * 30 × 60), else the text faces (60 columns), else one sentence. Pure: `frame` animates the figurines (motion only).
 */
export function renderStep(v: StepView, caps: Caps, frame: number): string[] {
  const width = Math.max(1, caps.columns - 1); const third = Math.floor(width / 3);
  if (!caps.cursor || caps.plain || caps.columns < FIGURINE_COLUMNS) return [cut(squadSentence(v), width, mark('ellipsis', caps))];
  const names = MASCOTS.map((m) => centre(NAMES[m], third, caps, (s) => bold(tint(m, s, caps), caps))).join('');
  const states = v.squad.map((l) => centre(l.text, third, caps, (s) => (TONE[l.tone] ? paint(TONE[l.tone]!, s, caps) : s))).join('');
  const x = pixelArt(caps) && caps.rows >= FIGURINE_ROWS ? places(width) : undefined;
  if (x) {
    const slots = MASCOTS.map((m, i) => ({ x: x[i]!, width: spriteWidth(m), mascot: m, mood: v.squad[i]!.mood }));
    return [...spriteRow(slots, width, caps, caps.motion ? frame : 0, { bubbles: true, desk: false, lift: v.lift ?? 0 }), names, states];
  }
  return [MASCOTS.map((m, i) => centre(face(m, v.squad[i]!.mood, caps).replace(/\x1b\[[0-9;]*m/g, ''), third, caps, () => face(m, v.squad[i]!.mood, caps))).join(''), names, states];
}

/** The terminal, the machine and the commands the flow needs; all injected (main.ts gives the real ones). */
export interface SetupIO {
  caps: Caps;
  /** `console`: the console's prompt follows; `cli`: `taskquoin init` ends. */
  surface: 'console' | 'cli';
  /** The dim first line (`Taskquoin <version> · <repo> (<branch>)`) where no console header was drawn before. */
  header?: string;
  out(s?: string): void; err(s: string): void;
  /** Raw output (the squad drawn and redrawn in place). */
  write(s: string): void;
  choose(m: ChoiceModel): Promise<number>;
  probe(): Promise<Facts>;
  /** The measured version of a tool (the one installed). */
  version(tool: Tool): string;
  /** The installer as it will run (installCommand), or why there is none. */
  command(tool: Tool): { bin: string; args: string[]; shown: string } | { unsafe: string } | 'no-home' | 'no-npm';
  /** Runs the installer, its output kept (never shown raw): `line` gets each line, the result the last 5. */
  install(c: { bin: string; args: string[] }, line: (l: string) => void): Promise<{ code: number; tail: string[]; cancelled?: boolean }>;
  /** The tool's own sign-in, which owns the terminal until it ends. */
  signIn(tool: Tool): Promise<number>;
  /** Step 4: init with these tools (or the config that exists, kept), then its onboarding. */
  configure(ai: Ai): Promise<void | false>;
  /**
   * Step 5: the gates now. `verdict`: doctor's first line; `squad`: Archi, Bino, Pipo — ready, or a one-word reason;
   * `sandbox`: bubblewrap and socat usable; `fix`: the line that lifts the first block.
   */
  check(): Promise<{ verdict: string; squad: { ok: boolean; word: string }[]; sandbox: boolean; fix?: string; configBlocked?: boolean; ready?: boolean }>;
  /** A repeating timer (default setInterval) and the clock: fakes make the frames deterministic. */
  every?(ms: number, f: () => void): () => void;
  now?(): number;
}

const every = (io: SetupIO) => io.every ?? ((ms: number, f: () => void) => { const h = setInterval(f, ms); return () => clearInterval(h); });
/** Plain mode, a dumb terminal: the squad is one sentence, said once. */
const still = (caps: Caps): boolean => !caps.cursor || caps.plain;

/**
 * Lines drawn below the cursor and redrawn every frame while `f` runs (only the lines that changed); erased at the end,
 * or kept as the last frame (`keep`). Without cursor control the first frame's sentence is printed once.
 */
async function animate<T>(io: SetupIO, lines: (frame: number) => string[], f: () => Promise<T>, o: { keep?: boolean } = {}): Promise<T> {
  if (still(io.caps)) { for (const l of lines(0)) io.out(l); return f(); }
  let frame = 0; let drawn = lines(0);
  io.write(drawChoice(drawn, 0));
  const stop = io.caps.motion ? every(io)(FRAME_MS, () => { const next = lines(++frame); io.write(redrawChoice(drawn, next)); drawn = next; }) : () => {};
  try { return await f(); } finally { stop(); if (!o.keep) io.write(drawChoice([], drawn.length)); }
}
/** `frames` frames of `lines`, one every FRAME_MS, the last one kept on screen (no motion: the last one at once). */
function play(io: SetupIO, lines: (frame: number) => string[], frames: number): Promise<void> {
  if (!io.caps.motion || frames === 0) { io.write(drawChoice(lines(frames), 0)); return Promise.resolve(); }
  let frame = 0; let drawn = lines(0);
  io.write(drawChoice(drawn, 0));
  return new Promise((res) => {
    const stop = every(io)(FRAME_MS, () => { const next = lines(++frame); io.write(redrawChoice(drawn, next)); drawn = next; if (frame >= frames) { stop(); res(); } });
  });
}
const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';

const line = (mood: Mood, text: string, tone: Tone = 'dim'): SquadLine => ({ mood, text, tone });
const roles = (mood: Mood): SquadLine[] => [line(mood, t('setup.role.planner')), line(mood, t('setup.role.implementer')), line(mood, t('setup.role.challenger'))];
/** Each agent's tool for a choice: Claude Code ×3; OpenCode · ChatGPT, OpenCode · ChatGPT, Codex. */
const toolsOf = (ai: Ai): string[] => (ai === 'claude' ? ['Claude Code', 'Claude Code', 'Claude Code'] : ['OpenCode · ChatGPT', 'OpenCode · ChatGPT', 'Codex']);
const usesTool = (ai: Ai, tool: Tool): boolean[] => (ai === 'claude' ? [true, true, true] : tool === 'opencode' ? [true, true, false] : [false, false, true]);

/** The six choices of step 1, then « Later » (what Esc answers). */
function choiceModel(caps: Caps, initial: number, view: (at: number, frame: number) => StepView, frames: number): ChoiceModel {
  const named: [string, string][] = [[t('setup.choice.claude'), t('setup.choice.claudeNote')], [t('setup.choice.chatgpt'), t('setup.choice.chatgptNote')],
    [t('setup.choice.copilot'), t('setup.soon')], [t('setup.choice.opencode'), t('setup.soon')], [t('setup.choice.other'), t('setup.soon')]];
  // the notes in one column after the two available choices' names; a longer name keeps two spaces
  const w = Math.max(displayWidth(named[0]![0]), displayWidth(named[1]![0])) + 3;
  return {
    question: t('setup.choice.question'),
    options: [...named.map(([a, b]) => a + ' '.repeat(Math.max(2, w - displayWidth(a))) + b), t('setup.choice.unsure'), t('setup.later.option')],
    initial, cancel: 6, above: (at, frame) => renderStep(view(at, frame), caps, frame), ...(frames ? { frames } : {}),
  };
}
const SOON = ['setup.soon.copilot', 'setup.soon.opencode', 'setup.soon.other'] as const;
/** Frames the squad sleeps before it wakes up at the choice (about 1.4 s). */
export const WAKE_FRAMES = 5;
/** Frames of the ready step's bob (one pixel up, then down, twice: about 1.1 s). */
const BOB_FRAMES = 4;

export type SetupOutcome = 'ready' | 'later' | 'failed';

export async function aiSetup(io: SetupIO): Promise<SetupOutcome> {
  const { caps } = io;
  const said = new Set<string>(); // plain mode: one sentence per change
  const say = (v: StepView): void => { if (!still(caps)) return; const s = squadSentence(v); if (!said.has(s)) { said.add(s); io.out(s); } };
  if (io.header) io.out(paint('muted', io.header, caps));
  let f = await io.probe();

  // 1. The choice: the installed tool first, else Claude; « bientôt » and « Je ne sais pas » say why, then ask again.
  let initial = f.installed.claude ? 0 : f.installed.opencode || f.installed.codex ? 1 : 0;
  let awake = !caps.motion; let ai: Ai | undefined;
  for (;;) {
    const at0 = initial;
    const view = (at: number, frame: number): StepView => {
      if (at !== at0) awake = true; // the first move wakes them for good
      if (!awake && frame < WAKE_FRAMES) return { squad: MASCOTS.map(() => line('sleeping', 'zzz', 'faint')) };
      if (at === 0 || at === 1) return { squad: toolsOf(at === 0 ? 'claude' : 'chatgpt').map((x) => line('thinking', x)) };
      if (at >= 2 && at <= 4) return { squad: MASCOTS.map(() => line('thinking', t('setup.soon'), 'faint')) };
      return { squad: roles('thinking') };
    };
    say(view(at0, WAKE_FRAMES));
    const pick = await io.choose(choiceModel(caps, initial, view, awake ? 0 : WAKE_FRAMES + 1));
    awake = true;
    if (pick === 0 || pick === 1) { ai = pick === 0 ? 'claude' : 'chatgpt'; break; }
    if (pick === 6) { io.out(t('setup.later')); return 'later'; }
    if (pick === 5) { io.out(t('setup.unsure.1')); io.out(t('setup.unsure.2')); io.out(t('setup.unsure.3')); }
    else { io.out(t('setup.soon.line', { name: t(SOON[pick - 2]!) })); io.out(t('setup.soon.now')); }
    initial = pick;
  }
  const tools = TOOLS[ai]; const words = toolsOf(ai);

  // 2. Install what is missing: what, the exact command, where; then « Install / Later » (Later first: installing changes the machine).
  for (const tool of tools.filter((x) => !f.installed[x])) {
    const c = io.command(tool); const name = TOOL_NAME[tool]; const version = io.version(tool);
    if (c === 'no-npm') { io.err(t('setup.install.noNpm')); return 'failed'; }
    if (c === 'no-home') { io.err(t('upgrade.noHome')); return 'failed'; }
    if ('unsafe' in c) { io.err(t('upgrade.unsafeCommand', { command: c.unsafe })); return 'failed'; }
    io.out(`${bold(t('setup.install.title', { tool: name }), caps)} ${paint('muted', t('setup.install.version', { version: n(version) }), caps)}`);
    io.out(`  ${c.shown}`);
    io.out(paint('muted', t('setup.install.where'), caps));
    const uses = usesTool(ai, tool);
    const asking: StepView = { squad: words.map((w) => line('thinking', w)) };
    say(asking);
    const go = await io.choose({ question: t('setup.install.question', { tool: name }), options: [t('setup.install.yes'), t('setup.later.option')], initial: 1, cancel: 1,
      above: (_at, frame) => renderStep(asking, caps, frame) });
    if (go !== 0) { io.out(t('setup.later')); return 'later'; }
    const permissionError = /EACCES|permission denied/i;
    const networkError = /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|network/i;
    let permission = false;
    let network = false;
    const t0 = (io.now ?? Date.now)(); let last = '';
    const working = (frame: number): StepView => ({ squad: words.map((w, i) => (uses[i] ? line('working', t('setup.state.installing') + '.'.repeat(1 + (frame % 3)), 'accent') : line('waiting', w))) });
    const r = await animate(io, (frame) => [...renderStep(working(frame), caps, frame),
      `${paint('cyan', caps.charset === 'utf8' ? SPIN[frame % SPIN.length]! : '[>]', caps)} ${t('setup.install.running', { tool: name, elapsed: duration((io.now ?? Date.now)() - t0) })}`,
      ...(last ? [paint('line', cut(`  ${last}`, Math.max(1, caps.columns - 1), mark('ellipsis', caps)), caps)] : [])],
    () => io.install(c, (l) => {
      permission ||= permissionError.test(l);
      network ||= networkError.test(l);
      last = n(l.trim());
    }));
    if (r.cancelled) { io.out(t('setup.install.cancelled', { tool: name })); return 'later'; }
    if (r.code !== 0) {
      for (const l of r.tail.slice(-5)) io.err(`  ${n(l)}`);
      const text = r.tail.join('\n');
      io.err((permission || permissionError.test(text)) ? t('setup.install.eacces') : (network || networkError.test(text)) ? t('setup.install.network') : t('setup.install.failed', { code: r.code }));
      return 'failed';
    }
    f = await io.probe();
    if (!f.installed[tool]) { io.err(t('setup.install.notFound', { tool: name })); return 'failed'; }
    io.out(`${paint('green', glyph('done', caps), caps)} ${t('setup.install.done', { tool: name, version: n(version) })}`);
  }

  // 3. Sign in: the terminal goes to the tool's own sign-in; afterwards the sign-in is checked again (never a token read).
  const unsigned = tools.filter((x) => f.signedIn[x] === false);
  if (unsigned.length) {
    const name = unsigned.map((x) => TOOL_NAME[x]).join(t('setup.and'));
    io.out(bold(t(ai === 'claude' ? 'setup.signin.titleClaude' : 'setup.signin.titleChatgpt'), caps));
    io.out(t(ai === 'claude' ? 'setup.signin.introClaude' : 'setup.signin.introChatgpt'));
    const asking: StepView = { squad: words.map((w) => line('thinking', w)) };
    say(asking);
    const go = await io.choose({ question: t('setup.signin.question'), options: [t('setup.signin.open', { tool: name }), t('setup.later.option')], initial: 0, cancel: 1,
      above: (_at, frame) => renderStep(asking, caps, frame) });
    if (go === 0) for (const x of unsigned) await io.signIn(x);
    f = await io.probe();
    for (const x of unsigned.filter(x => f.signedIn[x] === true)) {
      io.out(`${paint('green', glyph('done', caps), caps)} ${t('setup.signin.done', { tool: TOOL_NAME[x] })}`);
    }
  }

  // 4. The config: init's, with the chosen tools (an existing taskquoin.yaml is kept), then its onboarding.
  io.out(bold(t('setup.config.title'), caps));
  const matches = (await io.configure(ai)) !== false;

  // 5. The check: the gates now; the sandbox's command when it is missing (Taskquoin never runs sudo), then again.
  io.out(bold(t('setup.check.title'), caps));
  const signedOut = tools.filter(tool => f.signedIn[tool] === false);
  const showSignIn = () => {
    for (const tool of signedOut) io.out(`${paint('amber', mark('warn', caps), caps)} ${t('setup.signin.later', { tool: TOOL_NAME[tool], command: SIGN_IN[tool] })}`);
  };
  const check = async () => {
    const result = await io.check();
    if (result.ready === false || !signedOut.length || result.configBlocked) io.out(result.verdict);
    return { ...result, squad: result.squad.map((agent, index) =>
      matches && signedOut.some(tool => usesTool(ai, tool)[index]) ? { ok: false, word: t('setup.word.signin') } : agent) };
  };
  let c = await check();
  const final = (bob: number): StepView => ({ squad: c.squad.map((s) => (s.ok ? line('done', t('setup.state.ready'), 'ok') : line('failed', s.word, 'err'))), lift: bob });
  while (!c.sandbox) {
    io.out(t('setup.check.sandbox'));
    io.out(t('setup.check.command'));
    io.out('  sudo apt install -y bubblewrap socat'); // i18n-ok: the command to type
    say(final(0));
    const again = await io.choose({ question: t('setup.check.question'), options: [t('setup.check.again'), t('setup.later.option')], initial: 0, cancel: 1,
      above: (_at, frame) => renderStep(final(0), caps, frame) });
    if (again !== 0) { io.out(t('setup.later')); showSignIn(); return 'later'; }
    c = await check();
  }
  // Ready: every agent's verdict under its figurine; when all are ready a short bob (one pixel up and down, twice), then still.
  const ok = matches && !signedOut.length && c.ready !== false && c.squad.every((s) => s.ok);
  say(final(0));
  if (!still(caps)) await play(io, (frame) => renderStep(final(ok && frame < BOB_FRAMES ? (frame + 1) % 2 : 0), caps, frame), ok ? BOB_FRAMES : 0);
  if (!ok) { if (c.fix) io.out(c.fix); io.out(t('setup.later')); showSignIn(); return 'later'; }
  io.out(`${paint('green', bold(glyph('done', caps), caps), caps)} ${t(io.surface === 'console' ? 'setup.ready.console' : 'setup.ready.cli')}`);
  return 'ready';
}

/** The next step when a tool is missing (doctor, init, the run's refusal): the flow in a terminal, else the commands. */
export function nextStep(tool: Tool, o: { terminal: boolean; install: string }): string {
  return o.terminal ? t('setup.next.terminal') : t('setup.next.commands', { install: o.install, signin: SIGN_IN[tool] });
}
