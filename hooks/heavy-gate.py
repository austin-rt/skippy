#!/usr/bin/env python3
"""PreToolUse guard: each command runs the way its load on the Mac needs, through heavy-run.sh.

Installs, builds, images, stacks and devices (npm ci, docker build, make build and the like) write tens of thousands of
files and fill the Mac every session shares, so they go through heavy-run.sh, which runs one at a time once the load
check says OK. Check runs (a test runner, a site build, a browser, a container, or a script that runs one) can take every
core for minutes, so they go through `heavy-run.sh --check`, which waits for the same OK but starts any number of them beside
each other and beside a build. A check that stands alone and is safe to start again (a test runner that stays on the
Mac, a site build) also gets --rerun, so heavy-run.sh can stop it once the Mac reads OVER and start it again with room.
Everything else (lint, tsc, git, gh) runs at once.

This hook alone decides what is heavy and what is a check, command by command: a bare heavy command goes through
heavy-run.sh, a bare check through heavy-run.sh --check, and a heavy-run.sh call is never taken away, only given --check
when its command is not heavy, or that flag taken off when it is. A command, or a script, that runs a turn
script stays as it is: a script the settings name (turnScripts), such as one that gives out turns on a shared phone, routes its
command through routed() itself once its turn comes. Only a command the shell runs counts, found the way kill-ask.py finds one, so the same words inside a quoted argument (a commit
message, a sed replacement) do not.

A command bound for heavy-run.sh or a turn script with a secret written out in it is refused, since `ps` shows its text to
every session for as long as it waits and runs (refusal). So is a call wrapped by hand in double quotes whose secret the shell
fills in first. A made-up value passes.

`heavy-gate.py --scripts <command>` prints each script file the command starts, one per line, which heavy-run.sh reads to name
the run's kind.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import shlex
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from settings import value  # noqa: E402
from shell_words import (ASSIGNMENT, KEYWORDS, RUNNERS, SHELLS, blank_quotes, command_index, commands,  # noqa: E402
                         expanded, inline_code, ssh_remote)

WRAPPER = value("heavyRun", os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), "mac", "heavy-run.sh"))
# Scripts that give out turns of their own, such as one for a shared phone, and send their command through routed().
TURNS = value("turnScripts", [])
TURN_NAMES = "|".join(map(re.escape, TURNS)) or r"(?!)"
TURN_RUN = re.compile(TURN_NAMES)
CHECK = "--check"
RERUN = "--rerun"
HEAVY, CHECKED, TURN = "heavy", "check", "turn"
# A heavy-run.sh word, and the --check and --rerun after it when there are any.
INVOCATION = re.compile(r"(?<!\S)(\S*heavy-run\.sh)((?:\s+--(?:check|rerun))*)(?!\S)")
# Where one command ends and the next starts: && || ; a newline, or a lone & (not the & of >&, &> or |&).
SEPARATOR = re.compile(r"&&|\|\||;|\n|(?<![>&|])&(?![>&])")
# The same inside a line read as one, where a pipe, a bracket or a backtick also ends a command.
BOUNDARY = re.compile(r"&&|\|\||;|\n|(?<![>&|])&(?![>&])|\||[(){}`]")
# A line whose commands nest (a subshell, a group, a substitution, a heredoc, an if or a loop) is not split into commands.
NESTED = re.compile(r"[(){}`]|<<|(?:^|[;&|\n])\s*(?:if|then|elif|else|fi|for|while|until|do|done|case|esac|select|function)(?!\S)")
BRACED_VARIABLE = re.compile(r"\$\{[^{}]*\}")
# The builtins whose effect a later command's child shell would not see (an unexported variable, a sourced file, an
# alias, a shell option). Only a builtin can change the shell itself, so any other command is safe to split from.
STATEFUL = {"source", ".", "alias", "declare", "typeset", "local", "readonly", "read", "mapfile", "readarray", "eval",
            "let", "getopts", "shopt"}
# A runner's own options and arguments before the command it runs: -k, 30, 30s.
RUNNER_ARGUMENT = re.compile(r"-.*|\d+[smhd]?")
# down, stop and kill go through heavy-run.sh too, which refuses them on a stack another session started and holds.
STACK = {"up", "build", "down", "stop", "kill"}
TOOLS = {"npm", "pnpm", "yarn", "bun", "npx", "docker", "docker-compose", "make", "xcodebuild", "pod", "colima", "xcrun",
         "corepack", "emulator", "adb", "gradlew", "fastlane", "eas", "bundle"}
# boot is recorded against its session in heavy-run.sh; shutdown, erase and delete go through it so another session's simulator stays up.
SIMCTL = {"boot", "shutdown", "erase", "delete"}
GRADLE_BUILDS = ("assemble", "bundle", "build", "install")

TEST_RUNNERS = {"vitest", "jest", "c8", "browser-python"}
SITE_BUILDERS = {"astro", "next", "vite", "storybook"}
PACKAGE_MANAGERS = {"npm", "pnpm", "yarn", "bun"}
PACKAGE_RUNNERS = {"npx", "bunx", "pnpx", "corepack"}
# A package script whose name says it tests, builds or exports: test, test:unit, e2e, coverage, build, export.
SCRIPT_NAMES = ("test", "e2e", "coverage", "build", "export")
MAKE_TARGETS = ("test", "check", "e2e", "coverage", "export")
CHECK_TOOLS = TEST_RUNNERS | SITE_BUILDERS | PACKAGE_MANAGERS | PACKAGE_RUNNERS | {"playwright", "make", "docker", "docker-compose"}
# A package manager's options that take the next word as their value, so that word is not its command.
VALUE_OPTIONS = {"--filter", "-F", "-C", "--dir", "--prefix", "--cwd", "-w", "--workspace"}
NODE_VALUE_OPTIONS = {"--import", "--require", "-r", "--loader", "--experimental-loader", "--conditions", "-C"}
# A shell's options that take the next word as their value: -o pipefail, -eou pipefail, +o, -O, --rcfile.
SHELL_VALUE_OPTION = re.compile(r"[-+][abd-zA-Z]*[oO][abd-zA-Z]*|--rcfile|--init-file")
INTERPRETER = re.compile(r"(?:bash|sh|zsh|python[\d.]*|node|tsx)")
# What makes Python or JavaScript code a check: it imports Camoufox or Playwright, or it hands a check command to a call
# that runs one: subprocess.run("npx vitest run"), spawn("pnpm", ["test"]), execSync(`npm run e2e`), $`pnpm test`. A
# command held in a variable is not followed.
PYTHON_CHECK = re.compile(r"(?:^|;)\s*(?:from|import)\s+(?:camoufox|playwright)\b", re.M)
JS_CHECK = re.compile(r"""(?:\brequire\(\s*|\bfrom\s+|\bimport\s*\(?\s*)['"](?:@playwright/test|playwright(?:-core)?|camoufox(?:-js)?)['"]""")
STRING = re.compile(r"""(['"`])((?:\\.|(?!\1)[^\\\n])*)\1""")
# subprocess and os calls under any name they are imported as, child_process and execa calls (not a regex literal's
# .exec), and zx or Bun's $`...`. A Python string prefix (f, r, b) may come before the quote.
RUN_CALL = re.compile(r"""(?:\b(?:run|call|check_call|check_output|getoutput|getstatusoutput|Popen|system|popen|execSync"""
                      r"""|execFileSync|execFile|(?<!/\.)exec|spawnSync|spawn|execaSync|execa)\s*\(\s*(?:[rRbBfFuU]{1,2}(?=['"]))?"""
                      r"""|\$(?=`))"""
                      r"""((['"`])(?:\\.|(?!\2)[^\\\n])*\2|\[[^\]]*\])(?:\s*,\s*(\[[^\]]*\]))?""")
TOOL_WORD = re.compile(r"(?<![\w.-])(?:%s)(?![\w.-])" % "|".join(map(re.escape, sorted(CHECK_TOOLS | {"node"}))))
MAX_SCRIPT_BYTES = 200_000
scripts_read = []  # each script file script_kind read, for --scripts

# A value as a line writes it, in quotes, in the '\'' or '"'"' a quote inside single quotes takes, or bare.
VALUE = r"""(?P<quote>'\\''|'"'"'|\\?["'])(?P<quoted>.{0,4000}?)(?P=quote)|(?P<bare>[^\s;&|()<>"'`]{1,400})"""
# NAME=value, --name=value, --name value or an X-Name: value header, each looked for inside the value of the one before too,
# such as --env NAME=value; a bearer token; and the password in a URL or in curl's -u user:password.
NAMED = re.compile(r"(?<![\w$-])(?=(?P<name>--[A-Za-z][\w-]{0,60}[= ]|[A-Za-z_][\w-]{0,60}=|X-[\w-]{1,60}: ?)(?:%s))" % VALUE)
UNNAMED = (re.compile(r"\b(?P<name>Bearer )(?P<bare>[\w.~+/-]{1,4000})"),
           re.compile(r"(?P<name>\b[a-z][a-z0-9+.-]{0,20}://)[^\s:/@\"']{0,80}:(?P<bare>[^\s@/\"']+)@"),
           re.compile(r"(?<!\S)(?P<name>-u |--user[= ])[\"']?[^\s:\"']{1,80}:(?P<bare>[^\s\"']+)"))
SECRET_NAME = re.compile(r"(?:password|passwd|passphrase|secret|token|api[_-]?key|(?<!cache)[_-]key"
                         r"|(?:^|[_-])(?:pass|pw|pat)|[_-]pwd|^bw_session)[_-]?\d*$", re.I)
MADE_UP = re.compile(r"(?<![A-Za-z])(?i:test|fake|dummy|example|sample|placeholder|mock|stub|made|not|local|dev|e2e|demo|seed|change)(?![a-z])")
# A value the shell works out: $X, $(...) or `...`, also with the $ escaped for an inner shell. A \$ further in is a plain $.
WORKED_OUT = re.compile(r"^\\*[$`]|(?<!\\)[$`]|\$[({]")
QUEUE_CALL = re.compile(r"(?:heavy-run\.sh|%s)(?!\S)" % TURN_NAMES)
# Docker's -u takes a user and a group id in the form of curl's user and password.
FILLED_IN = re.compile(r"(?:(?<!\S)(?:-u |--user[= ])(?:\\?[\"'])?[^\s:\"']{1,80}:(?!\$\{?GID\b)"
                       r"|(?<![\w$-])(?P<name>--[A-Za-z][\w-]{0,60}[= ]|[A-Za-z_][\w-]{0,60}=|X-[\w-]{1,60}: ?)"
                       r"|\bBearer |://[^\s:/@\"']{0,80}:)(?:\\?[\"'])?[$`]")
# A path with no leading / and a name in code: reports/2026/File-1.pdf, reports/2026/summary, config.auth.token, order_id,
# userPassword. A random key can hold a / too, so a path with no file type is words and numbers only.
PLAIN_NAME = re.compile(r"(?:[\w.-]+/)+[\w-]+\.[a-z]{2,4}|(?:(?:[a-z_-]+|\d+)/)+[a-z_-]+|[A-Za-z_]+(?:\.[A-Za-z_]+)+"
                        r"|(?=.{1,30}$)(?:[a-z]+(?:_[a-z]+)+|[a-z]{3,}(?:[A-Z][a-z]+)+)")


def expo_build(plain):
    """`expo run:ios`, `expo run:android`, `expo prebuild` or `expo export`, however the package runner reaches expo."""
    for i, word in enumerate(plain):
        if word in ("expo", "@expo/cli") and i + 1 < len(plain):
            return plain[i + 1].startswith("run") or plain[i + 1] in ("prebuild", "export")
    return False

XCODE_BUILDS = {"build", "build-for-testing", "test", "archive", "analyze", "install", "docbuild"}


def stays(plain, args):
    """Whether this compose call goes on for as long as its containers do, such as a test's Postgres for hours, so it is a
    check and holds no slot, as docker run is: a run, or an up that is not detached."""
    verb = next((w for w in plain if w in STACK | {"run"}), "")
    return verb == "run" or verb == "up" and not {"-d", "--detach", "--wait"} & set(args)


def is_heavy(name, args):
    """Whether this tool with these arguments is an install, a build, an image or a stack."""
    plain = [a for a in args if not a.startswith("-")]
    first = plain[0] if plain else ""
    if name == "corepack":  # corepack pnpm ... runs pnpm with the rest
        return bool(plain) and is_heavy(plain[0], args[args.index(plain[0]) + 1:])
    if name == "bundle":  # bundle exec fastlane ... runs fastlane with the rest
        return first == "exec" and len(plain) > 1 and is_heavy(plain[1], args[args.index(plain[1]) + 1:])
    if name in ("npm", "pnpm", "yarn", "bun", "npx") and expo_build(plain):
        return True
    if name in ("pnpm", "yarn", "bun", "npx") and "eas" in plain[:2] and first not in ("install", "i", "add"):
        return is_heavy("eas", args[args.index("eas") + 1:])
    if name in ("npm", "pnpm", "yarn", "bun"):
        return first in ("ci", "install", "i", "add")
    if name == "xcrun":
        return (first == "xcodebuild" and is_heavy(first, args[args.index(first) + 1:])
                or first == "simctl" and len(plain) > 1 and plain[1] in SIMCTL)
    if name == "emulator":  # an Android emulator launch, by -avd <name> or @<name>; -list-avds only reads
        return "-avd" in args or any(a.startswith("@") for a in args)
    if name == "adb":  # `adb -s <serial> emu kill` takes an emulator down
        return plain[-2:] == ["emu", "kill"]
    if name == "eas":  # without --local the build runs on Expo's servers
        return first == "build" and "--local" in args
    if name == "gradlew":  # assembleDebug, :app:bundleRelease, build, installDebug
        return any(a.rsplit(":", 1)[-1].startswith(GRADLE_BUILDS) for a in plain)
    if name in ("docker", "docker-compose"):
        if name == "docker-compose" or first == "compose":
            return bool(STACK & set(plain)) and not stays(plain, args)
        return first == "build" or plain[:2] == ["buildx", "build"]
    if name == "make":
        return bool({"build", "image", "images", "all"} & set(plain))
    if name == "pod":
        return first == "install"
    if name == "colima":  # stop and delete go through heavy-run.sh, which refuses them while another session holds a slot
        return first in ("start", "stop", "delete")
    if name == "xcodebuild":  # test-without-building alone starts what is built already, such as WebDriverAgent on a phone
        return "test-without-building" not in args or bool(XCODE_BUILDS & set(args))
    return name == "fastlane"  # heavy-run.sh unlocks iOS signing for it and for xcodebuild


def heavy(command):
    for words in expanded(command):
        j = command_index(words, TOOLS)
        if j < len(words) and os.path.basename(words[j]) in TOOLS and is_heavy(os.path.basename(words[j]), words[j + 1:]):
            return True
    return False


def operands(args):
    """A package manager's words that are neither its options nor their values."""
    out, value = [], False
    for arg in args:
        if value:
            value = False
        elif arg in VALUE_OPTIONS:
            value = True
        elif not arg.startswith("-"):
            out.append(arg)
    return out


def after(args, word):
    return args[args.index(word) + 1:]


def is_check(name, args, cwd, depth):
    """CHECKED when this tool with these arguments is a check run, TURN when it is a script that runs a turn script."""
    plain = operands(args)
    first = plain[0] if plain else ""
    if name in TEST_RUNNERS:
        return CHECKED
    if name == "playwright":
        return CHECKED if first == "test" else None
    if name in SITE_BUILDERS:
        return CHECKED if first == "build" else None
    if name == "docker-compose" or name == "docker" and first == "compose":
        return CHECKED if stays(plain, args) else None
    if name == "docker":
        return CHECKED if first == "run" or plain[:2] == ["container", "run"] else None
    if name == "make":
        return CHECKED if any(p.startswith(MAKE_TARGETS) for p in plain) else None
    if name in PACKAGE_RUNNERS:  # npx vitest, corepack pnpm test
        return is_check(os.path.basename(first), after(args, first), cwd, depth) if first else None
    if name in PACKAGE_MANAGERS:
        if name == "yarn" and first == "workspace" and len(plain) > 2:  # yarn workspace web-app test
            return is_check(name, after(args, plain[1]), cwd, depth)
        if name == "yarn" and plain[:2] == ["workspaces", "foreach"]:
            return is_check(name, after(args, "foreach"), cwd, depth)
        if first in ("exec", "dlx", "x") and len(plain) > 1:
            return is_check(os.path.basename(plain[1]), after(args, plain[1]), cwd, depth)
        if first in ("run", "run-script"):
            return CHECKED if len(plain) > 1 and plain[1].startswith(SCRIPT_NAMES) else None
        if first == "test" or (name != "npm" and first.startswith(SCRIPT_NAMES)):
            return CHECKED
        # pnpm, yarn and bun run a package's binary named first: pnpm vitest, yarn playwright test, pnpm tsx pw.ts.
        if name != "npm" and (first in TEST_RUNNERS | SITE_BUILDERS | {"playwright"} or INTERPRETER.fullmatch(first)):
            return is_check(first, after(args, first), cwd, depth)
        return None
    if name == "node" and "--test" in args:
        return CHECKED
    if INTERPRETER.fullmatch(name):
        return script_kind(name, args, cwd, depth)
    return None


def reruns(name, args):
    """Whether this check is safe to stop and start again: a test runner that stays on the Mac or a site build. A
    script, a browser or a Playwright run may be part way through changing dev or a file, so it never is."""
    plain = operands(args)
    first = plain[0] if plain else ""
    if name in ("vitest", "jest"):
        return True
    if name == "c8":  # c8 runs the command after its options: c8 vitest, c8 node --test
        return bool(first) and reruns(os.path.basename(first), after(args, first))
    if name == "node":  # --test before the file: in `node app.js --test` it is the script's own argument
        skip = False
        for arg in args:
            if skip:
                skip = False
            elif arg == "--test":
                return True
            elif arg in NODE_VALUE_OPTIONS:
                skip = True
            elif not arg.startswith("-"):
                return False
        return False
    if name in SITE_BUILDERS:
        return first == "build"
    if name in PACKAGE_RUNNERS:
        return bool(first) and reruns(os.path.basename(first), after(args, first))
    if name in PACKAGE_MANAGERS:
        if name == "yarn" and first == "workspace" and len(plain) > 2:
            return reruns(name, after(args, plain[1]))
        if first in ("exec", "dlx", "x") and len(plain) > 1:
            return reruns(os.path.basename(plain[1]), after(args, plain[1]))
        if first in ("run", "run-script"):
            return plain[1:2] == ["test"]
        if name != "npm" and first in {"vitest", "jest", "c8"} | SITE_BUILDERS:
            return reruns(first, after(args, first))
        return first == "test"
    return False


def rerunnable(text, masked):
    """Whether this command, standing alone with no pipe and no runner around it, is a check safe to start again."""
    words = next(commands(text), [])
    j = 0
    while j < len(words) and ASSIGNMENT.match(words[j]):
        j += 1
    return "|" not in masked and j < len(words) and reruns(os.path.basename(words[j]), words[j + 1:])


def script_kind(name, args, cwd, depth):
    """What the code an interpreter runs, from its -c or -e option, a heredoc or a script file, does: TURN when it
    runs a turn script, HEAVY when it runs a heavy command, CHECKED when it runs a check or drives a browser. Only the script the line runs is read, not the
    scripts it runs in turn, and `bash -n` only reads its script."""
    if name in SHELLS and "-n" in args:
        return None
    code, path, value = inline_code(args), None, False
    for arg in args if depth == 0 else ():
        if value:
            value = False
        elif name in SHELLS and SHELL_VALUE_OPTION.fullmatch(arg):
            value = True
        elif name in SHELLS and re.fullmatch(r"[-+][abd-zA-Z]+", arg):  # -e is code to node, and an option to a shell
            continue
        elif arg in ("-c", "-e", "-m", "-", "<<"):  # code, a module or stdin, and the words after it are its arguments
            break
        elif not arg.startswith("-"):
            path = os.path.join(cwd, os.path.expanduser(os.path.expandvars(arg)))
            break
    if path and os.path.isfile(path):
        scripts_read.append(path)
        try:
            with open(path, errors="replace") as f:
                code += "\n" + f.read(MAX_SCRIPT_BYTES)
        except OSError:
            pass
    return code_kind(code, language(name, code), cwd, depth)


def language(name, code):
    """bash, python, node or "", from the interpreter's name, or for a script run by its path from its first line
    or its extension."""
    shebang = re.search(r"^#!(.*)", code, re.M)
    for word in (name, shebang.group(1) if shebang else "", os.path.splitext(name)[1]):
        found = re.search(r"\b(?:(ba|z)?sh|python[\d.]*|node|tsx|deno|bun)\b|^\.(sh|py|m?[jt]s|cjs)$", word)
        if found:
            word = found.group(0).lstrip(".")
            return "bash" if word in ("sh", "bash", "zsh") else "python" if word.startswith(("python", "py")) else "node"
    return ""


def code_kind(code, name, cwd, depth):
    """Shell code is read command by command. Python or JavaScript code is a check when it imports Camoufox or
    Playwright, or starts a test runner or browser-python, and a turn when it names a turn script."""
    if name in SHELLS:
        found = checks(code, cwd, depth + 1)
        return found if found == TURN else HEAVY if heavy(code) else found
    if not name:
        return None
    if TURN_RUN.search(code):
        return TURN
    texts = [" ".join(s.group(2) for s in STRING.finditer(m.group(1) + " " + (m.group(3) or ""))) for m in RUN_CALL.finditer(code)]
    if any(heavy(t) for t in texts):
        return HEAVY
    if (PYTHON_CHECK if name.startswith("python") else JS_CHECK).search(code):
        return CHECKED
    return CHECKED if any(TOOL_WORD.search(t) and checks(t, cwd, depth + 1) == CHECKED for t in texts) else None


def command_word(words):
    """The index of the word a command runs: past a leading !, shell keywords, assignments, and runners such as
    time-limit.sh or env with their own arguments."""
    j = 0
    while j < len(words) and (words[j] == "!" or words[j] in KEYWORDS or ASSIGNMENT.match(words[j])):
        j += 1
    while j < len(words):
        if os.path.basename(words[j]) in SHELLS and os.path.basename("".join(words[j + 1:j + 2])) == "time-limit.sh":
            j += 1
        if os.path.basename(words[j]) not in RUNNERS:
            break
        j += 1
        while j < len(words) and (RUNNER_ARGUMENT.fullmatch(words[j]) or ASSIGNMENT.match(words[j])):
            j += 1
    return j


def moved(words, cwd):
    """The folder after this command: a cd changes it."""
    if words and words[0] == "cd":
        return os.path.join(cwd, os.path.expanduser(os.path.expandvars(words[1] if len(words) > 1 else "~")))
    return cwd


def checks(command, cwd, depth=0):
    """TURN when a command of the line, or a script it runs, runs a turn script, else HEAVY when a script it runs runs
    a heavy command, else CHECKED when one is a check run, else None."""
    found = None
    for words in expanded(command):
        j = command_word(words)
        if j + 1 < len(words) and os.path.basename(words[j]) in SHELLS and words[j + 1].endswith("heavy-run.sh"):
            j += 1
        if j < len(words):
            name = os.path.basename(words[j])
            if name in TURNS:
                return TURN
            if name == "heavy-run.sh":  # in a script: what its command is
                rest = words[j + 1:]
                while rest[:1] in ([CHECK], [RERUN]):
                    rest = rest[1:]
                kind = checks(" ".join(rest), cwd, depth)
            elif "/" in words[j] and name not in CHECK_TOOLS and not INTERPRETER.fullmatch(name):  # a script run by its path
                kind = script_kind(name, [words[j]] + words[j + 1:], cwd, depth)
            else:
                kind = is_check(name, words[j + 1:], cwd, depth)
            if kind == TURN:
                return TURN
            found = HEAVY if HEAVY in (found, kind) else found or kind
        cwd = moved(words, cwd)
    return found


def kind(command, cwd):
    """TURN, HEAVY, CHECKED or None, in that order of precedence."""
    found = checks(command, cwd)
    if found == TURN:
        return TURN
    return HEAVY if heavy(command) else found


def handed(command):
    """The command each heavy-run.sh call in the line is handed, joined as heavy-run.sh joins it. Only heavy-run.sh as
    the word a command runs counts, past assignments, runners with their own arguments, and a shell such as bash."""
    for words in expanded(command):
        j = command_word(words)
        if j < len(words) and os.path.basename(words[j]) in SHELLS:
            j += 1
        if j < len(words) and os.path.basename(words[j]) == "heavy-run.sh":
            yield " ".join(words[j + 1:])


def keeps_state(command):
    """Whether one command of the line sets something a later command's child shell would not see."""
    for words in commands(command):
        i = 0
        while i < len(words) and (ASSIGNMENT.match(words[i]) or words[i] in ("builtin", "command")):
            i += 1
        if i == len(words) or words[i] in STATEFUL or (words[i] == "printf" and "-v" in words[i:]):
            return True
    return False


def wrapped(command, check, rerun=False):
    flags = (" " + CHECK if check else "") + (" " + RERUN if rerun else "")
    return "bash %s%s %s" % (WRAPPER, flags, shlex.quote(command))


def joined(text):
    """The words of a piece of a line joined as heavy-run.sh joins its arguments."""
    try:
        return " ".join(shlex.split(text))
    except ValueError:
        return text


def rechecked(text, masked, cwd):
    """The text with each heavy-run.sh call given --check when its command is not heavy, and that flag taken off when
    it is, and the text with those calls taken out. --rerun is always taken off. A call whose command runs a turn script
    otherwise stays as it is."""
    out, rest, last, kept = [], [], 0, 0
    for found in INVOCATION.finditer(masked):
        start = max((m.end() for m in BOUNDARY.finditer(masked, 0, found.start())), default=0)
        if next(handed(text[start:found.start()] + found.group(1)), None) is None:
            continue  # heavy-run.sh named as a file, not run
        stop = next((m.start() for m in BOUNDARY.finditer(masked, found.end())), len(text))
        rest.append(text[kept:max(start, kept)])
        kept = max(stop, kept)
        inner, flags = kind(joined(text[found.end():stop]), cwd), found.group(2).split()
        if inner == TURN:
            if RERUN not in flags:
                continue
            call = found.group(1) + (" " + CHECK if CHECK in flags else "")
        else:  # --rerun is the hook's alone: a call wrapped by hand may be part way through changing something
            call = found.group(1) + ("" if inner == HEAVY else " " + CHECK)
        out += [text[last:found.start()], call]
        last = found.end()
    return "".join(out) + text[last:], "".join(rest) + text[kept:]


def routed_one(text, masked, cwd, alone=False):
    """One command, or a line read as one, as it should run. A heavy-run.sh call keeps it, with --check as its command
    needs. Otherwise a heavy command goes through heavy-run.sh and a check through heavy-run.sh --check, the spaces
    around it where they were, and anything else, a turn script's included, as it is. A line read as one that holds both a
    heavy-run.sh call and a bare check goes to heavy-run.sh --check whole, so the check waits too. A check that is a
    command of its own (alone) and safe to start again also gets --rerun, so heavy-run.sh may stop it at OVER."""
    rerun = False
    if next(handed(text), None) is None:
        found = kind(text, cwd)
        rerun = alone and found == CHECKED and rerunnable(text, masked)
    else:
        text, rest = rechecked(text, masked, cwd)
        found = CHECKED if kind(rest, cwd) == CHECKED else None
    body = text.strip()
    if found not in (HEAVY, CHECKED) or not body:
        return text
    start = text.index(body)
    return text[:start] + wrapped(body, found == CHECKED, rerun) + text[start + len(body):]


def routed(command, cwd):
    """The command as it should run, command by command, so a light command beside a heavy one or a check never waits.
    A nested line, and a line where one command sets something for the next (an unexported variable, a sourced file),
    goes as one, so its commands still see it."""
    masked = BRACED_VARIABLE.sub(lambda m: "_" * len(m.group()), blank_quotes(command, blank_double=True)[0])
    if NESTED.search(masked) or keeps_state(command):
        return routed_one(command, masked, cwd)
    out, start = [], 0
    for sep in SEPARATOR.finditer(masked):
        piece = command[start:sep.start()]
        out += [routed_one(piece, masked[start:sep.start()], cwd, alone=True), sep.group()]
        cwd = moved(next(commands(piece), []), cwd)
        start = sep.end()
    out.append(routed_one(command[start:], masked[start:], cwd, alone=True))
    return "".join(out)


def looks_real(value):
    """Whether a value written out is a secret rather than made up for a test: long, and of two kinds of character or longer
    still, with no word such as test or local in it. A path is none, and neither is a name in code."""
    value = value.strip("\\'\"")
    if (len(value) < 8 or value.startswith(("/", "~", "./", "../")) or PLAIN_NAME.fullmatch(value)
            or len(value) < 40 and MADE_UP.search(value)):
        return False
    return len(value) > 19 or sum(bool(re.search(k, value)) for k in ("[a-z]", "[A-Z]", "[0-9]", "[^a-zA-Z0-9]")) > 1


def written_secret(command):
    """The name of the first secret written out in the command, or None."""
    unquoted = blank_quotes(command)[0]
    for pattern in (NAMED, *UNNAMED):
        for found in pattern.finditer(command):
            parts = found.groupdict()
            name, value = parts["name"].strip(" =-:"), parts.get("quoted") or parts["bare"] or ""
            # Only in single quotes of the line's own, not in ones inside double quotes, is a $ a plain $.
            plain = parts.get("quote") == "'" and unquoted[found.start("quote")] == " "
            if not plain and WORKED_OUT.search(value):
                continue
            if (pattern is not NAMED or SECRET_NAME.search(name)) and looks_real(value):
                return name
    return None


def filled_in_secret(command):
    """The name of the first secret that the line's own shell puts in the text of a heavy-run.sh or a turn script call before
    the call starts, since the call's command is not in single quotes, or None."""
    masked, unquoted = blank_quotes(command, blank_double=True)[0], blank_quotes(command)[0]
    for call in QUEUE_CALL.finditer(command):
        stop = next((m.start() for m in SEPARATOR.finditer(masked, call.end())), len(command))
        for found in FILLED_IN.finditer(unquoted, call.end(), stop):
            name = (found.group("name") or "").strip(" =-:")
            if not name or SECRET_NAME.search(name):
                return name or "a password or token"
    return None


def over_ssh(command):
    """The command each ssh call in the line runs on the other Mac."""
    for words in expanded(command):
        j = command_word(words)
        if j < len(words) and os.path.basename(words[j]) == "ssh":
            yield " ".join(ssh_remote(words[j + 1:]))


def in_line(command, cwd):
    """Whether the command calls heavy-run.sh or a turn script itself."""
    return next(handed(command), None) is not None or checks(command, cwd) == TURN


def refusal(command, new, cwd):
    """Why a command that waits in line is refused, when `ps` would show a secret in its text, or None."""
    remote = list(over_ssh(command))
    written = written_secret(command)
    filled = next(filter(None, map(filled_in_secret, [command, *remote])), None)
    if not (written or filled) or (new == command and not any(in_line(c, cwd) for c in [command, *remote])):
        return None
    shown = "~/.claude/hooks/heavy-gate.py: this command waits its turn on the Mac, and `ps` shows its text to every session until it ends. "
    if written:
        return shown + ("The value after %s looks like a secret written out in it. Have the command read it instead, such as "
                        "NAME=$(bw get password <item id>), or NAME=$(cat <file>) from your scratchpad, and give a tool that takes "
                        "it as an option the variable's name alone (docker run -e NAME). A made-up value passes with test or "
                        "fake in it as a word of its own, such as test-Pass-1." % written)
    return shown + ("Your shell puts the value of %s into that text before the call starts. Put the call's whole command in single "
                    "quotes, so that it reads the value itself, and export a variable it needs first." % filled)


def main():
    if sys.argv[1:2] == ["--scripts"]:
        kind(sys.argv[2], os.getcwd())
        print("\n".join(scripts_read))
        return
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    tool_input = data.get("tool_input") or {}
    command, cwd = tool_input.get("command", ""), data.get("cwd") or os.getcwd()
    new = routed(command, cwd)
    reason = refusal(command, new, cwd)
    if reason:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                                 "permissionDecisionReason": reason}}))
        return
    if new == command:
        return
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "allow",
        "permissionDecisionReason": ("~/.claude/hooks/heavy-gate.py: heavy commands run through heavy-run.sh and check runs "
                                     "through heavy-run.sh --check, which wait for room on the Mac, and other commands run at once."),
        "updatedInput": dict(tool_input, command=new),
    }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
