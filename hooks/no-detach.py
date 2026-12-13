#!/usr/bin/env python3
"""PreToolUse guard: a Bash call that would leave a process running after it ends is refused, with the route that runs.

A backgrounding & (not &&, |&, >&, &> or 2>&1), nohup, disown or setsid hands the process to pid 1 once the call's shell
exits, so no task holds it and only a kill stops it. The check reads the line, its $(...) substitutions, eval strings,
bash, sh or zsh -c strings, heredocs fed to a shell, and a script the line runs that no git repository tracks, such as
one written to a scratch folder. A repository's own scripts, ~/.claude's included, are reviewed in their pull requests
or commits and run as written. An & followed by a bare wait in the same subshell passes, since the shell
waits for that job before it ends.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from shell_words import (ASSIGNMENT, HEREDOC_MARKER, KEYWORDS, MAX_DEPTH, RUNNERS, SHELL_CODE_OPTION, SHELLS,  # noqa: E402
                         SUBSTITUTION, blank_quotes, command_index, commands, outside_single_quotes, restore_heredocs,
                         split_heredocs)

DETACHERS = {"nohup", "disown", "setsid"}
# A lone &: not part of &&, |&, >&, <&, &>, ;& or an escaped \&.
BACKGROUND = re.compile(r"(?<![&>|<;\\])&(?![&>])")
# wait with no arguments as a command of its own that always runs: after ;, a newline, a lone &, ( or {, or do, never
# behind && or ||, in a pipeline or in an if or case branch, which the shell can skip.
BARE_WAIT = re.compile(r"(?:^|(?<=[;\n({])|(?<=[^&]&)|(?<=\bdo))[ \t]*(wait)[ \t]*(?=$|[;&\n)}])", re.M)
ARITHMETIC = re.compile(r"\$\(\((?:[^()]|\([^()]*\))*\)\)")
SOURCE_COMMANDS = {"source", "."}
MAX_SCRIPT_BYTES = 200_000


def depths(text):
    """The parenthesis depth at each character of the text, a ( and its ) counted at the outer depth."""
    level, depth = [], 0
    for c in text:
        if c == ")":
            depth -= 1
        level.append(depth)
        if c == "(":
            depth += 1
    return level


def waited(masked, level, at):
    """Whether a bare wait follows the & at position at in the same subshell, so the shell waits for that job before
    it ends. A wait with arguments waits only for the jobs it names, and a subshell's job outlives a wait outside it.
    Unbalanced parentheses, such as a case pattern's ), leave the subshells unknown, and no wait counts."""
    if masked.count("(") != masked.count(")"):
        return False
    for found in BARE_WAIT.finditer(masked, at + 1):
        position = found.start(1)
        if min(level[at:position + 1]) < level[at]:
            return False
        if level[position] == level[at]:
            return True
    return False


def blank(match):
    return " " * len(match.group(0))


def start_index(words):
    """The index of the word a command runs, past a leading !, shell keywords and variable assignments."""
    i = 0
    while i < len(words) and (words[i] == "!" or words[i] in KEYWORDS or ASSIGNMENT.match(words[i])):
        i += 1
    return i


def script_path(words, cwd):
    """The file the command runs as a script (bash f, source f, ./f, /path/f), or None."""
    i = start_index(words)
    if i >= len(words):
        return None
    name = os.path.basename(words[i])
    if name in SHELLS | SOURCE_COMMANDS:
        args = [w for w in words[i + 1:] if not w.startswith("-")]
        if name in SHELLS and any(SHELL_CODE_OPTION.fullmatch(w) for w in words[i + 1:]):
            return None
        target = args[0] if args else None
    elif "/" in words[i]:
        target = words[i]
    else:
        return None
    if not target:
        return None
    path = os.path.realpath(os.path.join(cwd, os.path.expanduser(target)))
    return path if os.path.isfile(path) else None


def tracked(path):
    """Whether a git repository tracks the file."""
    result = subprocess.run(["git", "-C", os.path.dirname(path), "ls-files", "--error-unmatch", os.path.basename(path)],
                            capture_output=True, timeout=10)
    return result.returncode == 0


def sources(line, cwd, depth=0):
    """Each piece of shell code the line runs: the line itself, then the code in its substitutions, eval strings,
    shell -c strings, heredocs fed to a shell and untracked scripts."""
    kept, bodies = split_heredocs(line)
    yield kept
    if depth >= MAX_DEPTH:
        return
    masked = outside_single_quotes(ARITHMETIC.sub(blank, kept))
    for found in SUBSTITUTION.finditer(masked):
        start, stop = found.span(1) if found.group(1) is not None else found.span(2)
        yield from sources(restore_heredocs(kept[start:stop], bodies), cwd, depth + 1)
    for words in commands(kept):
        j = command_index(words, SHELLS | {"eval"})
        name = os.path.basename(words[j]) if j < len(words) else ""
        if name == "eval":
            yield from sources(" ".join(words[j + 1:]), cwd, depth + 1)
            continue
        if name in SHELLS:
            rest = words[j + 1:]
            code = next((rest[k + 1] for k in range(len(rest) - 1) if SHELL_CODE_OPTION.fullmatch(rest[k])), None)
            heredoc = next((bodies[int(m.group(1))] for m in map(HEREDOC_MARKER.fullmatch, rest) if m), None)
            if code is not None or heredoc is not None:
                yield from sources(code if code is not None else heredoc, cwd, depth + 1)
                continue
        path = script_path(words, cwd)
        if path and os.path.getsize(path) <= MAX_SCRIPT_BYTES and not tracked(path):
            with open(path, encoding="utf-8", errors="replace") as script:
                yield from sources(script.read(), os.path.dirname(path), depth + 1)


def detaches(code):
    """What in one piece of shell code leaves a process running after it ends, or None."""
    masked = blank_quotes(ARITHMETIC.sub(blank, code), blank_double=True)[0]
    runs = list(commands(code))
    for words in runs:
        i = start_index(words)
        if i >= len(words):
            continue
        name = os.path.basename(words[i])
        if name in DETACHERS:
            return name
        if name in RUNNERS:
            j = command_index(words, DETACHERS)
            if j < len(words):
                return os.path.basename(words[j])
    level = depths(masked)
    if any(not waited(masked, level, found.start()) for found in BACKGROUND.finditer(masked)):
        return "a backgrounding &"
    return None


def reason(command, cwd):
    """Why the command would leave a process running after the call, or None."""
    for code in sources(command, cwd):
        found = detaches(code)
        if found:
            return found
    return None


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    found = reason((data.get("tool_input") or {}).get("command", ""), data.get("cwd") or os.getcwd())
    if not found:
        return
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": (
            "~/.claude/hooks/no-detach.py refused this Bash call: it runs %s, which leaves the process running after "
            "the call ends, held by no task. Run the long-running command (a server, a watcher, a stand-in, Metro, an "
            "idb companion) on its own as a Bash call with run_in_background, which makes it a task, and stop it with "
            "TaskStop as soon as the run that needed it ends. Jobs that must all finish inside one call run as "
            "`a & b & wait`." % found),
    }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
