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
    from shell_words import command_index, expanded
    from workspace import inside
except ImportError:
    sys.exit(0)

ATTRIBUTION = re.compile(r"co-authored-by\s*:|generated with \[?claude|noreply@anthropic\.com", re.I)
GIT_VALUE_OPTIONS = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"}
FILE_OPTIONS = {"-F", "--file", "--body-file"}
# GitHub MCP tools that only read.
GITHUB_READS = re.compile(r"^mcp__github__(?:get_|list_|search_|issue_read$|pull_request_read$)")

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
    """A message file's text, empty when it cannot be read, or None when the message comes from standard input."""
    if path in ("-", "/dev/stdin"):
        return None
    p = os.path.expanduser(path)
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


def message_command(words):
    """The arguments of a git commit, gh pr create or gh pr edit, or None for any other command."""
    i = command_index(words, {"git", "gh"})
    if i >= len(words):
        return None
    name = os.path.basename(words[i])
    if name == "git":
        j = i + 1
        while j < len(words) and words[j].startswith("-"):
            j += 2 if words[j] in GIT_VALUE_OPTIONS else 1
        return words[j + 1:] if j < len(words) and words[j] == "commit" else None
    if name == "gh" and words[i + 1:i + 3] in (["pr", "create"], ["pr", "edit"]):
        return words[i + 3:]
    return None


def message_texts(args, cwd):
    """The message's text, and whether part of it comes from standard input, which a pipe or a heredoc fills."""
    texts, from_line = list(args), False
    for i, word in enumerate(args):
        option, _, value = word.partition("=")
        if option in FILE_OPTIONS:
            text = file_text(value or (args[i + 1] if i + 1 < len(args) else ""), cwd)
            if text is None:
                from_line = True
            else:
                texts.append(text)
    return texts, from_line


def bash_texts(command, cwd):
    """The message text of every commit or PR command in a shell line, a heredoc that feeds one included. When the
    message comes from standard input, or from a file the line writes or names before the commit, the line's other
    commands count too. Paths are compared from the folder each command runs in, so ./m.txt names m.txt."""
    texts, lines, from_line = [], [], False
    for words in expanded(command):
        if words[0] == "cd" and len(words) > 1:
            cwd = os.path.join(cwd, os.path.expanduser(words[1]))
            continue
        args = message_command(words)
        if args is not None:
            found, elsewhere = message_texts(args, cwd)
            files = {full_path(f, cwd) for f in message_files(args)}
            named_before = any(full_path(word.lstrip(">"), where) in files
                               for earlier, where in lines for word in earlier)
            texts += found
            from_line = from_line or elsewhere or named_before
        lines.append((words, cwd))
    return texts + [w for words, _ in lines for w in words] if from_line else texts


def full_path(path, cwd):
    return os.path.normpath(os.path.join(cwd, os.path.expanduser(path)))


def message_files(args):
    """The message files a commit or PR command reads."""
    files = set()
    for i, word in enumerate(args):
        option, _, value = word.partition("=")
        if option in FILE_OPTIONS:
            files.add(value or (args[i + 1] if i + 1 < len(args) else ""))
    files.discard("")
    return files


def main():
    data = json.load(sys.stdin)
    tool = data.get("tool_name", "")
    tin = data.get("tool_input") or {}
    cwd = data.get("cwd") or os.getcwd()
    if not inside(cwd):
        return
    if tool == "Bash":
        texts = bash_texts(tin.get("command", ""), cwd)
    elif tool.startswith("mcp__github__") and not GITHUB_READS.match(tool):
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
