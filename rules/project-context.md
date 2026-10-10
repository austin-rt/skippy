# Project context

- **Docs first.** Read this repository's README and the docs it points to before the first change. They hold the patterns and constraints the code alone does not show.
- **Never assume.** Verify a pattern against real examples in the codebase before stating or copying it. Take business rules from the docs and the code. Where they are ambiguous, ask instead of inferring. Use the domain's own terms the way the docs use them.
- **Boundaries.** Change only what the task needs. Derive answers from the code and docs instead of asking what they already say.
- **Security scan.** If the project has a code security scanner configured, run it on new code before handing back, fix what it finds in code this change introduced, and rescan until clean. Never add a scanner just to satisfy this rule.
- **Linked resources.** When given a link to an issue, a pull request or a design, fetch it with the matching tool (`gh`, an MCP server). Parse the identifier from the link. Never treat the link as plain text.
