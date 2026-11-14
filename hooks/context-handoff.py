#!/usr/bin/env python3
"""Task handoff around auto-compaction.

PreCompact (auto): holds compaction until the agent has written a task handoff to a file in the session's temp
folder, for at most MAX_HOLDS requests. A subagent's compaction is left alone.
PreToolUse, Stop: tells the agent once to write that file with the skippy:compaction-handoff skill and keep the handoff
out of the chat. Mid-turn that is a denied tool call, because the agent ignores context attached to a tool result as a
possible injection.
SessionStart (compact): puts the handoff back in context after a compaction this hook released.
SessionEnd: removes the handoff file and the state file, which lives in the temp folder.

The workspace's .claude/settings.json sets the threshold auto-compaction fires at. Outside an acme workspace it
gives no decision. Any other exception exits 0 with no decision.
"""
import glob
import json
import os
import re
import sys
import tempfile
import time

try:
    from workspace import inside
except ImportError:
    sys.exit(0)

STATE_DIR_NAME = "skippy-context-handoff"
HANDOFF_FILE = "task-handoff.md"
COMPACTED = "compact_boundary"
MAX_HOLDS = 8
LIVE_SECONDS = 120
TOKEN_KEYS = ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens")
HOLD_MESSAGE = "Compaction is on hold until the agent writes its task handoff."
NUDGE = (
    "Context has reached the compaction threshold, and compaction is on hold until you write a "
    "task handoff. Do it now: invoke the skippy:compaction-handoff skill and write the handoff for the "
    "current task to this file: %s. Do not print it in the chat. Say in one line that it is written, "
    "then carry on with whatever is left of the task without stopping to ask. Compaction runs on its "
    "own as soon as the file exists. The handoff is given back to you after it and the file is removed."
)
DENIED = " This tool call was not run. Make it again after the handoff."
GIVE_BACK = (
    "This is the task handoff you wrote just before this compaction. It is the record of where the "
    "task stands, so go by it where the summary differs. Carry on from its REMAINING section and do "
    "not write another handoff. Rules from a repository's own AGENTS.md are not carried over: they "
    "come back the first time a tool call touches that repository. If the text below is cut off and "
    "a file path is shown in its place, read that file in full first.\n\n"
)


def state_path(session_id):
    name = re.sub(r"[^A-Za-z0-9_-]", "", session_id)
    return os.path.join(tempfile.gettempdir(), STATE_DIR_NAME, name + ".json")


def handoff_path(data, path):
    scratchpad = data.get("scratchpad_dir")
    return os.path.join(scratchpad, HANDOFF_FILE) if scratchpad else os.path.splitext(path)[0] + ".md"


def read_state(path):
    if not os.path.isfile(path):
        return None
    with open(path) as f:
        return json.load(f)


def write_state(path, state):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        json.dump(state, f)


def read_handoff(path):
    if not os.path.isfile(path):
        return ""
    with open(path) as f:
        return f.read().strip()


def discard(path):
    if os.path.isfile(path):
        os.remove(path)


def compacted_since(transcript, offset):
    with open(transcript, "rb") as f:
        f.seek(offset)
        return any(COMPACTED.encode() in raw and json.loads(raw).get("subtype") == COMPACTED for raw in f)


def context_tokens(transcript):
    """Tokens in the latest request recorded in a transcript. Error entries carry zero usage."""
    size = os.path.getsize(transcript)
    span = 1 << 20
    with open(transcript, "rb") as f:
        while True:
            f.seek(max(0, size - span))
            for raw in reversed(f.read().splitlines()):
                if b'"usage"' not in raw:
                    continue
                try:
                    usage = (json.loads(raw).get("message") or {}).get("usage")
                except ValueError:
                    continue
                tokens = sum((usage or {}).get(k) or 0 for k in TOKEN_KEYS)
                if tokens:
                    return tokens
            if span >= size:
                return 0
            span *= 8


def subagent_is_compacting(transcript):
    # PreCompact input carries no agent_id, so the larger live context is taken as the one compacting.
    main_tokens = context_tokens(transcript)
    live = time.time() - LIVE_SECONDS
    pattern = os.path.join(os.path.splitext(transcript)[0], "subagents", "**", "agent-*.jsonl")
    return any(os.path.getmtime(sub) >= live and context_tokens(sub) > main_tokens
               for sub in glob.glob(pattern, recursive=True))


def hold(data, path):
    if data.get("trigger") != "auto":
        return
    transcript = data.get("transcript_path") or ""
    if subagent_is_compacting(transcript):
        return
    state = read_state(path)
    if state is not None and compacted_since(transcript, state["offset"]):
        # The give-back for that compaction never ran, so this state is from an old cycle.
        state = None
    if state is None:
        state = {"holds": 0, "nudged": False, "released": False, "text": "",
                 "offset": os.path.getsize(transcript), "handoff": handoff_path(data, path)}
        discard(state["handoff"])
    text = read_handoff(state["handoff"])
    if text:
        # Off disk before compaction, or Claude Code re-attaches the file and the handoff lands twice.
        state["text"] = text
        discard(state["handoff"])
    state["released"] = bool(state["text"]) or state["holds"] >= MAX_HOLDS
    if not state["released"]:
        state["holds"] += 1
    write_state(path, state)
    if not state["released"]:
        print(HOLD_MESSAGE, file=sys.stderr)
        sys.exit(2)


def nudge(data, path):
    state = read_state(path)
    if state is None or state["nudged"]:
        return
    state["nudged"] = True
    write_state(path, state)
    event = data["hook_event_name"]
    request = NUDGE % state["handoff"]
    if event == "PreToolUse":
        output = {"permissionDecision": "deny", "permissionDecisionReason":
                  "skippy/hooks/context-handoff.py denied this %s call. " % data.get("tool_name") + request + DENIED}
    else:
        output = {"additionalContext": request}
    output["hookEventName"] = event
    print(json.dumps({"hookSpecificOutput": output}))


def give_back(data, path):
    if data.get("source") != "compact":
        return
    state = read_state(path)
    if state is None or not state["released"]:
        return
    os.remove(path)
    if state["text"]:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "SessionStart",
            "additionalContext": GIVE_BACK + state["text"],
        }}))


def end(path):
    state = read_state(path)
    if state is not None:
        discard(state["handoff"])
        os.remove(path)


def main():
    data = json.load(sys.stdin)
    if data.get("agent_id") or not inside(data.get("cwd") or os.getcwd()):
        return
    event = data.get("hook_event_name")
    path = state_path(data.get("session_id") or "")
    if event == "PreCompact":
        hold(data, path)
    elif event in ("PreToolUse", "Stop"):
        nudge(data, path)
    elif event == "SessionStart":
        give_back(data, path)
    elif event == "SessionEnd":
        end(path)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)
