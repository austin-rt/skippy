#!/usr/bin/env python3
"""PreToolUse guard: a force push is denied. git push --force-with-lease and every other git command run.

It reads the line like a shell, command by command, so a force push behind another command is refused and a commit
message that mentions one is not.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import sys

try:
    from shell_words import command_index, commands
    from workspace import inside
except ImportError:
    sys.exit(0)

# git's global options that take the next word as their value, so that word is not the subcommand.
VALUE_OPTIONS = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env"}
FORCE = re.compile(r"--force(?:=.*)?|-[a-zA-Z]*f[a-zA-Z]*|\+.+")


def force_push(line):
    """The first git command in the line that force pushes, or None."""
    for words in commands(line):
        i = command_index(words, {"git"})
        if i >= len(words) or os.path.basename(words[i]) != "git":
            continue
        j = i + 1
        while j < len(words) and words[j].startswith("-"):
            j += 2 if words[j] in VALUE_OPTIONS else 1
        if j < len(words) and words[j] == "push" and any(FORCE.fullmatch(w) for w in words[j + 1:]):
            return " ".join(words[i:])
    return None


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash" or not inside(data.get("cwd") or os.getcwd()):
        return
    found = force_push((data.get("tool_input") or {}).get("command", ""))
    if found:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": "skippy/hooks/destructive-git-guard.py denied the force push `%s`. Use git "
                                        "push --force-with-lease if history must change. If this is not a force "
                                        "push, fix the hook at its source, skippy/hooks/destructive-git-guard.py "
                                        "in acme/workspace." % found,
        }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
