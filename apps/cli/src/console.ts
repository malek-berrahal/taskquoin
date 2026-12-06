/**
 * `taskquoin console` — an interactive shell over the existing commands (no new workflow logic).
 * Human-only by design: a request typed as plain text starts a run only after a question whose default answer is No
 * (owner decision 2026-12-06; Enter alone starts nothing), and `/approve` approves by reading (ADR-0020): the plan or
 * the diff read to the end in the reader (`/plan`, `/diff`), then a choice whose default is "Later" (plan) or the code
 * word typed (commit). Where no reader can open (a script, TERM=dumb, plain mode) the fingerprint is typed, as with
 * `--expect`. It is never installed as slash commands INSIDE Claude Code or Codex, where a model could type them. The real boundary stays the control store: agents cannot write it, so they cannot approve at all.
 */
import { projectSquad, type GateVerdict, type RunView, type SquadMember } from '@taskquoin/application';
import { n as nz, type Neutral } from './tui/neutral.ts';
import { shownSquad } from './tui/view.ts';
import { t, tn, type MessageKey } from './i18n/index.ts';
import type { Caps } from './tui/caps.ts';
import { bold, paint, selected } from './tui/tokens.ts';
import { renderHome, type HomeModel } from './tui/components/home.ts';
import { renderApproval } from './tui/components/approval.ts';
import { choiceAnswer, choiceSummary, choiceTyped, type ChoiceModel } from './tui/components/choice.ts';
import { renderFooter } from './tui/components/status-bar.ts';
import { barKeys } from './tui/keymap.ts';
import { alignColumns, displayWidth } from './i18n/width.ts';
import { approveByReading, type ReadMark, type ReadRecord } from './approve-reading.ts';
import { readLine, type Reading, type ViewOutcome } from './view-cli.ts';
export interface ConsoleIO {
  /** Show `question` and return the next line typed, or undefined at end of input. `bar`: the key bar to draw under it, where the cursor may move. */
  ask(question: string, o?: { bar?: string }): Promise<string | undefined>;
  /** A human is at a terminal: the questions that guide (what to do at a gate) are asked. Never of a script. */
  terminal?: boolean;
  /** The choice prompt with the arrows, where the cursor may move; absent, the question is asked in lines and answered by typing. */
  choose?(m: ChoiceModel): Promise<number>;
  /** The choice that can approve the plan: the arrows, with the Enter guards (see `enterGuard`). Absent: the code word is typed instead. */
  confirm?(m: ChoiceModel): Promise<number>;
  /** A typed line and whether its Enter came by itself (never the Enter of a paste). Absent: `ask`, whose Enter cannot be told apart. */
  askWord?(question: string): Promise<{ text: string | undefined; alone: boolean }>;
  out(s?: string): void;
  err(s: string): void;
  /** Told whenever the current run changes (the Tab completer needs it). */
  setCurrent?(run: string | undefined): void;
}
export interface ConsoleCommands {
  /** The run id is the one THIS call created (never guessed from a listing another process may share). */
  run(request: string): Promise<{ code: number; runId?: string }>;
  status(run?: string): Promise<number>;
  show(run: string, artifact?: string): Promise<number>;
  approve(run: string, gate: 'plan' | 'commit', expect: string, as: string, mark?: ReadRecord): Promise<number>;
  resume(run: string): Promise<number>;
  /** `/plan`, `/diff`: the full-screen reader in its own process; what it read comes back as its result. */
  view?(run: string, what: Reading): Promise<ViewOutcome>;
  /** The reader can open here, now (a terminal where the cursor may move, not plain mode, at least 40 × 12). */
  canView?(): boolean;
  artifactSha?(run: string, artifact: string): string | undefined;
  /** `/dashboard`: the live screen in its own process (the console waits, then draws its prompt again). */
  dashboard(run?: string): Promise<number>;
  agent(run: string, agent: string): Promise<number>;
  doctor(): Promise<number>;
  skills(): Promise<number>;
  agents(): Promise<number>;
  /** `/upgrade [auto|path|install]`: `ask` reads the confirmation line from the console. */
  upgrade(arg: string, ask: (q: string) => Promise<string | undefined>): Promise<number>;
  /** The gate a run waits for and the exact hash to approve, if any. */
  pending(run: string): { gate: 'plan' | 'commit'; binding: string; artifact?: string } | undefined;
  /** Run ids, oldest first (ids sort by time). */
  runs(): string[];
  /** Artifact names of a run (for Tab completion of `/show`). */
  artifacts?(run: string): string[];
  /** git's user.name: the approver's name by default (shown on the approval screen, `/as` changes it). */
  approver?(): string | undefined;
  /** The run as the approval screen shows it (already neutralised, shownRun) and the accepted risks in force. */
  approval(run: string): { run: RunView<Neutral>; acceptedRisks: string[] } | undefined;
  /**
   * After a command that may have completed the run: the end of the run (ADR-0020) — the two exact git commands, and
   * at a terminal (`choose` given) the local merge offered as a choice whose default does nothing. A run that is not
   * completed: nothing.
   */
  end?(run: string, choose?: (m: ChoiceModel) => Promise<number>): Promise<number>;
  /**
   * The first-run flow (ai-setup.ts, ADR-0022): `needed` while no AI assistant can run; `run` goes through it with the
   * console's own choice question. Offered after the header, and instead of "Start this run?" while it is needed.
   */
  setup?: { needed(): boolean; run(choose: (m: ChoiceModel) => Promise<number>): Promise<number> };
}
/** Where the approval screen is drawn when the caller gives no terminal facts: no colour, UTF-8, 80 columns. */
const PLAIN: Caps = { interactive: false, cursor: false, colorDepth: 0, charset: 'utf8', theme: 'dark', motion: false, plain: false, columns: 80, rows: 24 };

/**
 * Lines from readline for `ask`. In a terminal, lines typed BEFORE a prompt (type-ahead during a long /run) are
 * discarded with a notice: an approval must be answered after it is shown (Codex console review HIGH 3). Piped input
 * (scripts, tests) has no one watching and is kept, like `taskquoin approve --expect` in a script.
 */
export function lineReader(src: { on(ev: 'line', fn: (l: string) => void): unknown; on(ev: 'close', fn: () => void): unknown }, write: (s: string) => void, o: { discardTypeAhead: boolean; showPrompt?: (q: string) => void }) {
  const queue: string[] = []; let waiting: ((l: string | undefined) => void) | undefined; let closed = false;
  src.on('line', (l) => { if (waiting) { const w = waiting; waiting = undefined; w(l); } else queue.push(l); });
  src.on('close', () => { closed = true; if (waiting) { const w = waiting; waiting = undefined; w(undefined); } });
  const discard = (): void => { if (o.discardTypeAhead && queue.length) { write(tn('console.typeAhead', queue.length) + '\n'); queue.length = 0; } };
  return {
    /** Before a question that is not asked through `ask` (a choice): the lines typed ahead are dropped the same way. */
    discard,
    ask(question: string): Promise<string | undefined> {
      discard();
      (o.showPrompt ?? write)(question);
      if (queue.length) return Promise.resolve(queue.shift());
      if (closed) return Promise.resolve(undefined);
      return new Promise((res) => { waiting = res; });
    },
  };
}

/**
 * While another program owns the terminal (the /upgrade installer, stdio inherited): the console's readline is paused
 * and raw mode is off, so Ctrl+C reaches that program as a signal — in raw mode it was a keypress the installer never
 * saw. The console ignores that SIGINT itself (it would end the session); both are restored afterwards, even on failure.
 */
export async function withTerminalReleased<T>(o: {
  rl: { pause(): unknown; resume(): unknown };
  stdin: { isTTY?: boolean; isRaw?: boolean; setRawMode?(raw: boolean): unknown };
  signals: { on(ev: 'SIGINT', fn: () => void): unknown; off(ev: 'SIGINT', fn: () => void): unknown };
}, f: () => Promise<T>): Promise<T> {
  const tty = !!o.stdin.isTTY && typeof o.stdin.setRawMode === 'function';
  const wasRaw = !!o.stdin.isRaw;
  const ignore = () => {};
  o.rl.pause();
  if (tty) o.stdin.setRawMode!(false);
  o.signals.on('SIGINT', ignore);
  try { return await f(); } finally {
    o.signals.off('SIGINT', ignore);
    if (tty) o.stdin.setRawMode!(wasRaw);
    o.rl.resume();
  }
}

type DocKey = Extract<MessageKey, `console.doc.${string}`>;
type Category = 'run' | 'review' | 'diagnose' | 'console';
const CATEGORIES: readonly Category[] = ['run', 'review', 'diagnose', 'console'];
/** Single source for /help, Tab completion and the "/" menu: [command, arguments key, description key, category] (names are not translated). */
const COMMAND_TABLE: readonly [string, DocKey | '', DocKey, Category][] = [
  ['/run', 'console.doc.run.args', 'console.doc.run', 'run'],
  ['/runs', '', 'console.doc.runs', 'run'],
  ['/use', '', 'console.doc.use', 'run'],
  ['/status', '', 'console.doc.status', 'run'],
  ['/resume', '', 'console.doc.resume', 'run'],
  ['/plan', '', 'console.doc.plan', 'review'],
  ['/diff', '', 'console.doc.diff', 'review'],
  ['/show', 'console.doc.show.args', 'console.doc.show', 'review'],
  ['/approve', '', 'console.doc.approveReading', 'review'],
  ['/as', 'console.doc.as.args', 'console.doc.as', 'review'],
  ['/dashboard', '', 'console.doc.dashboard', 'review'],
  ['/agent', 'console.doc.agent.args', 'console.doc.agent', 'review'],
  ['/agents', '', 'console.doc.agents', 'diagnose'],
  ['/doctor', '', 'console.doc.doctor', 'diagnose'],
  ['/skills', '', 'console.doc.skills', 'diagnose'],
  ['/upgrade', 'console.doc.upgrade.args', 'console.doc.upgrade', 'diagnose'],
  ['/help', '', 'console.doc.help', 'console'],
  ['/quit', '', 'console.doc.quit', 'console'],
];
const BARE_ARGS: Record<string, string> = { '/use': '<run>', '/approve': '[plan|commit]' };
/** [command, arguments, description] in the current language. Computed at call time: nothing translated at module load. */
export function commandDocs(): readonly [string, string, string][] {
  return COMMAND_TABLE.map(([c, a, d]) => [c, a ? t(a) : (BARE_ARGS[c] ?? ''), t(d)] as [string, string, string]);
}
const usage = (c: string, a: string) => (a ? `${c} ${a}` : c);
const docLines = () => alignColumns(commandDocs().map(([c, a, d]) => [usage(c, a), d] as const));
export function consoleHelp(): string {
  return t('console.help.title') + '\n' + docLines().map(l => `  ${l}`).join('\n') + '\n' + t('console.help.footer');
}

/** `s` cut to at most `cols` display columns, ending with an ellipsis when something was cut. */
function fitWidth(s: string, cols: number): string {
  if (displayWidth(s) <= cols) return s;
  let out = '';
  for (const ch of s) { if (displayWidth(out + ch) > cols - 1) break; out += ch; }
  return out + '…';
}

/** Commands that take an argument: choosing one in the menu inserts it with a space, ready for the argument. */
const TAKES_ARGUMENT: ReadonlySet<string> = new Set(['/run', '/use', '/show', '/help', '/upgrade', '/as']);
/** What the menu inserts for a chosen command (it never runs it: a second Enter does). */
export const menuInsertion = (command: string): string => (TAKES_ARGUMENT.has(command) ? command + ' ' : command);

export interface SlashMenuOptions {
  /** The command the arrows chose, if it is still listed. */
  selected?: string;
  /** The terminal's rows: under 24, a window of 8 commands around the choice, with the real number of hidden ones. */
  rows?: number;
  /** The line that says the keys, in words (only where the arrows work). */
  keys?: boolean;
  charset?: 'utf8' | 'ascii';
}
export interface SlashMenuView { lines: string[]; /** The listed commands, in order (what the arrows walk). */ commands: string[]; /** Index in `lines` of the chosen command, or -1. */ at: number }
const MENU_WINDOW = 8;

/**
 * The "/" menu for what is typed so far: matching commands grouped under their category title, each with its
 * description, while no argument is typed. Every line fits `columns` (the description is cut first). The chosen
 * command is marked by a glyph in the first column (the painting adds bold and the selection background).
 */
export function slashMenuView(line: string, columns = 80, o: SlashMenuOptions = {}): SlashMenuView {
  if (!line.startsWith('/') || line.includes(' ')) return { lines: [], commands: [], at: -1 };
  const utf8 = o.charset !== 'ascii';
  const rows = docLines();
  const listed = COMMAND_TABLE.map((e, i) => ({ command: e[0], cat: e[3], row: rows[i]! })).filter(e => e.command.startsWith(line))
    .sort((a, b) => CATEGORIES.indexOf(a.cat) - CATEGORIES.indexOf(b.cat));
  const commands = listed.map(e => e.command);
  if (!commands.length) return { lines: [], commands, at: -1 };
  const chosen = o.selected === undefined ? -1 : commands.indexOf(o.selected);
  let from = 0, to = listed.length;
  if ((o.rows ?? 24) < 24 && listed.length > MENU_WINDOW) {
    from = Math.max(0, Math.min((chosen < 0 ? 0 : chosen) - Math.floor(MENU_WINDOW / 2), listed.length - MENU_WINDOW));
    to = from + MENU_WINDOW;
  }
  const lines: string[] = []; let at = -1; let cat: Category | undefined;
  for (let i = from; i < to; i++) {
    const e = listed[i]!;
    if (e.cat !== cat) { cat = e.cat; lines.push(fitWidth(t(`console.cat.${cat}`), columns)); }
    if (i === chosen) at = lines.length;
    lines.push(fitWidth((i === chosen ? (utf8 ? '▸ ' : '> ') : '  ') + e.row, columns));
  }
  const hidden = listed.length - (to - from);
  if (hidden > 0) lines.push(fitWidth('  ' + t('console.menu.more', { n: hidden }), columns));
  if (o.keys) lines.push(fitWidth('  ' + t(utf8 ? 'console.menu.keys' : 'console.menu.keysAscii'), columns));
  return { lines, commands, at };
}
export const slashMenu = (line: string, columns = 80): string[] => slashMenuView(line, columns).lines;

/**
 * Terminal escapes that draw `items` under the input line and put the cursor back (relative moves: correct even when
 * the screen scrolls); always clears what was drawn before, so an empty list just erases the menu. Only where the
 * cursor may move (`consoleSurface(caps).menu`); the items are muted through the caps, so no colour without colour.
 * `selected` is the index of the chosen item: bold on the selection background (its glyph is already in the text).
 */
export function drawSlashMenu(o: { promptWidth: number; line: string; cursor: number; items: string[]; caps: Caps; selected?: number }): string {
  return drawBelow({ ...o, lines: paintMenu(o.items, o.selected, o.caps) });
}
/** The menu's lines painted: muted, the chosen one bold on the selection background. */
export const paintMenu = (items: readonly string[], chosen: number | undefined, caps: Caps): string[] =>
  items.map((l, i) => (i === chosen ? selected(bold(l, caps), caps) : paint('muted', l, caps)));
/** The same move for lines that are already painted (the menu, or the key bar): erase below the input, draw, put the cursor back. */
export function drawBelow(o: { promptWidth: number; line: string; cursor: number; lines: readonly string[] }): string {
  let s = `\x1b[${o.promptWidth + displayWidth(o.line) + 1}G\x1b[J`;
  if (o.lines.length) s += '\n' + o.lines.join('\n') + `\x1b[${o.lines.length}A`;
  return s + `\x1b[${o.promptWidth + displayWidth(o.line.slice(0, o.cursor)) + 1}G`;
}

/**
 * The arrow-key state of the "/" menu. Pure: `menuKey` says what a key does while a prompt waits.
 * - the menu opens only by TYPING (a character, a backspace), never by recalling a history line: a recalled `/runs`
 *   must not steal the arrows from the history;
 * - the arrows choose only while it is open; Enter or Tab on a chosen command INSERTS it and never runs it;
 * - Esc closes it until the line is emptied or sent; the arrows are the history again.
 */
export interface MenuState { open: boolean; closed: boolean; selected?: string }
export const menuStart = (): MenuState => ({ open: false, closed: false });
export type MenuAction = { kind: 'pass' } | { kind: 'redraw' } | { kind: 'insert'; text: string };
export function menuKey(s: MenuState, key: 'up' | 'down' | 'enter' | 'tab' | 'esc', commands: readonly string[]): { state: MenuState; action: MenuAction } {
  const shown = s.open && !s.closed && commands.length > 0;
  if (!shown) return { state: s, action: { kind: 'pass' } };
  const at = s.selected === undefined ? -1 : commands.indexOf(s.selected);
  switch (key) {
    case 'down': return { state: { ...s, selected: commands[(at + 1) % commands.length]! }, action: { kind: 'redraw' } };
    case 'up': return { state: { ...s, selected: commands[at < 0 ? commands.length - 1 : (at + commands.length - 1) % commands.length]! }, action: { kind: 'redraw' } };
    case 'esc': return { state: { open: false, closed: true }, action: { kind: 'redraw' } };
    default:
      if (at < 0) return { state: s, action: { kind: 'pass' } };
      return { state: { open: false, closed: true }, action: { kind: 'insert', text: menuInsertion(commands[at]!) } };
  }
}
/** After a key readline handled: typing opens the menu (unless Esc closed it for this line), an empty line resets it, a history move hides it. */
export function menuAfter(s: MenuState, line: string, typed: boolean, commands: readonly string[]): MenuState {
  if (line === '') return menuStart();
  if (!typed) return { open: false, closed: s.closed };
  const open = !s.closed && line.startsWith('/') && !line.includes(' ');
  return { open, closed: s.closed, ...(open && s.selected !== undefined && commands.includes(s.selected) ? { selected: s.selected } : {}) };
}

/**
 * What the console draws besides its lines, decided from the caps alone (AC-2, ADR-0019): the live "/" menu moves the
 * cursor, so it needs a terminal that allows it (both ends a TTY, not `TERM=dumb`) and not plain mode; an error line is
 * red only when the caps have colour (never with `NO_COLOR`, `TERM=dumb` or a pipe) and stderr is a terminal too.
 */
export function consoleSurface(caps: Caps, stderrTTY: boolean): { menu: boolean; error(s: string): string } {
  return { menu: caps.cursor && !caps.plain, error: (s) => (stderrTTY ? paint('red', s, caps) : s) };
}

/** Edit distance (Levenshtein). */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
/** The known command closest to `name` (with or without the leading `/`), if within 2 edits. */
export function suggestCommand(name: string): string | undefined {
  const bare = name.replace(/^\//, '').toLowerCase();
  let best: string | undefined; let bestD = 3;
  for (const [c] of COMMAND_TABLE) { const d = distance(bare, c.slice(1)); if (d < bestD) { best = c; bestD = d; } }
  return best;
}

/** "unknown command /x — did you mean /y?" (the typed name is neutralised: it came from outside). */
function unknownCommand(name: string): string {
  const s = suggestCommand(name);
  return s ? t('console.unknownCommandDid', { name: nz(name), suggestion: s }) : t('console.unknownCommand', { name: nz(name) });
}
/** `taskquoin [ab12cd ◆ commit] › `: the current run and, with ◆, the approval it waits for (glyph + word). Plain text: its width is its display width. */
export const promptFor = (current?: string, waiting?: 'plan' | 'commit') =>
  current ? `taskquoin [${nz(current.slice(-6))}${waiting ? ` ◆ ${waiting}` : ''}] › ` : 'taskquoin › ';

export const CONSOLE_COMMANDS = COMMAND_TABLE.map(([c]) => c);
export interface CompletionContext { runs: string[]; artifacts: string[]; pendingGate?: 'plan' | 'commit' }
/**
 * readline completer: `/ap` → `/approve `; then contextual: `/use <run>`, `/show <artifact>` (current run),
 * `/approve <gate>` (only the gate really pending), `/help <command>`. Free text gets no completion.
 */
export function completeCommand(line: string, ctx: CompletionContext = { runs: [], artifacts: [] }): [string[], string] {
  if (!line.startsWith('/')) return [[], line];
  const sp = line.indexOf(' ');
  if (sp < 0) return [CONSOLE_COMMANDS.filter(c => c.startsWith(line)).map(c => c + ' '), line];
  const cmd = line.slice(0, sp); const rest = line.slice(sp + 1);
  if (rest.includes(' ')) return [[], line];
  const pool = cmd === '/use' ? ctx.runs : cmd === '/show' ? ctx.artifacts : cmd === '/approve' ? (ctx.pendingGate ? [ctx.pendingGate] : [])
    : cmd === '/help' ? CONSOLE_COMMANDS.map(c => c.slice(1)) : [];
  return [pool.filter(v => v.startsWith(rest)), rest];
}

// ── banner ───────────────────────────────────────────────────────────────────────────────────────────────────────
export type { SquadMember };

/**
 * The squad as it really is: every agent with its gate verdict (a judge's provider shown), then Taskquoin's own
 * sandboxed Verify as the tester. A refusal shows its short reason (the text before " — ").
 * The projection is raw and shared with doctor (isReady); shownSquad says it in the user's language and neutralises
 * what came from config, gates or skill files — never a translated message.
 */
export function squadOf(agents: Record<string, { runtime: string; provider?: string; model?: string }>,
  gateOf: (id: string) => GateVerdict, testerReady: boolean | 'tests-failed' | 'tests-untried'): SquadMember<Neutral>[] {
  return shownSquad(projectSquad(agents, gateOf, testerReady)).view;
}
/** The V2 home screen as one string (the lines of `renderHome`). */
export function renderBanner(model: HomeModel, caps: Caps): string {
  return renderHome(model, caps).join('\n');
}

/**
 * Reveals the logo rows left to right, in place, in at most 0.9 s (cursor hidden, always shown again). `rows` are the
 * finished lines: every frame keeps each escape and shows only the first columns' characters, so the last frame IS the
 * static logo and a frame never leaves a colour open.
 */
const ESCAPE = /(\x1b\[[0-9;]*[A-Za-z])/;
export function logoFrames(rows: readonly string[], steps = 16): string[] {
  const width = Math.max(...rows.map(displayWidth));
  const reveal = (row: string, shown: number): string => {
    let seen = 0;
    return row.split(ESCAPE).map((part) => {
      if (ESCAPE.test(part)) return part;
      return [...part].map((ch) => (seen++ < shown ? ch : ' ')).join('');
    }).join('');
  };
  const frames: string[] = [];
  for (let k = 1; k <= steps; k++) frames.push(rows.map((r) => reveal(r, Math.round((width * k) / steps))).join('\n'));
  return frames;
}
export async function animateLogo(write: (s: string) => void, sleep: (ms: number) => Promise<void>, rows: readonly string[]): Promise<void> {
  const frames = logoFrames(rows); const height = rows.length;
  write('\x1b[?25l');
  try {
    for (let i = 0; i < frames.length; i++) {
      write((i ? `\x1b[${height - 1}A\r` : '') + frames[i]);
      await sleep(i < frames.length - 1 ? 45 : 0);
    }
    write('\n');
  } finally { write('\x1b[?25h'); }
}

/** What `/approve` accepts at its prompt, like `taskquoin approve --expect`: spaces anywhere and upper case are forgiven, then 12 to 64 hex characters that begin the pending hash. */
export function matchesBinding(typed: string, binding: string): string | undefined {
  const hash = typed.replace(/\s+/g, '').toLowerCase();
  return /^[0-9a-f]{12,64}$/.test(hash) && binding.toLowerCase().startsWith(hash) ? hash : undefined;
}

/**
 * The key bar under the prompt: what to type next, the waiting approval first. When it is narrow the labels go before
 * the keys; if the keys alone are still too wide, the least useful entries go — never /help nor /quit, the last two.
 */
export function consoleKeyBar(waiting: { gate: 'plan' | 'commit' } | undefined, caps: Caps): string {
  const keys = barKeys('console', caps, waiting?.gate ?? 'idle');
  const bare = () => keys.reduce((w, [k]) => w + 1 + displayWidth(k), 0);
  while (keys.length > 2 && bare() > caps.columns) keys.splice(keys.length - 3, 1);
  return renderFooter(keys, '', caps);
}

export interface ConsoleStart {
  /** `taskquoin "<request>"`: asked first, behind the "Start this run?" question (whose default starts nothing). */
  request?: string;
  /** The first-run flow just ran in this process (`taskquoin` with no config): not offered again at start, only before a run. */
  setupDone?: boolean;
}

export async function runConsole(io: ConsoleIO, cmd: ConsoleCommands, banner?: string, caps: Caps = PLAIN, start: ConsoleStart = {}): Promise<number> {
  let current: string | undefined;
  const shown = new Map<string, Map<string, ReadRecord>>();
  // artifacts read TO THE END in the reader, per run, this session (✔), with the pending hash each was bound to
  const readEnd = new Map<string, Map<string, ReadMark>>();
  const shownNames = (r: string): Set<string> => new Set(
    [...(shown.get(r) ?? [])].filter(([name, record]) => !cmd.artifactSha || cmd.artifactSha(r, name) === record.sha).map(([name]) => name),
  );
  const recordShown = (r: string, name: string, sha: string): void => {
    const records = shown.get(r) ?? new Map<string, ReadRecord>();
    records.set(name, { name, sha, state: 'displayed' });
    shown.set(r, records);
  };
  const markFor = (r: string, artifact: string): ReadMark | undefined => {
    const sha = cmd.artifactSha?.(r, artifact);
    return readEnd.get(r)?.get(sha ?? artifact);
  };
  const readNames = (r: string): Set<string> => new Set(
    [...(readEnd.get(r)?.values() ?? [])].filter((m) => markFor(r, m.name) === m).map((m) => m.name),
  );
  let approver: string | undefined;
  let fromGit = false; // the approver is git's user.name (shown as such, /as changes it)
  let failed = false; // exit code of the session: 1 if any command or approval failed (scripts must see it)
  const setCurrent = (r: string | undefined) => { current = r; io.setCurrent?.(r); };
  const fail = (msg: string) => { failed = true; io.err(msg); };
  const track = (code: number) => { if (code !== 0) failed = true; };
  const exit = () => (failed ? 1 : 0);
  /** A line that answered a typed question without naming an option: read next, as if typed at the prompt (nothing is swallowed). */
  let carry: string | undefined;

  /**
   * A choice question. With the arrows where the terminal allows (`io.choose`), else typed (`[1-2, Enter = 1]`). The
   * answer stays on screen as one line. Neither default does anything: see ChoiceModel.
   */
  const choose = async (m: ChoiceModel): Promise<number> => {
    let index: number;
    if (io.choose) index = await io.choose(m);
    else {
      const typed = choiceTyped(m, caps);
      for (const l of typed.lines) io.out(l);
      const line = await io.ask(typed.prompt);
      const a = choiceAnswer(m, line);
      if (a === undefined) carry = line;
      index = a ?? m.cancel;
    }
    io.out(choiceSummary(m, index, caps));
    return index;
  };
  /** A run that completed: the two git commands; at a terminal, the local merge offered (a script is never asked). */
  const ended = async (r: string): Promise<void> => { if (cmd.end) track(await cmd.end(r, io.terminal ? choose : undefined)); };
  const diffOf = (r: string): string | undefined => (cmd.artifacts?.(r) ?? []).filter(a => /^diff-\d+$/.test(a)).sort((a, b) => Number(a.slice(5)) - Number(b.slice(5))).at(-1);
  const show = async (r: string, artifact: string | undefined): Promise<void> => {
    const sha = artifact && cmd.artifactSha?.(r, artifact);
    const code = await cmd.show(r, artifact); track(code);
    if (code === 0 && artifact && (!cmd.artifactSha || (sha && cmd.artifactSha(r, artifact) === sha))) {
      recordShown(r, artifact, sha || '');
    }
  };
  const canView = (): boolean => !!cmd.view && !!io.terminal && !!cmd.canView?.();
  /**
   * `/plan`, `/diff`: the reader in its own process, then one line that says what was read. Where it cannot open
   * (a script, TERM=dumb, plain mode, a terminal under 40 × 12) the plain text is printed, with a line that says so.
   * Returns 'approve' when the human pressed `p` there: the caller opens the form (the key never approves).
   */
  const reading = async (r: string, what: Reading): Promise<'approve' | undefined> => {
    if (!canView()) {
      const artifact = what === 'plan' ? 'plan' : diffOf(r);
      if (!artifact || !(cmd.artifacts?.(r) ?? [artifact]).includes(artifact)) { fail(what === 'diff' ? t('reading.noDiff') : t('reading.nothing', { what })); return undefined; }
      io.out(t('reading.fallback', { artifact: nz(artifact) }));
      await show(r, artifact);
      return undefined;
    }
    io.out(t('reading.opening', { what })); // the reader takes about a second to draw
    const o = await cmd.view!(r, what);
    if (!o.result) { failed = true; if (o.code === 0 || o.code === 127) io.err(t('reading.noResult')); return undefined; }
    track(o.code);
    const res = o.result;
    if (res.shown) recordShown(r, res.artifact, res.hash);
    else if (res.readToEnd && res.binding) {
      const records = readEnd.get(r) ?? new Map<string, ReadMark>();
      records.set(cmd.artifactSha ? res.hash : res.artifact, { name: res.artifact, sha: res.hash, binding: res.binding, state: 'read' });
      readEnd.set(r, records);
    }
    io.out(readLine(res, caps));
    return res.next;
  };
  /** A typed line whose Enter came by itself; a paste that carried its Enter submits nothing and is asked again (3 times at most). */
  const askAlone = async (question: string): Promise<{ text: string | undefined } | 'burst'> => {
    for (let bursts = 0; ; ) {
      const a = io.askWord ? await io.askWord(question) : { text: await io.ask(question), alone: true };
      if (a.text === undefined || a.alone || a.text.trim() === '') return { text: a.text };
      if (++bursts >= 3) return 'burst';
      io.out(t('reading.word.enterAlone'));
    }
  };

  /** `/approve [plan|commit]`: the form of the waiting gate. True once `approve` accepted it; 'eof' when the input ended. */
  const approveFlow = async (r: string, args: string[]): Promise<boolean | 'eof'> => {
    const asked = args[0];
    if (args.length > 1 || (asked !== undefined && asked !== 'plan' && asked !== 'commit')) { fail(t('console.usage.approve')); return false; }
    const first = cmd.pending(r);
    const gate = asked ?? first?.gate; // no argument: the gate that waits (there is never more than one)
    if (!first || !gate) { fail(asked ? t('console.notWaiting', { run: r, gate: asked }) : t('console.nothingWaiting', { run: nz(r) })); return false; }
    if (first.gate !== gate) { fail(t('console.notWaitingWaits', { run: r, gate, waits: first.gate })); return false; }
    // The name FIRST, so the last thing typed before approving is the hash. It is git's user.name when there is one
    // (shown on the screen, /as changes it), else asked; a `/…` line is never a name (HIGH 1).
    if (!approver) { const g = cmd.approver?.()?.trim(); if (g) { approver = g; fromGit = true; } }
    while (!approver) {
      const n = (await io.ask(t('console.askName')))?.trim();
      if (n === undefined) return 'eof';
      if (n.startsWith('/')) { fail(t('console.cancelledCommand')); return false; }
      if (n) { approver = n; fromGit = false; }
    }
    const viaConsole = `${approver} (via taskquoin console)`;
    const body = (binding: string): boolean => {
      const view = cmd.approval(r);
      if (!view) return false;
      io.out(renderApproval({ run: view.run, gate, binding, read: readNames(r), shown: shownNames(r), reader: canView(), acceptedRisks: view.acceptedRisks, approver: approver! }, caps).join('\n'));
      if (fromGit) io.out(t('console.approverFromGit', { name: nz(approver!) }));
      return true;
    };
    if (canView()) {
      // Approve by reading (ADR-0020): read to the end in the reader, then the choice (plan) or the code word (commit).
      const artifact = (): string | undefined => first.artifact ?? (gate === 'plan' ? 'plan' : diffOf(r));
      const outcome = await approveByReading({
        gate, pending: () => cmd.pending(r),
        mark: () => { const a = artifact(); return a ? markFor(r, a) : undefined; },
        read: async () => { await reading(r, gate === 'plan' ? 'plan' : 'diff'); },
        choose, ...(io.confirm ? { confirm: async (m) => { const i = await io.confirm!(m); io.out(choiceSummary(m, i, caps)); return i; } } : {}),
        askWord: io.askWord ?? (async (q) => ({ text: await io.ask(q), alone: true })),
        form: (binding) => { body(binding); },
        out: (l) => io.out(l), fail,
        approve: async (expect, mark) => { const code = await cmd.approve(r, gate, expect, viaConsole, mark); track(code); return code; },
      });
      if (outcome === 'approved') await ended(r);
      return outcome === 'eof' ? 'eof' : outcome === 'approved';
    }
    const p = cmd.pending(r); // re-read right before showing it: what is shown is what can be approved
    if (!p || p.gate !== gate) { fail(t('console.notWaitingAnymore', { run: r, gate })); return false; }
    // No reader here (a script, TERM=dumb, plain mode, a small terminal): the fingerprint is typed, as with --expect.
    // The screen shows the binding recorded in the run (the plan's hash, the reviewed tree). The working tree, the
    // branch and the hash are checked by `approve` itself, as for `taskquoin approve`: no console-only logic (ADR-0015 §1).
    const name = p.artifact ?? (gate === 'plan' ? 'plan' : diffOf(r));
    const displaySha = name && cmd.artifactSha?.(r, name);
    if (cmd.artifactSha) {
      if (!name || !displaySha) { fail(t('reading.nothing', { what: gate === 'plan' ? 'plan' : 'diff' })); return false; }
      if (!shownNames(r).has(name)) await show(r, name);
      if (shown.get(r)?.get(name)?.sha !== displaySha) { fail(t(gate === 'plan' ? 'reading.changed.plan' : 'reading.changed.commit')); return false; }
    }
    const short = p.binding.slice(0, 12);
    if (!body(p.binding)) { fail(t('console.notWaitingAnymore', { run: r, gate })); return false; }
    // The fingerprint alone on its line, no indent, no punctuation: a double click selects it. Pasting it is allowed.
    io.out(t('console.fingerprint.intro'));
    io.out(nz(short));
    const answer = await askAlone(t('console.fingerprint.prompt'));
    if (answer === 'burst') { fail(t('reading.word.burstRefused')); return false; }
    const typed = answer.text?.trim();
    if (!typed) { io.out(t('console.cancelled')); return false; }
    const hash = matchesBinding(typed, p.binding);
    if (!hash) { fail(t('console.hashMismatch')); return false; }
    // What was shown is what is approved: the pending binding is read again after the last keystroke (AC-6).
    const now = cmd.pending(r);
    if (!now || now.gate !== gate) { fail(t('console.notWaitingAnymore', { run: r, gate })); return false; }
    if (now.binding !== p.binding || (name && displaySha && cmd.artifactSha?.(r, name) !== displaySha)) { fail(t(gate === 'commit' ? 'console.treeChanged' : 'console.planChanged')); return false; }
    const displayed: ReadRecord | undefined = name && displaySha ? { name, sha: displaySha, binding: p.binding, state: 'displayed' } : undefined;
    const code = await cmd.approve(r, gate, hash, viaConsole, displayed); track(code);
    if (code === 0) await ended(r);
    return code === 0;
  };

  /**
   * After a run stopped at a gate, at a terminal: read, open the approval form, or later. The choice only routes: the
   * form still needs the artifact read to the end and its own gesture, so no key approves. Not asked of a script (piped input).
   */
  const gateQuestion = async (r: string): Promise<'eof' | undefined> => {
    if (!io.terminal) return undefined;
    let initial = 0;
    for (;;) {
      const p = cmd.pending(r);
      if (!p) return undefined;
      const m: ChoiceModel = { question: t(p.gate === 'plan' ? 'console.gate.planReady' : 'console.gate.commitReady'),
        options: [t(p.gate === 'plan' ? 'console.gate.readPlan' : 'console.gate.readDiff'), t('console.gate.approve'), t('console.gate.later')], initial, cancel: 2 };
      const pick = await choose(m);
      // `p` in the reader asks for the form, like the second option: the key opens it, it never approves
      if (pick === 0) { if ((await reading(r, p.gate === 'plan' ? 'plan' : 'diff')) !== 'approve') { initial = 1; continue; } }
      else if (pick !== 1) return undefined;
      const ok = await approveFlow(r, []);
      if (ok === 'eof') return 'eof';
      if (!ok) return undefined; // refused or cancelled: back to the prompt, whose key bar still names /approve
      initial = 0;
    }
  };
  const startRun = async (request: string): Promise<'eof' | undefined> => {
    setCurrent(undefined); // never fall back silently to the previously selected run (Codex console review HIGH 2)
    const r = await cmd.run(request); track(r.code);
    if (r.runId) { setCurrent(r.runId); io.out(t('console.currentRun', { run: r.runId })); return gateQuestion(r.runId); }
    io.out(t('console.noCurrentRun'));
    return undefined;
  };

  /** « Set one up now? » (Yes… opens the flow, Esc is Later); true when an AI assistant can run afterwards. */
  const offerSetup = async (): Promise<boolean> => {
    if ((await choose({ question: t('setup.ask'), options: [t('setup.ask.yes'), t('setup.later.option')], initial: 0, cancel: 1 })) !== 0) return false;
    track(await cmd.setup!.run(choose));
    return !cmd.setup!.needed();
  };

  if (banner) io.out(banner);
  if (cmd.setup?.needed() && !start.setupDone) await offerSetup();
  io.out(t('console.welcome'));
  if (start.request?.trim()) { carry = start.request.trim(); io.out(promptFor() + nz(carry)); }
  for (;;) {
    let line: string | undefined;
    if (carry !== undefined) { line = carry; carry = undefined; }
    else {
      const waiting = current ? cmd.pending(current) : undefined;
      line = await io.ask(promptFor(current, waiting?.gate), { bar: consoleKeyBar(waiting ? { gate: waiting.gate } : undefined, caps) });
    }
    if (line === undefined) return exit();
    let text = line.trim();
    if (!text) continue;
    // A CLI line typed in the console (`taskquoin show <run> plan`), or a read-only command without its slash, is
    // run as the console command; a run id right after the command selects that run. /run always needs its slash;
    // `approve` alone opens the form (the fingerprint is still typed there).
    const cli = /^taskquoin\s+(\S+)(.*)$/.exec(text) ?? (/^(show|status|runs|use|agents|doctor|skills|help|dashboard)\b(.*)$/.exec(text)) ?? (/^(approve)((?:\s+(?:plan|commit))?)$/.exec(text));
    if (cli && commandDocs().some(([c]) => c === '/' + cli[1])) {
      const args = cli[2].trim().split(/\s+/).filter(Boolean).filter((a, i, all) => !a.startsWith('--') && !all[i - 1]?.startsWith('--'));
      if (args[0] && cli[1] !== 'use' && cmd.runs().includes(args[0])) setCurrent(args.shift()!);
      text = `/${cli[1]}${args.length ? ' ' + args.join(' ') : ''}`;
      io.out(t('console.asCommand', { command: nz(text) }));
    }
    if (!text.startsWith('/')) {
      // Free text is a request: it starts a run only after a question whose default is No (Enter alone starts nothing),
      // and never while no AI assistant can run (the setup is offered instead).
      if (cmd.setup?.needed() && !(await offerSetup())) continue;
      const pick = await choose({ question: t('console.startRun'), options: [t('choice.no'), t('choice.yes')], initial: 0, cancel: 0 });
      if (pick === 1 && (await startRun(text)) === 'eof') return exit();
      continue;
    }
    const [name, ...rest] = text.slice(1).split(/\s+/); const arg = text.slice(1 + name.length).trim();
    const needRun = (): string | undefined => { if (!current) fail(t('console.noRun')); return current; };
    switch (name) {
      case 'quit': case 'exit': return exit();
      case 'help': {
        if (!arg) { io.out(consoleHelp()); break; }
        const row = commandDocs().find(([c]) => c === '/' + arg.replace(/^\//, ''));
        if (!row) { fail(unknownCommand(arg.replace(/^\//, ''))); break; }
        io.out(usage(row[0], row[1])); io.out('  ' + row[2]); break;
      }
      case 'run': {
        if (!arg) { fail(t('console.usage.run')); break; }
        if (cmd.setup?.needed() && !(await offerSetup())) break;
        if ((await startRun(arg)) === 'eof') return exit();
        break;
      }
      case 'runs': track(await cmd.status()); break;
      case 'use': {
        if (!cmd.runs().includes(arg)) { fail(t('console.unknownRun', { run: arg ? nz(arg) : t('console.empty') })); break; }
        setCurrent(arg); io.out(t('console.currentRun', { run: nz(arg) })); break;
      }
      case 'status': { const r = needRun(); if (r) track(await cmd.status(r)); break; }
      case 'show': { const r = needRun(); if (r) await show(r, rest[0]); break; }
      case 'plan': case 'diff': {
        const r = needRun(); if (!r) break;
        if ((await reading(r, name)) !== 'approve') break;
        const ok = await approveFlow(r, []);
        if (ok === 'eof' || (ok && (await gateQuestion(r)) === 'eof')) return exit();
        break;
      }
      case 'resume': {
        const r = needRun(); if (!r) break;
        const code = await cmd.resume(r); track(code);
        if (code === 0) await ended(r);
        if (code === 0 && (await gateQuestion(r)) === 'eof') return exit();
        break;
      }
      case 'dashboard': await cmd.dashboard(current); break; // the screen's own refusal is not a failed command
      case 'agent': {
        if (rest.length !== 1) { fail(t('console.agent.usage')); break; }
        const r = needRun(); if (!r) break;
        if (!io.terminal || !cmd.canView?.()) { fail(t('console.agent.needsTerminal')); break; }
        track(await cmd.agent(r, rest[0]!));
        break;
      }
      case 'agents': track(await cmd.agents()); break;
      case 'doctor': track(await cmd.doctor()); break;
      case 'skills': track(await cmd.skills()); break;
      case 'upgrade': track(await cmd.upgrade(arg, io.ask)); break;
      case 'as': {
        // The approver's name for this session: a label recorded with the approval, not an identity check.
        if (!arg) { io.out(approver ? t('console.approverIs', { name: nz(approver) }) : t('console.approverNone')); break; }
        approver = arg; fromGit = false; io.out(t('console.approverIs', { name: nz(approver) })); break;
      }
      case 'approve': {
        const r = needRun(); if (!r) break;
        const ok = await approveFlow(r, rest);
        if (ok === 'eof' || (ok && (await gateQuestion(r)) === 'eof')) return exit();
        break;
      }
      default: fail(unknownCommand(name));
    }
  }
}
