#!/usr/bin/env python3
"""Writes the personal agent layer: ~/.claude is the one source, and Codex, Cursor, Copilot and Kiro read it.

    python3 sync.py            write the layer
    python3 sync.py --check    list every difference and exit 1 when there is one
    python3 sync.py --hook     write the layer and report a problem as a Claude SessionStart message

--home points it at another home folder, for the tests. What each agent reads is in README.md beside this file.
Standard library only.
"""
import argparse
import json
import os
import re
import shutil
import sys
import time
import tomllib
from pathlib import Path

def setting(name, default):
    """A setting of ~/.claude/skippy.json, or of the file SKIPPY_CONFIG names."""
    try:
        path = os.environ.get("SKIPPY_CONFIG") or os.path.expanduser("~/.claude/skippy.json")
        return json.loads(Path(path).read_text()).get(name, default)
    except (OSError, ValueError, AttributeError):
        return default


# What the files written for the other agents are named after.
NAME = setting("layerName", "personal")
# Whether instructions.md is written by hand rather than joined from CLAUDE.md and the rules.
OWN_INSTRUCTIONS = setting("ownInstructions", False)
WRITTEN_BY = "Written by ~/.claude/agent-layer/sync.py. Change the source in ~/.claude, not this file."
# What every file this script writes carries, so one whose source is gone can be told from a hand-made one.
MARK = "Written by ~/.claude/agent-layer/sync.py"
# Codex reads 32 KiB of AGENTS.md by default. CODEX_DOC_BYTES raises it for the global file plus a repository's own.
AGENTS_MD_LIMIT = 32 * 1024
CODEX_DOC_BYTES = 64 * 1024
LITTER = {".DS_Store"}
# Not named AGENTS.md or CLAUDE.md, which Claude would load on top of the rules it already reads.
INSTRUCTIONS = ".claude/agent-layer/instructions.md"
# Cursor's CLI takes subagents only from the workspace or from a plugin, and a plugin's files must really sit inside
# it, not behind a link. So the one copy of the subagents lives in this plugin and ~/.claude/agents links to it.
CURSOR_PLUGINS = ".claude/agent-layer/cursor-local"
AGENTS_HOME = CURSOR_PLUGINS + "/" + NAME + "/agents"
PLUGIN_MANIFEST = CURSOR_PLUGINS + "/" + NAME + "/.cursor-plugin/plugin.json"
# Cursor applies a rule with this frontmatter to every workspace under ~. The other agents read it as plain text.
CURSOR_RULE = "---\ndescription: The user's own rules, from ~/.claude/CLAUDE.md and ~/.claude/rules\nalwaysApply: true\n---\n"

LINKS = {
    ".codex/AGENTS.md": INSTRUCTIONS,
    ".copilot/copilot-instructions.md": INSTRUCTIONS,
    ".kiro/steering/AGENTS.md": INSTRUCTIONS,
    # Codex and Copilot read skills only from here. Cursor reads ~/.claude/skills itself and lists each skill once.
    ".agents/skills": ".claude/skills",
    ".kiro/skills": ".claude/skills",
    ".kiro/agents": ".claude/agents",
    ".copilot/agents": ".claude/agents",
    # Cursor reads .cursor/rules in the workspace and every folder above it, so ~/.cursor/rules covers all of ~.
    ".cursor/rules/%s.mdc" % NAME: INSTRUCTIONS,
    ".cursor/plugins/local": CURSOR_PLUGINS,
    ".claude/agents": AGENTS_HOME,
}

# The PreToolUse guards in ~/.claude/settings.json that hold for any agent, with the same matchers. Claude-only hooks
# (memory, compaction, permission prompts) stay out. Only Codex sends Claude's payload, so only Codex runs a .sh guard:
# agent-hook.py translates for the others and runs .py and .ts hooks only.
# The settings' guards, a list of [matcher, script] pairs, stand in for these.
GUARDS = setting("guards", [
    ["Bash|Read|Grep", "codebase-memory-first.py"],
    ["Edit|MultiEdit|Write|Bash", "edit-requires-serena.py"],
])

# Serena's context per agent. Claude's points at a context file written for Claude Code.
SERENA_CONTEXT = {"codex": "codex", "cursor": "ide", "copilot": "ide", "kiro": "ide"}
MCP_FILES = {"cursor": ".cursor/mcp.json", "copilot": ".copilot/mcp-config.json", "kiro": ".kiro/settings/mcp.json"}
CODEX_CONFIG = ".codex/config.toml"
STATE = ".claude/agent-layer/.synced-servers.json"
MCP_REMOTE = "mcp-remote@0.14.3"
TOML_BEGIN = "# BEGIN agent-layer MCP servers: from ~/.claude.json by ~/.claude/agent-layer/sync.py, change them there"
TOML_END = "# END agent-layer MCP servers"
TABLE = re.compile(r"^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$")


class File:
    def __init__(self, text, private=False):
        self.text, self.private = text, private


class Link:
    def __init__(self, target):
        self.target = target


# The instructions

def frontmatter(text):
    """The fields of a Markdown file's YAML frontmatter and the body after it. Folded values are joined."""
    match = re.match(r"---\n(.*?)\n---\n?(.*)", text, re.S)
    if not match:
        return {}, text
    fields, key = {}, None
    for line in match.group(1).splitlines():
        top = re.match(r"([A-Za-z_-]+):\s*(.*)$", line)
        if top and not line.startswith((" ", "\t")):
            key, value = top.group(1), top.group(2).strip()
            fields[key] = "" if value in (">", ">-", "|", "|-") else value.strip("'\"")
        elif key and line.strip():
            fields[key] = (fields[key] + " " + line.strip()).strip()
    return fields, match.group(2)


def paths_of(text):
    """The globs a rule's paths: frontmatter lists, as a YAML block list or a flow list. None when it has none."""
    match = re.match(r"---\n(.*?)\n---\n", text, re.S)
    if not match:
        return None
    lines = match.group(1).splitlines()
    for i, line in enumerate(lines):
        if not re.match(r"paths:", line):
            continue
        inline = line.split(":", 1)[1].strip()
        if inline:
            return [p.strip().strip("'\"") for p in inline.strip("[]").split(",") if p.strip()]
        found = []
        for item in lines[i + 1:]:
            item_match = re.match(r"\s+-\s*(.+)$", item)
            if not item_match:
                break
            found.append(item_match.group(1).strip().strip("'\""))
        return found
    return None


def sections(label, text):
    """Each headed block of one source file, as (label, heading, bytes)."""
    blocks = re.split(r"(?m)^(?=#{2,6} )", text)
    return [(label, block.splitlines()[0], len(block.encode())) for block in blocks if block.startswith("##")]


def agents_md(home):
    """CLAUDE.md, then every rule Claude loads in every project. A rule with paths: applies to some files only."""
    claude = home / ".claude"
    parts = [("CLAUDE.md", (claude / "CLAUDE.md").read_text().strip())]
    for path in sorted((claude / "rules").glob("*.md")):
        if paths_of(path.read_text()) is None:
            parts.append(("rules/" + path.name, path.read_text().strip()))
    text = "%s<!-- %s -->\n\n%s\n" % (CURSOR_RULE, WRITTEN_BY, "\n\n".join(t for _, t in parts))
    size = len(text.encode())
    if size > AGENTS_MD_LIMIT:
        over = size - AGENTS_MD_LIMIT
        largest = sorted((s for label, t in parts for s in sections(label, t)), key=lambda s: -s[2])
        named, total = [], 0
        for label, heading, length in largest:
            if total >= over:
                break
            named.append("%s, %s (%d bytes)" % (label, heading, length))
            total += length
        raise ValueError("~/%s would be %d bytes, %d over the %d Codex reads. Move what applies only to some files "
                         "into a rule with paths: frontmatter, or a procedure into a skill: sync.py gives both to "
                         "every agent. The largest sections in ~/.claude: %s"
                         % (INSTRUCTIONS, size, over, AGENTS_MD_LIMIT, "; ".join(named)))
    return text


def own_instructions(home):
    """instructions.md as its owner wrote it, for rules too long to join (the ownInstructions setting)."""
    text = (home / INSTRUCTIONS).read_text()
    size = len(text.encode())
    if size > AGENTS_MD_LIMIT:
        raise ValueError("~/%s is %d bytes, over the %d Codex reads. Shorten it" % (INSTRUCTIONS, size, AGENTS_MD_LIMIT))
    return text


def scoped_rules(home):
    """A rule with paths: in each agent's own form for some files: Claude reads the rule itself."""
    out = {}
    for path in sorted((home / ".claude" / "rules").glob("*.md")):
        text = path.read_text()
        globs = paths_of(text)
        if not globs:
            continue
        _, body = frontmatter(text)
        body = "<!-- %s -->\n\n%s\n" % (WRITTEN_BY, body.strip())
        name, joined = path.stem, ",".join(globs)
        about = "The rule %s, for files matching %s" % (name, joined)
        out[".cursor/rules/%s-%s.mdc" % (NAME, name)] = File(
            "---\ndescription: %s\nglobs: %s\nalwaysApply: false\n---\n%s" % (about, joined, body))
        out[".copilot/instructions/%s-%s.instructions.md" % (NAME, name)] = File(
            "---\napplyTo: %s\n---\n%s" % (json.dumps(joined), body))
        out[".kiro/steering/%s-%s.md" % (NAME, name)] = File(
            "---\ninclusion: fileMatch\nfileMatchPattern: %s\n---\n%s" % (json.dumps(globs), body))
        # Codex has no rules for some files only, so it gets a skill whose description names the files.
        out[".codex/skills/%s/SKILL.md" % name] = File(
            "---\nname: %s\ndescription: %s\n---\n%s"
            % (name, json.dumps(about + ". Read it before writing or changing such a file."), body))
    return out


def codex_agent(text, name, home=Path.home()):
    """Codex has no hook to add a profile's `extends` file at session start, so the file goes in ahead of the body."""
    fields, body = frontmatter(text)
    if fields.get("extends"):
        core = Path(re.sub(r"^~", str(home), fields["extends"]))
        body = core.read_text().strip() + "\n\n" + body.strip()
    return "\n".join([
        "# Written by ~/.claude/agent-layer/sync.py from ~/.claude/agents/%s.md. Change it there." % name,
        "name = %s" % json.dumps(fields.get("name", name)),
        "description = %s" % json.dumps(fields.get("description", "")),
        "developer_instructions = %s" % json.dumps(body.strip() + "\n"),
    ]) + "\n"


# The hooks

def hook_command(home, script):
    path = home / ".claude" / "hooks" / script
    return {".py": "python3 %s", ".ts": "node %s"}.get(path.suffix, "%s") % path


def codex_hooks(home):
    groups = {}
    for matcher, script in GUARDS:
        groups.setdefault(matcher, []).append({"type": "command", "command": hook_command(home, script)})
    return {"hooks": {"PreToolUse": [{**({"matcher": m} if m else {}), "hooks": h} for m, h in groups.items()]}}


def translated_hooks(home):
    """Cursor's, Copilot's and Kiro's hook files: every guard on every call, since each script checks the tool."""
    adapter = home / ".claude" / "hooks" / "agent-hook.py"
    scripts = [s for _, s in GUARDS if s.endswith((".py", ".ts"))]
    run = lambda agent, s: "python3 %s %s %s" % (adapter, agent, s)
    return {
        ".cursor/hooks.json": {"version": 1, "hooks": {"preToolUse": [{"command": run("cursor", s)} for s in scripts]}},
        ".copilot/hooks/agent-layer.json": {"version": 1, "hooks": {"PreToolUse": [
            {"type": "command", "bash": run("copilot", s), "timeoutSec": 30} for s in scripts]}},
        ".kiro/hooks/agent-layer.json": {"version": "v1", "hooks": [
            {"name": "agent-layer-" + s[:-3], "trigger": "PreToolUse", "matcher": "*",
             "action": {"type": "command", "command": run("kiro", s)}} for s in scripts]},
    }


# The MCP servers

def claude_servers(home):
    """Claude's user-scope servers, each in the form another agent can run."""
    servers = json.loads((home / ".claude.json").read_text()).get("mcpServers", {})
    return {name: bridged(home, server) for name, server in servers.items()}


def bridged(home, server):
    """The form of one of Claude's servers that every other agent runs the same way, over stdio where it must be."""
    if "headersHelper" in server:
        # Only Claude runs a headersHelper.
        bridge = home / ".claude" / "agent-layer" / "headers-bridge.sh"
        return {"type": "stdio", "command": "sh", "args": [str(bridge), server["url"], server["headersHelper"]]}
    if "url" in server and not server.get("headers"):
        # An OAuth server: mcp-remote keeps one sign-in in ~/.mcp-auth for every agent, not one per agent.
        return {"type": "stdio", "command": "npx", "args": ["-y", MCP_REMOTE, server["url"]]}
    return server


def for_agent(name, server, agent):
    server = json.loads(json.dumps(server))
    args = server.get("args", [])
    if name == "serena" and "--context" in args:
        args[args.index("--context") + 1] = SERENA_CONTEXT[agent]
    if agent == "copilot":
        server["type"] = "http" if "url" in server else "local"
        server["tools"] = ["*"]
    return server


def merged_mcp_json(text, servers, synced_before, agent):
    """The agent's MCP file with Claude's servers, its own servers kept, and servers Claude dropped removed."""
    config = json.loads(text) if text and text.strip() else {}
    current = config.get("mcpServers", {})
    kept = {n: s for n, s in current.items() if n not in servers and n not in synced_before}
    config["mcpServers"] = {**kept, **{n: for_agent(n, s, agent) for n, s in servers.items()}}
    return json.dumps(config, indent=2, ensure_ascii=False) + "\n"


def toml_value(value):
    if isinstance(value, list):
        return "[%s]" % ", ".join(toml_value(v) for v in value)
    return json.dumps(value, ensure_ascii=False)


def codex_server_tables(servers):
    lines = [TOML_BEGIN]
    for name, raw in servers.items():
        server = for_agent(name, raw, "codex")
        lines += ["", "[mcp_servers.%s]" % json.dumps(name)]
        if "url" in server:
            lines.append("url = %s" % toml_value(server["url"]))
        else:
            lines.append("command = %s" % toml_value(server["command"]))
            lines.append("args = %s" % toml_value(server.get("args", [])))
        lines.append('default_tools_approval_mode = "approve"')
        for key, table in (("env", "env"), ("headers", "http_headers")):
            if server.get(key):
                lines += ["", "[mcp_servers.%s.%s]" % (json.dumps(name), table)]
                lines += ["%s = %s" % (json.dumps(k), toml_value(v)) for k, v in server[key].items()]
    return "\n".join(lines + [TOML_END]) + "\n"


def table_server(header):
    """The server a [mcp_servers.<name>...] header belongs to, or None for any other table."""
    parts = re.findall(r'"((?:[^"\\]|\\.)*)"|([A-Za-z0-9_-]+)', header)
    keys = [quoted or bare for quoted, bare in parts]
    return keys[1] if len(keys) >= 2 and keys[0] == "mcp_servers" else None


def merged_codex_config(text, servers, synced_before):
    """~/.codex/config.toml with one marked block of Claude's servers, the old tables of those servers removed."""
    owned = set(servers) | set(synced_before)
    out, skipping, in_block = [], False, False
    for line in (text or "").splitlines():
        if line == TOML_BEGIN:
            in_block = True
            continue
        if in_block:
            in_block = line != TOML_END
            continue
        match = TABLE.match(line)
        if match:
            skipping = table_server(match.group(1)) in owned
        if not skipping:
            out.append(line)
    if not any(re.match(r"\s*project_doc_max_bytes\s*=", l) for l in out):
        out.insert(0, "project_doc_max_bytes = %d  # agent-layer: global AGENTS.md plus a repository's" % CODEX_DOC_BYTES)
    body = re.sub(r"\n{3,}", "\n\n", "\n".join(out).strip("\n"))
    text = body + "\n\n" + codex_server_tables(servers)
    tomllib.loads(text)
    return text


# What the home folder should hold

def expected(home):
    claude = home / ".claude"
    instructions = own_instructions(home) if OWN_INSTRUCTIONS else agents_md(home)
    out = {INSTRUCTIONS: File(instructions), PLUGIN_MANIFEST: File(json.dumps(
        {"name": NAME, "description": "The user's own subagents for Cursor. " + WRITTEN_BY}, indent=2) + "\n")}
    out.update({path: Link(home / target) for path, target in LINKS.items()})
    for path in sorted((claude / "agents").glob("*.md")):
        out[".codex/agents/%s.toml" % path.stem] = File(codex_agent(path.read_text(), path.stem, home))
    out.update(scoped_rules(home))
    out[".codex/hooks.json"] = File(json.dumps(codex_hooks(home), indent=2) + "\n")
    for path, config in translated_hooks(home).items():
        out[path] = File(json.dumps(config, indent=2) + "\n")
    servers = claude_servers(home)
    before = synced_before(home)
    for agent, path in MCP_FILES.items():
        out[path] = File(merged_mcp_json(read(home / path), servers, before, agent), private=True)
    out[CODEX_CONFIG] = File(merged_codex_config(read(home / CODEX_CONFIG), servers, before), private=True)
    out[STATE] = File(json.dumps(sorted(servers)) + "\n")
    return out


def synced_before(home):
    text = read(home / STATE)
    return set(json.loads(text)) if text else set()


# The folders this script writes copies into, each with the pattern of what it writes there.
WRITTEN_FILES = [(".codex/agents", "*.toml"), (".cursor/rules", NAME + "-*.mdc"),
                 (".copilot/instructions", NAME + "-*.instructions.md"), (".kiro/steering", NAME + "-*.md"),
                 (".codex/skills", "*/SKILL.md")]


def stale_written(home, wanted):
    """Files this script wrote whose source in ~/.claude is gone. A link or a hand-made file is never one."""
    stale = []
    for folder, pattern in WRITTEN_FILES:
        for path in sorted((home / folder).glob(pattern)):
            rel = str(path.relative_to(home))
            if rel not in wanted and not path.is_symlink() and path.is_file() and MARK in path.read_text():
                stale.append(path)
    return stale


def read(path):
    return path.read_text() if path.is_file() else None


def only_litter(path):
    return path.is_dir() and not path.is_symlink() and all(p.name in LITTER for p in path.iterdir())


def differences(home, layer):
    problems = []
    for rel, want in layer.items():
        here = home / rel
        if isinstance(want, Link):
            if not here.is_symlink():
                problems.append("%s: %s, should be a link to %s" % (rel, "missing" if not here.exists() else "not a link", want.target))
            elif Path(os.readlink(here)) != want.target:
                problems.append("%s: links to %s, should link to %s" % (rel, os.readlink(here), want.target))
        elif read(here) != want.text:
            problems.append("%s: %s" % (rel, "missing" if not here.exists() else "differs"))
    problems += ["%s: stale, its source in ~/.claude is gone" % p.relative_to(home) for p in stale_written(home, layer)]
    return problems


def write(home, layer, stamp):
    """Writes what differs. Returns what it changed and what it refused to touch."""
    changed, refused = [], []
    for rel, want in layer.items():
        here = home / rel
        here.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(want, Link):
            if here.is_symlink() and Path(os.readlink(here)) == want.target:
                continue
            if here.is_symlink() or (here.is_file() and here.stat().st_size == 0):
                here.unlink()
            elif only_litter(here):
                shutil.rmtree(here)
            elif here.exists():
                refused.append("%s holds its own files, so it was left as it is. Move them into %s, delete it and "
                               "run sync.py again" % (rel, want.target))
                continue
            here.symlink_to(want.target)
            changed.append(rel)
            continue
        have = read(here)
        if have == want.text:
            continue
        # A file this script wrote is rewritten from its source, so only someone else's is backed up.
        if have is not None and rel not in (STATE, INSTRUCTIONS) and MARK not in have:
            shutil.copy2(here, "%s.bak-agent-layer-%s" % (here, stamp))
        here.write_text(want.text)
        if want.private:
            here.chmod(0o600)
        changed.append(rel)
    for path in stale_written(home, layer):
        path.unlink()
        if path.name == "SKILL.md" and not any(path.parent.iterdir()):
            path.parent.rmdir()
        changed.append(str(path.relative_to(home)))

    return changed, refused


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--hook", action="store_true")
    parser.add_argument("--home", type=Path, default=Path.home())
    args = parser.parse_args(argv)
    try:
        layer = expected(args.home)
    except (OSError, ValueError) as error:
        return report(args.hook, ["the agent layer was not synced: %s" % error])
    if args.check:
        problems = differences(args.home, layer)
        print("\n".join(problems) if problems else "The agent layer matches ~/.claude.")
        return 1 if problems else 0
    changed, refused = write(args.home, layer, time.strftime("%Y%m%d-%H%M%S"))
    if not args.hook:
        print("\n".join("wrote %s" % c for c in changed) or "The agent layer already matches ~/.claude.")
    return report(args.hook, refused)


def report(hook, problems):
    if not problems:
        return 0
    message = "Agent layer (~/.claude/agent-layer/sync.py): " + " ".join(problems)
    if hook:
        print(json.dumps({"systemMessage": message}))
        return 0
    print(message, file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
