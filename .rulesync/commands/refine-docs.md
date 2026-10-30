---
targets:
  - '*'
description: >-
  Trim and reorganise project docs. Verify claims against code, delete what code
  already shows, deduplicate, and split files over the line limit.
claudecode:
  argument-hint: '[doc paths, default: all project docs]'
---
# refine-docs

Writing style for every doc you edit: the Writing style rules.

## Philosophy

Less is more. Every line of documentation is a maintenance liability. If the code can tell you, the doc should not. Document behavioural rules, external constraints, environment facts, known gaps and non-obvious gotchas. Do not document file paths, type shapes, component trees or API signatures. Agents read source on demand, and frontloaded copies drift.

Code is the source of truth for what the code does, and docs change to match it. A business rule is the exception: where a doc states one and the code breaks it, the code may be the bug, so ask instead of rewriting the rule.

## Detect first

- Where docs live: `docs/`, `README*`, `AGENTS.md`, `CLAUDE.md`, an index or navigation doc. `$ARGUMENTS` narrows the scope.
- Limits the project states (a line cap, a target set of files). If none, use 125 lines per file. Rules shared by several repositories are never edited here, so count only the lines outside them.
- Read-only material: vendored or extracted reference docs, generated docs, historical records (ADRs, changelogs, completed plans). Never edit these. If a doc says it is read-only, believe it.
- The project's docs-check script or linter, if any. Run it at the end.

## Process

### Step 0: Verify technical accuracy (most important)

Before restructuring, check every technical claim against code and config:

- Commands and scripts against the package manifest, Makefile or task runner.
- Endpoints, routes, state shape, env vars and config keys against the files that define them.
- Component, module and pattern descriptions against the implementations.
- CI and hook steps against the actual config.

Use codebase search (`mcp__codebase-memory__search_code`, `search_graph`) and read source directly. Fix inaccuracies immediately. Remove claims about features that no longer exist. Add what is missing only if it is non-derivable. Proceed to Step 1 only when claims are verified.

### Step 1: Value audit each item

For each section or instruction ask: "If given a prompt to execute the related task, how likely am I to take the approach being instructed or forbidden?"

- Very high likelihood (about 81 to 100 percent): remove. It is already obvious.
- Very low likelihood (about 0 to 19 percent): remove. It is not actionable or relevant.
- Moderate (about 20 to 80 percent): keep. It reduces ambiguity.

Also ask: would an agent figure this out by reading the code? If yes, remove it. If the item is not ambiguous, explaining it further adds nothing.

### Step 2: Find files over the limit

Scan all `.md` files in scope. List those over the limit, largest first.

### Step 3: Deduplicate

For each file over the limit, find content duplicated in other docs. Keep it in the file with the most similar adjacent content and remove it elsewhere. Re-count lines.

### Step 4: Check domain coverage

If still over the limit, find other files covering the same domain. Move unique content to the file whose domain fits best. Keep the flow logical. Re-count.

### Step 5: Split

If still over the limit, split by topic, by concern (setup versus usage) or by audience. Use descriptive filenames, add cross-references, and keep each file standalone and under the limit.

### Step 6: Iterate

Repeat until every file is within the limit. Confirm no information was lost that the value audit did not choose to remove. Update any index or navigation doc if files moved. Never create new doc files except as a split in Step 5.

## Quality checks

- Every file within the limit.
- Related content grouped, one topic per file.
- Filenames follow the project's convention and say what is inside.
- Cross-references resolve after moves and splits.
- The project's docs-check script passes, if it has one.
