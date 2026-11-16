#!/usr/bin/env python3
"""PreToolUse guard: a force push is denied, and so is a commit or push that skips the repository's git hooks
(--no-verify, a commit's -n, or core.hooksPath set for that command). git push --force-with-lease and every other git
command run.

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
HOOKS_PATH = re.compile(r"core\.hookspath=.*", re.IGNORECASE)
# git commit's short options that take a value, the rest of their word or the next one (git help commit).
COMMIT_VALUE_LETTERS = "mFCct"
# Short options whose value can only be attached, such as -uno and -S<keyid>.
COMMIT_ATTACHED_LETTERS = "uS"
COMMIT_VALUE_OPTIONS = {"--message", "--file", "--author", "--date", "--reuse-message", "--reedit-message", "--fixup",
                        "--squash", "--template", "--cleanup", "--trailer", "--pathspec-from-file"}
FORCE_REASON = ("skippy/hooks/destructive-git-guard.py denied the force push `%s`. Use git push --force-with-lease if "
                "history must change. If this is not a force push, fix the hook at its source, "
                "skippy/hooks/destructive-git-guard.py in acme/workspace.")
SKIP_REASON = ("skippy/hooks/destructive-git-guard.py denied `%s`: it skips the repository's git hooks. Run it without "
               "that and fix what the hook reports. If it does not skip them, fix the hook at its source, "
               "skippy/hooks/destructive-git-guard.py in acme/workspace.")


def git_commands(line):
    """Each git command in the line: its words from git on, the global options before the subcommand, and the
    subcommand's place in those words."""
    for words in commands(line):
        i = command_index(words, {"git"})
        if i >= len(words) or os.path.basename(words[i]) != "git":
            continue
        words, j, options = words[i:], 1, []
        while j < len(words) and words[j].startswith("-"):
            step = 2 if words[j] in VALUE_OPTIONS else 1
            options += words[j:j + step]
            j += step
        if j < len(words):
            yield words, options, j


def commit_skips_hooks(args):
    """Whether git commit's arguments hold --no-verify or -n, read past the values of the options that take one."""
    i = 0
    while i < len(args):
        word = args[i]
        if word == "--":
            return False
        if word == "--no-verify":
            return True
        if word in COMMIT_VALUE_OPTIONS:
            i += 1
        elif word.startswith("-") and not word.startswith("--"):
            for k, letter in enumerate(word[1:]):
                if letter == "n":
                    return True
                if letter in COMMIT_VALUE_LETTERS:
                    i += 1 if k == len(word) - 2 else 0
                    break
                if letter in COMMIT_ATTACHED_LETTERS:
                    break
        i += 1
    return False


def refusal(line):
    """The reason to deny the line's first git command that force pushes or skips the hooks, or None."""
    for words, options, j in git_commands(line):
        subcommand, args, quoted = words[j], words[j + 1:], " ".join(words)
        if subcommand == "push" and any(FORCE.fullmatch(w) for w in args):
            return FORCE_REASON % quoted
        if subcommand in ("commit", "push") and any(HOOKS_PATH.fullmatch(w) for w in options):
            return SKIP_REASON % quoted
        if (subcommand == "push" and "--no-verify" in args) or (subcommand == "commit" and commit_skips_hooks(args)):
            return SKIP_REASON % quoted
    return None


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash" or not inside(data.get("cwd") or os.getcwd()):
        return
    reason = refusal((data.get("tool_input") or {}).get("command", ""))
    if reason:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
