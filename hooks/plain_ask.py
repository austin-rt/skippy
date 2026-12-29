"""The one way a PreToolUse hook holds a Bash call for the user: the call's own plain description comes first.

The Claude app on a phone shows the command and not the hook's reason, so the description goes on top of the command as a
comment line, and in the reason for the prompts that do show it. A call with no plain description is refused instead, with
what to write.
"""
import json

# A description shorter than this says nothing a person can act on ("run it", "archive").
MIN_WORDS = 4


def plain(description, command):
    """Whether the description says in words what the command does, rather than being empty or the command itself."""
    text = (description or "").strip()
    return len(text.split()) >= MIN_WORDS and text not in command


def hold(data, why):
    """Print the hook's answer for a Bash call that needs the user's go: ask with its description on top, or deny it."""
    tool_input = data.get("tool_input") or {}
    command = tool_input.get("command", "")
    description = (tool_input.get("description") or "").strip()
    if not plain(description, command):
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": (
                "The user is asked to approve this command (%s), and may read the ask on a phone. Before that, "
                "say in this call's description, in plain words, what the command does and what it changes, for "
                "example \"End this session: take it off the Remote Control list, then exit\". Then make the same "
                "call again with that description." % why),
        }}))
        return
    first_line = " ".join(description.split())
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "ask",
        "permissionDecisionReason": "%s. Needs your go: %s." % (first_line.rstrip("."), why),
        "updatedInput": dict(tool_input, command="# %s\n%s" % (first_line, command)),
    }}))
