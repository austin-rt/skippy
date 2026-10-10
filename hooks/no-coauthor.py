#!/usr/bin/env python3
"""PreToolUse gate: commits and PRs never carry Claude attribution.

Denies a Bash `git commit`, `git commit --amend`, `gh pr create` or `gh pr edit`
whose message text (inline, heredoc, or a -F/--file/--body-file file) contains a
Co-Authored-By trailer or a "Generated with Claude Code" line, and tells the
agent to rewrite the message without it. Also denies the GitHub MCP tools
that create commits or pull requests when their message/body contains one.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import sys

ATTRIBUTION = re.compile(r"co-authored-by\s*:|generated with \[?claude|noreply@anthropic\.com", re.I)
GIT_COMMIT = re.compile(r"\bgit\b[^|;&]*\bcommit\b")
GH_PR = re.compile(r"\bgh\s+pr\s+(create|edit)\b")
FILE_ARGS = re.compile(r"(?:^|\s)(?:-F|--file|--body-file)[= ]\s*(\S+)")

REASON = (
    "Commits and pull requests in acme repositories carry no AI attribution. Remove every "
    "'Co-Authored-By' trailer and 'Generated with Claude Code' line and run the "
    "command again with the plain message."
)


def emit(reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason,
    }}))
    sys.exit(0)


def file_text(path, cwd):
    if path in ("-", "/dev/stdin"):
        return ""
    p = os.path.expanduser(path.strip("'\""))
    p = p if os.path.isabs(p) else os.path.join(cwd, p)
    try:
        with open(p, errors="ignore") as f:
            return f.read(20000)
    except OSError:
        return ""


def main():
    data = json.load(sys.stdin)
    tool = data.get("tool_name", "")
    tin = data.get("tool_input") or {}
    cwd = data.get("cwd") or os.getcwd()

    if tool == "Bash":
        cmd = tin.get("command", "")
        if not (GIT_COMMIT.search(cmd) or GH_PR.search(cmd)):
            return
        text = cmd + "".join(file_text(m, cwd) for m in FILE_ARGS.findall(cmd))
        if ATTRIBUTION.search(text):
            emit(REASON)
    elif tool.startswith("mcp__github__"):
        if ATTRIBUTION.search(json.dumps(tin)):
            emit(REASON)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)
