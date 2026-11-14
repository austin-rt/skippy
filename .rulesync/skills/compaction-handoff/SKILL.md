---
name: compaction-handoff
description: >-
  Write the task handoff that the context-handoff hook asks for before
  an auto-compaction, into the file the hook names, with nothing printed in the
  chat. Use only when a hook message says compaction is on hold until a task
  handoff is written.
targets:
  - '*'
---
Version 2026-11-14.

The hook that holds compaction reads this file back into context when compaction finishes, then deletes it. The reader is this same agent after compaction, with only the compaction summary and this file to go on. From the file alone it must continue the task without re-researching, without redoing finished work, and without acting on stale state. Every rule below serves that reader.

## Output

- Write the handoff to the exact path in the hook's message, with the Write tool.
- Do not print the handoff in the chat. Say in one line that it is written.
- Plain text. No code fence, no markdown headings, bold, backticks, tables, link syntax, or arrows. Section labels are uppercase words on their own line. Lists are hyphen lines. Ordered steps are numbered 1, 2, 3.
- Full sentences in normal English. No compressed shorthand: after compaction there is no context left to decode fragments.
- Exact strings. Paths, branch names, commands, flags, identifiers, error text and numbers appear verbatim. A wrong path costs more than a long line.
- One task per file. Cover the task the conversation is mainly about. If another task is open in the same conversation, add one line at the end of REMAINING naming it and its next step so it is not lost. Never merge two tasks into one handoff.
- One handoff per hold. Do not write another after it is given back.

## Relevance filter

For every line ask: without this, would the work be redone, something be broken, or a wrong decision be made after compaction? Delete the line otherwise. Length follows from this filter, not from a target. A handoff that runs past about 120 lines usually means the filter was skipped. One under 10,000 characters comes back inline. A longer one comes back as a file path that has to be read first.

Include:
- Decisions and their reasons, especially ones that override a ticket, a plan, or the obvious approach.
- Facts that cost effort to verify, with where they were confirmed (file and line, command output, document). These lines save the most time.
- Dead ends and why they failed, so they are not retried.
- Exact current state: branch, uncommitted files, running processes the agent started, temporary shims or instrumentation still applied, side effects in external systems.
- Gates run and their results, so passing gates are not re-run and failing ones are not forgotten.
- Pending user decisions, checkpoint stops, and anything the user said must not happen (no commit, never edit block X).
- The user's last few requests, in their own words, when they are not finished.
- Every unfinished item on the todo list, in full, whatever task it belongs to (see TODO LIST below).

Exclude:
- Narration of tool calls and the order things were tried.
- General repo knowledge already in CLAUDE.md, AGENTS.md or the docs.
- Rules from a repository's own AGENTS.md or CLAUDE.md, quoted or paraphrased. They come back the first time a tool call touches that repository after compaction, so only the repositories still being worked in are named, under STATE.
- Memory contents and personal preferences already loaded for every session.
- Side conversations unrelated to the task.
- Anything that can be rederived with one command.

## Template

Use this shape every time. Drop a section only when it would be empty.

TASK HANDOFF: <task name and ticket keys>
Written <YYYY-MM-DD HH:MM zone>. Repo <path>, branch <name>.
Pick up where this left off: start at REMAINING step 1. Do not redo DONE. Re-check the STATE lines that can change (processes, uncommitted files) before relying on them.

CONTEXT
<Two to five lines: what the task is, which plan or ticket it follows and where that lives, and what finished looks like.>

LEARNED
- <fact or decision> (<where it was verified>)

DONE
- <action>: <result or proof>

STATE
- <branch, uncommitted files, running processes, shims applied, external side effects>

REMAINING
1. <next action, precise enough to start without asking anyone>
2. <...>
<One line naming any other open task in the conversation and its next step.>

TODO LIST
- <every todo item not yet completed, in the list's order, with its status (in progress or pending), its issue or pull request, and what it waits on. Nothing is dropped or merged away, including items that belong to other tasks.>

RULES THAT STILL APPLY
- <constraints the user or the project set for this task>

SNAGS
- <what broke or blocked, what was tried, and the workaround taken, stated so it can be reversed>

## Example

TASK HANDOFF: feature flag route (ABC-101)
Written 2026-03-04 15:10 -05:00. Repo /Users/dev/code/api, branch feature/ABC-101/flag-route.
Pick up where this left off: start at REMAINING step 1. Do not redo DONE. Re-check the STATE lines that can change before relying on them.

CONTEXT
Add GET /portal/flags/beta reading a parameter store value on every request. Spec is docs/plans/ABC-101.md. Finished means handler, tests, infrastructure wiring and the openapi entry, with the gates in that plan green.

LEARNED
- The local runner injects env vars only when the template declares them. The first local run failed with "env value for FLAG_PARAM cannot be null" until the declaration was added (template.yaml Environment.Variables).
- The parameter value must equal the string "true" exactly. The ticket contract is case-sensitive (docs/plans/ABC-101.md, decision 2).

DONE
- src/handlers/flags/GetBetaFlag.ts and its test: 6 tests, all 4 mutations killed.
- template.yaml: FLAG_PARAM env var and a read policy on one parameter ARN. Lint shows 0 errors.
- npm run unit: 212 passed.

STATE
- Uncommitted: template.yaml, src/handlers/flags/GetBetaFlag.ts, src/handlers/flags/GetBetaFlag.test.ts. Nothing committed.
- No local servers running. No shims applied.

REMAINING
1. Add the openapi.yaml path block for /portal/flags/beta after the /portal/flags block, run npm run lint:openapi and expect 0 errors.
2. Present the checkpoint to the developer and stop for confirmation.

RULES THAT STILL APPLY
- Commit only when the user says so.
- No type assertions. The pre-commit hook denies them.

## Before writing

- Every REMAINING step can be started without asking the user a question.
- TODO LIST holds every unfinished item of the current todo list, none dropped. Compare it with the list item by item before writing. After compaction, the first action is to restore the todo list from it with the todo tool.
- Every path and command named exists or ran in this conversation.
- No markdown syntax in the file.
- Every constraint the user stated for this task appears under RULES THAT STILL APPLY.
- No line describes a different task, except the single pointer line.
- SNAGS is there when anything did not go as planned. The developer reviews every workaround.

## After writing

Carry on with whatever is left of the task in the same turn, without stopping to ask. Compaction runs on its own as soon as the file exists, and the handoff is given back after it.
