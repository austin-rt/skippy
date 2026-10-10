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

PATTERNS = [
    (r"\bgit\s+(?:-C\s+\S+\s+)?checkout\s+(?:\S+\s+)?--\s", "git checkout -- discards uncommitted changes"),
    (r"\bgit\s+(?:-C\s+\S+\s+)?checkout\s+\.(?:\s|$)", "git checkout . discards uncommitted changes"),
    (r"\bgit\s+(?:-C\s+\S+\s+)?restore\s+(?!.*--staged\b)(?!.*\s-S\b)", "git restore discards uncommitted changes"),
    (r"\bgit\s+(?:-C\s+\S+\s+)?reset\s+.*--hard\b", "git reset --hard discards commits and changes"),
    (r"\bgit\s+(?:-C\s+\S+\s+)?stash\s+(?:drop|clear)\b", "git stash drop/clear deletes stashed work"),
    (r"\bgit\s+(?:-C\s+\S+\s+)?clean\s+.*-[a-zA-Z]*f", "git clean -f deletes untracked files"),
    (r"\bgit\s+(?:-C\s+\S+\s+)?push\b.*(?:--force(?!-with-lease)(?:\s|=|$)|\s-[a-zA-Z]*f\b|\s\+\S)", "force push rewrites remote history"),
    (r"\bgit\s+(?:-C\s+\S+\s+)?branch\s+.*-D\b", "git branch -D deletes an unmerged branch"),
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
