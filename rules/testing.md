# Testing

## When a change earns a test

- **Bug fix:** write a regression test at the lowest layer that reproduces it, watch it fail against the unfixed code, then fix and watch it pass.
- **Feature:** test the owned logic each checkpoint adds, inside that checkpoint, and add each journey a person completes in it as an end-to-end test on every platform the feature ships to. List the cases before writing any.
- **No owned logic** (wiring, config, copy, a passthrough wrapper): no new test. Say so and let the self-test and verification flows cover it.

## What to test

Test behavior this application owns. The question: does this application own this behavior, or does the runtime or framework guarantee it? If the behavior would be correct in any reasonable implementation, it is not worth testing.

**Do not test:** argument passthrough, constant propagation, return value forwarding, existence checks without asserting content, that a component renders without crashing, or platform guarantees (the language, the DOM or the browser working).

**Do test:** conditional logic and branching this application owns, what a function deliberately ignores, error paths with explicit handling, and behavior that changes with domain input. If the source has a defensive guard, test it. A one-line wrapper over a third-party hook or client has no logic of its own: test the pure functions pulled out of it instead. Owned logic is owned wherever it lives, scripts and build patches included. Every log line, alert and stored result that can carry an error's text has a test that it carries no personal data.

If a test would still pass after deleting the branch it claims to cover, it is not a useful test. Apply this per branch, not per function.

## Choosing the layer

Use the layers the project already has, and add the end-to-end layer a platform the change ships to lacks. Pick the layer by what only it can prove, and assert each fact in one layer only.

- **Unit:** pure functions pulled out of the code, the decisions inside hooks, effects and stores included. Branch coverage lives here.
- **Component** (a Storybook play, Testing Library, Playwright component tests): visual facts after render, interactions on one component that end at rest, and what a hook does that cannot be pulled out. The `storybook-play-tests` skill sets which plays earn their place.
- **Integration:** our code across one real boundary: a route through its router, SQL against the owner's real schema in the pinned Postgres image, a queue handler fed a real batch, a script with its outside commands stood in. A fake sits only at the network edge.
- **End to end** (Playwright on web, Maestro on iOS and Android, a request against the running service): each journey a person completes, through the real entry point, asserting the outcome it exists for, not only that a page answers.

Before writing each case, name the production bug it would catch. If an existing test would already fail on that bug, the new case is redundant.

## How tests are written

The `writing-tests` skill says how. Load it before writing, changing or reviewing a test. These hold everywhere:

- Each test asserts one narrow fact, with its expected value written out by hand, and each mutation fails exactly that one test.
- Every test finds an element our code draws by its test id, `data-testid` on the web and `testID` in React Native, and every tour step by a target name of its own. Neither finds it by its words, label, role, class, HTML `id`, place in the page or order in a list. Words, labels and roles are checked where the test is about them. A style test checks the computed value in a real browser, never that a class is there.
- A call, webhook, shared table or shared note shape between services is tested on both sides against one contract, not against two hand-written fakes.
- Every test runs, offline, in a check that must pass before the code ships live.
- Each repository's coverage run covers all its owned code and fails below a floor that only rises, toward 100 percent.
- A repository with an end-to-end layer keeps a list of its flows that its tests name, and an end-to-end line coverage floor. Both only rise, and a check holds them. A repository with a native app runs its native flows on iOS and Android, on whichever devices the setup has, with the app's own build, every flow at the commit a pull request opens with and the flows a later commit touches at that commit, since no pull request check can, and the repository's own command checks that run.

The `audit-tests` subagent reports what is wrong with a suite, or with a whole repository when given `all`. `/refine-tests` fixes it. The `coverage-analyst` subagent reports the owned branches no test runs.
