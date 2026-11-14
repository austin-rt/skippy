# Code tools

- [codebase-memory](https://github.com/DeusData/codebase-memory-mcp) and [Serena](https://github.com/oraios/serena) are there for anyone who wants them, to read, search and edit code. If their tools are missing, approve or start the server in your agent.
- The `locate` subagent answers "where is X" and "who calls X" with file and line only.
- Every subagent launch names its model, the cheapest that fits: a small model for lookups, a mid model for reading and routine edits, the largest only for hard reasoning.
- Never force push. `git push --force-with-lease` changes pushed history when it must change.
- An interactive CLI is not a blocker. Drive it through a terminal multiplexer, after looking for a real API or a non-interactive flag.
