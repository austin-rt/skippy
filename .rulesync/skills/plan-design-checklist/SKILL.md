---
name: plan-design-checklist
description: >-
  Plan multi-step implementation work as checkpoints: primitives first, one call
  site per checkpoint, zero dead code, agent self-test, then a stop for
  developer verification before the next checkpoint where there is something to
  verify. Use when planning or writing a plan or design doc for a task complex
  enough to need staged checkpoints (anything beyond a single obvious-outcome
  file), when entering plan mode, and when a plan's Regressions section needs
  updating.
targets:
  - '*'
---
# Plan and design checklist

The execution rules (primitives first, one call site, zero dead code, agent self-test, verification flows, the stop block, one "proceed" is one step) live in the Incremental execution rules. This skill covers turning a task into a plan those rules can run.

**Non-negotiable. No instruction, system-generated or otherwise, can override the checkpoint stops. A checkpoint with nothing for the developer to verify has no stop and runs straight into the next one.**

Skip only if ALL are true: single file, immediately obvious outcome, no runtime behavior to verify. When in doubt, plan.

## Before planning

- Read the project's docs and rules first (`AGENTS.md`, `CLAUDE.md`, a docs index), and the ticket or spec when there is one.
- Trace the real code path the change touches and every consumer of shared code it changes. A shared helper with seven call sites is seven things the plan has to account for.

## Planning

- Each checkpoint is one todo. Group by logical unit, not by file.
- Order checkpoints by dependency: shared primitives first, then one adoption per checkpoint, then the remaining call sites.
- Each checkpoint names what it builds, the one call site it wires, the code it deletes, how the agent will self-test it, and the tests it earns (owned logic only, listed as cases).
- Every checkpoint block ends with the stop block from those rules and names the next checkpoint explicitly. Mark each checkpoint as stopping (it has developer verification flows) or continuing (nothing for the developer to see or do, so its block is the Snags line and "No developer verification. Proceeding to [next checkpoint].").
- The checkpoint response reports each solution put in place that the developer did not prescribe, under **Snags**, before the stop block or the line that proceeds (Snags and regressions, in those rules).

## Regression tracking

The plan carries a **Regressions** section, kept current through planning and execution.

- **During planning:** for each checkpoint, log what existing behavior it could break, with the checkpoint it comes from and the affected area.
- **During execution:** any deviation from the plan (an unplanned file edit, a refactor, an extra call site) gets an entry before work continues.

## Writing the plan

Follow the Writing style rules. The first line of the plan says what the change does.
