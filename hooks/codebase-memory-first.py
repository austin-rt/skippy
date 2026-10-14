#!/usr/bin/env python3
"""PreToolUse gate: files in a git repository are read and searched through codebase-memory.

Denies the Read and Grep tools on anything inside a git repository, and a shell command that reads or searches
a file there with cat, head, tail, sed, awk, grep, rg, find and the like. When the tool itself is needed, the
agent opts out: CODEBASE_MEMORY=skip before the shell command, or an offset and limit on the Read.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import shlex
import sys

OPT_OUT = "CODEBASE_MEMORY=skip"
READERS = {"cat", "head", "tail", "less", "more", "bat", "nl", "sed", "awk", "grep", "egrep", "fgrep", "rg", "ag",
           "ack", "find", "git grep"}
# These search the current folder when no path is given.
RECURSIVE = {"rg", "ag", "ack", "find", "git grep"}
# Read shows these, and codebase-memory cannot.
MEDIA = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".ipynb"}
PUNCTUATION = ";&|()"
RULE = (
    "Read and search code in a repository with codebase-memory. It is in this repository's .mcp.json and installs "
    "itself on first start, so if its tools are missing, approve or start that server. Then: "
    "mcp__codebase-memory__search_code (text, "
    "regex=true for patterns with |, file_pattern to narrow, mode full for context), get_code_snippet or "
    "get_file_outline for one file, search_graph and trace_path for symbols and callers. If it finds nothing, "
    "index the repository with index_repository (repo_path %s, mode fast) and search again. If you still need "
    "this tool, opt out: put %s before the shell command, or pass offset and limit to Read."
)


def repository(path):
    """The git repository a path is in, or None."""
    path = os.path.realpath(path)
    while True:
        if os.path.exists(os.path.join(path, ".git")):
            return path
        parent = os.path.dirname(path)
        if parent == path:
            return None
        path = parent


def stages(command):
    """Each command in a chain or pipeline, and whether a pipe feeds it."""
    lexer = shlex.shlex(command.replace("\n", " ; "), posix=True, punctuation_chars=PUNCTUATION)
    lexer.whitespace_split = True
    out, current, piped = [], [], False
    for token in lexer:
        if token and set(token) <= set(PUNCTUATION):
            out.append((current, piped))
            current, piped = [], token in ("|", "|&")
        else:
            current.append(token)
    out.append((current, piped))
    return [(words, piped) for words, piped in out if words]


def shell_reads(command, cwd):
    """The repository a shell command reads a file in and the command that reads it, or (None, None)."""
    for words, piped in stages(command):
        segment = " ".join(words)
        while words and "=" in words[0] and not words[0].startswith("-"):
            words = words[1:]
        if not words:
            continue
        name = os.path.basename(words[0])
        if name == "cd":
            cwd = os.path.join(cwd, os.path.expanduser(words[1])) if len(words) > 1 else os.path.expanduser("~")
            continue
        if name == "git" and "grep" in words[1:3]:
            name = "git grep"
        if name not in READERS:
            continue
        paths, after_redirect = [], False
        for word in words[1:]:
            if after_redirect or word.startswith((">", "2>", "&>")):
                after_redirect = word in (">", ">>", "2>", "&>")
                continue
            path = os.path.join(cwd, os.path.expanduser(word))
            if word and os.path.exists(path):
                paths.append(path)
        if not paths and name in RECURSIVE and not piped:
            paths = [cwd]
        for path in paths:
            found = repository(path)
            if found:
                return found, segment
    return None, None


def main():
    data = json.load(sys.stdin)
    tool, tin = data.get("tool_name"), data.get("tool_input") or {}
    cwd = data.get("cwd") or os.getcwd()
    found, what = None, None
    if tool == "Bash":
        command = str(tin.get("command") or "")
        if OPT_OUT not in command:
            found, what = shell_reads(command, cwd)
    elif tool == "Read":
        path = os.path.join(cwd, os.path.expanduser(str(tin.get("file_path") or "")))
        opted_out = tin.get("offset") is not None or tin.get("limit") is not None
        found = None if opted_out or os.path.splitext(path)[1].lower() in MEDIA else repository(path)
        what = "Read " + path
    elif tool == "Grep":
        path = os.path.join(cwd, os.path.expanduser(str(tin.get("path") or ".")))
        found, what = repository(path), "Grep in " + path
    if found:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": ".claude/hooks/codebase-memory-first.py denied `%s`, which reads files in the "
                                        "git repository %s. " % (what, found) + RULE % (found, OPT_OUT)
                                        + " Its source is agents/claude/hooks/codebase-memory-first.py in "
                                          "acme/.github.",
        }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
