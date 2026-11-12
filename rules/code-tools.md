# Code tools

- [codebase-memory](https://github.com/DeusData/codebase-memory-mcp) is there for anyone who wants it, to read and search code (`search_code`, `search_graph`, `trace_path`, `get_code_snippet`). [Serena](https://github.com/oraios/serena) is there for anyone who wants it, to read and edit known symbols (`get_symbols_overview`, `find_symbol`, `replace_symbol_body`). No hook or rule requires either. Both are in the workspace's `.mcp.json`, install themselves on first start and run their latest release. If their tools are missing, approve or start the server in your agent.
- In Claude Code the skills, subagents and commands come from the `skippy` plugin, named `skippy:<name>`. Its hooks give no decision outside an acme workspace. Other agents read the ones rulesync writes for them, which the workspace README lists per agent.
- The `locate` subagent answers "where is X" and "who calls X" with file and line only.
- Every subagent launch names its model, the cheapest that fits: a small model for lookups, a mid model for reading and routine edits, the largest only for hard reasoning. The `subagent-model-required` hook refuses a launch without one.
- An interactive CLI is not a blocker. Drive it with tmux (`new-session -d`, `capture-pane -p`, `send-keys`). Prefer a real API or a non-interactive flag first.
- A force push is denied. `git push --force-with-lease` runs. Every MCP tool runs without asking, except a post to the chat or a change to the desk app or api, which the plugin's gates ask about ([plugin/README.md](plugin/README.md#hooks)).
