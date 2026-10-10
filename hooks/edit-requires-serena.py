#!/usr/bin/env python3
"""PreToolUse gate: edits to existing code files in Serena projects go through Serena.

Denies Edit, MultiEdit and Write on an existing .ts/.tsx/.js/.jsx/.mjs/.cjs file
inside a project listed under `projects:` in ~/.serena/serena_config.yml, and Bash
in-place edits (sed -i, perl -i) of such files. New files, non-code files,
git-ignored files and files outside Serena projects are allowed.

Fails open: any exception exits 0 with no decision.
"""
import json
import os
import shlex
import subprocess
import sys

SERENA_CONFIG = os.path.expanduser("~/.serena/serena_config.yml")
CODE_EXT = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"}

RULE = (
    "Editing an existing code file in a Serena project with Edit/Write/sed is blocked. "
    "Use Serena: mcp__serena__replace_symbol_body, insert_after_symbol / insert_before_symbol, "
    "rename_symbol, or replace_content (literal or regex mode) for small edits. "
    "Find the target first with find_symbol (include_body=true) or get_symbols_overview. "
    "New files and non-code files can still use Write/Edit. If the Serena tools are "
    "unavailable, say so and wait; do not work around this with Bash or Python."
)


def emit(reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason,
    }}))
    sys.exit(0)


def serena_projects():
    roots, inside = [], False
    with open(SERENA_CONFIG) as f:
        for line in f:
            if line.startswith("projects:"):
                inside = True
                continue
            if inside:
                s = line.strip()
                if s.startswith("- "):
                    roots.append(os.path.realpath(os.path.expanduser(s[2:].strip().strip("'\""))))
                elif s and not line[0].isspace():
                    break
    return roots


def gated(path, roots):
    path = os.path.realpath(path)
    if os.path.splitext(path)[1] not in CODE_EXT or not os.path.isfile(path):
        return None
    for root in roots:
        if path.startswith(root + os.sep):
            rel = os.path.relpath(path, root)
            if "node_modules" in rel.split(os.sep):
                return None
            r = subprocess.run(["git", "-C", root, "check-ignore", "-q", rel],
                               capture_output=True, timeout=3)
            return None if r.returncode == 0 else path
    return None


def bash_targets(command, cwd):
    words = shlex.split(command.replace("\n", " ; "))
    out = []
    for i, w in enumerate(words):
        base = os.path.basename(w)
        if base not in ("sed", "gsed", "perl"):
            continue
        j, inplace = i + 1, False
        while j < len(words) and words[j] not in (";", "&&", "||", "|"):
            a = words[j]
            if a.startswith("-i") or a == "--in-place" or a.startswith("--in-place=") or (
                    base == "perl" and a.startswith("-") and "i" in a[1:]):
                inplace = True
            elif inplace and not a.startswith("-"):
                out.append(os.path.normpath(os.path.join(cwd, os.path.expanduser(a))))
            j += 1
    return out


def main():
    data = json.load(sys.stdin)
    tool = data.get("tool_name", "")
    tin = data.get("tool_input") or {}
    cwd = data.get("cwd") or os.getcwd()
    roots = serena_projects()
    if not roots:
        return
    if tool in ("Edit", "MultiEdit", "Write"):
        hit = gated(tin.get("file_path", ""), roots)
    elif tool == "Bash":
        hit = next((p for p in bash_targets(tin.get("command", ""), cwd) if gated(p, roots)), None)
    else:
        return
    if hit:
        emit("%s (File: %s)" % (RULE, hit))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        sys.exit(0)
