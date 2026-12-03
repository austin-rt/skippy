---
name: bug-fix
description: >-
  Fix a reported bug in any repository: reproduce it on develop, cut a branch named for its issue, write the
  regression test that fails first, fix the root cause, and prove the fix through the UI or the API with a before and
  after. Use for any bug report, failed run, wrong behaviour or broken flow, on "fix this bug", "this is broken",
  "fix #N", and "/bug-fix".
---
Version 2026-11-11.

The repository's own layer (its README and AGENTS.md) names the integration branch, the local stack,
the checks and the way a pull request gets in. Where this skill says `develop`, read the integration branch that layer
names. Where they differ, the repository wins.

## 1. The issue

Find the issue that reports the bug, or file one (its own rules for issues): type Bug, its category and severity, its theme,
and what goes wrong, with ids only. A customer's case is named by its desk app conversation id and nothing else. Read
every comment: the reporter may already have found the cause, or found it is not this repository's (then say so in
the issue and stop).

## 2. Reproduce it on develop

Run the reported case against `develop` as it is now, before touching code. A bug that does not reproduce is not
fixed by guessing.

- Read the code path from the entry point the report names (a job, a route, a screen) to where it goes wrong, and
  name the cause from evidence: the log line, the request and its answer, the line of code.
- Run it for real on develop's code: the local stack built from `develop` (pinned images, fake data only), or the dev
  environment for what only it runs. Drive the same entry point the report used, through the UI or the API, with
  made-up input shaped like the failing case. Never real customer data.
- Keep the evidence as the "before": the answer, the screenshot, the log line, the row.
- When it does not reproduce, check the report's version against develop (it may be fixed there already, then say
  which change fixed it and close the issue once that ships), then change the input, not the code. Report it as not
  reproduced only after that.

## 3. The branch

From the latest `develop`, in a worktree when other sessions share the checkout:
`fix/<issue number>-<short description>`, the description a few words in kebab-case naming the bug, such as
`fix/12-address-country`. One bug per branch.

## 4. The regression test, failing first

At the lowest layer that shows the bug (a unit test of the function, else a component test, else a request against
the running service), write the test that names the reported case. Run it against the unfixed code and watch it
fail. That failure is the proof the test catches this bug.

## 5. The fix

Fix the root cause once, in the shared code, after finding every caller of what you change. No workaround over the
symptom, no raised timeout, no swallowed error. Keep the fix to the bug: anything else found on the way is its own
issue.

## 6. Prove it

- The regression test passes, and fails again under a mutation of the fixed line. Back the file up, mutate, run,
  restore.
- The repository's full checks pass (type check, lint, tests).
- The same case as step 2, through the same UI or API entry point, on the fixed branch: the "after". Drive a UI with
  the ui-testing skill, an API with the real request. The after must show the reported behaviour gone and the rest
  of that flow unchanged.
- Once the fix is on develop, run the case once more on the dev environment through its own deploy, where the
  repository has one.

## 7. The pull request

Open it into `develop` as the repository says, naming the issue it ships, with auto-merge on where the repository uses it. The description holds what was
wrong and why, the fix, the regression test and its mutation, and the before and after, with no real person's data. Answer
every review thread, fixing the code where the reviewer is right, until it merges. The issue closes when the release
that carries it reaches production, through its `Closes #<issue>`.

## Report

End with the cause, the fix, the before and after, the pull request, and anything checked only by reading.
