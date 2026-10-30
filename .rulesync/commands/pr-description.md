---
targets:
  - '*'
description: >-
  Write a paste-ready PR description for the current branch, organised by
  component or domain and verified against the code.
claudecode:
  argument-hint: '[base branch] [PR number]'
---
Write a paste-ready pull request description for the current branch, organised by component or domain, not by commit.

## Arguments

`$ARGUMENTS` may contain a base branch and a PR number. Defaults: the repo's default branch on origin (check `git symbolic-ref refs/remotes/origin/HEAD`), no PR number.

## Detect first

- Host: read `git remote -v`. Use the host's CLI or MCP tool for PR data if it is installed (`gh` for GitHub, and so on). If none is available, work from git alone.
- Template: if the repo has a PR template (`.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE/`, or the host's equivalent), follow its sections and keep these style rules inside them.
- Tracker: if the branch or commits carry ticket keys, link them in the project's tracker format. Do not invent a link scheme.

## Gather evidence

1. `git fetch origin`.
2. `git diff --stat <base>...HEAD` for the full file inventory. Let it drive the component list.
3. `git diff <base>...HEAD -- <path>` per component as you drill in.
4. `git log <base>..HEAD --oneline` and `git log <base>..HEAD -- <path>`. Mine commit messages for the why, but never trust a message without confirming it in the diff.
5. If a PR number is given and a host tool exists, compare the PR's diff with `git diff <base>...HEAD`. The PR can lag unpushed commits. Note any difference.
6. For a large diff, fan out read-only Explore agents by domain to confirm against the files.

## Verify before writing

Open the real file and confirm every component, prop, token, test and assertion exists exactly as described. No claims from commit messages alone. Cite a file for every claim.

## Style (hard rules)

- Terse. One line per change, shaped `symptom -> change`. Add `- reason` only when the reason is not obvious from the change.
- The whole description fits one screen, about 15 lines of content. Every bullet earns its place.
- Name the shape, not the inventory. "New rule modules split by category: A, B, C" survives. Per-function, per-rule or per-constant lists do not. Give exact values only when one value carries decision weight for a reviewer.
- Headers are plain domain names, never file paths. Paths go in bullets, only when they help navigation.
- Tests: one line, naming only what this PR newly covers. Pre-existing coverage kept green is not this PR's coverage.
- No em dashes, no semicolons, no parentheses in the paste-ready text.
- Fragments, not sentences. Drop "The", "It", "Now" subjects and articles. Lead with the fact. Cut self-qualifying modifiers and editorialising.
- State each fact once. Explain a shared root cause a single time. Individual fixes refer to it and never re-narrate it.
- Collapse enumerations. A list of tests, stories or props becomes one line naming what is covered, unless a specific name carries unique signal.
- No ceremony. Fold a lone "Enhancements" or "Note" item inline. Skip empty sections. Never write "N/A".
- Per component, only the sections that apply: Fixes, Enhancements, Tests.
- Quote prop, story, test and token names exactly as they appear in code.
- If something in the diff cannot be explained from code, list it under Needs author input instead of inventing a rationale.
- Never add a Claude attribution line or trailer of any kind. A hook denies them.
- Citations are inline markdown links on the citation itself, per the Writing style rules, which also owns the rest of the writing style.

## Output

Print the whole description inside one fenced `text` block so it is copy-paste ready for a host that renders Markdown. Structure:

- Optional one-line theme summary. Omit it if the headers already convey the theme.
- One `##` section per component or domain.
- A `## Testing & infra` section for cross-cutting work (test harness, build config, tokens, docs).
