#!/usr/bin/env python3
"""PreToolUse gate: every subagent launch names its model.

Agent: denied without `model`, unless subagent_type is "fork" (forks inherit by
design) or the agent's definition file sets `model:` in its frontmatter. A skippy:<name>
agent's definition is this plugin's agents/<name>.md.
Workflow: every agent() call in the script must pass `model` inline. Saved
workflows run by name are allowed.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import re
import sys

try:
    from workspace import inside
except ImportError:
    sys.exit(0)

GUIDE = (
    "Pick the least capable model that fits: haiku for lookups and file:line answers, "
    "sonnet for reading, summarizing and routine edits, opus or fable only for hard "
    "reasoning or design. Look-up-and-report with no analysis is always haiku or sonnet."
)
MODEL_KEY = re.compile(r"model\s*:\s*")
PLUGIN_PREFIX = "skippy:"
PLUGIN_AGENTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agents")


def emit(reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason,
    }}))
    sys.exit(0)


def definition_folders(agent_type, cwd):
    """Where the agent's definition file lives: this plugin's agents/ for its own skippy:<name> agents."""
    if agent_type.startswith(PLUGIN_PREFIX):
        return (PLUGIN_AGENTS,)
    return os.path.join(cwd, ".claude", "agents"), os.path.expanduser("~/.claude/agents")


def definition_has_model(agent_type, cwd):
    name = agent_type.split(":")[-1]
    for d in definition_folders(agent_type, cwd):
        p = os.path.join(d, name + ".md")
        if os.path.isfile(p):
            with open(p) as f:
                head = f.read(4000)
            m = re.match(r"---\n(.*?)\n---", head, re.S)
            return bool(m and re.search(r"^model:\s*\S", m.group(1), re.M))
    return False


def agent_calls(src):
    """Yield the argument text of each agent(...) call outside strings and comments."""
    i, n = 0, len(src)
    while i < n:
        c = src[i]
        if src.startswith("//", i):
            i = src.find("\n", i)
            i = n if i < 0 else i
            continue
        if src.startswith("/*", i):
            i = src.find("*/", i)
            i = n if i < 0 else i + 2
            continue
        if c in "'\"`":
            i = skip_string(src, i)
            continue
        m = re.compile(r"\bagent\s*\(").match(src, i)
        if m and (i == 0 or not (src[i - 1].isalnum() or src[i - 1] in "_$.")):
            start = m.end()
            depth, j = 1, start
            while j < n and depth:
                ch = src[j]
                if ch in "'\"`":
                    j = skip_string(src, j)
                    continue
                if ch in "([{":
                    depth += 1
                elif ch in ")]}":
                    depth -= 1
                j += 1
            yield src[start:j - 1]
            i = j
            continue
        i += 1


def skip_string(src, i):
    q, j = src[i], i + 1
    while j < len(src):
        if src[j] == "\\":
            j += 2
            continue
        if src[j] == q:
            return j + 1
        j += 1
    return j


def names_model(call):
    """True when an agent() call's options set model to a value: not "", undefined or null."""
    i = 0
    while i < len(call):
        if call[i] in "'\"`":
            i = skip_string(call, i)
            continue
        m = MODEL_KEY.match(call, i)
        if m and (i == 0 or not (call[i - 1].isalnum() or call[i - 1] in "_$")):
            j = m.end()
            if j < len(call) and call[j] in "'\"`":
                return call[j + 1:skip_string(call, j) - 1].strip() != ""
            return not re.match(r"(?:undefined|null)\b", call[j:])
        i += 1
    return False


def main():
    data = json.load(sys.stdin)
    tool = data.get("tool_name", "")
    tin = data.get("tool_input") or {}
    cwd = data.get("cwd") or os.getcwd()
    if not inside(cwd):
        return
    if tool == "Agent":
        stype = tin.get("subagent_type") or ""
        if tin.get("model") or stype == "fork" or (stype and definition_has_model(stype, cwd)):
            return
        emit("skippy/hooks/subagent-model-required.py denied the Agent call `%s` (subagent_type %s): it passes no "
             "`model`. %s" % (tin.get("description") or "", stype or "none", GUIDE))
    if tool == "Workflow":
        src = tin.get("script")
        if not src and tin.get("scriptPath"):
            with open(os.path.expanduser(tin["scriptPath"])) as f:
                src = f.read()
        if not src:
            return
        missing = [a for a in agent_calls(src) if not names_model(a)]
        if missing:
            calls = " | ".join(" ".join(a.split())[:80] for a in missing)
            emit("skippy/hooks/subagent-model-required.py denied this Workflow: %d agent() call(s) pass no `model` "
                 "inline in their options object: `%s`. Add a model to every agent() call. %s"
                 % (len(missing), calls, GUIDE))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)
