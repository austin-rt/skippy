# Debugging

- Name a cause only after evidence supports it: logs, a request, the code, the config. Read the error body, not the status code. An unverified guess is labelled as one.
- Never offer a lower-quality path or skip tests because of time pressure.
- When a change needs a second change to repair what the first broke, go back to the last state that worked instead of adding a third.
- Automation fails loudly: check each step's exit status and log a distinct failure line. A job that logs "finished" without checking its last step hides the failure.
- Every deploy ends with a dead-weight sweep: remove what the change orphaned (a field nothing reads, a workflow nothing calls, a setting that points at something removed), or name it with the date it can go.
