---
targets:
  - '*'
description: >-
  Update project docs to match the code. Verify each claim against source, fix
  drift, and keep only what code cannot show.
claudecode:
  argument-hint: '[doc paths or area, default: all project docs]'
---
# update-docs

Writing style for every doc you edit: the Writing style rules.

## Philosophy

Documentation exists only for information that cannot be derived from code. Implementation details (file paths, type shapes, component trees, API signatures) belong in the code. Agents read source on demand, and frontloaded copies drift.

Only document behavioural rules, external constraints, environment details, known data gaps and non-obvious gotchas.

## Detect first

- Where docs live and which are the maintained ones (`docs/`, `README*`, `AGENTS.md`, `CLAUDE.md`). Respect a stated target set of files. Do not grow it.
- Read-only material: vendored or extracted reference docs, generated docs, historical records. Never edit these.
- The project's docs-check script or linter, if any.

## Execution

1. Diff check. Find the last doc commit (`git log -1 --format=%H -- <doc paths>`), then review code changes since.
2. Verify each remaining claim in the maintained docs against the code that defines it:
   - Behavioural rules and special cases, against the logic that implements them.
   - Commands and scripts, against the package manifest, Makefile or task runner.
   - Env vars, against actual usage in code and env templates.
   - CI, hook and deploy steps, against the hook and workflow config.
   - Security and access rules (middleware, same-origin checks, auth gates), against the code.
   - Styling or framework overrides the docs call out, against the real files.
   - External constraints and data gaps, against the sources they cite.
3. Fix inaccuracies by updating the docs to match the code. Where a doc states a business rule and the code breaks it, the code may be the bug: ask instead of rewriting the rule.
4. Remove implementation details that crept in.
5. Remove or flag references to things that no longer exist.
6. Run the project's docs-check script if there is one, and confirm no broken links or naming issues.

## What not to add

- File paths or directory structures (use `find` or `ls`).
- Type definitions or interfaces.
- API route signatures.
- Component or module descriptions.
- State management details.
- Anything an agent can learn by reading source.
