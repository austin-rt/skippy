"""The settings file the Python hooks share with run.ts (README.md, Settings). Not a hook itself."""
import json
import os


def value(name, default):
    """A setting of ~/.claude/skippy.json, or of the file SKIPPY_CONFIG names, or the default when it holds none."""
    try:
        with open(os.environ.get("SKIPPY_CONFIG") or os.path.expanduser("~/.claude/skippy.json")) as f:
            found = json.load(f).get(name, default)
    except (OSError, ValueError, AttributeError):
        return default
    return found if isinstance(found, type(default)) else default
