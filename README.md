# skippy

A shared agent layer you can put your own on top of. It holds the rules an AI coding agent works by, the skills and subagents that carry them out, and the hooks that refuse what the rules forbid. The name is a nod to Clippy. This one waits to be asked.

It is written for [Claude Code](https://code.claude.com/docs), and `agent-layer/` gives the same setup to Codex, Cursor, Copilot CLI and Kiro. It grew out of one developer's own setup and one team's repository layer, with what was private to them taken out.

## What is in it

| Folder | What it holds |
|---|---|
| [`rules/`](rules) | How the agent plans, builds, tests, debugs, researches, writes and cleans up. One topic per file |
| [`skills/`](skills) | Procedures the agent loads when a task needs one: `bug-fix`, `root-cause`, `create-ticket`, `pr-review`, `writing-tests`, `ux-flowchart`, `ui-testing`, `task-handoff` and more |
| [`agents/`](agents) | Subagents with one job each: `qa-tester`, `audit-tests`, `coverage-analyst`, `flow-check`, `chart-check`, `screenshot-reviewer`, `audit-docs`, `locate` |
| [`commands/`](commands) | Slash commands a person types: `/commit`, `/pr-description`, `/refine-tests`, `/refine-docs` and more |
| [`hooks/`](hooks) | The checks that run on each tool call. Prose asks an agent to do something. A hook makes sure |
| [`mac/`](mac), [`shims/`](shims) | Tools that let many agents share one Mac: a load reading, a line for heavy commands, and a `docker` that waits for memory |
| [`agent-layer/`](agent-layer) | One command that gives the same setup to the other agents |
| [`output-styles/`](output-styles), [`local-plugins/`](local-plugins) | A reply style that leads with the answer, and two small changes to the terminal's transcript |
| [`scripts/`](scripts) | `pr-watch.sh`, which waits on a pull request and says what is new, `agents.sh`, and `compose.ts`, both below |

`skills/`, `agents/` and `commands/` are generated from [`.rulesync/`](.rulesync) by [rulesync](https://github.com/dyoshikawa/rulesync). Edit the source there and run `npm run agents`.

A skill or a hook that names a set of rules, such as "the Testing rules", means the file of that name in `rules/`, or the section of that name in an `AGENTS.md` put together from them.

## Install it

### As a plugin

Gives you the skills, subagents, commands and TypeScript hooks. The hooks need Node 24.

```
/plugin marketplace add austin-rt/skippy
/plugin install skippy@skippy
```

A plugin cannot carry rules, so copy or link the ones you want from `rules/` into `~/.claude/rules/`.

### Under your own `~/.claude`

This is the way to have all of it, with your own layer on top. Keep `~/.claude` in a private git repository, add skippy as a submodule, and link what you want into place:

```sh
cd ~/.claude
git submodule add https://github.com/austin-rt/skippy skippy
ln -s ../skippy/rules/testing.md rules/testing.md          # one link per rule
ln -s ../skippy/skills/root-cause skills/root-cause        # one link per skill
```

Then register the hooks you want in `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      { "hooks": [{ "type": "command", "command": "node ~/.claude/skippy/hooks/run.ts" }] },
      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "python3 ~/.claude/skippy/hooks/no-detach.py" }] }
    ]
  }
}
```

Your own rules, skills and hooks sit beside the links as ordinary files. Where one of yours has the same name as one here, keep yours and leave the link out.

### In a team's repository

Copy `.rulesync/`, `hooks/`, `rules/` and `scripts/` at one commit into the team's repository, so that every checkout has them with nothing to install. The team's own files sit in a layer: a folder shaped like `.rulesync/`, with a `layer.json` that names what it takes from here.

```json
{ "plugin": "acme", "take": ["skills/writing-tests", "subagents/qa-tester.md"] }
```

[`scripts/compose.ts`](scripts/compose.ts) puts the two together in a new folder, and rulesync generates from that:

```sh
node skippy/scripts/compose.ts .rulesync .composed
npx rulesync generate --input-roots .composed
```

- A file in the layer replaces the one it took at the same path.
- A markdown file adds to a file from here with a line of its own, `<!-- skippy rules/testing.md +1 -->`. The file goes in there, with its headings moved down by the number given.
- Names such as `<plugin>:qa-tester` get the team's own plugin name.

[`hooks/lib.ts`](hooks/lib.ts) holds the hooks' settings. A team calls its `configure()` from a file of its own, and a person's settings file then changes nothing. `dispatch()` in [`hooks/dispatch.ts`](hooks/dispatch.ts) runs the team's own hooks in the same process.

## The hooks

`hooks/run.ts` runs the TypeScript hooks in one process. Four run by default:

| Hook | What it does |
|---|---|
| `repo-rules` | Shows a repository's `AGENTS.md`, or that of an app folder in a workspace that is itself a clone, the first time a call touches it |
| `no-secrets` | Refuses a commit, or text sent to GitHub, that holds a credential |
| `destructive-git-guard` | Refuses a force push, and a commit or push that skips the git hooks |
| `parallel-prod-calls` | Refuses calls to a production or vendor service made several at a time, on the line or in a script it runs that git's last commit does not hold as it stands |

The rest hold work to one way of doing it, so each runs only once `on` names it:

| Hook | What it does |
|---|---|
| `context-handoff` | Holds an automatic compaction until the agent has written down where its task stands, and gives that back after it |
| `conventional-commits` | Requires a Conventional Commit |
| `no-coauthor` | Refuses a commit or pull request with an AI attribution line |
| `pr-gate` | Holds a pull request until `qa-tester` has passed on its head commit, and `make e2e-coverage` and `make e2e-native-proof` pass there where its Makefile has them. A draft opens without the second |
| `rerun-gate` | Holds a second run of a failed check until someone has said why it failed |
| `subagent-model-required` | Requires each subagent launch to name its model |
| `typescript-only` | Refuses a new JavaScript or Python file |
| `vault-by-id` | Requires a credential to be read from Bitwarden by its id, not by a search |
| `writing-style` | Refuses the habits the Writing style rules ban in text written for a person |

The Python hooks are registered one by one in `settings.json`. Each file's first lines say what it does and why: `no-detach`, `rm-guard`, `kill-ask`, `subagent-tasks`, `heavy-gate`, `cd-git-allow`, `codebase-memory-first`, `edit-requires-serena`, `memory-write-ask`, `gh-graphql-budget`, `artifact-publish-live`, `question-skill`, `session-mark` and `session-takeover`.

A hook that breaks gives no decision, so it never stops a session.

## Settings

Everything reads one optional file, `~/.claude/skippy.json`, or the file `SKIPPY_CONFIG` names. The TypeScript hooks leave it unread where a team's code has called `configure()`.

```json
{
  "on": ["no-coauthor", "conventional-commits"],
  "prod": ["prod-box", "api\\.example\\.com"],
  "trusted": ["~/code"]
}
```

| Setting | Default | What it sets |
|---|---|---|
| `on`, `off` | none | The hooks turned on beside the four, and the ones turned off |
| `within` | everywhere | A file name. The TypeScript hooks answer only in a folder that holds it, or under one |
| `except` | none | A file name. The TypeScript hooks stay out of a folder that holds it, for a workspace with its own copy |
| `repositories` | every one | A pattern for the `origin` of the repositories that `conventional-commits`, `typescript-only` and `vault-by-id` apply to |
| `prod` | none | Patterns for the hosts and commands `parallel-prod-calls` counts as production |
| `base` | `develop` | The branch `pr-gate` holds a pull request into |
| `records` | `~/.skippy/pr-gate` | Where `pr-gate` keeps its passes |
| `chatPosts` | none | A pattern for the tools that post to a chat, whose text is checked like a commit's |
| `credentials` | `the credentials file` | How `vault-by-id` names the file that lists each credential's id |
| `plugin` | `skippy` | The prefix of the skills and subagents. Empty when they are linked rather than installed |
| `agents` | this package's | The folder of the plugin's subagents |
| `trusted` | `["~/code"]` | The folders `cd-git-allow` lets a `cd` and `git` run in with no prompt |
| `heavyRun` | `mac/heavy-run.sh` | The script `heavy-gate` sends heavy commands through |
| `turnScripts` | none | Scripts that wait for their own turn, which `heavy-gate` lets through |
| `heavyQueue` | `~/.cache/heavy-queue.json` | Where the line of waiting commands is kept |
| `roster` | none | A JSON file of long-lived agent sessions, which `budget.sh` leaves memory for |
| `quietOnCalls` | none | Part of a Mac's host name. Nothing heavy starts there while its microphone is in use |
| `layerName` | `personal` | The name `agent-layer/sync.py` gives its files in other agents' folders |
| `guards` | `codebase-memory-first.py`, `edit-requires-serena.py` | The hooks the other agents run too, as `[matcher, file]`. `run.ts` runs every TypeScript hook the settings turn on |
| `ownInstructions` | `false` | Whether `agent-layer/instructions.md` is written by hand, for rules too long to join into it |
| `shares` | none | The folder the `share` skill saves to |

## Work on it

```sh
npm ci
npm test              # the TypeScript hooks, held to full coverage
npm run typecheck && npm run lint
npm run agents        # writes skills/, agents/ and commands/ from .rulesync/
npm run test:python   # the Python hooks, the agent layer and two skills
npm run test:shell    # the Mac tools, several minutes
```

## History

The commits before the package was put together come from the private repositories it grew in. Each keeps its real author date, commit date and subject, except that a subject naming something private was replaced by the names of the files it changed. Content that was private, or that belonged to one team, was taken out of them, so an early commit may not run by itself.

## License

[MIT](LICENSE). [CREDITS.md](CREDITS.md) names the work it builds on.
