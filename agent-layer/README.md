# Agent layer

`~/.claude` is the one source for a person's rules, skills, subagents, hooks and MCP servers. `sync.py` makes Codex, Cursor (editor and CLI), Copilot CLI and Kiro read the same things from their home folders, through links wherever the agent follows them. A repository's own agent layer adds to it, and the repository's wins a conflict.

The setting `layerName` (default `personal`) names the files it writes in another agent's folder, shown as `<name>` below. `guards` lists the hooks the other agents run too, each as `[matcher, file]`, such as `["Bash", "rm-guard.py"]`. Both are in `~/.claude/skippy.json` ([Settings](../README.md#settings)).

## Where each thing lives and who reads it

| The one copy | Read by |
|---|---|
| `~/.claude/CLAUDE.md` and `~/.claude/rules/*.md` | Claude. `sync.py` writes them into `instructions.md` beside this file, with a rule header Cursor needs. Codex (`~/.codex/AGENTS.md`), Copilot (`~/.copilot/copilot-instructions.md`), Kiro (`~/.kiro/steering/AGENTS.md`) and Cursor (`~/.cursor/rules/<name>.mdc`) are links to it. Cursor reads `.cursor/rules` in every folder above the workspace, so it applies in any workspace under `~`. A rule with `paths:` frontmatter stays out of it |
| A rule in `~/.claude/rules` with `paths:` frontmatter | Claude, for the files it names. The others in each one's own form for some files: Cursor `~/.cursor/rules/<name>-<rule>.mdc` (`globs`, written bare and comma-separated as Cursor's own editor writes them), Copilot `~/.copilot/instructions/<name>-<rule>.instructions.md` (`applyTo`), Kiro `~/.kiro/steering/<name>-<rule>.md` (`inclusion: fileMatch`). Codex has no rules for some files only, so it gets `~/.codex/skills/<rule>/SKILL.md`, a skill whose description names the files. A copy whose rule is gone is removed |
| `~/.claude/skills/<name>/SKILL.md` | Claude and Cursor read it themselves. Codex, Copilot (`~/.agents/skills`) and Kiro (`~/.kiro/skills`) through links |
| `~/.claude/commands/<name>.md`, a slash command the person runs and the model never picks on its own | Claude only: none of the other agents reads commands from home |
| `~/.claude/agent-layer/cursor-local/<name>/agents/*.md`, reached as `~/.claude/agents` | Claude through the `~/.claude/agents` link, Copilot and Kiro through theirs. Cursor through `~/.cursor/plugins/local`, a link to `cursor-local`: its CLI takes home subagents only from a plugin, and only files that really sit in the plugin, so the copy lives there. Codex gets a `.toml` written from each. A profile's `extends` frontmatter names a file the profile builds on, and the Codex `.toml` carries that file ahead of the body. Cursor, Copilot and Kiro read the profile alone |
| The guards in `~/.claude/hooks`, listed in the `guards` setting | Claude through `~/.claude/settings.json`. Codex through `~/.codex/hooks.json`. Cursor, Copilot and Kiro through their hook files, which run each guard through `~/.claude/hooks/agent-hook.py` |
| The user-scope servers in `~/.claude.json` | every agent, merged into its own MCP file. Serena gets the agent's context. A server with a `headersHelper` runs through `headers-bridge.sh`, which serves it over stdio with the headers the helper prints. A server that signs in with OAuth runs through `mcp-remote`, which keeps one sign-in in `~/.mcp-auth` for all of them. An agent's own servers stay, and a server removed from Claude goes from the others |

`~/.codex/config.toml` also gets `project_doc_max_bytes = 65536`, so Codex reads `instructions.md` and a repository's 32 KiB `AGENTS.md` whole. `sync.py` stops when `instructions.md` would pass 32 KiB, and names the largest sections of `CLAUDE.md` and the rules that together would bring it back under. Move what applies only to some files into a rule with `paths:`, or a procedure into a skill: both still reach every agent.

Rules longer than that in all, such as a team's, take the `ownInstructions` setting: `instructions.md` is then written by hand, as a short form of them, and `sync.py` only checks its size.

Every file it changes is copied first to `<file>.bak-agent-layer-<time>`. The MCP files hold tokens and are written readable only by their owner.

## Run it

No Claude hook runs it. To run it by hand:

```sh
python3 ~/.claude/agent-layer/sync.py           # write the layer
python3 ~/.claude/agent-layer/sync.py --check   # what differs, exit 1 when anything does
cd ~/.claude/agent-layer && python3 -m unittest # the tests
```

To give every agent a new guard, register it in `~/.claude/settings.json` and add it to `guards` in `~/.claude/skippy.json`.

## Agent quirks it works around

- Cursor sends a home hook an empty `cwd` and runs it from `~/.cursor/`. `agent-hook.py` takes the folder from the payload's `workspace_roots` instead.
- Codex skips a `SKILL.md` that is a link but follows a linked skill folder, and needs `name` in the frontmatter.
- Codex runs a new or changed hook only once it is trusted in `codex` under `/hooks`.
- Codex treats an `ask` answer as a failed hook and runs the command. Cursor, Copilot and Kiro cannot ask from a pre-tool hook.
- Kiro's links and files are untested against a running Kiro. Gemini CLI is left out.
