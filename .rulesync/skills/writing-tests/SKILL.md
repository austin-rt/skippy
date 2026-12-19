---
name: writing-tests
description: >-
  How to write, prove and place tests in a repository, extending the
  Testing rules: contracts between services, hand-written
  expectations, one narrow fact per test, proving each test bites with exactly
  one failing test per mutation, coverage floors, where tests run, and
  selectors. Use before writing, changing, reviewing or auditing any test, and
  when adding a call, webhook, shared table or shared note shape between
  services.
targets:
  - '*'
---
# Writing tests

These extend the Testing rules. Adapted in part from superpowers' [writing-good-tests](https://github.com/obra/superpowers/blob/main/skills/test-driven-development/writing-good-tests.md) (MIT), [Software Engineering at Google, chapter 13](https://abseil.io/resources/swe-book/html/ch13.html), Martin Fowler's [ContractTest](https://martinfowler.com/bliki/ContractTest.html) and Ham Vocke's [The Practical Test Pyramid](https://martinfowler.com/articles/practical-test-pyramid.html).

## Contracts between services

Every call from one service to another, every webhook, every shared table and every shared note shape is tested on both sides against one contract, never against two fakes written by hand.

- The contract is the owner's OpenAPI description. A shared table's contract is the owner's migrations. A shared note's shape is a JSON Schema in the owner's description.
- The owner passes every answer it gives, success and refusal, through the response schema in its own description.
- The caller pins the owner's description (the API descriptions rules) and builds its fakes from the pin, so a fake answer the pinned schema refuses fails the caller's test. A named check step in the caller's pipeline, not a test, fails when the pinned copy differs from the owner's file at the pinned commit.
- A caller's SQL runs against the owner's migrations in the pinned Postgres image.
- A fake of an outside service, such as a payment provider's API and webhooks, has a contract test that runs the same cases against the fake and against answers recorded from the real service, kept as fixtures with personal data removed. The fake's own tests are not coverage of the contract.

## Writing a test

- Each test asserts one narrow fact, and it is the only test that fails when that fact breaks.
- Each `describe` and `it` states the behavior in a plain sentence, so the suite reads as the description of what the code does.
- An expected result is written out by hand, as a literal or a checked fixture: the outgoing payload, the row read back, the mapped object. An expectation computed by the code under test, or by a helper it calls, passes whatever that code does.
- A named value in an assertion or a test description uses the source's exported constant, never its literal. Export a constant from the source when it is an inline literal.
- A script or config is tested by running it on controlled input and checking what it did, never by matching its text.
- Never suppress or work around a failure. Fix the root cause. If two attempts at the same error each produce a different error, stop and present the situation.
- Never change project config to fix a test environment problem before reading the maintainers' docs for the proven fix.
- Check an import is not deprecated before adopting it.
- Mock only external dependencies: network, third-party libraries, time and randomness. Reset mocks between tests.
- Follow the project's test placement. With no convention, colocate `*.test.*` beside the source.

## Prove each test bites

Reasoning that a test "would fail if the branch broke" does not count. For every test: confirm it passes, mutate the exact branch or line it covers (delete it, invert the condition, swap the operator) and confirm that test fails, then restore the source and confirm green. Back the file up before mutating and never leave source mutated.

Each mutation fails exactly one test in the layer that owns the mutated code. A mutation that fails none leaves that behavior uncovered. A mutation that fails several means those tests assert the same fact: split them until each asserts one, and delete what is left over.

## When a suite is complete

1. High-value tests written per these rules, and green.
2. 100 percent branch coverage on the file under test with the project's runner scoped to that file, run with `NODE_DISABLE_COMPILE_CACHE=1` since a Node compile cache set in the environment makes coverage less precise ([Node docs](https://nodejs.org/api/module.html#module-compile-cache)).
3. A mutation sweep over every branch and boundary, each failing exactly one test, then reverted.
4. The full suite green on the pull request's checks, never run whole on a shared machine, plus one run through a real entry point that exercises the touched code.
5. The repository's coverage run covers all of its owned code with the runner it has: Vitest's or jest's thresholds, `node --test --experimental-test-coverage` with its `--test-coverage-*` floors, or coverage.py for Python. It fails below a floor set at today's figure and named in the README, and a change that raises a figure raises the floor. The target is 100 percent. A file excluded from coverage names, beside the exclusion, the test that covers it.

## Where tests run

Every test runs in a check that must pass before the code ships live: the checks on a pull request and on the release or, for a slow gate, the build that ships the image. The README's Tests section names each suite, its command and the check that runs it. A test file no check runs is wired in or deleted. A test needs no network, account or live system. A comparison that must read another repository, such as a pin against its owner, is a named check step in the pipeline, not a test. A doc that says something is checked names the test or check step that does it.

## Selectors

- Every test, component, play and end to end alike, finds an element by its test id, an attribute made only for that: `data-testid` on the web and `testID` in React Native, which react-native-web writes out as `data-testid`. Playwright, a play and Testing Library read it with `getByTestId`, and a Maestro flow with `id:`. Never by its words, label, role, class, HTML `id`, place in the page or order in a list (`first()`, `nth()`, `index:`), which change while the thing under test still works.
- A test id is named `{domain}-{feature}-{action}-{element}` in kebab-case with any dynamic id last, so each row of a list has its own. A shared component forwards its `testId` prop to its main interactive element. An element with no test id gets one in the change that writes its test.
- Words, labels and roles are checked on the element once it is found, where the test is about them, with a matcher such as `toHaveAccessibleName`. That a button has a name at all is proven by Storybook's accessibility check on the shared component, not by how a test finds the button.
- A style test checks the computed value in a real browser against a value written out by hand (`toHaveCSS` in Playwright, `getComputedStyle` in a play), never that a class is there. A class can be present while the screen looks wrong.
- An element our code does not draw, such as a field in a payment provider's frame or a phone's permission prompt, cannot carry our id. Find our element around it by test id where there is one, then use the id or name attribute its owner gives it, and its words only when it has neither.
- A tour step finds its element by a target name of its own, given to the element for the tour, and by nothing in the list above. It never uses the test id either: production code never selects on a test id.
- A test that finds elements another way, or checks for a class, is converted when its screen's tests are reworked, not inside an unrelated change.
