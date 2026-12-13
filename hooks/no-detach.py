#!/usr/bin/env python3
"""PreToolUse guard: a Bash call that would leave a process running after it ends is refused, with the route that runs.

A backgrounding & (not &&, |&, >&, &> or 2>&1), nohup, disown or setsid hands the process to pid 1 once the call's shell
exits, so no task holds it and only a kill stops it. The check reads the line, its $(...) substitutions, eval strings,
bash, sh or zsh -c strings, heredocs fed to a shell, and a script the line runs that no git repository tracks, such as
one written to a scratch folder. A repository's own scripts, ~/.claude's included, are reviewed in their pull requests
or commits and run as written. A wait after the & does not make it pass: the shell can skip a wait behind a
condition, an exit or set -e, and a subshell's job outlives a wait outside it, which no reading of the line short of the
shell's own can tell.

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
# A lone &: not part of &&, |&, >&, <&, &> or ;&. Escaped pairs are blanked first, since \\& backgrounds and \& does not.
BACKGROUND = re.compile(r"(?<![&>|<;])&(?![&>])")
# An arithmetic span is blanked only when it holds nothing that can run a command: names, numbers, operators,
# whitespace, a line continuation, $name, $$ or ${name...}. Anything else, such as $( ${ cmd; } a backtick or a quote,
# keeps it as written.
PLAIN = r"(?:[\w\s+\-*/%<>=!&|^~?:,.;#\[\]]|\\\n|\$[\w#?@*!$-]|\$\{[\w#!@*?-](?:[^{}()$`'\"\\\n]|\$[\w#?@*!-])*\})"
ARITHMETIC = re.compile(r"\$\(\((?:%s|\(%s*\))*\)\)" % (PLAIN, PLAIN))
# A bare (( )) outside quotes, which bash and zsh parse as arithmetic even when it fails. <(( stays a process substitution.
BARE_ARITHMETIC = re.compile(r"(?<![<>$])\(\((?:%s|\(%s*\))*\)\)" % (PLAIN, PLAIN))
ESCAPED = re.compile(r"\\.", re.S)
# ${name...}, such as ${x//&/and}, where $$ does not swallow the $.
EXPANSION = re.compile(r"(?<!\$)(?:\$\$)*\$\{(?:[^{}$`\n]|\$[\w#?@*!-])*\}")
# bash 5.3's ${ cmd; } or ${| cmd; }. No pattern can find where it ends, so the rest of the code after it is read as its
# own piece.
COMMAND_EXPANSION = re.compile(r"(?<!\$)(?:\$\$)*\$\{[\s|]")
SOURCE_COMMANDS = {"source", "."}
MAX_SCRIPT_BYTES = 200_000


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
    for found in COMMAND_EXPANSION.finditer(ESCAPED.sub(blank, masked)):
        yield from sources(restore_heredocs(kept[found.end():], bodies), cwd, depth + 1)
    # The shell runs substitutions in a heredoc body whose delimiter is unquoted, quotes in it included.
    for body in (b for b in bodies if not b.quoted):
        plain = ESCAPED.sub(blank, ARITHMETIC.sub(blank, body))
        for found in SUBSTITUTION.finditer(plain):
            start, stop = found.span(1) if found.group(1) is not None else found.span(2)
            yield from sources(body[start:stop], cwd, depth + 1)
        for found in COMMAND_EXPANSION.finditer(plain):
            yield from sources(body[found.end():], cwd, depth + 1)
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
    masked = EXPANSION.sub(blank, BARE_ARITHMETIC.sub(blank, ESCAPED.sub(blank, masked)))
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
    if BACKGROUND.search(masked):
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
            "TaskStop as soon as the run that needed it ends. Jobs that must run side by side are each their own "
            "background task." % found),
    }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
