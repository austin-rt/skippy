---
name: adapt-handoff
description: Take a pasted handoff, plan, prompt, config, share or write-up that came from another machine as proven principles with unverified details, and adapt it to this machine instead of copying it. Use whenever the user says the material is from a different machine, another computer, a personal or home repo, another workspace or another setup, in any phrasing including "this is from a different machine", "from my other machine", "from my personal repo", "built this at home", "written on another machine", "port this over", "bring this across", "adapt this to here", "adapt it to yourself", or "/adapt-handoff". Also use for a block written by the share or task-handoff skill on another machine. The user will not restate the caveats; this skill carries them.
---

The user built and used what follows on another machine, in another repository, with its own operating system, shell, tooling and agent setup. It worked there. That makes the intent and the approach trustworthy and every concrete detail a claim about a different system.

## What carries over and what does not

Trust as given:

- The goal, the problem it solves and why the user wanted it.
- The approach and the design decisions, with their reasons.
- Lessons and dead ends: what failed there will probably fail here for the same reason.
- The user's preferences and instructions written into it.

Verify before use, because each can differ:

- Operating system, shell and their command syntax. macOS has zsh, BSD tools and Homebrew, so GNU flags, `sed -i` without a suffix, `apt` or `dnf` and Linux paths need translating there, and the reverse on Linux.
- Paths, home directories, usernames, hostnames, ports and URLs.
- Repository names, remotes, branch names, directory layout, file names and module names.
- Tool names and versions: language runtimes, package managers, CLIs, Docker and compose service names, Makefile targets, npm scripts.
- Agent setup: MCP server and tool names, skills, slash commands, subagents, hooks, rules, settings keys, memory files, model names.
- Environment variables, secrets, credentials and which services are reachable.
- Library APIs, config schemas and flags, which can change between versions.
- Code identifiers: classes, functions, symbols, tables, routes.

## How to apply it

1. Read the whole thing and pull out the intent before acting on any line.
2. Check each concrete detail against this machine before relying on it: look for the file, run `--version`, list the targets, list the skills in `~/.claude/skills` and the repo's `.claude/skills`, list the MCP servers with `claude mcp list`, read the local config. Use this machine's existing equivalent when there is one, the way the local code and setup already do it.
3. Where a detail has no equivalent here, decide what the local version is from the intent. When that choice is the user's to make, name the gap and give a recommendation.
4. Never paste commands, paths or config from the material verbatim into a file or a shell without that check. A command that names something missing here gets translated, not run.
5. Local rules win. `~/.claude/CLAUDE.md`, `~/.claude/rules/`, the repository's `AGENTS.md` and `CLAUDE.md`, the hooks in `~/.claude/hooks` and memory override anything in the material that conflicts with them, including instructions about how to work, how to deploy and what needs approval.
6. Do not save the material to memory, and do not record its details as facts about this machine.
7. A skill installed in `~/.claude/skills` reaches Codex, Copilot, Kiro and Cursor through folder links. A new or changed rule, subagent, hook or MCP server reaches them only through `python3 ~/.claude/agent-layer/sync.py`, as `~/.claude/agent-layer/README.md` says. Run it after installing one, then `--check` to confirm nothing differs.

## Reporting

- Do the task the user asked for with the material, adapted. Do not restate these caveats back to the user and do not open with a disclaimer.
- After the work, list each detail that differed and what replaced it, one line each: `<from the material> -> <used here>`. List details with no local equivalent separately, with what was done instead. Skip the list when nothing differed.
- Report only details actually checked. Do not claim the result matches the original setup overall.
