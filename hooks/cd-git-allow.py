#!/usr/bin/env python3
"""PreToolUse: lets a Bash command that changes into a trusted folder and then runs git go through.

Claude Code asks before a command that cds into another directory and runs git there, since git runs that directory's
hooks, and no setting turns the check off (code.claude.com/docs/en/permissions, Read-only commands). A hook that
answers allow skips it. This one answers allow only when every cd in the command lands under one of the folders the settings
name (trusted) or a Claude scratchpad, and stays silent otherwise. Another hook's refusal still stands: Claude Code lets a
deny beat an allow.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import shlex
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from settings import value  # noqa: E402

TRUSTED = [os.path.realpath(os.path.expanduser(p)) for p in [*value("trusted", ["~/code"]), "/private/tmp/claude-%d" % os.getuid()]]
OPERATORS = set(";&|()\n")
ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")


def commands(line):
    lexer = shlex.shlex(line, posix=True, punctuation_chars="".join(sorted(OPERATORS)))
    lexer.whitespace = " \t\r"
    lexer.whitespace_split = True
    lexer.commenters = ""
    current = []
    for token in lexer:
        if token and set(token) <= OPERATORS:
            if current:
                yield current
            current = []
        else:
            current.append(token)
    if current:
        yield current


def first_word(words):
    return next((w for w in words if not ASSIGNMENT.match(w)), "")


def trusted(target, cwd):
    if "$" in target or "`" in target:
        return False
    path = os.path.realpath(os.path.join(cwd, os.path.expanduser(target)))
    return any(path == root or path.startswith(root + os.sep) for root in TRUSTED)


def decision(command, cwd):
    parts = list(commands(command))
    targets = [p[p.index("cd") + 1] if p.index("cd") + 1 < len(p) else "~" for p in parts if first_word(p) == "cd"]
    runs_git = any(os.path.basename(first_word(p)) == "git" for p in parts)
    if not targets or not runs_git or not all(trusted(t, cwd) for t in targets):
        return None
    return "allow"


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    command = (data.get("tool_input") or {}).get("command", "")
    if decision(command, data.get("cwd") or os.getcwd()) == "allow":
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "allow",
            "permissionDecisionReason": "cd into a trusted folder before git",
        }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
