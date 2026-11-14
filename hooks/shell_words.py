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


SHELLS = {"bash", "sh", "zsh"}
DECLARATIONS = {"export", "declare", "local", "readonly", "typeset"}
# A shell's -c, or a cluster of its short options that ends in c (-lc, -ec), takes the code to run as the next word.
SHELL_CODE_OPTION = re.compile(r"-[a-zA-Z]*c")
# $(...) with one level of parentheses inside, or `...`.
SUBSTITUTION = re.compile(r"\$\(((?:[^()]|\([^()]*\))*)\)|`([^`]*)`")
MAX_DEPTH = 3
HEREDOC = re.compile(r"(?<!<)<<(?!<)-?\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")
HEREDOC_MARKER = re.compile(r"<<HEREDOC(\d+)")
VARIABLE = re.compile(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?")
# Commands that send an HTTP request themselves, and interpreters whose -c or -e code can send one.
HTTP_CLIENTS = frozenset({"curl", "wget", "http", "https", "xh"})
INTERPRETERS = frozenset({"python", "python3", "node", "ruby", "perl"})


def split_heredocs(line):
    """The line with each heredoc body replaced by a marker word <<HEREDOC<n>, and the bodies by n."""
    kept, bodies, end = [], [], None
    for text in line.split("\n"):
        if end is not None:
            if text.strip() == end:
                end = None
            else:
                bodies[-1].append(text)
            continue
        found = HEREDOC.search(text)
        if found:
            end = found.group(2)
            text = f"{text[:found.start()]} <<HEREDOC{len(bodies)} {text[found.end():]}"
            bodies.append([])
        kept.append(text)
    return "\n".join(kept), ["\n".join(body) for body in bodies]


def outside_single_quotes(line):
    """The line with every single-quoted span blanked, since the shell runs no substitution inside one."""
    out, quote, i = [], None, 0
    while i < len(line):
        c = line[i]
        if quote != "'" and c == "\\":
            out.append(line[i:i + 2])
            i += 2
            continue
        if quote is None and c in "'\"":
            quote = c
        elif quote == c:
            quote = None
            if c == "'":
                out.append(" ")
                i += 1
                continue
        out.append(" " if quote == "'" else c)
        i += 1
    return "".join(out)


def expanded(line, depth=0, values=None):
    """Each command of a line as its words, as the shell runs it: $NAME and ${NAME} hold what an earlier NAME=value in
    the line gave them, on its own or after export, declare, local, readonly or typeset. The commands in a $(...) or
    backtick substitution outside single quotes, an eval, a bash, sh or zsh -c string (-lc, -ec and the like too) and a
    heredoc fed to a shell count as commands of the line. A heredoc fed to anything else becomes the words << and its
    body, and is never read as commands."""
    values = {} if values is None else values
    kept, bodies = split_heredocs(line)
    if depth < MAX_DEPTH:
        for found in SUBSTITUTION.finditer(outside_single_quotes(kept)):
            yield from expanded(found.group(1) or found.group(2) or "", depth + 1, values)
    for words in commands(kept):
        words = [VARIABLE.sub(lambda m: values.get(m.group(1), m.group(0)), w) for w in words]
        fed = []
        for word in words:
            marker = HEREDOC_MARKER.fullmatch(word)
            if marker:
                fed += ["<<", bodies[int(marker.group(1))]]
            else:
                fed.append(HEREDOC_MARKER.sub(lambda m: "<< " + bodies[int(m.group(1))], word))
        words = fed
        if words[0] in DECLARATIONS:
            for word in words[1:]:
                if ASSIGNMENT.match(word):
                    name, value = word.split("=", 1)
                    values[name] = value
            continue
        i = 0
        while i < len(words) and ASSIGNMENT.match(words[i]):
            name, value = words[i].split("=", 1)
            values[name] = value
            i += 1
        if i == len(words):
            continue
        j = command_index(words, SHELLS | {"eval"})
        name = os.path.basename(words[j]) if j < len(words) else ""
        if depth < MAX_DEPTH and name == "eval":
            yield from expanded(" ".join(words[j + 1:]), depth + 1, values)
            continue
        if depth < MAX_DEPTH and name in SHELLS:
            k = next((k for k in range(j + 1, len(words) - 1)
                      if SHELL_CODE_OPTION.fullmatch(words[k]) or words[k] == "<<"), None)
            if k is not None:
                yield from expanded(words[k + 1], depth + 1, values)
                continue
        yield words


def inline_code(args):
    """The code an interpreter runs from its -c or -e options or from a heredoc (the word after <<, from expanded)."""
    return " ".join(args[k + 1] for k, a in enumerate(args[:-1]) if a in ("-c", "-e", "<<"))
