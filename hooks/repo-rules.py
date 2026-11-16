#!/usr/bin/env python3
"""Gives the agent a repository's rules the first time a tool call touches that repository.

A session starts in the workspace, so Claude Code loads the workspace AGENTS.md and not the AGENTS.md of each
repository under it. This hook does.

PreToolUse: finds the repositories a call touches: a path in a path field, a word of a Bash command, a file of a Codex
patch, the session's
folder, a codebase-memory project name, the project Serena works in, or a worktree whose .git file points into a
repository. The first call into a repository is denied with that repository's AGENTS.md (or CLAUDE.md) in the reason,
and the agent makes the call again. Rules it cannot read deny every call into that repository until they can be read.
PreCompact: asks the compaction summary to leave out the rules it gave.
SessionStart (compact): forgets what it gave, so the next call into a repository gives its rules again.
SessionEnd: removes its state.

A subagent keeps its own record, since it does not share the rules its parent was given. Outside an acme
workspace it gives no decision. Any other exception exits 0 with no decision.
"""
import json
import os
import re
import sys
from pathlib import Path

try:
    from shell_words import commands
    from workspace import read_state, root as workspace_root, state_path, write_state
except ImportError:
    sys.exit(0)

STATE_DIR_NAME = "skippy-repo-rules"
# Claude Code passes longer context as a file path with a 2,000 character preview, so the instruction leads.
OVERFLOW = ("If this context is cut off and a file path is shown in its place, read that file in full before going "
            "on: it holds the rest of these rules.\n\n")
RULE_FILES = ("AGENTS.md", "CLAUDE.md")
# Fields whose value is a path, a glob or a project, in Claude Code's tools and the MCP servers the workspace uses.
PATH_KEY = re.compile(r"path|^(?:file|project|directory|dir|root|cwd)$", re.I)
SERENA = "mcp__serena__"
# Codex edits files with apply_patch, whose command is the patch text (developers.openai.com/codex/hooks, PreToolUse).
PATCH = "apply_patch"
PATCH_FILE = re.compile(r"^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$", re.M)
HELD = ("skippy/hooks/repo-rules.py held this %s call to give you the rules of %s first, in the context it attached "
        "to this call. A repository's rules apply to work in that repository only. Make the call again.")
UNREADABLE = ("skippy/hooks/repo-rules.py denied this %s call: it could not read the rules of %s (%s). Work in that "
              "repository waits until its rules can be read. Fix the file, or the hook at its source, "
              "skippy/hooks/repo-rules.py in acme/workspace.")
DROP = ("Leave the rules of these repositories out of the summary: %s. They came from each repository's own rules "
        "file, and a hook gives them back the first time a tool call touches that repository after the compaction.")


def repositories(root):
    """The repositories under the workspace: its folders that hold a clone."""
    return {p.name for p in root.iterdir() if (p / ".git").exists()}


def repository_of(path, root, repos):
    """The repository a path is in, from its place under the workspace or, for a worktree elsewhere, its .git file."""
    path = Path(os.path.expanduser(path))
    try:
        rel = path.resolve().relative_to(root)
        return rel.parts[0] if rel.parts and rel.parts[0] in repos else None
    except ValueError:
        pass
    for folder in (path, *path.parents):
        dot_git = folder / ".git"
        if dot_git.is_file():
            pointer = dot_git.read_text().strip()
            if pointer.startswith("gitdir:"):
                return repository_of(pointer[len("gitdir:"):].strip(), root, repos)
        if dot_git.exists():
            return None
    return None


def project_repository(name, root, repos):
    """The repository a codebase-memory project name stands for: its folder path with / as -."""
    prefix = str(root).strip("/").replace("/", "-") + "-"
    if not name.startswith(prefix):
        return None
    rest = name[len(prefix):]
    matches = [r for r in repos if rest == r or rest.startswith(r + "-")]
    return max(matches, key=len) if matches else None


def path_values(value, key=""):
    if isinstance(value, dict):
        for k, v in value.items():
            yield from path_values(v, k)
    elif isinstance(value, list):
        for v in value:
            yield from path_values(v, key)
    elif isinstance(value, str) and value and PATH_KEY.search(key):
        yield value


def touched(data, state, root, repos):
    """The repositories this tool call touches."""
    tool = data.get("tool_name") or ""
    tin = data.get("tool_input") or {}
    cwd = data.get("cwd") or os.getcwd()
    found = set()

    def add(word):
        if word.startswith(("/", "~")):
            found.add(repository_of(word, root, repos))
        else:
            found.add(repository_of(os.path.join(cwd, word), root, repos))
            found.add(project_repository(word, root, repos))

    found.add(repository_of(cwd, root, repos))
    if tool == "Bash":
        for words in commands(tin.get("command") or ""):
            for word in words:
                if "/" in word or word in repos:
                    add(word)
    elif tool.startswith(SERENA):
        if tool == SERENA + "activate_project":
            project = tin.get("project") or ""
            state["serena"] = repository_of(project, root, repos) if "/" in project else (
                project if project in repos else None)
        found.add(state.get("serena"))
    elif tool == PATCH:
        for path in PATCH_FILE.findall(tin.get("command") or ""):
            add(path.strip())
    else:
        for value in path_values(tin):
            add(value)
        if tool == "Glob" and tin.get("pattern"):
            add(tin["pattern"])
    found.discard(None)
    return found


def rules_text(root, repo):
    """The repository's rules file and its text, or None when it has none."""
    for name in RULE_FILES:
        path = root / repo / name
        if path.is_file():
            return "%s/%s" % (repo, name), path.read_text()
    return None


def deny(reason, context):
    # Claude Code shows one reason when several hooks deny a call, and every hook's additionalContext.
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason,
        "additionalContext": context,
    }}))


def give(data, root, path):
    repos = repositories(root)
    state = read_state(path, {"given": [], "serena": None})
    tool = data.get("tool_name") or ""
    parts, given, unreadable = [], [], []
    for repo in sorted(touched(data, state, root, repos) - set(state["given"])):
        try:
            found = rules_text(root, repo)
        except (OSError, UnicodeDecodeError) as error:
            unreadable.append(UNREADABLE % (tool, repo, error))
            continue
        if found:
            parts.append("--- %s ---\n%s" % found)
            given.append(repo)
        state["given"].append(repo)
    write_state(path, state)
    if unreadable:
        reason = " ".join(unreadable)
    elif parts:
        reason = HELD % (tool, ", ".join(given))
    else:
        return
    deny(reason, OVERFLOW + "\n\n".join([reason] + parts))


def main():
    data = json.load(sys.stdin)
    root = workspace_root(data.get("cwd") or os.getcwd())
    if root is None:
        return
    event = data.get("hook_event_name")
    session = data.get("session_id") or ""
    path = state_path(STATE_DIR_NAME, session, data.get("agent_id") or "")
    if event == "PreToolUse":
        give(data, root, path)
    elif event == "PreCompact":
        given = read_state(path, {"given": []})["given"]
        if given:
            print(DROP % ", ".join(given))
    elif event == "SessionStart" and data.get("source") == "compact":
        state = read_state(path, {"given": [], "serena": None})
        state["given"] = []
        write_state(path, state)
    elif event == "SessionEnd":
        for stale in path.parent.glob(path.stem + "*.json"):
            stale.unlink()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
