#!/usr/bin/env python3
"""PreToolUse guard: git commands that discard work always ask a person first.

A personal allowlist may allow Bash(git *) without a prompt, so this hook turns
the work-destroying forms into a permission prompt ("ask"). Phrases are
matched anywhere in the command, so chaining cannot hide them.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import sys

# git and its global options up to the subcommand: git -C dir, git -c key=value, git --no-pager, git --git-dir x.
# The two branches never match the same word, so a long run of options cannot backtrack.
VALUE_OPTIONS = r"(?:-C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env)"
# A value is a run of plain characters, backslash escapes and quoted runs, so it may hold spaces. Each piece starts
# with a different character, for the same reason.
VALUE = r"""(?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+"""
GIT = (r"\bgit(?:\s+(?:" + VALUE_OPTIONS + r"\s+" + VALUE + r"|(?!" + VALUE_OPTIONS + r"(?:\s|$))--?[\w.-]+(?:=" + VALUE
       + r")?))*\s+")
PATTERNS = [
    (GIT + r"checkout\s+(?:[^\s;&|]+\s+)*?--\s+[^\s;&|]", "git checkout -- discards uncommitted changes"),
    (GIT + r"checkout\s+(?:-[^\s;&|]*\s+)*\.(?:\s|$|[;&|])", "git checkout . discards uncommitted changes"),
    (GIT + r"restore\s+(?!.*--staged\b)(?!.*\s-S\b)", "git restore discards uncommitted changes"),
    (GIT + r"reset\s+.*--hard\b", "git reset --hard discards commits and changes"),
    (GIT + r"stash\s+(?:drop|clear)\b", "git stash drop/clear deletes stashed work"),
    (GIT + r"clean\s+.*-[a-zA-Z]*f", "git clean -f deletes untracked files"),
    (GIT + r"push\b.*(?:--force(?!-with-lease)(?:\s|=|$)|\s-[a-zA-Z]*f\b|\s\+\S)", "force push rewrites remote history"),
    (GIT + r"branch\s+.*-D\b", "git branch -D deletes an unmerged branch"),
]


def decision():
    # Codex cannot ask (it runs the command when a hook answers ask), so its hook config sets AGENT_LAYER_ASK=deny.
    return "deny" if os.environ.get("AGENT_LAYER_ASK") == "deny" else "ask"


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    cmd = " ".join((data.get("tool_input") or {}).get("command", "").split())
    hits = [why for pat, why in PATTERNS if re.search(pat, cmd)]
    if hits:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": decision(),
            "permissionDecisionReason": "Git command that needs approval (%s). A person must approve it. "
                                        "If the match is incidental, rephrase; for a destructive "
                                        "command prefer a non-destructive route such as a new branch "
                                        "or git stash push." % "; ".join(hits),
        }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
