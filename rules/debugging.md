# Debugging

- Name a cause only after evidence supports it: logs, a request, the code, the config. An unverified guess is labelled as one.
- Find the root cause with the 5 Whys. State the problem exactly: what failed, where, when and what it affected. Look at what happened (the log, the run, the data), then ask why, and ask why again of each answer, until the answer is a process or system that can change. Back each answer with evidence, and follow each branch when an answer has more than one cause. Fix the deepest cause the change can reach. The issue or pull request for a bug carries the chain and names any cause it leaves open.
- Never offer a lower-quality path or skip tests because of time pressure.
- When a change needs a second change to repair what the first broke, go back to the last state that worked instead of adding a third.
- Automation fails loudly: check each step's exit status and log a distinct failure line. A job that logs "finished" without checking its last step hides the failure.
- Every deploy ends with a dead-weight sweep: remove what the change orphaned (a field nothing reads, a workflow nothing calls, a setting that points at something removed), or name it with the date it can go.
