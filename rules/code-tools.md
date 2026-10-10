# Code tools

- Where [Serena](https://github.com/oraios/serena) and [codebase-memory](https://github.com/DeusData/codebase-memory-mcp) are installed, they handle code navigation and edits, and the hooks enforce it. Use codebase-memory for repo-wide questions (`search_code`, `search_graph`, `trace_path`) and Serena to read and edit known symbols (`get_symbols_overview`, `find_symbol`, `replace_symbol_body`). Raw grep and whole-file reads of code are refused there. On a machine without them the hooks do nothing.
- The `locate` subagent answers "where is X" and "who calls X" with file and line only.
- Every subagent launch names its model, the cheapest that fits: a small model for lookups, a mid model for reading and routine edits, the largest only for hard reasoning. The `subagent-model-required` hook refuses a launch without one.
- An interactive CLI is not a blocker. Drive it with tmux (`new-session -d`, `capture-pane -p`, `send-keys`). Prefer a real API or a non-interactive flag first.
- Git commands that discard work (`reset --hard`, `checkout --`, `restore`, `clean -f`, `stash drop`, force push, `branch -D`) ask a person first. Prefer a new branch or `git stash push`.
