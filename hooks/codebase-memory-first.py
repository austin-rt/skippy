#!/usr/bin/env python3
"""PreToolUse gate: files in a git repository are read and searched through codebase-memory.

Denies the Read and Grep tools on anything inside a git repository, and a shell command whose reader (cat, head,
tail, sed, awk, grep, rg, find and the like) reads or searches a file there. Only the reader's file operands count: a
search pattern, a sed or awk script and an option's value are never paths, and a reader fed by a pipe or a heredoc
reads that input, not the folder. There is no opt-out: pictures and PDFs, which codebase-memory cannot show, and files
git ignores, which it never indexes, are the only files read there without it.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import shlex
import subprocess
import sys

READERS = {"cat", "head", "tail", "less", "more", "bat", "nl", "sed", "awk", "gawk", "grep", "egrep", "fgrep", "rg",
           "ag", "ack", "find", "git grep"}
# The first operand of these is a pattern or a program, unless an option below supplies it.
PATTERN_FIRST = {"sed", "awk", "gawk", "grep", "egrep", "fgrep", "rg", "ag", "ack", "git grep"}
PATTERN_OPTIONS = {"-e", "-f", "--regexp", "--file", "--expression"}
# Options whose value is the next word, so that word is not a file.
VALUE_OPTIONS = {
    "grep": {"-e", "-f", "-m", "-A", "-B", "-C", "-d", "-D", "--regexp", "--file", "--max-count", "--after-context",
             "--before-context", "--context", "--label", "--binary-files", "--devices", "--directories"},
    "rg": {"-e", "-f", "-g", "-m", "-A", "-B", "-C", "-t", "-T", "-M", "-j", "-r", "-E", "--regexp", "--file", "--glob",
           "--iglob", "--max-count", "--type", "--type-not", "--max-columns", "--threads", "--context",
           "--after-context", "--before-context", "--max-depth", "--sort", "--sortr", "--colors", "--encoding",
           "--replace", "--pre", "--pre-glob", "--type-add"},
    "sed": {"-e", "-f", "-l", "--expression", "--file", "--line-length"},
    "awk": {"-f", "-v", "-F", "--file", "--assign", "--field-separator"},
    "head": {"-n", "-c", "--lines", "--bytes"},
    "tail": {"-n", "-c", "--lines", "--bytes"},
    "git grep": {"-e", "-f", "-m", "-A", "-B", "-C", "--max-count", "--context", "--after-context",
                 "--before-context", "--max-depth", "--threads"},
}
for alias, same in (("egrep", "grep"), ("fgrep", "grep"), ("ag", "rg"), ("ack", "rg"), ("gawk", "awk")):
    VALUE_OPTIONS[alias] = VALUE_OPTIONS[same]
# These search the folder when they get no path and nothing is piped in. grep does so only with -r.
RECURSIVE = {"rg", "ag", "ack", "find", "git grep"}
# Read shows these, and codebase-memory cannot.
MEDIA = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".ipynb"}
PUNCTUATION = ";&|()"
ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
HEREDOC = re.compile(r"(?<!<)<<(?!<)-?\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")
RULE = (
    "Read and search code in a repository with codebase-memory. It is in this repository's .mcp.json and installs "
    "itself on first start, so if its tools are missing, approve or start that server. Then: "
    "mcp__codebase-memory__search_code (text, "
    "regex=true for patterns with |, file_pattern to narrow, mode full for context), get_code_snippet or "
    "get_file_outline for one file, search_graph and trace_path for symbols and callers. If it finds nothing, "
    "index the repository with index_repository (repo_path %s, mode fast) and search again. Edits go through "
    "Serena, which needs no Read first."
)


def ignored(path, repo):
    """Whether git ignores path in repo. The repository's own folder is never ignored."""
    if path == repo:
        return False
    return subprocess.run(["git", "-C", repo, "check-ignore", "-q", "--", path], capture_output=True).returncode == 0


def tracks_setup(repo):
    """Whether the repository is ~/.claude or a submodule of it, such as this package. They are repositories only to
    track this machine's setup, so their files are read like any folder's."""
    home = os.path.realpath(os.path.expanduser("~/.claude"))
    git = os.path.join(repo, ".git")
    if not os.path.isfile(git):
        return repo == home
    with open(git) as f:
        folder = os.path.realpath(os.path.join(repo, f.read().removeprefix("gitdir:").strip()))
    return folder.startswith(os.path.join(home, ".git", "modules") + os.sep)


def repository(path):
    """The git repository a path is in, or None, as for a file git ignores."""
    path = start = os.path.realpath(path)
    while True:
        if os.path.exists(os.path.join(path, ".git")):
            if tracks_setup(path):
                return None
            # codebase-memory indexes no file git ignores, so only the plain readers can show one.
            return None if ignored(start, path) else path
        parent = os.path.dirname(path)
        if parent == path:
            return None
        path = parent


def without_heredocs(command):
    """The command with each heredoc's body removed, keeping the line that opens it. A reader on that line reads the
    body, so it is marked as fed."""
    lines, out, end = command.split("\n"), [], None
    for line in lines:
        if end is not None:
            if line.strip() == end:
                end = None
            continue
        found = HEREDOC.search(line)
        if found:
            end = found.group(2)
            line = line[:found.start()] + " <<HEREDOC " + line[found.end():]
        out.append(line)
    return "\n".join(out)


def stages(command):
    """Each command in a chain or pipeline, and whether a pipe feeds it."""
    lexer = shlex.shlex(without_heredocs(command).replace("\n", " ; "), posix=True, punctuation_chars=PUNCTUATION)
    lexer.whitespace_split = True
    lexer.commenters = ""
    out, current, piped = [], [], False
    for token in lexer:
        if token and set(token) <= set(PUNCTUATION):
            out.append((current, piped))
            current, piped = [], token in ("|", "|&")
        else:
            current.append(token)
    out.append((current, piped))
    return [(words, piped) for words, piped in out if words]


def operands(name, args):
    """The file operands of a reader's arguments, whether it reads standard input from a redirect or heredoc, and
    whether it searches recursively."""
    values, files, fed, recursive = VALUE_OPTIONS.get(name, set()), [], False, name in RECURSIVE
    pattern_given, positional, i = False, [], 0
    while i < len(args):
        word = args[i]
        if word.startswith("<<"):
            fed, i = True, i + 2 if word in ("<<", "<<-", "<<<") else i + 1
            continue
        if word in ("<",) or (word.startswith("<") and len(word) > 1):
            target = args[i + 1] if word == "<" and i + 1 < len(args) else word[1:]
            files.append(target)
            fed, i = True, i + (2 if word == "<" else 1)
            continue
        if re.match(r"^[0-9&]*>>?", word):
            i += 2 if re.fullmatch(r"[0-9&]*>>?", word) else 1
            continue
        if name == "find":
            if word.startswith(("-", "(", "!")):
                break
            positional.append(word)
        elif word == "--":
            positional.extend(args[i + 1:])
            break
        elif word.startswith("-") and len(word) > 1:
            option = word.split("=", 1)[0]
            if option in PATTERN_OPTIONS or (len(option) > 2 and not option.startswith("--")
                                             and option[:2] in PATTERN_OPTIONS):
                pattern_given = True
            if name in ("grep", "egrep", "fgrep") and (option in ("--recursive", "--dereference-recursive")
                                                         or (not option.startswith("--") and set("rR") & set(option))):
                recursive = True
            if option in values and "=" not in word and len(option) == len(word):
                i += 1
        elif not (name in ("awk", "gawk") and ASSIGNMENT.match(word)):
            positional.append(word)
        i += 1
    if name in PATTERN_FIRST and not pattern_given and positional:
        positional = positional[1:]
    return files + positional, fed, recursive


def shell_reads(command, cwd):
    """The repository a shell command reads a file in and the command that reads it, or (None, None)."""
    for words, piped in stages(command):
        segment = " ".join(words)
        while words and ASSIGNMENT.match(words[0]):
            words = words[1:]
        if not words:
            continue
        name = os.path.basename(words[0])
        if name == "cd":
            cwd = os.path.join(cwd, os.path.expanduser(words[1])) if len(words) > 1 else os.path.expanduser("~")
            continue
        args = words[1:]
        if name == "git" and "grep" in words[1:3]:
            name, args = "git grep", words[words.index("grep", 1) + 1:]
        if name not in READERS:
            continue
        files, fed, recursive = operands(name, args)
        paths = [os.path.join(cwd, os.path.expanduser(f)) for f in files]
        paths = [p for p in paths if os.path.exists(p)]
        if not files and recursive and not piped and not fed:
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
        found, what = shell_reads(str(tin.get("command") or ""), cwd)
    elif tool == "Read":
        path = os.path.join(cwd, os.path.expanduser(str(tin.get("file_path") or "")))
        found = None if os.path.splitext(path)[1].lower() in MEDIA else repository(path)
        what = "Read " + path
    elif tool == "Grep":
        path = os.path.join(cwd, os.path.expanduser(str(tin.get("path") or ".")))
        found, what = repository(path), "Grep in " + path
    if found:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": "~/.claude/hooks/codebase-memory-first.py denied `%s`, which reads files in the "
                                        "git repository %s. " % (what, found) + RULE % found,
        }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
