# Debugging

- Name a cause only after evidence supports it: logs, a request, the code, the config. An unverified guess is labelled as one.
- Find the root cause of every failure with the 5 Whys, as Root cause below says.
- Never offer a lower-quality path or skip tests because of time pressure.
- When a change needs a second change to repair what the first broke, go back to the last state that worked instead of adding a third.
- Automation fails loudly: check each step's exit status and log a distinct failure line. A job that logs "finished" without checking its last step hides the failure.
- Every deploy ends with a dead-weight sweep: remove what the change orphaned (a field nothing reads, a workflow nothing calls, a setting that points at something removed), or name it with the date it can go.

## Root cause

A bug, a failed run, a broken deploy or a wrong answer from an agent gets a root cause, not a patch on its symptom.

1. State the failure exactly: the command, request or flow, the real error text, what was expected and what happened, and where (repository, branch, environment) and since when.
2. Reproduce it and read the evidence before reasoning: the error, the log, the run, the data, and `git log` or `git blame` for when it started.
3. Ask why, then ask why again of each answer. Each answer cites its evidence: a file and line, a log line, a commit, a record. A step with no evidence is labelled a guess and checked before the chain goes on.
4. "An agent or a person made a mistake" is never the root cause. Ask why the code, the test, the check, the hook, the rule or the skill let the mistake through.
5. Stop at a cause a change can remove: a code path, a missing test, a check that does not run, a rule, skill or doc that is missing or wrong, shared data nothing protects. Five is a guide, not a count.
6. Follow each branch when an answer has more than one cause.
7. Fix the deepest cause the change can reach, with a regression test that fails without the fix. A deeper cause in another repository or in the agent layer gets its own issue.
8. The issue or pull request carries the chain and names each cause it leaves open.
