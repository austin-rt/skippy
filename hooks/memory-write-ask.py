#!/usr/bin/env python3
"""PreToolUse guard: memory files change only with the user's say.

Write, Edit, MultiEdit and NotebookEdit on a file under ~/.claude/projects/*/memory/ turn into a permission prompt
("ask"), and so does a shell command whose write lands there: a redirect into a memory file, tee, rm, unlink,
truncate, touch, mv or sed -i on one, cp, ln or install into one, or inline interpreter code that names one and
writes or deletes. A command that only reads a memory file, or writes elsewhere while naming one, runs. The
permissions.ask rule for the same paths is skipped in bypassPermissions mode, so the prompt has to come from this hook.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import shlex
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from plain_ask import hold, unattended  # noqa: E402

MEMORY =re.compile(r"\.claude/projects/[^\s'\"]*/memory(?:/|$)")
FILE_TOOLS = ("Write", "Edit", "MultiEdit", "NotebookEdit")
PUNCTUATION = ";&|()"
REDIRECT = re.compile(r"^[0-9&]*>>?|^>\|")
# Every operand is written or removed.
ALL_OPERANDS = {"rm", "unlink", "truncate", "touch", "shred", "tee", "mv", "rmdir"}
# The last operand, or the -t value, is written.
LAST_OPERAND = {"cp", "ln", "install", "rsync"}
INTERPRETERS = {"python", "python3", "node", "ruby", "perl", "bash", "sh", "zsh"}
CODE_WRITES = re.compile(r"\bopen\([^)]*['\"][wax+]|write_text|write_bytes|\.unlink\(|os\.remove|shutil\.(?:move|copy|rmtree)"
                         r"|\.rename\(|writeFile|appendFile|rmSync|unlinkSync|File\.write")
SHELLS = {"bash", "sh", "zsh"}
HEREDOC = re.compile(r"(?<!<)<<(?!<)-?\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")


def ask(what):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "ask",
        "permissionDecisionReason": "~/.claude/hooks/memory-write-ask.py asks: %s. the user approves every memory "
                                    "change. Do not retry or route around a refusal." % what,
    }}))


def is_memory(word, cwd):
    return bool(MEMORY.search(os.path.join(cwd, os.path.expanduser(word))))


def split_heredocs(command):
    """The command without heredoc bodies, and each body with the line that opened it."""
    lines, kept, bodies, end, body = command.split("\n"), [], [], None, None
    for line in lines:
        if end is not None:
            if line.strip() == end:
                bodies.append(body)
                end = None
            else:
                body[1].append(line)
            continue
        found = HEREDOC.search(line)
        if found:
            end, body = found.group(2), (line, [])
        kept.append(line)
    if end is not None:
        bodies.append(body)
    return "\n".join(kept), bodies


def stages(command):
    lexer = shlex.shlex(command.replace("\n", " ; "), posix=True, punctuation_chars=PUNCTUATION)
    lexer.whitespace_split = True
    lexer.commenters = ""
    out, current = [], []
    for token in lexer:
        if token and set(token) <= set(PUNCTUATION):
            out.append(current)
            current = []
        else:
            current.append(token)
    out.append(current)
    return [words for words in out if words]


def written(words, cwd):
    """The memory file a command writes, or None."""
    i = 0
    while i < len(words):
        found = REDIRECT.match(words[i])
        if found:
            target = words[i][found.end():] or (words[i + 1] if i + 1 < len(words) else "")
            if target and is_memory(target, cwd):
                return target
        i += 1
    while words and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", words[0]):
        words = words[1:]
    if not words:
        return None
    name = os.path.basename(words[0])
    args = [w for w in words[1:] if not REDIRECT.match(w)]
    operands = [a for a in args if not a.startswith("-")]
    if name in ALL_OPERANDS:
        return next((a for a in operands if is_memory(a, cwd)), None)
    if name in LAST_OPERAND:
        if "-t" in args and args.index("-t") + 1 < len(args):
            target = args[args.index("-t") + 1]
            return target if is_memory(target, cwd) else None
        return operands[-1] if operands and is_memory(operands[-1], cwd) else None
    if name in ("sed", "gsed", "perl") and any(a.startswith("-i") or a.startswith("--in-place")
                                               or (name == "perl" and re.fullmatch(r"-[a-zA-Z]*i[a-zA-Z]*", a))
                                               for a in args):
        return next((a for a in operands[1:] if is_memory(a, cwd)), None)
    if name in SHELLS and "-c" in args and args.index("-c") + 1 < len(args):
        return shell_write(args[args.index("-c") + 1], cwd)
    if name in INTERPRETERS:
        code = " ".join(args)
        memory = MEMORY.search(code)
        if memory and CODE_WRITES.search(code):
            return memory.group(0)
    return None


def shell_write(command, cwd):
    kept, bodies = split_heredocs(command)
    for opener, body in bodies:
        name = os.path.basename((shlex.split(opener, comments=False) or [""])[0]) if opener.strip() else ""
        code = "\n".join(body)
        memory = MEMORY.search(code)
        if name in SHELLS:
            target = shell_write(code, cwd)
            if target:
                return target
        elif name in INTERPRETERS and memory and CODE_WRITES.search(code):
            return memory.group(0)
    for words in stages(kept):
        if words[0] == "cd" and len(words) > 1:
            cwd = os.path.join(cwd, os.path.expanduser(words[1]))
            continue
        target = written(words, cwd)
        if target:
            return target
    return None


def main():
    data = json.load(sys.stdin)
    tool = data.get("tool_name", "")
    tin = data.get("tool_input") or {}
    cwd = data.get("cwd") or os.getcwd()
    if tool in FILE_TOOLS:
        path = tin.get("file_path") or tin.get("notebook_path") or ""
        if MEMORY.search(path) and not unattended(data):
            ask("%s writes the memory file %s" % (tool, path))
    elif tool == "Bash":
        target = shell_write(tin.get("command", ""), cwd)
        if target:
            hold(data, "it writes or deletes the memory file %s, and the user approves every memory change" % target)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
