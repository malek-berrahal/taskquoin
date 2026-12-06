# Releasing Taskquoin

One way to land work and one way to cut a version. The repository settings enforce it (rulesets `main-protection`,
`release-branches`, `release-tags`; branches deleted on merge), and the release workflow checks it again
(`.github/workflows/release.yml`).

## Versions
- Calendar versions: `YYYY.MM.N` — the year, the month, then a patch number from 0 (`2026.12.0`, `2026.12.1`…).
- The version lives in `package.json`, `apps/cli/package.json` and `package-lock.json`. The tag is `v` + that version.

## Branches
| Branch | What it is | How it changes |
|---|---|---|
| `main` | What has been released, and nothing else | Only a pull request from the month's release branch, merged with a **merge commit** (never squash or rebase, so the release branch stays in main's history). Never deleted, never force-pushed |
| `release/YYYY.MM` | The month's line: every change for the next versions of that month | Only pull requests from work branches (squash). Never deleted, never force-pushed |
| `feat/…` `fix/…` `docs/…` `chore/…` | **One feature or one fix per branch, one pull request per branch** | Created from `release/YYYY.MM`, pull request **into `release/YYYY.MM`**, deleted automatically when merged |

A month's release branch is created from `main` when the month's first change starts:
`git switch main && git pull && git switch -c release/2026.12 && git push -u origin release/2026.12`.

## Landing a change
1. `git switch release/YYYY.MM && git pull`, then `git switch -c feat/<short-name>`.
2. Commit, push, open a pull request **with `release/YYYY.MM` as its base** — one feature per pull request.
3. Add a line under `## Unreleased` in `CHANGELOG.md`, in the same pull request.
4. CI must be green (tests, package, supply chain). Merge with **squash**; the branch is deleted.

A fix for a version already published follows the same path: a `fix/…` branch into the current month's release branch,
shipped as the next patch.

## Cutting a version
1. On a branch from `release/YYYY.MM` (`chore/release-YYYY.MM.N`): set the version in the three files with
   `npm version YYYY.MM.N --no-git-tag-version --include-workspace-root -w apps/cli --ignore-scripts` (the other
   workspaces stay `0.0.0`), and move the `## Unreleased` entries of `CHANGELOG.md` under `## YYYY.MM.N — <date>`.
   Pull request into `release/YYYY.MM`, squash.
2. Pull request **`release/YYYY.MM` → `main`**, titled `Taskquoin YYYY.MM.N`. Merge it with a **merge commit**.
3. Tag the merge commit on main with the maintainer's SSH key, then push the tag:
   ```sh
   git switch main && git pull
   git -c gpg.format=ssh -c user.signingkey=~/.ssh/<key>.pub tag -s vYYYY.MM.N -m "Taskquoin YYYY.MM.N"
   git push origin vYYYY.MM.N
   ```
   Only the maintainer may create `v*` tags (ruleset `release-tags`). A tag that was pushed by mistake is not reused:
   delete it, fix, and tag again.
4. The **Release** workflow runs. `build` refuses the tag unless it is signed by a key listed in `.github/allowed_signers`
   **on main**, is the commit being built, **is on main**, and names the version in `package.json`; it then runs the
   full test suite and `npm audit`, and packs the tarball. `publish` waits for the maintainer's approval in the
   protected environment `npm-publish`, then publishes the tarball to npm with provenance.
5. Check it: `npm view taskquoin@YYYY.MM.N dist.attestations` (more in [SECURITY.md](SECURITY.md#verifying-a-release)).
6. Create the GitHub release for the tag, with the version's `CHANGELOG.md` section as its text.

The next patch of the same month continues on the same `release/YYYY.MM`. A new month starts a new release branch
from `main`.
