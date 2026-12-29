#!/usr/bin/env python3
"""PreToolUse guard: a gh project item-list that would read a whole project is refused with the filtered form instead.

GitHub charges 101 GraphQL points for each page of 100 project items gh asks for, and every session and
machine using one person's token shares that person's 5,000 points an hour. An unfiltered read of a large project with a
high --limit spends most of that hour in one call and stops gh pr create, pr view, pr merge and project for everyone.
A --query in the Projects filter syntax fetches only the matching items.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from shell_words import command_index, expanded  # noqa: E402

PAGE = 100  # gh fetches project items 100 to a page, each page 101 points
DEFAULT_LIMIT = 30  # gh project item-list --help
LIMIT_FLAG = re.compile(r"^(?:--limit|-L)(?:=|(?=\d))(\d+)$")


def item_list_problem(words):
    """Why this command's item-list read is too costly, or None."""
    i = command_index(words, {"gh"})
    if i >= len(words) or os.path.basename(words[i]) != "gh" or words[i + 1:i + 3] != ["project", "item-list"]:
        return None
    args = words[i + 3:]
    if any(a == "--query" or a.startswith("--query=") for a in args):
        return None
    limit = DEFAULT_LIMIT
    for j, arg in enumerate(args):
        joined = LIMIT_FLAG.match(arg)
        if joined:
            limit = int(joined.group(1))
        elif arg in ("--limit", "-L") and j + 1 < len(args) and args[j + 1].isdigit():
            limit = int(args[j + 1])
    return f"gh project item-list --limit {limit} with no --query" if limit > PAGE else None


def problem(line):
    for words in expanded(line):
        found = item_list_problem(words)
        if found:
            return found
    return None


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    found = problem((data.get("tool_input") or {}).get("command", ""))
    if found:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": (
                f"~/.claude/hooks/gh-graphql-budget.py refused {found}: GitHub charges 101 GraphQL points per 100 "
                "items gh asks for out of the 5,000 an hour every "
                "session and machine with this token shares, so one such read stops gh pr and gh project for everyone. Filter with --query "
                "in the Projects filter syntax, which costs 101 a page of matches: --query 'sprint:@current "
                "is:open status:Todo' for the current sprint's items not yet started, or "
                "--query 'repo:<owner>/<repo> is:issue <words>'. One issue's item ids: gh api graphql -f "
                "query='{repository(owner:\"<owner>\",name:\"<repo>\"){issue(number:<n>){projectItems(first:10)"
                "{nodes{id project{number}}}}}}'."),
        }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
