---
name: share
description: >-
  Write a share for another agent as one plain-text codeblock that copies
  verbatim (or, where no file exists, describes) one working element of this
  agent's setup, such as a hook, skill, settings slice, permission rule, MCP
  server, statusline, output style, CLAUDE.md rule, memory convention, script,
  or shell or WSL config, so the receiving agent can apply the same thing to
  itself. Every share traces what works, what does not, how it got this way, and
  what was tried and failed and why. Use whenever the user asks to share,
  export, package, hand over, or replicate any part of the agent's configuration
  or tooling, in any phrasing, including "share my X", "share this setup", "so
  another agent can do this", "give this to the claude on my other machine",
  "copy my settings to another agent", "how would another agent set this up",
  "write this up so a coworker's agent can apply it", "replicate this hook", and
  "export this skill". Also triggers on "/share". Not for handing off unfinished
  task work; that is task-handoff.
---
The reader is an agent on another machine or in another harness, with none of this conversation, none of this machine's files, and none of its memory. From the block alone it must install the element, adapt it to its own machine, confirm it works, and avoid every dead end already hit here. Every rule below serves that reader.

## Gather before writing

1. Pin down the element. Cover what the user names. Follow its parts until it is complete: the settings entry that registers a hook, the script it runs, the tools that script calls, the env vars it reads, the skills or rules it assumes. Stop at anything the receiver can install by name (jq, a published MCP server package) and list it under REQUIREMENTS instead of copying it. A local file the element runs is part of the element and gets copied; a local file it only mentions, such as a script named in a message, goes under ADAPT with what the receiver should point at instead. If neither the request nor the conversation names an element, ask which one in one line.
2. Read every file from disk now. Files drift, and a copy from memory or from an earlier read in the conversation can be stale.
3. Check that it works now when the check is read-only and cheap: pipe a sample payload into a hook script, run a statusline command with sample input, run `claude mcp list`. Never trigger a side effect outside this machine just to check. When a permission rule or hook blocks a check, rephrase the check instead of working around the rule; when it still cannot run, mark the claim (not verified: <why>).
4. Recover the history. Look in this order until you can name the problem that started the element and each change since, or until every source is checked: this conversation, memory files (feedback and reference memories often hold the reason), comments in the files, `git log` when the file lives in a repo, backup copies beside it (`*.bak`, `*.pre-*`), and past session transcripts (`grep -l '<distinctive string>' ~/.claude/projects/*/*.jsonl`). Record what stays unknown. Never fill a gap with a plausible reason, because the receiver reads every line as fact.

## Output

- The reply is the path line and the codeblock, nothing else. The user pastes the block as-is.
- Fence the block with one more backtick than the longest run of backticks at the start of any line inside it, and never fewer than three, with no language tag. Backticks in the middle of a line never end a fence. A copied SKILL.md or README usually contains a triple-backtick fence and so needs a four-backtick outer fence; a shorter one ends the block early and breaks the paste.
- Prose inside the block is plain text. No markdown headings, bold, backticks, tables, link syntax, or arrows. Section labels are uppercase words on their own line. Lists are hyphen lines; ordered steps are numbered 1, 2, 3. Commands and JSON in APPLY and VERIFY are written bare, exactly as they run.
- Copied files are the exception to the prose rules. Copy them byte for byte between BEGIN and END lines, whatever they contain, from the output of the read rather than by retyping.
- Full sentences in normal English. No compressed shorthand: the reader has no context to decode fragments.
- Exact strings. Paths, commands, flags, versions, setting keys, error text, and numbers appear verbatim.
- One element per block. Parts that only work together are one element; unrelated elements get separate blocks.
- Write the block's content, without the fence, to `<element-slug>-share.md` in the folder `shares` names in `~/.claude/skippy.json`, such as one a cloud drive syncs, so the user can open it on the other machine, or in the session's scratchpad when it names none. A new share of the same element overwrites its earlier file there. When the user names another path, write there too. Put each path written on one line above the block.

## Secrets

Never copy a secret, even inside a verbatim file. Tokens, API keys, passwords, client secrets, Authorization and Bearer headers, cookies, signed URLs, and credentials in env blocks (common in `~/.claude.json` mcpServers, `.env`, `~/.aws`, `~/.npmrc`) become `<REDACTED: what it is, and where the receiver gets its own>`. Before replying, write the block to a scratch file and scan it:

```
grep -nEi '(api[_-]?key|secret|token|passw(or)?d|bearer|authorization|cookie|private[_-]?key|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abpr]-|-----BEGIN [A-Z ]*PRIVATE KEY)' <scratch file>
```

Redact every hit that is a real value, then rescan. Hits on the words themselves in prose are expected. A secret in a pasted block cannot be recalled.

## Verbatim or described

- Copy verbatim whenever a file exists. Paraphrasing a file loses the detail that made it work.
- Describe only behavior with no file behind it, such as a manual step or a working practice, and say that it is described.
- From a shared file, copy only the slice that belongs to the element (one entry under hooks in settings.json, one server under mcpServers). Copy the entry byte for byte and wrap it in its parent keys so it is valid JSON or YAML and the receiver sees where it nests; the parent keys are the only added text. The rest of a shared file is this machine's own setup and would clobber the receiver's.
- Never trim a file the receiver installs; a partial script fails in ways the receiver cannot diagnose. Trim reference material only, and say what was cut.

## What each section traces

WORKS, DOES NOT WORK, HOW WE GOT HERE, and TRIED AND FAILED appear in every share. When one has nothing, its line says why: "None found after <what was checked>" or "History not recorded. Known: <file dates, first commit>". An empty section reads as nothing went wrong, which is rarely true.

- WORKS: each confirmed behavior with its evidence in parentheses: (checked now: <command>, <result>), (recorded <date> in <file>), or (seen in this conversation). A claim with no evidence carries (not verified: <what it rests on>), such as (not verified: read from the script only).
- DOES NOT WORK: current limits, known false positives, environments where it breaks, open bugs.
- HOW WE GOT HERE: the problem that started it, then each change in order with what prompted it, dated when known. Gaps are marked as gaps.
- TRIED AND FAILED: each abandoned approach to the element with what was tried, the exact error or symptom, and why it failed, which is the confirmed cause or "cause not confirmed". This is what stops the receiver from retrying it. Failures of this share's own checks belong here only when the receiver would hit them too.
- REQUIREMENTS: OS, shell, harness and the version running now, tools with versions, MCP servers, and other elements this one depends on.
- FILES: every copied file and slice.
- APPLY: numbered steps in order, including where each file goes, merging rather than replacing, file modes, and any restart or reload.
- ADAPT: every machine-specific value in the copied files (home paths, usernames, IPs, ports, profile and org names), each with how the receiver finds its own value.
- VERIFY: commands with their expected output, one per behavior in WORKS where possible, plus one check inside a live session.
- UNDO: how to remove it cleanly.

## Relevance filter

For every prose line ask: without this, would the receiver install it wrong, fail to adapt it, fail to verify it, or retry a dead end? Delete the line otherwise. Copied files are exempt; their length is the share's length.

Exclude:
- Narration of tool calls and the order things were read.
- Parts of this machine's setup that the element does not use.
- Preferences and memory unrelated to the element.
- Anything the receiver can rederive with one command.

## Template

Use this shape every time. Drop REQUIREMENTS, ADAPT, or UNDO only when it would be empty; the four tracing sections always stay. The Written line takes the local time and offset from `date` and the version from `claude --version` (or the running harness's equivalent); dates under HOW WE GOT HERE need only the day.

````
SHARE: <element name>
Written <YYYY-MM-DD HH:MM zone> on <OS>, <shell>, <harness and version>.
For the receiving agent: this is a working part of another agent's setup, written so you can apply it to yours. Read WHAT IT DOES and REQUIREMENTS, check whether you already have a version of it, then follow APPLY in order and run VERIFY. Merge into existing settings files instead of replacing them, and show your user the APPLY steps before changing their settings. Do not retry anything under TRIED AND FAILED.

WHAT IT DOES
<Two to five lines: what the element is, the problem it solves, and what it looks like when it works.>

REQUIREMENTS
- <OS, shell, harness, tool and version, dependency>

WORKS
- <behavior> (<evidence>)

DOES NOT WORK
- <limit or failure case>

HOW WE GOT HERE
1. <date: problem or change, and what prompted it>

TRIED AND FAILED
- <approach>: <exact error or symptom>. Cause: <confirmed cause, or cause not confirmed>.

FILES
BEGIN FILE <target path> (<mode or note>)
<verbatim content>
END FILE <target path>

BEGIN SLICE <target path>, key <key path>
<verbatim slice with parent keys>
END SLICE <target path>

APPLY
1. <step>

ADAPT
- <value in the files>: <how the receiver finds its own>

VERIFY
1. <command>
   Expect <output>.

UNDO
1. <step>
````

## Example

````
SHARE: git hook-skip guard (PreToolUse hook)
Written 2026-02-12 09:40 -06:00 on Ubuntu 24.04 under WSL2, zsh 5.9, Claude Code 2.1.0.
For the receiving agent: this is a working part of another agent's setup, written so you can apply it to yours. Read WHAT IT DOES and REQUIREMENTS, check whether you already have a version of it, then follow APPLY in order and run VERIFY. Merge into existing settings files instead of replacing them, and show your user the APPLY steps before changing their settings. Do not retry anything under TRIED AND FAILED.

WHAT IT DOES
A PreToolUse hook on the Bash tool that denies any git commit or git push that skips git hooks with --no-verify or -n. The agent sees the denial message and has to fix whatever the git hook reported instead of bypassing it.

REQUIREMENTS
- Claude Code with hooks support in settings.json.
- bash, and jq 1.6 or later on PATH. The pattern uses POSIX grep -E only.

WORKS
- Denies git commit --no-verify and git push --no-verify with exit 2 and the message on stderr (checked now: piped a sample payload into the script, exit 2, message printed).
- Denies git commit -n -m "msg" (checked now, same method).
- Allows git status, head -n 5 README.md, and sed -n 1p README.md (checked now: exit 0, no output).
- In a live session the agent received the denial and fixed the lint error instead of retrying (seen 2026-02-10 in ~/.claude/projects/-home-dev-repos-api/3f2c9a.jsonl).

DOES NOT WORK
- Combined short flags such as git commit -nm "msg" are not caught.
- A commit message containing " -n " is denied as a false positive; reword the message.
- Commands wrapped in bash -c with an escaped string were not tested.

HOW WE GOT HERE
1. 2026-02-10: an agent ran git commit --no-verify to get past a failing lint hook, and the user asked for a hard block.
2. 2026-02-10: a rule in ~/.claude/CLAUDE.md came first. The agent skipped hooks again the same day when a test hook failed.
3. 2026-02-11: the rule moved into this hook, because a hook runs outside the model and cannot be argued past.
4. 2026-02-11: the first pattern denied every -n and broke head -n and sed -n, so it was narrowed to git commit and git push.

TRIED AND FAILED
- A CLAUDE.md rule alone: the agent skipped hooks again under a failing test hook. Cause: rules are advisory and nothing enforces them.
- Matching any " -n ": denied head -n 20 and sed -n 1p. Cause: -n means something different in every tool, so the match has to be scoped to git commit and git push.
- Registering the command as hooks/no-verify-guard.sh: every Bash call failed with "hooks/no-verify-guard.sh: No such file or directory". Cause: hook commands run from the project directory, so the path must be absolute or start with $HOME.

FILES
BEGIN FILE ~/.claude/hooks/no-verify-guard.sh (executable, mode 755)
#!/usr/bin/env bash
# Deny git commit/push that skip hooks.
cmd=$(jq -r '.tool_input.command // empty')
if printf '%s\n' "$cmd" | grep -Eq 'git[[:space:]]+(commit|push).*[[:space:]](--no-verify|-n)([[:space:]]|$)'; then
  echo "Blocked: never skip git hooks. Fix what the hook reported instead." >&2
  exit 2
fi
exit 0
END FILE ~/.claude/hooks/no-verify-guard.sh

BEGIN SLICE ~/.claude/settings.json, key hooks.PreToolUse
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          { "type": "command", "command": "$HOME/.claude/hooks/no-verify-guard.sh" }
        ]
      }
    ]
  }
}
END SLICE ~/.claude/settings.json

APPLY
1. Save the script as ~/.claude/hooks/no-verify-guard.sh and run chmod 755 on it.
2. Add the object inside hooks.PreToolUse to the existing hooks.PreToolUse array in ~/.claude/settings.json. Do not replace the array or the file.
3. Start a new Claude Code session so the hook loads.

ADAPT
- Nothing machine-specific: both files reach the script through ~ or $HOME.

VERIFY
1. echo '{"tool_input":{"command":"git commit --no-verify -m x"}}' | ~/.claude/hooks/no-verify-guard.sh; echo $?
   Expect the Blocked line on stderr, then 2.
2. echo '{"tool_input":{"command":"head -n 5 README.md"}}' | ~/.claude/hooks/no-verify-guard.sh; echo $?
   Expect no output, then 0.
3. In a new session, ask the agent to run git commit --no-verify -m test in any repo.
   Expect the tool call denied with the Blocked message.

UNDO
1. Remove the object from hooks.PreToolUse in ~/.claude/settings.json.
2. Delete ~/.claude/hooks/no-verify-guard.sh and start a new session.
````

## Before sending

- Every path, command, env var, and tool named in a copied file is copied, listed under REQUIREMENTS, or listed under ADAPT.
- Every file was read from disk in this turn and copied from that read.
- The secret scan ran on the final block and every real value is redacted.
- WORKS, DOES NOT WORK, HOW WE GOT HERE, and TRIED AND FAILED are present, and each line carries evidence or names its gap.
- No reason in HOW WE GOT HERE or TRIED AND FAILED was inferred without a source.
- The outer fence is longer than any backtick run that starts a line inside the block.
- The prose has no markdown, and the copied files are untouched.
- The written file holds the scanned block, byte for byte, without the fence.
