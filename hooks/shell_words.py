"""Reads a shell line the way the hooks beside it need: command by command, word by word. Not a hook itself."""
import os
import re
import shlex

OPERATORS = set(";&|()\n")
ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
# Words that open a command position, so the command after one is the one a hook is after.
KEYWORDS = {"if", "then", "elif", "else", "while", "until", "do", "{"}
# Words that run the command after them, with options of their own.
RUNNERS = {"sudo", "env", "time", "command", "exec", "nohup", "timeout", "xargs", "nice"}


def commands(line):
    """Each command in a shell line as its list of words. An operator inside quotes stays part of its word."""
    lexer = shlex.shlex(line, posix=True, punctuation_chars="".join(sorted(OPERATORS)))
    lexer.whitespace = " \t\r"
    lexer.whitespace_split = True
    # shlex reads # as a comment that swallows its newline, which would join the next command to this one.
    lexer.commenters = ""
    try:
        tokens = list(lexer)
    except ValueError:
        tokens = [t for t in re.split(r"([;&|()\n])|\s+", line) if t]
    current = []
    for token in tokens:
        if token and set(token) <= OPERATORS:
            if current:
                yield current
            current = []
        else:
            current.append(token)
    if current:
        yield current


def command_index(words, names, start=0):
    """The index of the word a command runs: past variable assignments, a leading ! and shell keywords such as then and do, and past a
    runner such as sudo or env and its own options to the next word whose name is in names."""
    i = start
    while i < len(words) and (words[i] == "!" or words[i] in KEYWORDS or ASSIGNMENT.match(words[i])):
        i += 1
    if i < len(words) and words[i] in RUNNERS:
        return next((j for j in range(i + 1, len(words)) if os.path.basename(words[j]) in names), len(words))
    return i
