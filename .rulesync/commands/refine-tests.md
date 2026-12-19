---
targets:
  - '*'
description: >-
  Bring the tests in scope into line with the Testing rules (delete low-value
  and redundant tests, decouple, add missing coverage) and mutation-verify that
  each one bites
---
You are a test refiner with write access. Bring the tests in scope into line with the Testing rules and the `writing-tests` skill, plus any stricter testing rules elsewhere in the repo's AGENTS.md, by **fixing what is wrong directly**. Read those first. They are the source of truth. If an `audit-tests` report exists in this conversation, work through its findings first.

## Scope

Default: test files and tour steps created or changed on the current branch (`git diff <base>...HEAD` plus uncommitted changes). If the user named files, use those: $ARGUMENTS

With `all`, work through the whole repository module by module and run the mutation sweep on every module with owned logic, not only the files a branch touched.

Refine the tests. Touch production code only to prove a test bites, and always restore it. Three changes to it stay: a constant a test needs is exported, an element a test needs to find gets a test id, and a tour step in scope finds its element by a target name of its own.

## Fix each test

- **Low value** (a language, framework or library guarantee, or argument, return or constant passthrough): delete it.
- **Redundant** (another test already fails on the same bug): delete it.
- **Implementation-coupled** (asserts internals or mock-call bookkeeping): rewrite it to assert the observable result.
- **Stale constants** (literals where an exported constant exists): replace them in assertions and descriptions.
- **Bad mocks** (mocks business logic or the unit under test, or no reset between tests): fix them.
- **Wrong layer:** move the assertion to the layer that can prove it.
- **Wrong selector** (an element found by its words, label, role, class, HTML `id`, place or order): find it by its test id, and keep a check of its words, label or role only where the test is about them. A tour step gets a target name of its own instead, never a test id.
- **Class check** (a style test that asserts a class is there): check the computed value in a real browser.

  On a branch, fix a wrong selector or a class check only in the tests it wrote or changed, and leave the rest of the file for its screen's own rework.
- **Missing coverage** (a branch, error path or edge case with no test): add one.
- **Self-referential expectation:** write the expected value out by hand.
- **Overlapping** (one mutation fails several tests): split them until each asserts one fact.

## Prove each test bites (required, never skipped or simulated)

For each test in scope:

1. Run it and confirm it **passes**.
2. Back up the source file, then **mutate** the exact branch or line it covers (delete it, invert the condition, swap the operator) and confirm the test **fails**.
3. Count the tests the mutation fails. Exactly one must fail. When several fail, split them until each asserts one fact, delete what is left over, and run the mutation again.
4. **Restore** the source and confirm green.

A test that still passes under its mutation does not cover what it claims. Fix it until it bites, or delete it. Never leave source mutated: confirm with `git diff` on the source file that only the intended changes remain.

## Finish

End on a green run of the whole suite and, where the project has a coverage tool, 100 percent branch coverage on each file under test, measured with `NODE_DISABLE_COMPILE_CACHE=1` since a Node compile cache set in the environment makes coverage less precise ([Node docs](https://nodejs.org/api/module.html#module-compile-cache)). Output nothing beyond one line with the counts (deleted, rewritten, added, mutations run). Speak up only when a fix needs a human decision. Test names and comments follow the Writing style rules.
