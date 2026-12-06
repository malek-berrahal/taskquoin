# ADR-0022: First run — choose an AI, install it, sign in

## Status

Accepted on 2026-12-06 (owner decision). Amends [ADR-0018](0018-measured-runtime-and-upgrade.md) Decision 4: the Codex
and OpenCode installers are now run, with consent.

## Context

On an empty machine (measured in a clean `node:22` container, taskquoin 2026.12.2) nothing told a new user what to
do. `init` said "install Claude Code or OpenCode" without a command, `run` refused with "runtime claude for agent
planner is not installed", the console offered "Start this run?" with no agent ready, and nothing said that an
account must be signed in. The owner asked for "a choice of Codex, Claude, Copilot, OpenCode or another LLM", in an
interactive console, followed by the configuration step.

## Decisions

1. **One flow** (`apps/cli/src/ai-setup.ts`). Before a config exists, it is offered in a terminal when neither
   Claude Code nor Taskquoin's OpenCode connection to a measured provider can provide an implementer. It runs in
   five steps: choose the AI, install what is missing, sign in, write the config (init's, then its onboarding), check
   (the gates now). Entry points: `taskquoin` or `taskquoin init` in a repository with no `taskquoin.yaml` (the
   config then matches the choice); the console, after its header ("Set one up now?"), and instead of "Start this
   run?" or dispatching `/run` while a configured agent's tool is missing or known to be signed out. The install
   hint points to `taskquoin` when the console can offer setup for that tool. Otherwise it gives the exact install
   and sign-in commands.
2. **The choices.** Claude (Claude Code for the three agents) and ChatGPT / Codex (OpenCode signed in to ChatGPT for
   the planner and the implementer, Codex for the challenger). GitHub Copilot, OpenCode with another provider and
   another AI by API key are shown as "coming soon": the sandbox only allows network hosts that were measured, and
   today only `openai:oauth` is measured for OpenCode. "I don't know" says in three lines which accounts work and that
   Taskquoin provides no model.
3. **Taskquoin now runs the Codex and OpenCode installers, with consent** (rule change). Each tool is installed with
   the same safeguards as the Claude Code installer of ADR-0018: the exact command, pinned to the measured version
   (`npm install -g @openai/codex@<measured>`, `npm install -g opencode-ai@<measured>`, Claude Code's native installer
   or `npm install -g @anthropic-ai/claude-code@<measured>`), shown before the question and refused if it cannot be
   shown exactly; run in `$HOME`, outside the repository; never with `sudo`. The question's first option is "Later":
   installing changes the machine, so Enter alone installs nothing. npm's output is kept, never shown raw: on a
   failure its last 5 lines are shown neutralised, with one sentence that names the fix (a global folder npm may not
   write to, no network, or the exit code). `taskquoin upgrade` keeps printing, not running, the Codex and OpenCode
   commands for the user's own updates.
4. **Sign-in belongs to the tool.** The terminal is handed to `claude auth login`, to `opencode providers login` on
   Taskquoin's own OpenCode directory (ChatGPT, as `taskquoin connect opencode`), then to `codex login`. Taskquoin
   reads no token and prints none: whether a tool is signed in is its exit code (`claude auth status`, `codex login
   status`) or OpenCode's provider list, checked again afterwards. Ctrl+C stops the sign-in child and the flow
   continues to configuration and the check. Tools still signed out are shown under their agents, with the exact
   sign-in commands at the end.
5. **The squad on every step.** Archi, Bino and Pipo are drawn above each question: the pixel figurines with the
   character sheet's bubbles (sleeping, thinking, ✔, ✖) when the terminal has pixel art and at least 30 rows and 60
   columns, the text faces otherwise, one sentence per change in plain mode and on a dumb terminal. A frame every
   280 ms, only the lines that changed are rewritten, nothing while a child owns the terminal, no frame with reduced
   motion (`TASKQUOIN_NO_ANIMATION=1`, plain mode, a dumb terminal). The words under each figurine carry the state;
   colour never does alone.
6. **READY and NOT READY are translated** (owner, 2026-12-06): they leave the brand words that stay English.

## Consequences

- A new user goes from `npm install -g taskquoin` to a ready squad with one command, `taskquoin`.
- The network is used by the installers only after the user chose "Install"; ADR-0010's no-telemetry rule is
  unchanged.
- The console runs `claude auth status` and `codex login status` at start (in parallel with the header, 5 s at most),
  only in a terminal.
- The other choices stay "coming soon" until their network hosts are measured.

## Tests

- `apps/cli/test/ai-setup.test.ts` — the steps in order, the choice's default, "coming soon" and "I don't know", Esc at
  every step, the install consent, npm failures, sign-in, the sandbox loop, plain mode, the squad's frames.
- `apps/cli/test/tui-mascots.test.ts` — the bubbles as pixels, 256 colours, the text faces.
- `apps/cli/test/pty-first-run.test.ts` — the whole flow in a pseudo-terminal with a stand-in npm and Claude Code;
  the console's question when Claude Code is gone.
- A manual smoke test in a clean `node:22` container installs Claude Code for real (the sign-in cannot be automated).
