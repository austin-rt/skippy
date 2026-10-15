#!/usr/bin/env python3
"""PreToolUse gate: edits to existing files in Serena projects go through Serena.

The first Edit, MultiEdit, Write or in-place sed/perl edit of an existing file in a repository that carries
.serena/project.yml is refused with a pointer to Serena. When Serena does not support the file's language, the agent
makes the same edit again right away and that one attempt goes through. Every later edit is refused and pointed at
Serena again, so an agent that has lost track of the rule is reminded each time.

Fails open: any exception exits 0 with no decision.
"""
import hashlib
import json
import os
import shlex
import sys
import time

TOLD = os.path.expanduser("~/.cache/agent-layer/serena-told")
# How soon after the refusal the repeat must come to go through.
REPEAT_SECONDS = 120

RULE = (
    "Edit this file with Serena (it is in this repository's .mcp.json). If Serena supports the file's language, set it "
    "up if it is not running and make the edit through it. If it does not, make the same edit again right away and "
    "it goes through."
)


def emit(reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason,
    }}))
    sys.exit(0)


def in_project(path):
    """True when an existing file sits in a repository that carries .serena/project.yml."""
    path = os.path.realpath(path)
    if not os.path.isfile(path):
        return False
    folder = os.path.dirname(path)
    while folder != os.path.dirname(folder):
        if os.path.isfile(os.path.join(folder, ".serena", "project.yml")):
            return True
        folder = os.path.dirname(folder)
    return False


def bash_targets(command, cwd):
    words = shlex.split(command.replace("\n", " ; "))
    out = []
    for i, w in enumerate(words):
        base = os.path.basename(w)
        if base not in ("sed", "gsed", "perl"):
            continue
        j, inplace = i + 1, False
        while j < len(words) and words[j] not in (";", "&&", "||", "|"):
            a = words[j]
            if a.startswith("-i") or a == "--in-place" or a.startswith("--in-place=") or (
                    base == "perl" and a.startswith("-") and "i" in a[1:]):
                inplace = True
            elif inplace and not a.startswith("-"):
                out.append(os.path.normpath(os.path.join(cwd, os.path.expanduser(a))))
            j += 1
    return out


def repeated(paths, session):
    """True when this call repeats one refused moments ago, which uses up the pass. Otherwise records the refusal.
    One mark covers every file the call edits, so a repeated multi-file edit goes through in one try. The mark is this
    copy's own, since the user-level and repo-level copies both run on one call."""
    key = [os.path.realpath(__file__), session] + sorted(paths)
    mark = os.path.join(TOLD, hashlib.sha256("\n".join(key).encode()).hexdigest())
    try:
        fresh = time.time() - os.path.getmtime(mark) < REPEAT_SECONDS
        os.remove(mark)
        if fresh:
            return True
    except OSError:
        pass
    os.makedirs(TOLD, exist_ok=True)
    open(mark, "w").close()
    return False


def main():
    data = json.load(sys.stdin)
    tool = data.get("tool_name", "")
    tin = data.get("tool_input") or {}
    cwd = data.get("cwd") or os.getcwd()
    if tool in ("Edit", "MultiEdit", "Write"):
        targets = [tin.get("file_path", "")]
    elif tool == "Bash":
        targets = bash_targets(tin.get("command", ""), cwd)
    else:
        return
    gated = [os.path.realpath(p) for p in targets if in_project(p)]
    if gated and not repeated(gated, data.get("session_id") or ""):
        edit = "in-place sed or perl edit" if tool == "Bash" else tool
        emit(".claude/hooks/edit-requires-serena.py denied the %s of %s, a file in a Serena project. %s Its source is "
             "agents/claude/hooks/edit-requires-serena.py in acme/.github." % (edit, ", ".join(gated), RULE))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)
