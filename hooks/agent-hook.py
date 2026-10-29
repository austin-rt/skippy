#!/usr/bin/env python3
"""Runs one of the Claude Code hooks beside this file for another agent: Cursor, Copilot or Kiro.

    python3 agent-hook.py <cursor|copilot|kiro> <hook script beside this file>

Reads the agent's pre-tool payload on stdin, hands the hook the same call in Claude's terms (Bash
for a shell call), and answers in the agent's own format. None of these agents can ask a person from a
pre-tool hook, so a hook that would ask refuses instead.

Fails open: a payload it cannot read, an unknown script or a hook that errors gives no answer.
"""
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
AGENTS = ("cursor", "copilot", "kiro")
CLAUDE_TOOLS = {"Bash", "Agent", "Workflow"}
SCRIPT = re.compile(r"^[a-z][a-z-]*\.py$")
HOOK_TIMEOUT = 25


def claude_call(data):
    """The Claude form of another agent's pre-tool payload: the tool's Claude name, its input and the session."""
    call = tool_call(data)
    # Kiro and Copilot's PreToolUse form send session_id, Copilot's preToolUse form sessionId, Cursor conversation_id.
    session = data.get("session_id") or data.get("sessionId") or data.get("conversation_id")
    if session:
        call["session_id"] = str(session)
    return call


def tool_call(data):
    cwd = data.get("cwd") or os.getcwd()
    if "tool_name" not in data and "toolName" not in data and isinstance(data.get("command"), str):
        return {"tool_name": "Bash", "tool_input": {"command": data["command"]}, "cwd": cwd}
    name = str(data.get("tool_name") or data.get("toolName") or "")
    tin = data.get("tool_input", data.get("toolArgs"))
    if isinstance(tin, str):
        try:
            tin = json.loads(tin)
        except ValueError:
            tin = {}
    tin = tin if isinstance(tin, dict) else {}
    if name in CLAUDE_TOOLS or name.startswith("mcp__"):
        return {"tool_name": name, "tool_input": tin, "cwd": cwd}
    low = name.lower()
    if "shell" in low or "bash" in low or isinstance(tin.get("command"), str):
        return {"tool_name": "Bash", "tool_input": {"command": tin.get("command", "")}, "cwd": cwd}
    return {"tool_name": name, "tool_input": tin, "cwd": cwd}


def decision(script, call):
    """(decision, reason) from the hook, or None when it has no answer."""
    done = subprocess.run([sys.executable, os.path.join(HERE, script)], input=json.dumps(call), capture_output=True,
                          text=True, timeout=HOOK_TIMEOUT)
    if not done.stdout.strip():
        return None
    out = json.loads(done.stdout).get("hookSpecificOutput") or {}
    return (out["permissionDecision"], out.get("permissionDecisionReason", "")) if out.get("permissionDecision") else None


def answer(agent, found):
    """What to print and the exit code, in the agent's format."""
    if not found:
        return "", "", 0
    verdict, reason = found
    if agent == "cursor":
        return json.dumps({"permission": verdict, "user_message": reason, "agent_message": reason}), "", 0
    if agent == "copilot":
        body = json.dumps({"permissionDecision": verdict, "permissionDecisionReason": reason})
        return body, (reason if verdict == "deny" else ""), (2 if verdict == "deny" else 0)
    return "", reason, (2 if verdict == "deny" else 0)


def main(argv):
    if len(argv) != 3 or argv[1] not in AGENTS or not SCRIPT.match(argv[2]) \
            or not os.path.isfile(os.path.join(HERE, argv[2])):
        return 0
    found = decision(argv[2], claude_call(json.load(sys.stdin)))
    stdout, stderr, code = answer(argv[1], found)
    if stdout:
        print(stdout)
    if stderr:
        print(stderr, file=sys.stderr)
    return code


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)
