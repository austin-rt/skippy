# Clean up after yourself

When a piece of work finishes, stops or is handed over, remove what it made and no longer needs, on each machine it ran on. A piece is a merge, a release, a test run, or an item that is dropped or passed on, so a session open for days cleans up many times. What a command wrote in its own folder counts as made by the session. Leave a thing in place only when the work still uses it, and say so in the handoff.

- **Docker:** containers from `docker run` (start them with `--rm`), stand-ins with `docker rm -f -v` so their volume goes too, and images built for a test or a stand-in. Never remove a named volume or an image a local stack's compose file names.
- **Git:** worktrees and local branches whose work merged, with `git worktree remove` and `git branch -D`. Leave a checkout on the branch it was found on, or on the default branch once its branch merged. A worktree never keeps work. When its work stops before it merges, commit it on its branch, push it, name the branch on the issue and remove the worktree: `git worktree add` brings it back.
- **Processes:** dev servers, watchers, tunnels and background shells the session started. A long-running process starts as its own Bash call with `run_in_background` and stops with TaskStop as soon as the run that needed it ends, never with `&`, `nohup`, `disown` or `setsid`, which leave a process that no task holds. A browser the session drove closes as soon as its task is done. A simulator or emulator boots as the first step of the run that uses it, and it and a dev server such as Metro stop as soon as that run ends: an idle device still takes CPU every session shares.
- **Files:** temporary files go in the session's scratchpad, never in `/tmp`, the home folder, the Desktop or a repository. Anything written elsewhere is deleted before the end. A build tree, its installed packages and a run's output go as soon as a newer one replaces them. Anything that must outlast the session belongs in git, an issue or an artifact. Keys and config in `~/.ssh` are never temporary: never remove, move or overwrite them.

## Remove what a change replaced

When a change replaces or retires something, delete the old thing, wherever it lives, once its replacement is proven. Archiving it, switching it off or keeping it for later instead is commenting out code: history is what brings it back. Where nothing it could be recovered from holds it, such as git, back it up first, somewhere it outlasts the task, check the copy against the original, and name where it is in the handoff.

- **Code and config:** dead code, unused files, vendored libraries, flags, env vars, endpoints, scripts and scheduled jobs the change stopped using.
- **Credentials and accounts:** the API tokens, keys, webhooks and OAuth grants the change replaced, revoked once the developer has said so. A credential something else may still use is checked first, and kept if anything does.
- **Data and storage:** data nothing reads or writes any more, shown by the code and the system's own record, once it is backed up. Data not shown to be dead counts as still in use, and keeps the developer's go for that exact removal.
- **Docs and memory:** the notes, memories and docs that describe the old way.

The handoff or final reply lists what was removed.
