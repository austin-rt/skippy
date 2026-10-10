# Testing

## When a change earns a test

- **Bug fix:** write a regression test at the lowest layer that reproduces it, watch it fail against the unfixed code, then fix and watch it pass.
- **Feature:** test the owned logic each checkpoint adds, inside that checkpoint. List the cases before writing any.
- **No owned logic** (wiring, config, copy, a passthrough wrapper): no new test. Say so and let the self-test and verification flows cover it.

## What to test

Test behavior this application owns. The question: does this application own this behavior, or does the runtime or framework guarantee it? If the behavior would be correct in any reasonable implementation, it is not worth testing.

**Do not test:** argument passthrough, constant propagation, return value forwarding, existence checks without asserting content, that a component renders without crashing, or platform guarantees (the language, the DOM or the browser working).

**Do test:** conditional logic and branching this application owns, what a function deliberately ignores, error paths with explicit handling, and behavior that changes with domain input. If the source has a defensive guard, test it. A one-line wrapper over a third-party hook or client has no logic of its own: test the pure functions pulled out of it instead.

If a test would still pass after deleting the branch it claims to cover, it is not a useful test. Apply this per branch, not per function.

## Choosing the layer

Use the layers the project already has. Pick the layer by what only it can prove, and never assert the same fact in two layers.

- **Unit:** pure functions pulled out of the code. Branch coverage lives here.
- **Component** (a Storybook play, Testing Library, Playwright component tests): visual facts after render, and interactions on one component that end at rest. The `storybook-play-tests` skill sets which play tests earn their place.
- **End to end** (Playwright, a request against the running service): a journey through the real entry point, and proof that our layer leaves a wrapped library's own interactions working. One test per interaction is enough.

Before writing each case, name the production bug it would catch. If an existing test would already fail on that bug, the new case is redundant.

## Writing tests

- Assertions and test descriptions use the source's exported constants, never literals. Export a constant from the source when it is an inline literal.
- Never suppress or work around a failure. Fix the root cause. If two attempts at the same error each produce a different error, stop and present the situation.
- Never change project config to fix a test environment problem before reading the maintainers' docs for the proven fix.
- Check an import is not deprecated before adopting it.
- Mock only external dependencies: network, third-party libraries, time and randomness. Reset mocks between tests.
- Follow the project's test placement. With no convention, colocate `*.test.*` beside the source.

## Verify each test bites

Reasoning that a test "would fail if the branch broke" does not count. For every test: confirm it passes, mutate the exact branch or line it covers (delete it, invert the condition, swap the operator) and confirm that test fails, then restore the source and confirm green. Back the file up before mutating and never leave source mutated.

## When a suite is complete

1. High-value tests written per the rules above, and green.
2. 100 percent branch coverage on the file under test with the project's runner scoped to that file. If the project has no coverage tool, say so and rely on the mutation sweep.
3. A mutation sweep over every branch and boundary, each confirmed to fail its own test, then reverted.
4. The full suite green, plus one run through a real entry point that exercises the touched code.

The `audit-tests` subagent reports what is wrong with a suite. `/refine-tests` fixes it.

## Selectors

Component tests query by ARIA role, then by label, never by test id. Only end-to-end tests select by test id, named `{domain}-{feature}-{action}-{element}` in kebab-case with any dynamic id last. Production code never selects on a test id.
