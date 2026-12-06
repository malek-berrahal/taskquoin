/**
 * PROVES (fakes for the probe, the installer, the sign-in, the config and the check): the first-run flow's steps come
 * in order (choice, install with consent, sign-in, config, check, ready); the choice starts on the installed tool, else
 * Claude; « bientôt » and « Je ne sais pas » say why and ask again; Esc is « Plus tard » at every step and changes
 * nothing; the install's first option is « Plus tard » (installing changes the machine) and its command is the one run;
 * an npm failure shows npm's last 5 lines neutralised and one plain sentence, and stops; a sign-in that still fails
 * gives the command for later and the flow goes on; a missing sandbox gives its command, then checks again;
 * ChatGPT / Codex installs and signs in OpenCode, then Codex.
 * renderStep: the figurines with their bubbles (sleeping, then thinking; working moves; the ready bob), the text faces
 * without pixel art or under 30 rows, one sentence under 60 columns and in plain mode; every line within the width, no
 * escape without colour; plain mode says one sentence per change and draws no frame.
 * DOES NOT PROVE: the real installer, sign-in and gates (the PTY test and the smoke test do).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiSetup, needsSetup, nextStep, renderStep, squadSentence, WAKE_FRAMES, type Facts, type SetupIO, type StepView } from '../src/ai-setup.ts';
import type { ChoiceModel } from '../src/tui/components/choice.ts';
import { setLanguage } from '../src/i18n/index.ts';
import { displayWidth } from '../src/i18n/width.ts';
import type { Caps } from '../src/tui/caps.ts';

const caps = (o: Partial<Caps> = {}): Caps => ({ interactive: true, cursor: true, colorDepth: 24, charset: 'utf8', theme: 'dark', motion: true, plain: false, columns: 100, rows: 40, ...o });
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const EMPTY: Facts = { installed: { claude: false, opencode: false, codex: false }, signedIn: {} };
const CLAUDE_OUT: Facts = { installed: { claude: true, opencode: false, codex: false }, signedIn: { claude: false } };
const CLAUDE_IN: Facts = { installed: { claude: true, opencode: false, codex: false }, signedIn: { claude: true } };
const READY = { verdict: '✔ 3 agents ready', squad: [{ ok: true, word: '' }, { ok: true, word: '' }, { ok: true, word: '' }], sandbox: true };

function fake(o: { facts: Facts[]; picks: (number | undefined)[]; caps?: Caps; install?: { code: number; tail: string[]; output?: string[] }; checks?: Awaited<ReturnType<SetupIO['check']>>[]; command?: SetupIO['command'] }) {
  const calls: string[] = []; const out: string[] = []; const written: string[] = []; const models: ChoiceModel[] = [];
  const facts = [...o.facts]; const picks = [...o.picks]; const checks = [...(o.checks ?? [READY])];
  const io: SetupIO = {
    caps: o.caps ?? caps(), surface: 'console',
    out: (s = '') => { out.push(strip(s)); }, err: (s) => { out.push('ERR ' + strip(s)); }, write: (s) => { written.push(s); },
    choose: async (m) => { models.push(m); const p = picks.shift(); calls.push(`choose ${strip(m.question)} → ${p ?? 'Esc'}`); return p ?? m.cancel; },
    probe: async () => { calls.push('probe'); return facts.length > 1 ? facts.shift()! : facts[0]!; },
    version: (tool) => ({ claude: '2.1.327', opencode: '1.19.5', codex: '0.157.1' })[tool],
    command: o.command ?? ((tool) => { const pkg = { claude: '@anthropic-ai/claude-code@2.1.327', opencode: 'opencode-ai@1.19.5', codex: '@openai/codex@0.157.1' }[tool]; return { bin: 'npm', args: ['install', '-g', pkg], shown: `npm install -g ${pkg}` }; }),
    install: async (c, line) => { calls.push(`install ${c.args.join(' ')}`); for (const l of o.install?.output ?? o.install?.tail ?? ['added 3 packages in 9s']) line(l); return o.install ?? { code: 0, tail: ['added 3 packages in 9s'] }; },
    signIn: async (tool) => { calls.push(`sign-in ${tool}`); return 0; },
    configure: async (ai) => { calls.push(`configure ${ai}`); },
    check: async () => { calls.push('check'); return checks.length > 1 ? checks.shift()! : checks[0]!; },
    // frames are played at once (a fixed number of ticks, never real time)
    every: (_ms, f) => { let on = true; queueMicrotask(() => { for (let i = 0; i < 12 && on; i++) f(); }); return () => { on = false; }; },
    now: () => 0,
  };
  return { io, calls, out, written, models, text: () => out.join('\n') };
}

test('Claude on an empty machine: choice, install (consent), sign-in, config, check, ready — in that order', async () => {
  setLanguage('en');
  const f = fake({ facts: [EMPTY, CLAUDE_OUT, CLAUDE_IN], picks: [0, 0, 0] });
  f.io.header = 'Taskquoin 2026.12.3 · ~/calc (main)';
  assert.equal(await aiSetup(f.io), 'ready');
  assert.equal(f.out[0], 'Taskquoin 2026.12.3 · ~/calc (main)', 'the header line first (where no console header was drawn)');
  assert.deepEqual(f.calls, [
    'probe', 'choose Which AI assistant do you want to use? → 0',
    'choose Install Claude Code? → 0', 'install install -g @anthropic-ai/claude-code@2.1.327', 'probe',
    'choose Sign in now? → 0', 'sign-in claude', 'probe',
    'configure claude', 'check',
  ]);
  assert.match(f.text(), /Install Claude Code \(version tested by Taskquoin: 2\.1\.327\)\n {2}npm install -g @anthropic-ai\/claude-code@2\.1\.327\n {2}run in your home folder, not in the project/);
  assert.match(f.text(), /✔ Claude Code 2\.1\.327 installed/);
  assert.match(f.text(), /✔ Claude Code: account connected/);
  assert.match(f.text(), /✔ All set\. Type what you want to do/);
  const [choice, install, signin] = f.models;
  assert.equal(choice!.initial, 0, 'nothing installed: Claude first');
  assert.equal(choice!.options[choice!.cancel], 'Later', 'Esc is « Later »');
  assert.deepEqual(install!.options, ['Install', 'Later']);
  assert.equal(install!.initial, 1, 'installing changes the machine: Later is highlighted first');
  assert.deepEqual([signin!.options[signin!.initial], signin!.options[signin!.cancel]], ['Open Claude Code…', 'Later']);
});

test('ChatGPT / Codex: OpenCode, then Codex, each shown and installed after its own consent; both signed in; the config for chatgpt', async () => {
  const none = { ...EMPTY, signedIn: { opencode: false, codex: false } };
  const oc = { installed: { claude: false, opencode: true, codex: false }, signedIn: { opencode: false } };
  const both = { installed: { claude: false, opencode: true, codex: true }, signedIn: { opencode: false, codex: false } };
  const done = { installed: { claude: false, opencode: true, codex: true }, signedIn: { opencode: true, codex: true } };
  const f = fake({ facts: [none, oc, both, done], picks: [1, 0, 0, 0] });
  assert.equal(await aiSetup(f.io), 'ready');
  assert.deepEqual(f.calls.filter((c) => !c.startsWith('choose') && c !== 'probe'),
    ['install install -g opencode-ai@1.19.5', 'install install -g @openai/codex@0.157.1', 'sign-in opencode', 'sign-in codex', 'configure chatgpt', 'check']);
  assert.match(f.text(), /npm install -g opencode-ai@1\.19\.5[\s\S]*npm install -g @openai\/codex@0\.157\.1/);
  assert.equal(f.models[3]!.options[0], 'Open OpenCode and Codex…');
});

test('the choice starts on the installed tool; « coming soon » and « I don\'t know » say why and ask again; Esc changes nothing', async () => {
  setLanguage('fr');
  try {
    const f = fake({ facts: [{ ...EMPTY, installed: { claude: false, opencode: false, codex: true } }], picks: [2, 5, undefined] });
    assert.equal(await aiSetup(f.io), 'later');
    assert.equal(f.models[0]!.initial, 1, 'Codex installed: ChatGPT / Codex first');
    assert.deepEqual(f.models.map((m) => strip(m.question)), Array(3).fill('Quel assistant IA veux-tu utiliser ?'), 'asked again after each');
    assert.match(f.text(), /◆ GitHub Copilot n'est pas encore pris en charge : ses connexions réseau ne sont pas encore vérifiées\.\n {2}Pour l'instant : Claude ou ChatGPT\./);
    assert.match(f.text(), /◆ Il te faut un compte chez l'un d'eux : Taskquoin ne fournit pas de modèle\.\n {2}Claude : un abonnement Claude \(Pro ou Max\) ou une clé Anthropic\.\n {2}ChatGPT : un abonnement ChatGPT \(Plus ou Pro\)\./);
    assert.match(f.text(), /Plus tard : tape taskquoin quand tu veux reprendre\./);
    assert.deepEqual(f.calls.filter((c) => !c.startsWith('choose') && c !== 'probe'), [], 'nothing installed, signed in or written');
    const labels = f.models[0]!.options;
    assert.deepEqual(labels.slice(2, 5).map((l) => l.endsWith('  bientôt')), [true, true, true]);
    assert.match(labels[0]!, /^Claude {2,}abonnement Claude ou clé Anthropic…$/);
    assert.equal(displayWidth(labels[0]!.split('abonnement')[0]!), displayWidth(labels[1]!.split('abonnement')[0]!), 'the notes are aligned');
  } finally { setLanguage('en'); }
});

test('Esc at the install: nothing runs, nothing is written', async () => {
  const f = fake({ facts: [EMPTY], picks: [0, undefined] });
  assert.equal(await aiSetup(f.io), 'later');
  assert.ok(!f.calls.some((c) => /^(install|sign-in|configure|check)/.test(c)), f.calls.join('\n'));
});

test('an npm failure: its last 5 lines, neutralised, one plain sentence with the fix; the flow stops there', async () => {
  const tail = ['npm error', 'npm error \x1b[31mCheck the process output above.', 'npm error If you believe this might be a permissions issue, please double-check the', 'npm error permissions of the file and its containing directories, or try running', 'npm error the command again as root/Administrator. A complete log of this run can be found in: ~/.npm/_logs/debug.log'];
  const output = ['npm error code EACCES', 'npm error syscall mkdir', 'npm error errno -13', ...tail];
  const f = fake({ facts: [EMPTY], picks: [0, 0], install: { code: 243, tail, output } });
  assert.equal(await aiSetup(f.io), 'failed');
  const errs = f.out.filter((l) => l.startsWith('ERR '));
  assert.equal(errs.length, 6, '5 lines of npm, then the sentence');
  assert.ok(!errs.join('').includes('\x1b'), 'npm output neutralised');
  assert.match(errs[1]!, /‹ESC›\[31mCheck the process output/);
  assert.doesNotMatch(errs.slice(0, 5).join(' '), /EACCES/);
  assert.match(errs[5]!, /npm config set prefix ~\/\.npm-global/);
  assert.ok(!f.calls.some((c) => /^(sign-in|configure|check)/.test(c)));
  const net = fake({ facts: [EMPTY], picks: [0, 0], install: { code: 1, tail: ['npm error code ENOTFOUND'] } });
  await aiSetup(net.io);
  assert.match(net.text(), /npm could not reach its registry/);
  const noNpm = fake({ facts: [EMPTY], picks: [0], command: () => 'no-npm' });
  assert.equal(await aiSetup(noNpm.io), 'failed');
  assert.match(noNpm.text(), /^ERR npm is missing: install Node\.js 22\.18 or later \(https:\/\/nodejs\.org\)/m);
  const lost = fake({ facts: [EMPTY, EMPTY], picks: [0, 0] });
  assert.equal(await aiSetup(lost.io), 'failed', 'installed but not found on the PATH');
  assert.match(lost.text(), /npm installed Claude Code, but your PATH does not find it/);
});

test('installed but signed out: no install, the sign-in; still signed out afterwards, the command for later, and the flow goes on', async () => {
  const f = fake({ facts: [CLAUDE_OUT], picks: [0, 0] });
  assert.equal(await aiSetup(f.io), 'later');
  assert.ok(!f.calls.some((c) => c.startsWith('install')));
  assert.match(f.written.join(""), /not signed in/);
  assert.match(f.out.at(-1)!, /Claude Code is not signed in\. To do it later: claude auth login/);
  assert.doesNotMatch(f.text(), /All set/);
  assert.ok(f.calls.includes('configure claude'));
  assert.ok(f.calls.includes('check'));
  const later = fake({ facts: [CLAUDE_OUT], picks: [0, undefined] });
  assert.equal(await aiSetup(later.io), 'later');
  assert.ok(!later.calls.some((c) => c.startsWith('sign-in')), 'Esc: no sign-in opened');
  assert.match(later.out.at(-1)!, /claude auth login/);
});

test('a missing sandbox: the exact command (never run), checked again on Enter; Esc is later; a blocked agent has its fix', async () => {
  const blocked = { verdict: '✖ 0 of 3 agents are ready', squad: [{ ok: false, word: 'sandbox' }, { ok: false, word: 'sandbox' }, { ok: false, word: 'sandbox' }], sandbox: false };
  const f = fake({ facts: [CLAUDE_IN], picks: [0, 0], checks: [blocked, READY] });
  assert.equal(await aiSetup(f.io), 'ready');
  assert.match(f.text(), /✖ Tester: the sandbox that keeps the agents inside your project is not installed\.\n {2}Run this command in another terminal \(Taskquoin never uses sudo\):\n {2}sudo apt install -y bubblewrap socat/);
  assert.deepEqual(f.calls.filter((c) => c === 'check').length, 2);
  const later = fake({ facts: [CLAUDE_IN], picks: [0, undefined], checks: [blocked] });
  assert.equal(await aiSetup(later.io), 'later');
  const risk = fake({ facts: [CLAUDE_IN], picks: [0], checks: [{ ...READY, squad: [READY.squad[0]!, READY.squad[1]!, { ok: false, word: 'risk' }], fix: '→ taskquoin accept-risk' }] });
  assert.equal(await aiSetup(risk.io), 'later');
  assert.match(risk.text(), /→ taskquoin accept-risk\nLater: type taskquoin/);
});

test('needsSetup: Claude Code installed and not known to be signed out, or OpenCode signed in to a measured provider', () => {
  assert.equal(needsSetup(EMPTY), true);
  assert.equal(needsSetup(CLAUDE_OUT), true);
  assert.equal(needsSetup(CLAUDE_IN), false);
  assert.equal(needsSetup({ ...CLAUDE_IN, signedIn: {} }), false, 'unknown sign-in is never a reason to ask');
  assert.equal(needsSetup({ installed: { claude: false, opencode: true, codex: true }, signedIn: { opencode: false, codex: true } }), true);
  assert.equal(needsSetup({ installed: { claude: false, opencode: true, codex: false }, signedIn: { opencode: true } }), false);
  assert.equal(nextStep('claude', { terminal: true, install: 'x' }), 'To install it and sign in: taskquoin');
  assert.equal(nextStep('claude', { terminal: false, install: 'npm install -g @anthropic-ai/claude-code@2.1.327' }), 'To install it: npm install -g @anthropic-ai/claude-code@2.1.327, then sign in: claude auth login');
});

// ── renderStep and the frames ─────────────────────────────────────────────────────────────────────────────────────
const view = (mood: StepView['squad'][number]['mood'], text: string, o: Partial<StepView> = {}): StepView => ({ squad: [0, 1, 2].map(() => ({ mood, text, tone: 'dim' as const })), ...o });

test('configured tools govern setup even when a different assistant is signed in', async () => {
  const facts: Facts = { installed: { claude: true, opencode: true, codex: false }, signedIn: { claude: false, opencode: true } };
  assert.equal(needsSetup(facts, ['opencode']), false);
  assert.equal(needsSetup(facts, ['claude']), true);
  assert.equal(needsSetup(facts, ['opencode', 'codex']), true);
  const f = fake({ facts: [CLAUDE_IN], picks: [0] });
  f.io.configure = async () => false; // the existing configuration uses a different assistant
  assert.equal(await aiSetup(f.io), 'later');
  assert.doesNotMatch(f.text(), /All set/);
});

test('renderStep: figurines (4 rows kept for the bubble + 10 + name + state), the text faces, one sentence; every line fits', () => {
  setLanguage('en');
  const fig = renderStep(view('thinking', 'Claude Code'), caps(), 0);
  assert.equal(fig.length, 4 + 10 + 2);
  assert.match(strip(fig.at(-2)!), /^ +Archi +Bino +Pipo +$/);
  assert.match(strip(fig.at(-1)!), /^ +Claude Code +Claude Code +Claude Code +$/);
  for (const c of [caps({ colorDepth: 4 }), caps({ rows: 29 }), caps({ charset: 'ascii', colorDepth: 0 })]) {
    const faces = renderStep(view('thinking', 'Claude Code'), c, 0).map(strip);
    assert.equal(faces.length, 3, `${c.colorDepth} ${c.rows} ${c.charset}`);
    assert.match(faces[0]!, c.charset === 'ascii' ? /\[=\]\(o_o\) \.\.\. +\[O-O\] \.\.\. +\(-_-\)=o \.\.\./ : /\[=\]\(o_o\) … +\[O-O\] … +\(-_-\)=o …/);
  }
  assert.deepEqual(renderStep(view('done', 'ready ✔'), caps({ columns: 59 }), 0), ['Archi, Bino and Pipo: ready ✔']);
  assert.deepEqual(renderStep({ squad: [{ mood: 'thinking', text: 'OpenCode · ChatGPT', tone: 'dim' }, { mood: 'thinking', text: 'OpenCode · ChatGPT', tone: 'dim' }, { mood: 'thinking', text: 'Codex', tone: 'dim' }] }, caps({ plain: true }), 0),
    ['Archi: OpenCode · ChatGPT · Bino: OpenCode · ChatGPT · Pipo: Codex']);
  for (const cols of [40, 60, 61, 70, 80, 100, 200]) for (const c of [caps({ columns: cols }), caps({ columns: cols, colorDepth: 8 }), caps({ columns: cols, colorDepth: 0 })]) {
    for (const l of renderStep(view('failed', 'not signed in'), c, 3)) assert.ok(displayWidth(strip(l)) <= cols - 1, `${cols}: ${JSON.stringify(strip(l))}`);
  }
  assert.ok(renderStep(view('thinking', 'Claude Code'), caps({ colorDepth: 0 }), 0).every((l) => !l.includes('\x1b')), 'no escape without colour');
});

test('frames: the squad sleeps (zzz moves) then thinks; working moves; the ready bob lifts the figurines; reduced motion is still', async () => {
  const zzz0 = renderStep(view('sleeping', 'zzz'), caps(), 0); const zzz1 = renderStep(view('sleeping', 'zzz'), caps(), 1);
  assert.notDeepEqual(zzz0.slice(0, 4), zzz1.slice(0, 4), 'zzz moves one pixel');
  assert.deepEqual(zzz0.slice(4), zzz1.slice(4), 'only the bubble rows change');
  assert.notDeepEqual(renderStep(view('working', 'installing.'), caps(), 0), renderStep(view('working', 'installing.'), caps(), 1), 'Bino types, Pipo smokes');
  assert.deepEqual(renderStep(view('working', 'x'), caps({ motion: false }), 0), renderStep(view('working', 'x'), caps({ motion: false }), 1), 'reduced motion: no frames');
  assert.notDeepEqual(renderStep(view('done', 'ready ✔', { lift: 1 }), caps(), 0), renderStep(view('done', 'ready ✔'), caps(), 0), 'the bob');
  // the choice: asleep, awake after WAKE_FRAMES or at the first move (read while the question is open)
  const f = fake({ facts: [EMPTY], picks: [] });
  const seen: string[] = []; let frames: number | undefined;
  f.io.choose = async (m) => {
    frames = m.frames;
    for (const [at, frame] of [[0, 0], [0, WAKE_FRAMES], [1, 0], [3, 0], [5, 0], [0, 0]] as const) seen.push(strip(m.above!(at, frame).at(-1)!).trim().replace(/ {2,}/g, ' | '));
    return m.cancel;
  };
  await aiSetup(f.io);
  assert.equal(frames, WAKE_FRAMES + 1);
  assert.deepEqual(seen, ['zzz | zzz | zzz', 'Claude Code | Claude Code | Claude Code', 'OpenCode · ChatGPT | OpenCode · ChatGPT | Codex', 'coming soon | coming soon | coming soon',
    'Plans | Implements | Challenges', 'Claude Code | Claude Code | Claude Code'], 'asleep, then each agent\'s tool for the focused choice; once moved, awake for good');
});

test('plain mode: one sentence per change, no frame drawn, nothing written in place', async () => {
  const f = fake({ facts: [EMPTY, CLAUDE_IN], picks: [0, 0], caps: caps({ plain: true, motion: false }) });
  assert.equal(await aiSetup(f.io), 'ready');
  assert.deepEqual(f.written, []);
  assert.ok(f.models.every((m) => !m.frames), 'no animation');
  const sentences = f.out.filter((l) => /^Archi/.test(l));
  assert.deepEqual(sentences, ['Archi, Bino and Pipo: Claude Code', 'Archi, Bino and Pipo: installing.', 'Archi, Bino and Pipo: ready ✔']);
  assert.equal(squadSentence(view('done', 'x')), 'Archi, Bino and Pipo: x');
});
