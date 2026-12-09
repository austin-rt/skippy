#!/usr/bin/env python3
"""PreToolUse guard: a heavy command runs through heavy-run.sh, and only a heavy one does.

Installs, builds, images and stacks (npm ci, docker build, make build and the like) write tens of thousands of files
and fill the Mac every session shares. Two at once, or one while load is high, slowed every session down twice.
heavy-run.sh waits for the load check to say OK and runs one heavy command on the Mac at a time, so a command that does
not load the Mac (a device script, a test run, a lint) must not hold its one slot.

This hook alone decides what is heavy and rewrites the call to match, command by command: a bare heavy command goes
through heavy-run.sh, and a heavy-run.sh call whose command is not heavy runs that command at once. Only a command the shell runs counts,
found the way kill-ask.py finds one, so the same words inside a quoted argument (a commit message, a sed replacement)
do not.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import shlex
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from shell_words import SHELLS, blank_quotes, command_index, expanded  # noqa: E402

WRAPPER = "~/.claude/skills/team-system/scripts/heavy-run.sh"
# The heavy-run.sh word in a command, with the shell named before it, if any.
INVOCATION = re.compile(r"(?:(?<!\S)(?:bash|sh)\s+)?(?<!\S)\S*heavy-run\.sh(?!\S)")
# What a heavy-run.sh call becomes: the `bash -c "$*"` heavy-run.sh runs its command with, in a child shell, without the slot.
UNWRAPPED = "bash -c 'eval \"$*\"' bash"
# Where one command ends and the next starts: && || ; a newline, or a lone & (not the & of >&, &> or |&).
SEPARATOR = re.compile(r"&&|\|\||;|\n|(?<![>&|])&(?![>&])")
# A line whose commands nest (a subshell, a group, a substitution, a heredoc, an if or a loop) is not split into commands.
NESTED = re.compile(r"[(){}`]|<<|(?:^|[;&|\n])\s*(?:if|then|elif|else|fi|for|while|until|do|done|case|esac|select|function)(?!\S)")
# down, stop and kill go through heavy-run.sh too, which refuses them on a stack another session started and holds.
STACK = {"up", "build", "down", "stop", "kill"}
COMPOSE = STACK | {"run"}
TOOLS = {"npm", "pnpm", "yarn", "bun", "npx", "docker", "docker-compose", "make", "xcodebuild", "pod", "colima", "xcrun",
         "corepack", "emulator", "adb", "gradlew", "fastlane", "eas", "bundle"}
# boot is recorded against its session in heavy-run.sh; shutdown, erase and delete go through it so another session's simulator stays up.
SIMCTL = {"boot", "shutdown", "erase", "delete"}
GRADLE_BUILDS = ("assemble", "bundle", "build", "install")


def expo_build(plain):
    """`expo run:ios`, `expo run:android`, `expo prebuild` or `expo export`, however the package runner reaches expo."""
    for i, word in enumerate(plain):
        if word in ("expo", "@expo/cli") and i + 1 < len(plain):
            return plain[i + 1].startswith("run") or plain[i + 1] in ("prebuild", "export")
    return False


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
        return first == "xcodebuild" or (first == "simctl" and len(plain) > 1 and plain[1] in SIMCTL)
    if name == "emulator":  # an Android emulator launch, by -avd <name> or @<name>; -list-avds only reads
        return "-avd" in args or any(a.startswith("@") for a in args)
    if name == "adb":  # `adb -s <serial> emu kill` takes an emulator down
        return plain[-2:] == ["emu", "kill"]
    if name == "eas":  # without --local the build runs on Expo's servers
        return first == "build" and "--local" in args
    if name == "gradlew":  # assembleDebug, :app:bundleRelease, build, installDebug
        return any(a.rsplit(":", 1)[-1].startswith(GRADLE_BUILDS) for a in plain)
    if name == "docker":
        return first in ("build", "run") or plain[:2] == ["buildx", "build"] or (first == "compose" and bool(COMPOSE & set(plain[1:])))
    if name == "docker-compose":
        return bool(COMPOSE & set(plain))
    if name == "make":
        return bool({"build", "image", "images", "all"} & set(plain))
    if name == "pod":
        return first == "install"
    if name == "colima":  # stop and delete go through heavy-run.sh, which refuses them while another session holds a slot
        return first in ("start", "stop", "delete")
    return name in ("xcodebuild", "fastlane")  # heavy-run.sh unlocks iOS signing for both


def heavy(command):
    for words in expanded(command):
        j = command_index(words, TOOLS)
        if j < len(words) and os.path.basename(words[j]) in TOOLS and is_heavy(os.path.basename(words[j]), words[j + 1:]):
            return True
    return False


def handed(command):
    """The command each heavy-run.sh call in the line is handed, joined as heavy-run.sh joins it."""
    for words in expanded(command):
        j = command_index(words, {"heavy-run.sh"})
        if j < len(words) and os.path.basename(words[j]) in SHELLS:
            j += 1
        if j < len(words) and os.path.basename(words[j]) == "heavy-run.sh":
            yield " ".join(words[j + 1:])


def wrapped(command):
    return "bash %s %s" % (WRAPPER, shlex.quote(command))


def routed_one(text, masked):
    """One command as it should run: a heavy-run.sh call of a command that is not heavy runs it without heavy-run.sh,
    and a heavy command outside heavy-run.sh goes through it. The spaces around it stay where they were."""
    inner = next(handed(text), None)
    if inner is not None:
        found = INVOCATION.search(masked)
        if heavy(inner) or not found:
            return text
        return text[:found.start()] + UNWRAPPED + text[found.end():]
    if not heavy(text):
        return text
    body = text.strip()
    start = text.index(body)
    return text[:start] + wrapped(body) + text[start + len(body):]


def routed(command):
    """The command as it should run, command by command, so a light command beside a heavy one never holds the slot.
    A nested line goes whole: through heavy-run.sh when it runs a heavy command and no heavy-run.sh call, since a
    heavy-run.sh inside another would wait on the slot its parent holds, and as it is otherwise."""
    masked = blank_quotes(command, blank_double=True)[0]
    if NESTED.search(masked):
        return wrapped(command) if next(handed(command), None) is None and heavy(command) else command
    out, start = [], 0
    for sep in SEPARATOR.finditer(masked):
        out += [routed_one(command[start:sep.start()], masked[start:sep.start()]), sep.group()]
        start = sep.end()
    out.append(routed_one(command[start:], masked[start:]))
    return "".join(out)


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    tool_input = data.get("tool_input") or {}
    command = tool_input.get("command", "")
    new = routed(command)
    if new == command:
        return
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "allow",
        "permissionDecisionReason": ("~/.claude/hooks/heavy-gate.py: heavy commands run through heavy-run.sh, which waits for room on "
                                     "the Mac, and other commands run at once without its slot."),
        "updatedInput": dict(tool_input, command=new),
    }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
