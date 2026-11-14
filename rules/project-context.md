# Project context

- **Docs first.** Read the repository's README and the docs it points to before the first change. They hold the patterns and constraints the code alone does not show.
- **Check before stating.** Verify a pattern against real examples in the codebase before stating or copying it. Take business rules from the docs and the code. Where they are ambiguous, ask instead of inferring. Use the domain's own terms the way the docs use them.
- **Docs cover their own repository.** A repository's README and docs describe that repository only: its code, how it runs and how it ships. Another repository's facts (its deploys, runners, settings or workflows) stay in that repository's docs, and a reader who needs them goes there. Only docs made to span repositories do that, such as a shared agent layer or an organization page.
- **What a doc holds.** A README, a doc or a code comment states what a thing is, how it behaves, and why where the reason is not obvious from the code. Not its history, its progress, what it may do one day, or who uses it.
- **Where information goes.** Write each thing once, in the file its readers open, and link to it from the other files in the same repository. This file holds how to operate and where to look. A system's facts go in its README or docs, how the systems fit together in the one doc that spans the repositories, a procedure in a skill.
- **Boundaries.** Change only what the task needs. Derive answers from the code and docs instead of asking what they already say.
- **Security scan.** If the project has a code security scanner configured, run it on new code before handing back, fix what it finds in code this change introduced, and rescan until clean. A project without one does not get one just to satisfy this rule.
- **Linked resources.** When given a link to an issue, a pull request or a design, parse the identifier from the link and fetch it with the host's CLI or MCP server.
