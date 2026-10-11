# Code tools

- [codebase-memory](https://github.com/DeusData/codebase-memory-mcp) reads and searches code: `search_code`, `search_graph`, `trace_path`, `get_code_snippet`. [Serena](https://github.com/oraios/serena) reads and edits known symbols: `get_symbols_overview`, `find_symbol`, `replace_symbol_body`. Both are in this repository's `.mcp.json`, install themselves on first start and run their latest release. If their tools are missing, approve or start the server in your agent.
- A hook refuses Read, Grep and shell readers inside a repository and points at codebase-memory. If a search finds nothing, index the repository and search again. When the tool itself is needed, opt out with `CODEBASE_MEMORY=skip` before the shell command, or an offset and limit on the Read.
- A second hook refuses an edit of an existing file and points at Serena. If Serena supports the file's language, set it up and edit through it. If it does not, make the same edit again right away and it goes through. Every later edit gets the same reminder.
- The `locate` subagent answers "where is X" and "who calls X" with file and line only.
- Every subagent launch names its model, the cheapest that fits: a small model for lookups, a mid model for reading and routine edits, the largest only for hard reasoning. The `subagent-model-required` hook refuses a launch without one.
- An interactive CLI is not a blocker. Drive it with tmux (`new-session -d`, `capture-pane -p`, `send-keys`). Prefer a real API or a non-interactive flag first.
- Git commands that discard work (`reset --hard`, `checkout --`, `restore`, `clean -f`, `stash drop`, force push, `branch -D`) ask a person first. Prefer a new branch or `git stash push`.
