# Clean up after yourself

Before a task ends, remove what the session made on this Mac and no longer needs. Leave a thing in place only when the work still uses it, and say so in the handoff.

- **Docker:** containers from `docker run` (start them with `--rm`), docker:dind stand-ins with `docker rm -f -v` so their volume goes too, and images built for a test or a stand-in. Never remove a named volume or an image a local stack's compose file names. [disk-guard](../disk-guard/README.md) purges Docker after each Docker job and frees space when the Mac runs low, as a backstop, not as the cleanup.
- **Git:** worktrees and local branches whose work merged, with `git worktree remove` and `git branch -D`. Leave a checkout on the branch it was found on, or on the default branch once its branch merged.
- **Processes:** dev servers, watchers, tunnels and background shells the session started. A long-running process (a server, a watcher, a stand-in, Metro, an idb companion) starts as its own Bash call with `run_in_background` and stops with TaskStop as soon as the run that needed it ends. `no-detach.py` refuses `&`, `nohup`, `disown` and `setsid`, which leave a process that no task holds, and `subagent-tasks.py` holds a subagent until its background tasks are stopped. End any other leftover with `kill <pid>`, which runs with no prompt for the session's own processes. A browser the session drove closes as soon as its task is done. A simulator or emulator the session booted, and a dev server such as Metro, stops as soon as the run that needed it ends, not when the task ends: an idle device still takes CPU every session shares.
- **Files:** temporary files go in the session's scratchpad, never in `/tmp`, the home folder, the Desktop or a repo. Anything written elsewhere is deleted before the end. Keys and config in `~/.ssh` are never temporary: never remove, move or overwrite them.

## Remove what a change replaced

When a change replaces or retires something, delete the old thing in the same task, wherever it lives. Nothing deprecated is left behind for later.

- **Code and config:** dead code, unused files, vendored libraries, flags, env vars, endpoints, scripts and cron or launchd entries the change stopped using.
- **Credentials and accounts:** revoke the API tokens, keys, webhooks and OAuth grants the change replaced, and delete their vault items and any login or account made only for them. This is the user's standing go for revoking or deleting a credential that the task itself made obsolete. A credential something else may still use is checked first, and kept if anything does.
- **Data and storage:** dead data and a retired service's leftovers, on live, dev or local, are deleted in the same task with no ask when the removal is recoverable or reversible: a copy exists that the user could restore from later, and where none does, the session makes one first, somewhere it outlasts the task and this Mac's cleanup, checks it against the original, and names where it is in the handoff. Dead means the code and the system's own record show that nothing reads or writes it. Data not shown to be dead counts as still in use. Data a running system still uses keeps the user's go for that exact removal (`persistence.md`, Irreversible actions).
- **Docs and memory:** the notes, memories and docs that describe the old way.

The handoff or final reply lists what was removed.
