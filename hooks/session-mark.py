"""SessionStart and PreToolUse hook: names the session that owns an `s/<n>/scratchpad` folder.

Claude Code puts some sessions' scratchpads under /private/tmp/claude-<uid>/s/<n>/, a path that does not carry the
session id. This writes the id to a `session` file beside the scratchpad, so disk-guard can remove the folder once that
session has ended (../disk-guard/README.md). A scratchpad whose path carries the session id gets nothing."""
import json
import sys
from pathlib import Path


def mark(data):
    """The `session` file written for this hook input, or None when none is needed."""
    session, scratchpad = data.get("session_id"), data.get("scratchpad_dir")
    if not session or not scratchpad or session in scratchpad:
        return None
    marker = Path(scratchpad).parent / "session"
    try:
        if marker.read_text() == session:
            return None
    except OSError:
        pass
    try:
        marker.write_text(session)
    except OSError:
        return None
    return marker


if __name__ == "__main__":
    try:
        mark(json.load(sys.stdin))
    except Exception:  # hooks fail open
        pass
    sys.exit(0)
