# Layers

How a repository's own setup combines with the user-level files.

- **Repository layers add to the base.** The user-level files hold method and principles that hold everywhere. Each repository adds its own tooling layer: its `CLAUDE.md`, `AGENTS.md`, `.claude/rules/`, `.claude/skills/`, `.claude/agents/`, `.claude/commands/` and docs. Apply both. The base says how to work, the repository says with which tools, commands, conventions and paths.
- **The smallest scope wins a conflict over the project.** For tooling, conventions and product knowledge, a repository's rule beats a user-level rule, and a nested directory's `CLAUDE.md` beats the repository root's. Claude Code loads all of them together and does not resolve conflicts itself, so resolve them this way every time.
- **Personal preferences stay personal.** How Claude talks to and works with the user (reply format and tone, what needs approval, permissions, memory) comes from that user's own `~/.claude`. A repository file written as one person's preference applies only to that person and never overrides another user's own settings.
- **Same-named skills and commands.** Claude Code shows the user-level one and hides a repository skill or command with the same name. Before following a user-level skill or command, check the repository for `.claude/skills/<name>/SKILL.md` and `.claude/commands/<name>.md`. If one exists, read it and follow it wherever it differs.
- **Same-named agents.** Claude Code runs the repository's agent instead of the user-level one. Nothing to do.
- **Adding a repository layer.** Give a repository-only procedure its own skill name. Reuse a base name only to replace that base skill in this repository.
