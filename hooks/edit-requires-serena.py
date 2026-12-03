#!/usr/bin/env python3
"""PreToolUse gate: edits to existing files in git repositories go through Serena.

Every Edit, MultiEdit, Write or in-place sed/perl edit of an existing file in a git repository is refused with a
pointer to Serena. There is no pass: Serena's replace_content and
create_text_file edit a file in any language.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import shlex
import sys

RULE = (
    "Edit this file with Serena: activate_project on the repository's path if it is not the active one. Symbols: "
    "replace_symbol_body, insert_after_symbol, insert_before_symbol. Any other text, in any language: replace_content."
)


def emit(reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason,
    }}))
    sys.exit(0)


CLAUDE_HOME = os.path.realpath(os.path.expanduser("~/.claude"))


def in_project(path):
    """True when an existing file sits in a git repository, a worktree's included. Serena activates any of them."""
    path = os.path.realpath(path)
    if not os.path.isfile(path):
        return False
    folder = os.path.dirname(path)
    while folder != os.path.dirname(folder):
        if os.path.exists(os.path.join(folder, ".git")):
            # ~/.claude is a repository only to track this machine's setup; its files are edited directly.
            return folder != CLAUDE_HOME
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
    if gated:
        edit = "in-place sed or perl edit" if tool == "Bash" else tool
        emit("~/.claude/hooks/edit-requires-serena.py denied the %s of %s, a file in a git repository. %s"
             % (edit, ", ".join(gated), RULE))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)
