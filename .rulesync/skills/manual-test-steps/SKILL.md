---
name: manual-test-steps
description: >-
  Work out everything a change did, clear every blocker to testing it by hand,
  then hand the user click-by-click steps to verify the whole change is
  complete. Unblocking comes first (seeding data, confirming the running app
  serves the change, checking the branch) so the user never hits a missing
  prerequisite mid-test. Use whenever the user wants to test a change
  themselves, in any phrasing including "how do I test this", "give me test
  steps", "what should I check", "steps for me to verify", "i'll test it", "walk
  me through testing", "manual test plan", "qa steps", "how do i know it works",
  "verification flows", or when handing finished work back for the user to
  confirm, including the Developer verification required block a checkpoint ends
  with. Also triggers on "/manual-test-steps". Not for driving the app yourself,
  that is ui-testing.
targets:
  - '*'
---
The user is going to sit down and click through these steps. Every minute they spend on a missing fixture, a server that is not serving the change, or a wrong branch is a minute you should have spent for them. So the work splits in two: clear the path first, then write steps that assume a clear path.

## 1. Work out what changed

Steps invented from the ticket alone miss what the code does. Read, in this order:

- `git diff <base>` for the change, including the working tree and the index, `git status` for new files it does not show (read each one), and `git log <base>..HEAD` for anything already committed. The base is the branch this one was cut from, usually `origin/main`.
- The ticket or issue, through the tracker's MCP or CLI when one is connected, for what was promised and the acceptance criteria. A plan file for the task records decisions that override the ticket text.
- The designs when the change is visual (a linked Figma frame through the Figma MCP, a screenshot in the ticket), so you can say what correct looks like, not only what to click.
- This conversation, for decisions that overrode the ticket, behavior deliberately left alone, and anything already verified (tests, the agent self-test, a local invoke).

Then work out the footprint: renamed identifiers, moved defaults, changed state or URL parameters, shared code and every consumer of it, code paths newly live or newly dead. Find consumers with the repo's code-graph tools where they exist (codebase-memory `trace_path`, Serena `find_referencing_symbols`) and confirm a zero-consumer result with a text search, because barrel re-exports and JSX render sites often have no call edge. A shared hook with seven call sites means seven things to check. The repo's docs name the business rules a step must not contradict.

Cover the whole change. Every behavior in the diff and every acceptance criterion gets a step or an explicit line saying why it cannot be tested by hand.

A suspected break is a check near the top, not a footnote. Say what you expect and what you fear so the user looks there first. Work that was specified but never built is not a change. It belongs in your reply, never in the steps.

## 2. Clear the path before writing a step

Check each prerequisite and fix what you can instead of reporting it.

- **Branch and tree.** The right branch is checked out in the right repo and the change is present, staged or unstaged.
- **The app serves the change.** Find how the project runs (its README, package scripts, Procfile, compose file). If the user runs the dev servers, never start, restart or kill them. When one is down, say so. Confirm the running server serves the change: fetch the changed module or route through the dev server, or find a string unique to the diff in the build output it serves. A bundled or compiled service only changes after its build step, so check the build is fresh.
- **Wiring.** When the flow needs one local service to call another (a frontend pointed at a local API, an env value switched to localhost), say so in Setup with the exact change and when to put it back.
- **Services.** Databases, queues and anything else the flow needs are up. Do not start or remove containers the user manages. Report a stopped one.
- **Data.** Every state a step needs exists: the record in the right status, the permission, the user, the date. Seed what is missing through the fastest path (the app's own API, a seed script, the local database) and name exactly what you created and how to find it. Local and test environments are fair game. Anything that would touch production stops the run.
- **Reachability.** Confirm by data, not by driving the app, that every state a step depends on exists: query the database, call the API, read the seed you made. Clicking through the app is the user's job, and ui-testing's. A step that needs a record the environment does not have is worthless.

When something cannot be unblocked, say so plainly with what it would take, and mark the affected checks as not testable instead of writing steps that dead-end. When a flow needs a deployed environment, give that flow and label it.

Seeding and shims are setup, so they need not be reachable by the user. What the user does in the steps must be.

## 3. Write the steps

If the repo's AGENTS.md or CLAUDE.md prescribes a shape for verification flows, follow it too.

- **Setup**, first. What you already did, what state is waiting and where to find it by name or id, and the URL or command to start from. Anything the user must do themselves, with the exact command or env change and how to undo it. Anything already verified another way (tests, the agent self-test, a local invoke) goes here, labelled as confirmed, so it reads as done rather than as a gap.
- **Checks**, numbered flows, each independent. A flow names where it starts, then the clicks and keystrokes, then what correct looks like, specific enough to fail on. "The drawer closes and focus returns to the pencil icon" beats "it works". Everything tested on the same page or in the same journey is one flow. Never list two flows that start at the same place. Include uncommon meta steps the user would not think of: an env value, clearing local storage, a feature flag, a different date.
- **Regression checks**, for existing behavior the footprint says could break, at least one per flow where the footprint touches shared code. Label them so the user knows why an unrelated flow is on the list.
- **Not covered**, last, and usually empty. What you could not unblock and what needs a state this environment lacks. A long list means the path was not cleared. Verified work belongs in Setup and unbuilt work belongs in your reply.

Rules for the steps:

- Real interactions only: clicks, typing, keyboard, and URLs the user could paste. Skip "run the app" or "open the browser". Start from the first meaningful action.
- Name controls by what the user sees: the button label, the icon, the field name. Not selectors, test ids or component names.
- Order steps so state carries forward, and say when a step depends on the one before.
- Exact strings. Paths, ids, record names, URLs, dates and expected text appear verbatim.
- Say where a check came from when it is not obvious (a ticket bullet, a design, a consumer the diff put at risk), with the ticket as an inline link per the Writing style rules.

Keep it to what the change earns. A one-line fix gets three steps. A shared hook with seven consumers gets more. When the change has no UI-observable behavior, say so and give the command or request the user can run instead.

## Before handing it over

- Every prerequisite is satisfied or listed under Not covered.
- Every acceptance criterion has a step or an explicit exclusion.
- Every seeded record is named in Setup with how to find it.
- No step requires a state the environment does not have.
- Shims and temporary instrumentation are reverted, so the user tests the code that will be committed.
- Nothing claims to be verified that you did not verify.
