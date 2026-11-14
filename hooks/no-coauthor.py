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
import shlex
import sys

try:
    from workspace import inside
except ImportError:
    sys.exit(0)

ATTRIBUTION = re.compile(r"co-authored-by\s*:|generated with \[?claude|noreply@anthropic\.com", re.I)
PUNCTUATION = ";&|()"
ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
GIT_VALUE_OPTIONS = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"}
FILE_OPTIONS = {"-F", "--file", "--body-file"}
HEREDOC = re.compile(r"(?<!<)<<(?!<)-?\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")
# GitHub MCP tools that only read.
GITHUB_READS = re.compile(r"^mcp__github__(?:get_|list_|search_|.*_read$|request_copilot_review$|run_secret_scanning$)")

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


def split_heredocs(command):
    """The command with each heredoc body replaced by a marker word <<HEREDOC<n>, and the bodies by n."""
    kept, bodies, end = [], [], None
    for line in command.split("\n"):
        if end is not None:
            if line.strip() == end:
                end = None
            else:
                bodies[-1].append(line)
            continue
        found = HEREDOC.search(line)
        if found:
            end = found.group(2)
            line = f"{line[:found.start()]} <<HEREDOC{len(bodies)} {line[found.end():]}"
            bodies.append([])
        kept.append(line)
    return "\n".join(kept), bodies


def stages(text):
    """Each command as its words. A newline ends a command, except inside quotes."""
    lexer = shlex.shlex(text, posix=True, punctuation_chars=PUNCTUATION + "\n")
    lexer.whitespace = " \t\r"
    lexer.whitespace_split = True
    lexer.commenters = ""
    out, current = [], []
    for token in lexer:
        if token and set(token) <= set(PUNCTUATION + "\n"):
            out.append(current)
            current = []
        else:
            current.append(token)
    out.append(current)
    return [words for words in out if words]


def message_command(words):
    """The arguments of a git commit, gh pr create or gh pr edit, or None for any other command."""
    while words and ASSIGNMENT.match(words[0]):
        words = words[1:]
    if not words:
        return None
    name = os.path.basename(words[0])
    if name == "git":
        j = 1
        while j < len(words) and words[j].startswith("-"):
            j += 2 if words[j] in GIT_VALUE_OPTIONS else 1
        return words[j + 1:] if j < len(words) and words[j] == "commit" else None
    if name == "gh" and words[1:3] in (["pr", "create"], ["pr", "edit"]):
        return words[3:]
    return None


def message_texts(args, cwd):
    texts = list(args)
    for i, word in enumerate(args):
        option, _, value = word.partition("=")
        if option in FILE_OPTIONS:
            path = value or (args[i + 1] if i + 1 < len(args) else "")
            texts.append(file_text(path, cwd))
    return texts


def bash_texts(command, cwd):
    """The message text of every commit or PR command in a shell line."""
    kept, bodies = split_heredocs(command)
    texts = []
    for words in stages(kept):
        if words[0] == "cd" and len(words) > 1:
            cwd = os.path.join(cwd, os.path.expanduser(words[1]))
            continue
        args = message_command(words)
        if args is not None:
            texts += message_texts(args, cwd)
            for n in re.findall(r"<<HEREDOC(\d+)", " ".join(args)):
                texts += bodies[int(n)]
    return texts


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
