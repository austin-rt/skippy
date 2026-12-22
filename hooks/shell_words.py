"""Reads a shell line the way the hooks beside it need: command by command, word by word. Not a hook itself."""
import os
import re
import shlex

OPERATORS = set(";&|()\n")
ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
# Words that open a command position, so the command after one is the one a hook is after.
KEYWORDS = {"if", "then", "elif", "else", "while", "until", "do", "{"}
# Words that run the command after them, with options of their own.
RUNNERS = {"sudo", "env", "time", "command", "exec", "nohup", "timeout", "xargs", "nice", "time-limit.sh"}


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
    if i < len(words) and os.path.basename(words[i]) in RUNNERS:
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
OPERATOR = re.compile(r"(?<!<)<<(?!<)")
# A # that starts a word, which the line it sits on has blanked when quoted.
COMMENT = re.compile(r"(?:^|(?<=[\s;&|()]))#")
RESTORED_END = "SKIPPY_HEREDOC_END"
VARIABLE = re.compile(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?")
# Commands that send an HTTP request themselves, and interpreters whose -c or -e code can send one.
HTTP_CLIENTS = frozenset({"curl", "wget", "http", "https", "xh"})
INTERPRETERS = frozenset({"python", "python3", "node", "ruby", "perl"})


def split_heredocs(line):
    """The line without its comments and with each heredoc body replaced by a marker word <<HEREDOC<n>, and the bodies
    by n. Only a << outside quotes opens a heredoc, so a shift or a quoted << leaves the lines after it alone, and a #
    that starts a word outside quotes ends its line, so an apostrophe in a comment opens no quote."""
    kept, bodies, quoted, end, stack = [], [], [], None, ()
    for text in line.split("\n"):
        if end is not None:
            if text.strip() == end:
                end = None
            else:
                bodies[-1].append(text)
            continue
        # Quotes blank to _, not a space, so a # right after a closing quote stays part of its word.
        masked, _ = blank_quotes(text, blank_double=True, stack=stack, fill="_")
        comment = COMMENT.search(masked)
        if comment:
            text, masked = text[:comment.start()], masked[:comment.start()]
        found = next((f for f in (HEREDOC.match(text, m.start()) for m in OPERATOR.finditer(masked)) if f), None)
        if found:
            end = found.group(2)
            text = f"{text[:found.start()]} <<HEREDOC{len(bodies)} {text[found.end():]}"
            bodies.append([])
            quoted.append(bool(found.group(1)))
        stack = blank_quotes(text, blank_double=True, stack=stack)[1]
        kept.append(text)
    return "\n".join(kept), [HeredocBody("\n".join(body), q) for body, q in zip(bodies, quoted)]


class HeredocBody(str):
    """A heredoc body as text, with whether its delimiter was quoted, which stops the shell expanding anything in it."""

    def __new__(cls, text, quoted):
        body = super().__new__(cls, text)
        body.quoted = quoted
        return body


def restore_heredocs(text, bodies):
    """The text with each <<HEREDOC<n> marker put back as a heredoc holding body n, so a command read again from it,
    such as one inside a substitution, gets its body."""
    lines = []
    for line in text.split("\n"):
        found = HEREDOC_MARKER.findall(line)
        lines.append(HEREDOC_MARKER.sub(f"<<'{RESTORED_END}'", line))
        for n in found:
            lines += [bodies[int(n)], RESTORED_END]
    return "\n".join(lines)


def blank_quotes(text, blank_double=False, stack=(), fill=" "):
    """The text with every single-quoted span blanked to fill, and double-quoted ones too when blank_double is set,
    keeping its length, and the stack of quotes and $( still open at its end. Inside $(...) the shell starts unquoted
    again, even within double quotes, and a backslash outside single quotes escapes the next character. A $'...' span
    blanks like a single-quoted one, except that a backslash inside it escapes the next character, \\' included."""
    stack, out, i, run = list(stack), [], 0, 0
    while i < len(text):
        c, top = text[i], stack[-1] if stack else None
        # $$ is one word (the shell's pid), so only a $ after an even run of plain $ can start $' or $(.
        dollar, before, run = c == "$" and run % 2 == 0, run, 0
        if top == "'":
            if c == "'":
                stack.pop()
            out.append(fill)
            i += 1
            continue
        if top == "$'":
            if c == "'":
                stack.pop()
            step = 2 if c == "\\" else 1
            out.append(fill * len(text[i:i + step]))
            i += step
            continue
        if c == "\\":
            pair = text[i:i + 2]
            out.append(fill * len(pair) if top == '"' and blank_double else pair)
            i += 2
            continue
        if dollar and top != '"' and text.startswith("$'", i):
            stack.append("$'")
            out.append(fill * 2)
            i += 2
            continue
        if dollar and text.startswith("$(", i):
            stack.append("$(")
            out.append("$(")
            i += 2
            continue
        if top == '"':
            if c == '"':
                stack.pop()
            out.append(fill if blank_double else c)
        elif c == "'":
            stack.append("'")
            out.append(fill)
        elif c == '"':
            stack.append('"')
            out.append(fill if blank_double else c)
        else:
            if c == ")" and top == "$(":
                stack.pop()
            out.append(c)
        run = before + 1 if c == "$" else 0
        i += 1
    return "".join(out), tuple(stack)


def outside_single_quotes(line):
    """The line with every single-quoted span blanked, since the shell runs no substitution inside one."""
    return blank_quotes(line)[0]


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
            # Found on the blanked copy, which keeps the length, and read from kept so its quoted words stay.
            start, stop = found.span(1) if found.group(1) is not None else found.span(2)
            yield from expanded(restore_heredocs(kept[start:stop], bodies), depth + 1, values)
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


SSH_VALUE_OPTIONS = {"-B", "-b", "-c", "-D", "-E", "-e", "-F", "-I", "-i", "-J", "-L", "-l", "-m", "-O", "-o", "-p", "-Q",
                     "-R", "-S", "-W", "-w"}


def ssh_options(args):
    """The number of ssh's own options and their values at the start of its arguments, before the host."""
    k = 0
    while k < len(args) and args[k].startswith("-"):
        k += 2 if args[k] in SSH_VALUE_OPTIONS else 1
    return k


def ssh_remote(args) -> list:
    """The words of the command an ssh call runs on the other host: past ssh's options, their values and the host."""
    return args[ssh_options(args) + 1:]


def inline_code(args):
    """The code an interpreter runs from its -c or -e options or from a heredoc (the word after <<, from expanded)."""
    return " ".join(args[k + 1] for k, a in enumerate(args[:-1]) if a in ("-c", "-e", "<<"))
