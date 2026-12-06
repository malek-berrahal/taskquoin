# ADR-0021 — Keep agent activity in a separate run journal

Status: Accepted
Date: 2026-12-06

The Dashboard runs in a separate process and needs to see each agent's activity while a run is in progress. Paths,
commands and draft messages can contain repository details. Keep `events.jsonl` metadata-only so it remains shareable.

Write gestures and complete streamed messages to `runs/<id>/activity.jsonl` in the control store outside the
repository, with mode `0600`. The control store is inaccessible to the agents. Runtime adapters neutralise text
before handing it to the engine. File targets are workspace-relative. Command previews redact token-like strings
and are limited to 80 characters. Record tool, target and reported outcome. Exclude tool results, prompts,
tickets and reasoning. API judges emit no tool gestures.

Reserve space for one truncation record within the 2 MiB cap per run. Once it is written, discard later activity
even if a run is resumed by a new process. Journal write failures leave the workflow running. The journal
follows the run directory's retention and is removed when that directory is deleted or state is purged.

Keep the activity journal private. It contains draft text. Human approvals are bound to the final artifact
fingerprint in the control store.
