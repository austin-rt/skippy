# Debugging

- Name a cause only after evidence supports it: logs, a request, the code, the config. An unverified guess is labelled as one.
- Find the root cause of every failure with the 5 Whys, as Root cause below says.
- Keep the quality and the tests under time pressure, and offer no lower-quality path because of it.
- When a change needs a second change to repair what the first broke, go back to the last state that worked instead of adding a third.
- Automation fails loudly: check each step's exit status and log a distinct failure line. A job that logs "finished" without checking its last step hides the failure.
- Every deploy ends with a dead-weight sweep: remove what the change orphaned (a field nothing reads, a workflow nothing calls, a setting that points at something removed), backed up first where nothing it could be recovered from holds it, such as git or the vault. Archiving or switching it off instead is commenting out code: history is what brings it back.

## When a test or a check fails

This holds for a failure anywhere: on a pull request, in a batch, on a release, on dev or on a local run. Agents and bots all follow it.

1. **The first failure gets a short look before anything runs again.** Read the failed step's log, then say what failed and which of four causes it was, with the evidence: a **broken test**, **broken code**, a **time limit** that is too short, or **slowness** of dev or the build machine. A broken test or broken code is fixed, not run again.
2. **The second failure of the same test ends the running.** Before a third run, fix the cause, whichever of the four it is, or file it through the `create-ticket` skill and hand it on. Slowness that fails a test twice is a fault to fix like the others.
3. **Every way of running the same thing again counts:** a rerun of the run, an empty commit, a push or a merge of `develop` made to start the checks, a new dispatch, a flow played again on dev or locally.
4. **A test that passes only on a second try inside one run counts as a first failure.** Playwright's `github` reporter lists it as flaky on the run's page. The agent whose run it was looks into it as in step 1.
5. **A longer time limit or one more retry is a fix only for a cause that was found.** The change that raises either names that cause.

`gh run rerun` takes the look with it: `RERUN_WHY="<what failed>: <broken test | broken code | time limit | slowness>: <the evidence>" gh run rerun <id>`, with the issue or pull request that holds the cause in the evidence once the same job has failed twice. Where the `rerun-gate` hook is on, it refuses it otherwise.

## Root cause

A bug, a failed run, a broken deploy, a wrong answer from a model or a wrong change by an agent gets a root cause, not a patch on its symptom. Use the 5 Whys:

1. State the failure as what was lost, before naming any mechanism: time, money, or a flow a person could not finish. "The team made no progress for 7 hours", not "a lock was held for 7 hours". Then state it exactly: the command, request or flow, the real error text, what was expected and what happened, and where (repository, branch, environment) and since when.
2. Reproduce it and read the evidence before reasoning.
3. Ask why, then ask why again of each answer. Each answer cites its evidence: a file and line, a log line, a run, a commit, a record. A step with no evidence is labelled a guess and checked before the chain goes on.
4. Stop at a cause a change can remove. Five is a guide, not a count.
5. Follow each branch when an answer has more than one cause.
6. Fix the deepest cause the change can reach, with a regression test that fails without the fix. A deeper cause in another repository or in the agent layer gets its own issue.
7. The issue or pull request carries the chain and names each cause it leaves open.

In software:

- The evidence is the real error, the log, the failing run, the data and the history. `git log`, `git blame` and the pull request that added a line say when and why it started.
- Compare where it works with where it fails: the environment, the config, the data, the version.
- A chain that ends at "the code was wrong" goes one step further: why did no test, type, check or review catch it. That gap is usually the deepest cause the change can reach.

In an AI feature, where a model runs inside the product:

- The evidence is the exact input and output: the prompt, the context, the tools and schemas offered, the model and its settings. One output is a sample, so run the case several times.
- "The model chose wrong" is not a root cause. Ask what let the wrong choice through: an instruction that allows it, missing context, a tool or field that accepts any value, an output nothing checks.
- Fix it in code where the system can enforce it: a schema, an allowed list, a validation, a fallback. A prompt change alone is proven with an evaluation over several runs, not one.

When an agent wrote or changed the code:

- "The agent made a mistake" is not a root cause. Ask what it believed and why: a stale summary or memory, an assumption it did not check, a doc that is wrong, a rule or skill that did not cover the case, a test that passed without testing it.
- An agent's account of what it did is a claim, not evidence. Check it against the diff, the run and the live system.
- Fix it at the layer that stops it every time. A test or check beats a hook, a hook beats a rule or skill, and a rule beats a memory. A gap in the agent layer gets its issue in the repository that holds the layer.
- A behaviour an agent should stop comes from something it was told: a rule, a skill, a hook's message or a prompt. Remove or reword that text. A new rule against the behaviour leaves both in place.
- A behaviour a hook or a check already enforces gets no rule, step or subagent that checks for it first. The failure names the fix, and fixing it then costs less than heading it off.
