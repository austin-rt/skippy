#!/usr/bin/env python3
"""PreToolUse guard: an rm Claude Code would stop on for a safety prompt is refused with the safe form instead.

Claude Code holds an rm whose path holds a variable that could be empty, or an rm inside bash -c, sh -c or eval, at a
permission prompt. In a tmux session or a subagent nobody watches that prompt, so the session waits until someone
answers. A refusal comes back at once and names the form that runs: literal paths, or each variable written "${VAR:?}"
so an empty one stops the command, and rm run directly rather than inside another shell.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from shell_words import command_index, commands, expanded  # noqa: E402

# ${NAME:?} or ${NAME:?message}: the shell stops the command when NAME is empty or unset.
GUARDED = re.compile(r"\$\{[A-Za-z_][A-Za-z0-9_]*:\?[^}]*\}")

# Keys and config in ~/.ssh are never temporary. A deleted key cannot be made again: every machine that
# trusted it has to accept the new one.
SSH_DIR = os.path.join(os.path.expanduser("~"), ".ssh")
REMOVERS = {"rm", "mv", "shred", "unlink", "truncate", "srm"}
# `>` or `>|` onto a path, not `>>`, which appends.
OVERWRITE = re.compile(r"(?<![>&0-9])>\|?\s*(\S+)")


def ssh_path(word):
    """The ~/.ssh path a word names, or None."""
    word = word.strip("'\"").replace("${HOME}", "~").replace("$HOME", "~")
    path = os.path.normpath(os.path.expanduser(word))
    return path if path == SSH_DIR or path.startswith(SSH_DIR + os.sep) else None


def ssh_problem(line):
    """Why the command would remove or overwrite something in ~/.ssh, or None."""
    for words in expanded(line):
        i = command_index(words, REMOVERS | {"cp"})
        if i >= len(words):
            continue
        name, args = os.path.basename(words[i]), [a for a in words[i + 1:] if not a.startswith("-")]
        if name in REMOVERS and any(ssh_path(a) for a in args):
            return f"{name} on {next(a for a in args if ssh_path(a))}"
        if name == "cp" and args and ssh_path(args[-1]) and os.path.isfile(ssh_path(args[-1])):
            return f"cp onto {args[-1]}, which already exists"
    for target in OVERWRITE.findall(line):
        path = ssh_path(target)
        if path and os.path.isfile(path):
            return f"> onto {target}, which already exists"
    return None


def rm_args(words):
    """The arguments of the rm this command runs, or None when it runs no rm."""
    i = command_index(words, {"rm"})
    if i < len(words) and os.path.basename(words[i]) == "rm":
        return words[i + 1:]
    return None


def unguarded(word):
    """Whether the word still expands something once every ${NAME:?} is set aside."""
    return "$" in GUARDED.sub("", word) or "`" in word


def problem(line):
    top = [w for w in commands(line)]
    for words in top:
        args = rm_args(words)
        if args is not None:
            bad = [a for a in args if unguarded(a)]
            if bad:
                return f"rm on {', '.join(bad)}: a variable in an rm path can be empty"
    for words in expanded(line):
        if rm_args(words) is not None and words not in top:
            return "rm inside bash -c, sh -c, eval or a substitution"
    return None


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    command = (data.get("tool_input") or {}).get("command", "")
    kept = ssh_problem(command)
    if kept:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": (
                f"~/.claude/hooks/rm-guard.py refused {kept}: keys and config in ~/.ssh are never removed, moved or "
                "overwritten. Add a new key under a new name and a Host entry for it, or append to ~/.ssh/config with "
                ">>."),
        }}))
        return
    found = problem(command)
    if found:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": (
                f"~/.claude/hooks/rm-guard.py: {found}, and Claude Code would hold this at a safety prompt nobody "
                "answers. Run rm directly, not inside bash -c, sh -c or eval, on literal paths, or write each variable "
                "as \"${VAR:?}\" so an empty one stops the command, for example rm -rf -- \"${T:?}/${d:?}\"."),
        }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
