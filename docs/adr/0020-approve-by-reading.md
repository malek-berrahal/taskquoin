# ADR-0020: Approve by reading

## Status

Accepted on 2026-12-06. Supersedes part of [ADR-0015](0015-console-human-only.md) and
[ADR-0019](0019-native-ansi-tui.md).

## Decisions

1. **Review the pending artifact in the viewer.** At the plan gate, every line of the plan must appear on screen.
   The human then selects **Approve the plan** and presses Enter. **Later** is the default. At the commit gate,
   every line of every file in the current diff must appear on screen. The human then types the displayed code word
   or a 12–64 digit hexadecimal prefix of the tree id. The challenge, Verify, RED proof, review, ignored files and
   signals are supporting documents. Approval review wraps long lines by default. Skipping lines or leaving clipped
   text unseen does not count. Reading to the end adds friction. It proves nothing about attention or comprehension.

   The viewer's `p` key opens the form. A choice can sign only when the human selects **Approve the plan** after
   reading the current plan in full. Input queued before the prompt is discarded, and Enter bundled with other input
   cannot submit. The short commit word is a deliberate pause, derived from the first two bytes of the tree id using
   one 256-word English ASCII list across languages. Input is NFKC-normalized and case-insensitive, with a hyphen,
   space or underscore between the words.

   Read records are scoped to a session and tied to the artifact SHA and pending binding. Console and Dashboard
   sessions record reading independently. Commit approval checks both the reviewed tree binding and the current
   attempt's diff SHA. Taskquoin rechecks the binding after the final keystroke and refuses a changed artifact.
   The approval event records the method (`viewer` or `expect`). The existing control-store and clean-room
   boundaries still govern approval and Verify.

   The console and CLI viewer runs in a child process so readline does not consume viewer input. When requested
   with `--result-fd 3`, it reports one versioned JSON result with `v`, `gate`, `binding`, `artifacts`,
   `readToEnd` and `action`. Missing or invalid reports confer no read credit.

   Plain, dumb, piped and undersized console sessions retain full `/show` followed by typed or pasted hash
   confirmation. This gives screen-reader users a line-oriented approval path. Scripts keep
   `taskquoin approve <run> <gate> --expect <hash> --as <name>`. Standalone CLI approval without a terminal
   requires `--expect`.

2. **Offer a local merge after a run commits** (wave 3b). The console and CLI will offer a default-No choice to
   fast-forward the starting branch when the branch exists, is available in this worktree, and the working tree is
   clean. Taskquoin will merge with hooks off and push nothing. When it cannot offer a fast-forward or is running
   noninteractively, it will print the Git commands. The Dashboard will show the commands.

3. **Allow free text to start a run after confirmation** (wave 1). The console asks whether the text should start
   a run. No is the default. Starting takes an explicit selection followed by Enter.

4. **Prefill the approver name from `git config user.name`.** Show the name and allow the human to edit it.
   The recorded name is an attestation label. It does not authenticate the approver.
