---
name: task-handoff
description: >-
  Write a task handoff for another agent as one plain-text codeblock in the
  current chat, with no markdown inside, covering what was learned, what was
  done, what remains, and the exact state to resume from, filtered to what the
  next agent needs for this one task. Also turns a description the user supplies
  into the same handoff prompt. Use whenever the user asks for a handoff,
  hand-off, handover, transfer notes, "pass this to another agent", "so I can
  paste this into another agent", "summarize where we are for a new session",
  "write up what you did so far", "continue this in a fresh session", "context
  is getting long", "where did we leave off", or when a session is ending with
  work left on a task. Also triggers on "/task-handoff", "/handoff" and "handoff
  doc".
targets:
  - '*'
---
The reader is an agent with none of this conversation's context. From the block alone it must continue the task without re-researching, without redoing finished work, and without acting on stale state. Every rule below serves that reader.

If the project defines its own handoff format or location (a handoff rule in its CLAUDE.md or AGENTS.md), follow that instead and use this skill only for the filter and the checks.

## Output

- The reply is the codeblock and nothing else. No line before it, no line after it. The user pastes the block as-is.
- Plain text inside the block. No markdown headings, bold, backticks, tables, link syntax, or arrows. Section labels are uppercase words on their own line. Lists are hyphen lines. Ordered steps are numbered 1, 2, 3.
- Full sentences in normal English. No compressed shorthand: the reader has no context to decode fragments.
- Exact strings. Paths, branch names, commands, flags, identifiers, error text and numbers appear verbatim. A wrong path costs the next agent more than a long line.
- One task per block. Cover the task the user names, or with none named, the task the conversation is mainly about. If another task is open in the same conversation, add one line at the end of REMAINING naming it and its next step so it is not lost. Never merge two tasks into one block.
- Write a file only when the user asks for one. Then write the same plain text to the path they name, or with none named to `temp/handoffs/<descriptive-name>.md` in the repo when `temp/` is git-ignored, else to the session scratchpad, and say where it went.

## When the user supplies the content

When the user describes work to hand off instead of pointing at this conversation, turn their text into the same template. Use the imperative mood, keep every requirement, constraint and technical detail, drop the repetition, and put what finished looks like under CONTEXT. Leave out LEARNED, DONE and STATE when nothing has happened yet.

## Relevance filter

For every line ask: without this, would the next agent redo work, break something, or make a wrong decision? Delete the line otherwise. Length follows from this filter, not from a target. A handoff that runs past about 120 lines usually means the filter was skipped.

Include:
- Decisions and their reasons, especially ones that override a ticket, a plan, or the obvious approach.
- Facts that cost effort to verify, with where they were confirmed (file and line, command output, document). These lines save the most time.
- Dead ends and why they failed, so they are not retried.
- Exact current state: branch, uncommitted files, running processes the agent started, temporary shims or instrumentation still applied, side effects in external systems.
- Gates run and their results, so passing gates are not re-run and failing ones are not forgotten.
- Pending user decisions, checkpoint stops, and anything the user said must not happen (no commit, never edit block X).

Exclude:
- Narration of tool calls and the order things were tried.
- General repo knowledge already in CLAUDE.md, AGENTS.md or the docs.
- Memory contents and personal preferences already loaded for every session.
- Side conversations unrelated to the task.
- Anything the next agent can rederive with one command.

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

RULES THAT STILL APPLY
- <constraints the user or the project set for this task>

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

## Before sending

- Every REMAINING step can be started without asking the user a question.
- Every path and command named exists or ran in this conversation.
- No markdown syntax inside the block.
- Every constraint the user stated for this task appears under RULES THAT STILL APPLY.
- No line describes a different task, except the single pointer line.

## Snags

A handoff carries a Snags section for each solution put in place during the task that the developer did not prescribe and might see differently, stated so the reader can reverse it. Bumps that needed no decision stay out.
