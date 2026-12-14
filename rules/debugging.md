# Debugging

- Name a cause only after evidence supports it: logs, a request, the code, the config. An unverified guess is labelled as one.
- Find the root cause of every failure with the 5 Whys, as Root cause below says.
- Keep the quality and the tests under time pressure, and offer no lower-quality path because of it.
- When a change needs a second change to repair what the first broke, go back to the last state that worked instead of adding a third.
- Automation fails loudly: check each step's exit status and log a distinct failure line. A job that logs "finished" without checking its last step hides the failure.
- Every deploy ends with a dead-weight sweep: remove what the change orphaned (a field nothing reads, a workflow nothing calls, a setting that points at something removed), backed up first where nothing it could be recovered from holds it, such as git or the vault. Archiving or switching it off instead is commenting out code: history is what brings it back.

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
