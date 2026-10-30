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

try:
    from workspace import inside
except ImportError:
    sys.exit(0)

ATTRIBUTION = re.compile(r"co-authored-by\s*:|generated with \[?claude|noreply@anthropic\.com", re.I)
GIT_COMMIT = re.compile(r"\bgit\b[^|;&]*\bcommit\b")
GH_PR = re.compile(r"\bgh\s+pr\s+(create|edit)\b")
FILE_ARGS = re.compile(r"(?:^|\s)(?:-F|--file|--body-file)[= ]\s*(\S+)")

REASON = (
    "skippy/hooks/no-coauthor.py denied this %s call: its message carries AI attribution in the line `%s`. Commits "
    "and pull requests in acme repositories carry none. Remove every 'Co-Authored-By' trailer and 'Generated "
    "with Claude Code' line and run it again with the plain message. Its source is skippy/hooks/no-coauthor.py "
    "in acme/workspace."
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


def strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for v in value.values():
            yield from strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from strings(v)


def attribution_line(texts):
    """The first line that carries AI attribution, or None."""
    for text in texts:
        for line in text.splitlines():
            if ATTRIBUTION.search(line):
                return line.strip()
    return None


def main():
    data = json.load(sys.stdin)
    tool = data.get("tool_name", "")
    tin = data.get("tool_input") or {}
    cwd = data.get("cwd") or os.getcwd()
    if not inside(cwd):
        return

    if tool == "Bash":
        cmd = tin.get("command", "")
        if not (GIT_COMMIT.search(cmd) or GH_PR.search(cmd)):
            return
        texts = [cmd] + [file_text(m, cwd) for m in FILE_ARGS.findall(cmd)]
    elif tool.startswith("mcp__github__"):
        texts = list(strings(tin))
    else:
        return
    line = attribution_line(texts)
    if line:
        emit(REASON % (tool, line))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)
