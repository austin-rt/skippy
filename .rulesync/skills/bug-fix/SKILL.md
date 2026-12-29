---
name: bug-fix
description: >-
  Triage and fix a bug in any repository: check whether it exists on the target branch, find or file its ticket with
  screenshots, decide whether it is fixed now or goes to the backlog, then cut a branch named for its issue, write the
  regression test that fails first, fix the root cause, and prove the fix through the UI or the API with a before and
  after. Use for any bug report, failed run, wrong behaviour or broken flow, for every bug, gap or broken thing found
  during other work, on "fix this bug", "this is broken", "fix #N", and "/bug-fix".
targets:
  - '*'
---
The repository's own layer (its README and AGENTS.md) names the integration branch, the local stack,
the checks and the way a pull request gets in. Where this skill says `develop`, read the integration branch that layer
names. Where they differ, the repository wins.

Every issue found goes through this skill: one reported on its own, and one met during other work. Steps 1 to 5 are
the triage, and nothing in them asks the developer anything or sends a push. Only an issue that exists on the target
branch gets a ticket: a transient one that never reaches it gets none. A find that blocks the work in hand is fixed in
place, with a ticket where one is needed.

## 1. Does it exist on the target branch?

Run the case against `develop` as it is now, or whichever branch the current work's pull request targets, before
touching code. A bug that does not reproduce is not fixed by guessing.

- Read the code path from the entry point the report or the find names (a job, a route, a screen) to where it goes
  wrong, and name the cause from evidence: the log line, the request and its answer, the line of code.
- Run it for real on the target branch's code: the local stack built from it (pinned images, fake data only), or the
  dev environment for what only it runs. Drive the same entry point, through the UI or the API, with made-up input
  shaped like the failing case. Never real customer data.
- Keep the evidence as the "before": the answer, the screenshot, the log line, the row.
- Found during other work and absent from the target branch: a commit in the current work introduced it, a
  regression or a new bug. Fix it on the current branch with its regression test (steps 7 to 9), with no ticket and no
  branch or pull request of its own. The triage ends there.
- Reported on its own and not reproduced: check the report's version against `develop` (it may be fixed there
  already, then say which change fixed it and close the issue once that ships), then change the input, not the code.
  Report it as not reproduced only after that.

## 2. Pre-existing: is there a ticket?

The `create-ticket` skill's search, open and closed, answers it. Read every comment on a match: the reporter may
already have found the cause, or found it is not this repository's (then say so in the issue and stop). A match gets
what was seen as a comment, with its screenshots.

## 3. No ticket: file one

File it with the `create-ticket` skill, in the repository that owns the work (its own rules for issues): Condition, Expected
result, Otherwise, Specifics (the platform, the screen, the steps, the words on screen) and the screenshots, embedded
with the `github-images` skill. A find with no screen, such as a setup gap on a machine, carries the command and its
output. Ids only: a real person's case is named by its record's id and nothing else.

## 4. Decide when it is fixed

It blocks when a customer, a staff user or an engineer cannot reach a control, complete a step or get its result,
when it loses data, opens a security hole or exposes personal data, or when the item in flight's acceptance checks or
release cannot pass without it.

- A pre-existing issue that blocks is fixed in place, in the item in flight: steps 6 to 10.
- A bug someone asked to have fixed ("fix #N", a report handed over to fix) is fixed now: steps 6 to 10.
- Either one, in the repository of the item in flight, is fixed on that item's branch and in its pull request, with its
  own line naming the ticket. It gets its own pull request against its ticket when one has to ship without the other, or when that
  pull request is approved already.
- Everything else goes to the backlog. The skill stops once its ticket is filed or
  commented on.

## 5. What reaches the developer

No question and no push.

## 6. The branch

From the latest `develop`, in a worktree when other sessions share the checkout:
`fix/<issue number>-<short description>`, the description a few words in kebab-case naming the bug, such as
`fix/12-address-country`. Bugs you fix in one repository share one branch and one pull request, each with its own
regression test and ticket, unless one has to ship without the others.

## 7. The regression test, failing first

At the lowest layer that shows the bug (a unit test of the function, else a component test, else a request against
the running service), write the test that names the reported case. Run it against the unfixed code and watch it
fail. That failure is the proof the test catches this bug.

## 8. The fix

Fix the root cause once, in the shared code, after finding every caller of what you change. No workaround over the
symptom, no raised timeout, no swallowed error. Keep the fix to the bug: anything else found on the way goes through
this skill.

## 9. Prove it

- The regression test passes, and fails again under a mutation of the fixed line. Back the file up, mutate, run,
  restore.
- The type check, the lint and the tests the fix touches pass. The full suite runs in the pull request's checks.
- The same case as step 1, through the same UI or API entry point, on the fixed branch: the "after". Drive a UI with
  the ui-testing skill, an API with the real request. The after must show the reported behaviour gone and the rest
  of that flow unchanged.
- Once the fix is on develop, run the case once more on the dev environment through its own deploy, where the
  repository has one.

## 10. The pull request

Open it into `develop` as the repository says, naming the issue it ships, with auto-merge on where the repository uses it. The description holds what was
wrong and why, the fix, the regression test and its mutation, and the before and after, embedded with the
`github-images` skill, with no real person's data. Answer every point of a review in one push, fixing the code where the
reviewer is right, until it merges. The issue closes when the release that carries it reaches production, through its
`Closes #<issue>`.

## Report

End with the triage call (introduced by the current work, commented on a ticket, filed, fixed in place or sent to the
backlog), the cause, the fix, the before and after, the pull request, and anything checked only by reading.
