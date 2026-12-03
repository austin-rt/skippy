#!/usr/bin/env python3
"""PreToolUse guard: a heavy command runs only through heavy-run.sh.

Installs, builds, images and stacks (npm ci, docker build, make build and the like) write tens of thousands of files
and fill the Mac every session shares. Two at once, or one while load is high, slowed every session down twice.
heavy-run.sh waits for the load check to say OK and runs one heavy command on the Mac at a time.

Only a command the shell runs counts, found the way kill-ask.py finds one, so the same words inside a quoted argument
(a commit message, a sed replacement) do not.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from shell_words import command_index, expanded  # noqa: E402

WRAPPER = "~/.claude/skills/team-system/scripts/heavy-run.sh"
# down, stop and kill go through heavy-run.sh too, which refuses them on a stack another session started and holds.
STACK = {"up", "build", "down", "stop", "kill"}
TOOLS = {"npm", "pnpm", "yarn", "bun", "npx", "docker", "docker-compose", "make", "xcodebuild", "pod", "colima", "xcrun", "corepack", "emulator", "adb"}
# boot is recorded against its session in heavy-run.sh; shutdown, erase and delete go through it so another session's simulator stays up.
SIMCTL = {"boot", "shutdown", "erase", "delete"}


def expo_build(plain):
    """`expo run:ios`, `expo run:android` or `expo prebuild`, however the package runner reaches expo."""
    for i, word in enumerate(plain):
        if word in ("expo", "@expo/cli") and i + 1 < len(plain):
            return plain[i + 1].startswith("run") or plain[i + 1] == "prebuild"
    return False


def is_heavy(name, args):
    """Whether this tool with these arguments is an install, a build, an image or a stack."""
    plain = [a for a in args if not a.startswith("-")]
    first = plain[0] if plain else ""
    if name == "corepack":  # corepack pnpm ... runs pnpm with the rest
        return bool(plain) and is_heavy(plain[0], args[args.index(plain[0]) + 1:])
    if name in ("npm", "pnpm", "yarn", "bun", "npx") and expo_build(plain):
        return True
    if name in ("npm", "pnpm", "yarn", "bun"):
        return first in ("ci", "install", "i", "add")
    if name == "xcrun":
        return first == "simctl" and len(plain) > 1 and plain[1] in SIMCTL
    if name == "emulator":  # an Android emulator launch, by -avd <name> or @<name>; -list-avds only reads
        return "-avd" in args or any(a.startswith("@") for a in args)
    if name == "adb":  # `adb -s <serial> emu kill` takes an emulator down
        return plain[-2:] == ["emu", "kill"]
    if name == "docker":
        return first == "build" or plain[:2] == ["buildx", "build"] or (first == "compose" and bool(STACK & set(plain[1:])))
    if name == "docker-compose":
        return bool(STACK & set(plain))
    if name == "make":
        return bool({"build", "image", "images", "all"} & set(plain))
    if name == "pod":
        return first == "install"
    if name == "colima":  # stop and delete go through heavy-run.sh, which refuses them while another session holds a slot
        return first in ("start", "stop", "delete")
    return name == "xcodebuild"


def heavy(command):
    if "heavy-run.sh" in command:
        return False
    for words in expanded(command):
        j = command_index(words, TOOLS)
        if j < len(words) and os.path.basename(words[j]) in TOOLS and is_heavy(os.path.basename(words[j]), words[j + 1:]):
            return True
    return False


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    if heavy((data.get("tool_input") or {}).get("command", "")):
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": (
                "~/.claude/hooks/heavy-gate.py: this is a heavy command. Run it as `bash %s '<the command>'` in the "
                "background: it waits until the Mac has room and runs one heavy command at a time." % WRAPPER),
        }}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
