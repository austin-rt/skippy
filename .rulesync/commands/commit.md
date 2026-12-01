---
targets:
  - '*'
description: >-
  Analyse uncommitted changes, plan minimal buildable commits, and run them one
  at a time.
claudecode:
  argument-hint: '[push]'
---
# commit

Analyse all uncommitted changes with `git status`, `git diff` and `git diff --cached`, then run the commits yourself, one `git add` and `git commit` at a time. Do not print a plan for the user to paste. Use the same commit-structure rules as `generate-commits`. The only difference is that this command executes them.

## Detect first

- Commit message convention: read `git log --oneline -20`, `CONTRIBUTING.md`, and any commitlint or commit-msg hook config. If the project has a convention (conventional commits, a ticket prefix), follow it. If not, use Conventional Commits.
- Tracker keys: if the branch name, recent commits, or a commit-msg hook show the project uses ticket keys, include the key in the project's format. Take it from the branch name. If the change is clearly out of scope for that ticket and the project has a tracker tool available, check the ticket. If no key can be confirmed, ask. If still unclear, omit it rather than guess.
- Hooks and checks: the project's hooks run on commit. Do not run the full lint, typecheck or test suite as a fixed ladder first. Fix what a failed hook reports.

## Granularity

- One file per commit by default, unless splitting would break the build.
- Smallest logical unit that leaves the tree buildable. Order dependencies before dependents.
- Never commit imports alone, orphan formatting, or a half-broken state.
- Related changes in one file go in one commit. Trivial formatting joins the change it belongs to.
- File deletions go last, after everything else is committed and hooks pass.

## Untracked files

- `git diff` does not show them. Always read `git status`.
- Include untracked files that other commits need to build or work (new source, config, migrations).
- Skip personal notes, scratch files, local-only config, editor artifacts, discussion docs and debugging aids. Do not ask, just leave them.
- If a file's purpose is genuinely ambiguous, ask.

## Messages

Follow the project's convention. Where it has none, or the `conventional-commits` hook is on, each commit is a [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/): `<type>(<scope>): <what>`, lowercase start, imperative, specific, one line, with the scopes the repository's `commitlint.config.ts` lists where it has one. Example: `fix: cart total when discount is zero`.

- No AI attribution trailer or line of any kind.
- Writing style: the Writing style rules. No em dashes, no semicolons.

## Execution

- If on the default branch (`main` or `master`), create a feature branch before committing.
- If a commit fails, stop, report the failure, fix it, then retry. Do not continue past a failure.
- If `$ARGUMENTS` asks for a push, run `git push` after the commits, fix failures, and retry.
- If you started a dev server or other background process for a check, stop it when finished.
- Finish with `git status`. Report what was committed and what was left uncommitted and why.

## Steps

1. Analyse: `git status`, `git diff`, `git diff --cached`.
2. Triage untracked files.
3. Group and order so every commit builds.
4. Execute each `git add <files> && git commit -m "<message>" -- <files>`. Naming the files commits only them, whatever else is staged.
5. Verify with `git status` and summarise messages and count.
