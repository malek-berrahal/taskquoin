# Installation

Taskquoin runs on your machine, next to the AI tools you already use. This page lists what it needs, installs it from
source (or from npm once it is published), shows the first launch, and explains how to check and remove it. Nothing is
installed globally and nothing outside the Taskquoin folder and one user-level link is touched.

- [Requirements](#requirements)
- [Install from source](#install-from-source)
- [Install from npm](#install-from-npm)
- [First launch](#first-launch)
- [Check the installation with doctor](#check-the-installation-with-doctor)
- [Update](#update)
- [Removal](#removal)
- [Learn more](#learn-more)

> [!NOTE]
> Taskquoin is an alpha release (2026.11). It is tested on Linux, in WSL2 on ext4, with Claude Code 2.1.327, Codex
> 0.157.1 and OpenCode 1.19.5. macOS and native Windows are not verified yet.

## Requirements

| Requirement | Why | Notes |
|---|---|---|
| Node.js 22.18 or newer | Taskquoin is written in TypeScript and runs it natively | `node --version` |
| git | Taskquoin works on a git repository and builds the final commit with git | The working tree must be clean when a run starts |
| Linux or WSL2 | The only platform tested so far | macOS and Windows are not verified |
| `bubblewrap` and `socat` | The command sandbox and the clean room where your tests run | Required for implementation and Verify |
| At least one agent runtime | Someone has to plan and write the code | See below |

### Agent runtimes

Taskquoin does not contain an AI model. It drives the tools you already have and certifies each one on your machine
(see [`doctor`](#check-the-installation-with-doctor)). You need an account with an AI: a Claude subscription (Pro or
Max) or an Anthropic key, or a ChatGPT subscription (Plus or Pro). The tools themselves can be installed for you: on
the [first launch](#first-launch), `taskquoin` installs Claude Code, or OpenCode and Codex, after you choose
**Install**. What each tool does:

- **Claude Code**, signed in (`claude auth login`): the default planner and implementer. Claude agents need version
  2.1.327; any other version is refused until it is measured ([ADR](../adr/0008-evidence-is-bound-to-a-mechanism.md)).
- **Codex CLI**, signed in: the default independent challenger and reviewer (version 0.157.1).
- **OpenCode** 1.19.5 (`npm install -g opencode-ai@1.19.5`, then `taskquoin connect opencode`): can replace Claude Code
  for planning and coding, and can also review. See [ADR-0017](../adr/0017-opencode-without-commands.md).
- **An API key** for a judge: any OpenAI-compatible provider (OpenRouter, Mistral, DeepSeek, Gemini, OpenAI, a local
  Ollama) can critique plans and review diffs. The key stays in your environment. See
  [ADR-0016](../adr/0016-judges-by-api.md).

> [!TIP]
> The best setup uses two different vendors: one implements, another reviews. If you only have Claude Code,
> `taskquoin init` says so and the reviewer is Claude as well (same model as the implementer).

Install the system packages first. On Debian or Ubuntu (including WSL2):

```shell
$ sudo apt install -y bubblewrap socat
```

## Install from source

This is the supported way today.

```shell
$ git clone <repository URL> ~/taskquoin
$ cd ~/taskquoin
$ npm install --ignore-scripts
$ bin/taskquoin setup
```

What each step does:

1. `git clone` fetches Taskquoin. Any folder works; `~/taskquoin` is the usual place.
2. `npm install --ignore-scripts` installs the dependencies without running any package script.
3. `bin/taskquoin setup` puts a `taskquoin` command on your PATH.

### The launcher and `setup`

`bin/taskquoin` is a small shell script that runs `apps/cli/src/main.ts` with Node. `setup` links it as
`~/.local/bin/taskquoin`, inside your home directory, without `sudo`:

- It never overwrites a file it did not create. If `~/.local/bin/taskquoin` already exists and is not Taskquoin's, it
  leaves it alone and says so.
- If `~/.local/bin` is not on your PATH, it adds one marked block to `~/.bashrc`
  (`# >>> taskquoin >>>` … `# <<< taskquoin <<<`). Open a new terminal afterwards.
- You do not have to run `setup` yourself: the first launch in a terminal does the same thing (see
  [First launch](#first-launch)). Set `TASKQUOIN_NO_SETUP=1` to prevent it.

Taskquoin never modifies `~/.claude` or `~/.codex`.

## Install from npm

```bash
npm install -g taskquoin
```

The package `taskquoin` (compiled JavaScript, tested once installed under `node_modules` and under a path with a space)
is published from a signed tag through a protected workflow, with npm provenance: its npmjs.com page links the exact
commit and workflow run that built it (see `SECURITY.md`, "Verifying a release"). An npm install needs no shortcut: npm already puts `taskquoin` on your PATH, so
`taskquoin setup` just says so.

## First launch

Go to your project (a git repository) and type:

```shell
$ cd ~/my-project
$ taskquoin
```

If no AI assistant can run on this machine yet, Taskquoin first asks which one you use. Archi, Bino and Pipo wait
above the question (pixel figurines in a large terminal with colours, text faces otherwise):

![The first run: which AI assistant?](../assets/screens/en/first-run.svg)

```text
  Which AI assistant do you want to use?
  ▸ 1. Claude            Claude subscription or Anthropic key…
    2. ChatGPT / Codex   ChatGPT subscription…
    3. GitHub Copilot    coming soon
    4. OpenCode, another provider  coming soon
    5. Another AI (API key: Mistral, Gemini, DeepSeek, OpenRouter, Ollama…)  coming soon
    6. I don't know
    7. Later
  ↑↓ choose · Enter confirm · Esc: Later
```

Claude runs the three agents with Claude Code. ChatGPT / Codex runs the planner and the implementer with OpenCode
signed in to ChatGPT, and the reviewer with Codex. The « coming soon » choices are not available yet: their network
connections are not verified. **I don't know** says which accounts work. Then, step by step:

1. **Install.** Taskquoin shows what it installs, the exact command with the version it tested, and where it runs,
   then asks. **Later** is selected first: move to **Install** and press Enter.

   ```text
   Install Claude Code (version tested by Taskquoin: 2.1.327)
     npm install -g @anthropic-ai/claude-code@2.1.327
     run in your home folder, not in the project
     Install Claude Code?
       1. Install
     ▸ 2. Later
   ```

   ChatGPT / Codex installs OpenCode (`npm install -g opencode-ai@1.19.5`), then Codex
   (`npm install -g @openai/codex@0.157.1`), each after its own question. If npm fails, its last lines are shown with
   the fix, for example when npm may not write to its global folder.
2. **Sign in.** The tool's own sign-in opens in the same terminal: `claude auth login` for Claude; for ChatGPT,
   OpenCode's ChatGPT sign-in (Taskquoin's own OpenCode connection), then `codex login`. Taskquoin never reads or prints
   a token. To do it later: `claude auth login`, or `taskquoin connect opencode` and `codex login`.
3. **The project.** `taskquoin.yaml` is written for your choice, then come the usual questions (try the tests, save
   the file in git), see [Your first governed run](first-run.md).
4. **The check.** Every agent is checked now. When the sandbox is missing, Taskquoin shows the command to type in
   another terminal (it never uses `sudo` itself), then checks again when you press Enter:

   ```text
   ✖ Tester: the sandbox that keeps the agents inside your project is not installed.
     Run this command in another terminal (Taskquoin never uses sudo):
     sudo apt install -y bubblewrap socat
   ```

When everything is ready:

```text
✔ 3 agents ready
✔ All set. Type what you want to do, for example: add a hello function
```

The interactive [console](console.md) opens once `taskquoin.yaml` is written. **Later** (or Esc) at the assistant
or install question stops setup. At sign-in, it continues to project setup and the check, then shows the commands
for any tools still signed out. The console offers setup before a request when a configured agent’s tool is missing
or signed out. `taskquoin init` in a terminal asks the same questions before it writes `taskquoin.yaml`.

In a script, a pipe, with `--yes` or in CI nothing is asked: `taskquoin init` and `taskquoin doctor` print the exact
commands instead:

```text
⚠ No AI assistant is ready: runs need Claude Code, or OpenCode signed in to ChatGPT.
  → To install it: npm install -g @anthropic-ai/claude-code@2.1.327, then sign in: claude auth login
```

When an AI assistant is ready, `taskquoin` with no arguments opens the console directly. On the very first launch from
a source checkout it also prints that the shortcut was installed:

```text
✔ shortcut installed: type taskquoin (link ~/.local/bin/taskquoin). Remove with: taskquoin setup --remove
```

Anywhere else (a script, a pipe), `taskquoin` alone prints the list of commands. You can always ask for it:

```shell
$ taskquoin help
$ taskquoin version
taskquoin 2026.12.1
```

![The Taskquoin console at start-up](../assets/screens/en/console.svg)

*Screens come from a demo repository with simulated AI agents (the test doubles of Taskquoin's own test suite); every
command is the real Taskquoin CLI.*

Commands that work on a project (`init`, `doctor`, `run`, …) must be run inside a git repository. The next page,
[Your first governed run](first-run.md), starts from there.

## Check the installation with doctor

`taskquoin doctor` is the command to run whenever something looks wrong. It needs a project with a `taskquoin.yaml`
(created by `taskquoin init`, see [first run](first-run.md)). It reports:

- which runtimes it found and their versions (`Runtime claude: 2.1.327 … ✔`),
- whether the command sandbox, the file sandbox and the local tool isolation work,
- exactly which AI vendors receive your project's code,
- for each agent, every restriction with its enforcement class and the mechanism that was measured.

![taskquoin doctor](../assets/screens/en/doctor.svg)

A line starting with a check mark is certified. A cross means that agent will not start. The verdict at the bottom
counts them: `Verdict: all 3 agents can run.`

Typical causes of a cross, and the fix:

| What `doctor` says | Fix |
|---|---|
| `Claude Code is not installed (or not on your PATH).` (or Codex, OpenCode) | In an interactive terminal, type `taskquoin` to open setup when a configured agent needs that tool. In other cases, doctor prints the exact install and sign-in commands. Or remove the agent that uses it from `taskquoin.yaml` |
| The runtime version differs from the measured one | Taskquoin fails closed on an unmeasured version; install the measured version |
| `Bash sandbox (bubblewrap + socat)` is not a check mark | `sudo apt install -y bubblewrap socat` |
| `connector.write` "not measured (inferred)" on Codex | An owner decision, see [`accept-risk`](first-run.md#accept-a-risk-you-understand) |
| A judge's key is missing | `export NAME_OF_THE_KEY=…` in your environment |

## Update

From a source install, update with git:

```shell
$ cd ~/taskquoin
$ git pull
$ npm install --ignore-scripts
```

The `taskquoin` link points at the launcher in that folder, so it keeps working. Run `taskquoin doctor` afterwards:
agent runtime versions are measured per release, and the changelog (`CHANGELOG.md`) lists what changed.

## Removal

Two separate things can be removed, and each removes only what Taskquoin created.

**From a project: `taskquoin uninstall`.** Run it in the repository. It reads the manifest Taskquoin recorded outside the
repository and removes `taskquoin.yaml` only if it is unchanged since `init`. If you edited it, the file is kept and
the command tells you to remove it yourself.

```shell
$ taskquoin uninstall
✔ removed taskquoin.yaml
- control store kept for audit (~/.local/state/taskquoin/repos/73634f4733eaef0b); use --purge-state to remove it
```

The control store (run history, approvals, risk acceptances) is kept for audit. Add `--purge-state` to delete it too:

```shell
$ taskquoin uninstall --purge-state
```

Branches named `taskquoin/<run>` are yours: Taskquoin never deletes them.

**From your machine: `taskquoin setup --remove`.** It removes the `~/.local/bin/taskquoin` link (only if it points to
this launcher) and the marked block it added to `~/.bashrc`, and records that you opted out, so the automatic setup
never comes back. `taskquoin setup` puts it back.

Finally, delete the `~/taskquoin` folder. That is everything: there is no daemon, no global package, no change to
Claude Code or Codex.

## Learn more

- [Your first governed run](first-run.md): the step-by-step tutorial
- [The interactive console](console.md)
- [ADR-0010, local first](../adr/0010-local-first-no-leak.md): everything runs locally; only the AI providers you configure receive code
- [ADR-0002, enforcement classes](../adr/0002-enforcement-classes.md): what `ENFORCED`, `BROKERED`, `ADVISORY` and `UNSUPPORTED` mean
- [ADR-0008, evidence is bound to a mechanism](../adr/0008-evidence-is-bound-to-a-mechanism.md): why an unmeasured runtime version is refused
