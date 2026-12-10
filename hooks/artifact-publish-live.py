#!/usr/bin/env python3
"""PreToolUse gate: a republish of an artifact starts from the live version, read in this session.

Several sessions publish to the same artifact, and the server's base_version check compares version ids only, so a
session that sends a file from its own older copy overwrites newer work. publish_files and publish_version on a slug
are refused unless the session read the slug at base_version (get_artifact,
read_artifact, list_files or read_file), and read at that version each text file it sends: read_file of its path, or
for publish_version read_artifact or read_file of index.html. A text file a list_files at that version shows is not
live yet is new, and needs no read. A new artifact (no slug) and edit_version, which the server applies to the live
page, pass.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import sys

PREFIX = "mcp__claude-artifacts__"
READ = {PREFIX + n for n in ("get_artifact", "read_artifact", "list_files", "read_file")}
TEXT = {"html", "htm", "json", "css", "js", "mjs", "ts", "txt", "md", "csv", "svg", "xml", "yaml", "yml"}


def emit(reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason,
    }}))
    sys.exit(0)


def summary(content):
    """The first JSON object among a tool result's text blocks."""
    blocks = content if isinstance(content, list) else [{"type": "text", "text": content}]
    for b in blocks:
        if isinstance(b, dict) and b.get("type") == "text":
            try:
                value = json.loads(b.get("text", ""))
            except ValueError:
                continue
            if isinstance(value, dict):
                return value
    return {}


def events(path):
    """Each finished claude-artifacts call in the transcript, in the order its result came: (tool, input, summary)."""
    calls, out = {}, []
    with open(path) as f:
        for line in f:
            if PREFIX in line and '"tool_use"' in line:
                entry = json.loads(line)
                for b in entry.get("message", {}).get("content", []):
                    if isinstance(b, dict) and b.get("type") == "tool_use" and b.get("name", "").startswith(PREFIX):
                        calls[b["id"]] = (b["name"], b.get("input") or {})
            elif calls and '"tool_result"' in line:
                entry = json.loads(line)
                content = entry.get("message", {}).get("content", [])
                for b in content if isinstance(content, list) else []:
                    if isinstance(b, dict) and b.get("type") == "tool_result" and b.get("tool_use_id") in calls:
                        if not b.get("is_error"):
                            name, args = calls[b["tool_use_id"]]
                            out.append((name, args, summary(b.get("content"))))
    return out


def reads_of(history, slug):
    """The reads of `slug`, each as (tool, input, summary). A read made before a publish answers an older version, so
    matching base_version leaves only reads of what is live now."""
    return [(n, a, r) for n, a, r in history if n in READ and (r.get("slug") or a.get("slug")) == slug]


def is_text(path):
    return path.rsplit(".", 1)[-1].lower() in TEXT if "." in path else False


def missing_reads(tool, args, reads):
    """What the session must read before this publish, or an empty list."""
    base = args.get("base_version")
    at_base = [(n, a, r) for n, a, r in reads if r.get("version") == base]
    if not at_base:
        return [f"get_artifact on {args['slug']}, which must answer version {base}, or else take the version it answers,"
                f" read the files there and redo your change on them"]
    files_read = set()
    live_paths = None
    for name, a, r in at_base:
        if name == PREFIX + "read_file":
            files_read.update([a["path"]] if a.get("path") else a.get("paths") or [])
        elif name == PREFIX + "read_artifact":
            files_read.add("index.html")
        elif name == PREFIX + "list_files":
            live_paths = {f.get("path") for f in r.get("files", []) if isinstance(f, dict)}
    if tool == PREFIX + "publish_version":
        sent = ["index.html"]
    else:
        sent = [f.get("as", "") for f in args.get("files") or [] if isinstance(f, dict)]
    unread = [p for p in sent if is_text(p) and p not in files_read and (live_paths is None or p in live_paths)]
    return [f"read_file of {p} at version {base}" for p in unread]


def main():
    data = json.load(sys.stdin)
    tool = data.get("tool_name", "")
    args = data.get("tool_input") or {}
    if tool not in (PREFIX + "publish_files", PREFIX + "publish_version") or not args.get("slug"):
        sys.exit(0)
    path = data.get("transcript_path") or ""
    history = events(os.path.expanduser(path)) if path and os.path.isfile(os.path.expanduser(path)) else []
    missing = missing_reads(tool, args, reads_of(history, args["slug"]))
    if missing:
        emit("artifact-publish-live.py: other sessions publish to this artifact too, so publish only onto the live "
             "version, read in this session. Read: " + "; ".join(missing) + ". Then apply only "
             "your own change to what you read and publish with base_version set to that version. A text file the "
             "live version does not have yet passes once list_files at that version shows it is new.")
    sys.exit(0)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)
