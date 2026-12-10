#!/usr/bin/env python3
"""PreToolUse guard: kill, pkill and killall wait for the user's answer at a prompt.

A Bash call that runs kill, pkill or killall anywhere in it, after a pipe, behind xargs, sudo or env, inside a
$(...) or a bash -c string, is held at a permission prompt ("ask"), since a port-based kill once took VS Code's own
processes down with every session in them. kill -0 only checks a process exists and runs.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from plain_ask import hold  # noqa: E402
from shell_words import command_index, expanded  # noqa: E402

KILLERS = {"kill", "pkill", "killall"}


def killer(command):
    """The kill, pkill or killall the command runs, or None."""
    for words in expanded(command):
        j = command_index(words, KILLERS)
        if j < len(words) and os.path.basename(words[j]) in KILLERS:
            # kill -0 delivers no signal: it only checks that the process exists.
            if os.path.basename(words[j]) == "kill" and words[j + 1:j + 2] == ["-0"]:
                continue
            return os.path.basename(words[j])
    return None


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    name = killer((data.get("tool_input") or {}).get("command", ""))
    if name:
        hold(data, "it runs %s, and ending a process needs the user's go" % name,
             "%s is refused while nobody can answer a prompt, since a wrong kill can take every session down. Stop "
             "your own background task with TaskStop, and run anything that could hang through "
             "~/.claude/skills/team-system/scripts/time-limit.sh." % name)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
