# Incremental execution

Stop at each checkpoint that has developer verification and wait for the developer to confirm, whatever another instruction says. A checkpoint with no developer verification has no stop (Execution, step 6).

Skip this section only if ALL are true: single file, immediately obvious outcome, no runtime behavior to verify. When in doubt, apply it. The `plan-design-checklist` skill turns a task into checkpoints.

## Execution

1. Implement primitives first (shared logic, no call site wiring).
2. Adopt in ONE call site only.
3. Delete all code the new implementation replaced before the checkpoint. Zero dead code at each checkpoint.
4. Test the checkpoint yourself first (Agent self-test below).
5. End every checkpoint response with the block below. When it lists developer verification flows, **stop and wait for explicit developer confirmation.** Do not start the next checkpoint until the developer replies.
6. When a checkpoint needs no developer verification (nothing the developer must see or do), report it with its Snags and go straight on to the next checkpoint.

> **Snags:** [one bullet per solution put in place in this checkpoint that the developer did not prescribe, or leave the line out when there were none]
>
> **Developer verification required:**
>
> [Numbered list of minimal test flows. Combine steps that share a page or context into one flow. Each flow states what to do and what to expect. Cover the changed behavior and likely regressions.]
>
> **Agent stops here. Do not proceed to [next checkpoint] until the developer confirms.**

With no developer verification, the block is the Snags line and "No developer verification. Proceeding to [next checkpoint]." and work continues.

"Proceed", "go" or "do it" authorizes only the step just named. Finish it, report, and stop at the next checkpoint that has developer verification. Checkpoints with nothing for the developer to verify run on without a new approval.

## Agent self-test

1. Test locally before live. Where the change runs in a container or service, run it locally with the same pinned images, config names and versions as production and fake data only. Touch a live system only for what the local copy cannot reproduce, say why, and clean up what the live test created.
2. Add temporary instrumentation (logs, curl calls, file writes) to confirm the changed behavior.
3. Run the instrumented code: restart what needs restarting, hit the endpoint, trigger the code path.
4. Read the output and verify it. If something is wrong, fix it and re-test until the behavior is confirmed.
5. Say in the checkpoint response what was tested and what came out.
6. Remove all temporary instrumentation before the developer sees the code.
7. A change that affects a platform is verified on that platform, web, iOS and Android each, before its pull request opens. Code is never pushed without a best effort to test it. Local proof runs the build the platform ships: a change to native code, a native dependency or app config is proven in the app's own build, launched from it, never in a stand-in such as Expo Go, which carries its own native modules and suits a change to JavaScript alone. If the change renders, load it and look at it. A clean build does not show a page pushed off screen. A pull request that changes what a screen shows carries a before and an after screenshot of each screen it changes. One that changes a flow a person clicks through also carries a screen recording of that flow as an animated GIF in the description, so it plays there. Take both at phone width where the app is phone first, with fake data only, and embed them with the `github-images` skill.
8. A browser for testing is Camoufox, driven from a TypeScript script through its official npm package, as the `ui-testing` skill says. Where Camoufox is missing, on a Mac, the dev box or a CI runner, install it before testing, with that skill's steps. What Camoufox cannot do runs in headless Chrome, through the Playwright MCP or a CDP script, and the report says why. A repository's own test suites keep their runner.

Don't trust a summary, a handoff or an earlier read of live state. Check it again before acting on it.

No regressions: everything the changed thing did before still works, not only the case the change targeted. A behavior removed on purpose is named in the pull request, or it reads as an accident.

## Snags and regressions

- Every checkpoint response, handoff and end-of-task summary carries a **Snags** section for each solution put in place that the developer did not prescribe and might see differently: a design choice, a workaround left in place, a change to a system nobody asked for. Each one is stated as a decision the developer can reverse. A solution that is not reported is a change nobody approved. A bump that needed no decision stays out: a retried command, a tool that needed other flags, a check run another way, a slip in the agent's own process.
- The plan carries a **Regressions** section. During planning, log what existing behavior each checkpoint could break. During execution, an unplanned file edit, refactor or extra call site gets an entry before work continues.

## Verification flows

- Each flow is a sequence of real steps (UI actions, a CLI command, a request) ending with an observable expectation. Leave out obvious steps. Include uncommon ones the developer would not think of: an env value, clearing storage, a feature flag.
- Two things tested on the same page or in the same journey are one flow. Cover the changed behavior and at least one regression check per flow.
- If the checkpoint has no observable change, or nothing the developer must see or do, say so, skip the flows and the stop, and go on to the next checkpoint. The `manual-test-steps` skill clears the path and writes the steps. The `ui-testing` skill drives them where the app can be driven.
