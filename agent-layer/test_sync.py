"""Tests for sync.py against a made-up home folder. Run: cd ~/.claude/agent-layer && python3 -m unittest"""
import contextlib
import io
import json
import os
import stat
import tempfile
import tomllib
import unittest
from unittest import mock
from pathlib import Path

import sync

SERENA = {"type": "stdio", "command": "serena", "args": ["start-mcp-server", "--context", "claude.yml"]}
GITHUB = {"type": "http", "url": "https://example.test/mcp", "headers": {"Authorization": "Bearer t"}}
STRIPE = {"type": "http", "url": "https://stripe.test/", "headersHelper": "~/h.sh"}
VERCEL = {"type": "http", "url": "https://vercel.test/mcp"}


class Home(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.put(".claude/CLAUDE.md", "# Method\n")
        self.put(".claude/rules/b-style.md", "# Style\n")
        self.put(".claude/rules/a-context.md", "# Context\n")
        self.put(sync.AGENTS_HOME + "/locate.md", "---\nname: locate\ndescription: >-\n  Finds\n  things\nmodel: haiku\n---\nBody.\n")
        (self.home / ".claude/agents").symlink_to(self.home / sync.AGENTS_HOME)
        self.servers({"serena": SERENA, "github": GITHUB})

    def tearDown(self):
        self.tmp.cleanup()

    def put(self, rel, text):
        path = self.home / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path

    def servers(self, servers):
        self.put(".claude.json", json.dumps({"mcpServers": servers}))

    def sync(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = sync.main(["--home", str(self.home), *args])
        return code, out.getvalue()


class Instructions(Home):
    def test_claude_md_comes_first_then_the_rules_by_name(self):
        text = sync.agents_md(self.home)
        self.assertLess(text.index("# Method"), text.index("# Context"))
        self.assertLess(text.index("# Context"), text.index("# Style"))

    def test_a_rule_for_some_paths_only_stays_out(self):
        self.put(".claude/rules/c-tests.md", "---\npaths:\n  - '**/*.test.ts'\n---\n# Tests only\n")
        self.assertNotIn("# Tests only", sync.agents_md(self.home))

    def test_cursor_applies_it_to_every_workspace(self):
        fields, _ = sync.frontmatter(sync.agents_md(self.home))
        self.assertEqual(fields["alwaysApply"], "true")

    def test_a_file_longer_than_codex_reads_is_refused(self):
        self.put(".claude/CLAUDE.md", "x" * sync.AGENTS_MD_LIMIT)
        with self.assertRaises(ValueError):
            sync.agents_md(self.home)

    def test_an_overflow_names_the_sections_to_move_largest_first(self):
        self.put(".claude/CLAUDE.md", "# Method\n\n## Small\nyy\n\n## Big\n" + "x" * sync.AGENTS_MD_LIMIT + "\n")
        with self.assertRaises(ValueError) as raised:
            sync.agents_md(self.home)
        self.assertIn("CLAUDE.md, ## Big", str(raised.exception))
        self.assertNotIn("## Small", str(raised.exception))

    def test_a_codex_agent_carries_the_folded_description_and_the_body(self):
        agent = tomllib.loads(sync.codex_agent((self.home / ".claude/agents/locate.md").read_text(), "locate"))
        self.assertEqual(agent, {"name": "locate", "description": "Finds things", "developer_instructions": "Body.\n"})

    def test_a_codex_agent_carries_the_file_its_profile_extends_ahead_of_its_body(self):
        self.put(".claude/roles/core.md", "# Core\n")
        text = "---\nname: spike\ndescription: d\nextends: ~/.claude/roles/core.md\n---\n# Spike\n"
        agent = tomllib.loads(sync.codex_agent(text, "spike", self.home))
        self.assertEqual(agent["developer_instructions"], "# Core\n\n# Spike\n")


class ScopedRules(Home):
    SCOPED = "---\npaths:\n  - \"**/*.test.ts\"\n  - '**/e2e/**'\n---\n# Tests only\n"

    def setUp(self):
        super().setUp()
        self.put(".claude/rules/c-tests.md", self.SCOPED)
        self.layer = sync.expected(self.home)

    def fields(self, rel):
        return sync.frontmatter(self.layer[rel].text)

    def test_cursor_attaches_it_to_the_matching_files(self):
        fields, body = self.fields(".cursor/rules/personal-c-tests.mdc")
        self.assertEqual((fields["globs"], fields["alwaysApply"]), ("**/*.test.ts,**/e2e/**", "false"))
        self.assertIn("# Tests only", body)

    def test_copilot_applies_it_to_the_matching_files(self):
        fields, body = self.fields(".copilot/instructions/personal-c-tests.instructions.md")
        self.assertEqual(fields["applyTo"], "**/*.test.ts,**/e2e/**")
        self.assertIn("# Tests only", body)

    def test_kiro_includes_it_on_a_file_match(self):
        fields, body = self.fields(".kiro/steering/personal-c-tests.md")
        self.assertEqual((fields["inclusion"], json.loads(fields["fileMatchPattern"])),
                         ("fileMatch", ["**/*.test.ts", "**/e2e/**"]))
        self.assertIn("# Tests only", body)

    def test_codex_gets_it_as_a_skill_named_for_the_files(self):
        fields, body = self.fields(".codex/skills/c-tests/SKILL.md")
        self.assertEqual(fields["name"], "c-tests")
        self.assertIn("**/e2e/**", fields["description"])
        self.assertIn("# Tests only", body)

    def test_a_rule_for_every_path_gets_no_scoped_copy(self):
        self.assertFalse([rel for rel in self.layer if "a-context" in rel])

    def test_a_copy_whose_rule_is_gone_is_removed_and_a_handmade_one_stays(self):
        self.sync()
        mine = self.put(".cursor/rules/personal-mine.mdc", "---\nalwaysApply: true\n---\nMine.\n")
        (self.home / ".claude/rules/c-tests.md").unlink()
        self.sync()
        for rel in (".cursor/rules/personal-c-tests.mdc", ".copilot/instructions/personal-c-tests.instructions.md",
                    ".kiro/steering/personal-c-tests.md", ".codex/skills/c-tests"):
            self.assertFalse((self.home / rel).exists(), rel)
        self.assertTrue(mine.exists())


class Links(Home):
    def test_a_folder_holding_only_litter_becomes_the_link(self):
        self.put(".cursor/plugins/local/.DS_Store", "")
        self.sync()
        self.assertEqual(Path(os.readlink(self.home / ".cursor/plugins/local")), self.home / sync.CURSOR_PLUGINS)

    def test_a_folder_with_its_own_files_is_left_alone_and_reported(self):
        self.put(".kiro/skills/mine/SKILL.md", "mine")
        code, _ = self.sync()
        self.assertEqual(code, 1)
        self.assertTrue((self.home / ".kiro/skills/mine/SKILL.md").is_file())


class Servers(Home):
    def test_serena_gets_each_agents_own_context(self):
        for agent, context in sync.SERENA_CONTEXT.items():
            args = sync.for_agent("serena", SERENA, agent)["args"]
            self.assertEqual(args[args.index("--context") + 1], context)
        self.assertEqual(SERENA["args"][2], "claude.yml")

    def test_copilot_names_local_and_remote_servers_its_own_way(self):
        self.assertEqual(sync.for_agent("serena", SERENA, "copilot")["type"], "local")
        self.assertEqual(sync.for_agent("github", GITHUB, "copilot")["type"], "http")
        self.assertEqual(sync.for_agent("github", GITHUB, "cursor")["type"], "http")

    def test_a_headers_helper_server_runs_through_the_bridge(self):
        server = sync.bridged(self.home, STRIPE)
        self.assertEqual(server["args"][1:], [STRIPE["url"], STRIPE["headersHelper"]])
        self.assertTrue(server["args"][0].endswith("headers-bridge.sh"))

    def test_an_oauth_server_shares_one_mcp_remote_sign_in(self):
        self.assertEqual(sync.bridged(self.home, VERCEL)["args"], ["-y", sync.MCP_REMOTE, VERCEL["url"]])

    def test_a_server_with_its_own_headers_is_left_as_it_is(self):
        self.assertEqual(sync.bridged(self.home, GITHUB), GITHUB)

    def test_the_agents_own_servers_stay_and_one_claude_dropped_goes(self):
        mine = {"command": "neon"}
        text = json.dumps({"mcpServers": {"neon": mine, "old": {"command": "old"}}, "other": 1})
        merged = json.loads(sync.merged_mcp_json(text, {"github": GITHUB}, {"old"}, "cursor"))
        self.assertEqual(merged, {"mcpServers": {"neon": mine, "github": GITHUB}, "other": 1})

    def test_mcp_files_are_readable_only_by_their_owner(self):
        self.sync()
        mode = stat.S_IMODE((self.home / sync.MCP_FILES["cursor"]).stat().st_mode)
        self.assertEqual(mode, 0o600)


CODEX = """model = "x"

[mcp_servers.github]
url = "https://old.test"

[mcp_servers.github.http_headers]
"Authorization" = "old"

[projects."/work"]
trust_level = "trusted"

[mcp_servers.mine]
command = "mine"
"""


class CodexConfig(Home):
    def merged(self, text=CODEX, servers=None, before=()):
        return sync.merged_codex_config(text, servers or {"github": GITHUB}, set(before))

    def test_old_tables_of_synced_servers_go_and_everything_else_stays(self):
        config = tomllib.loads(self.merged())
        self.assertEqual(config["mcp_servers"]["github"]["url"], GITHUB["url"])
        self.assertEqual(config["mcp_servers"]["github"]["http_headers"], GITHUB["headers"])
        self.assertEqual(config["mcp_servers"]["mine"], {"command": "mine"})
        self.assertEqual(config["projects"]["/work"], {"trust_level": "trusted"})
        self.assertEqual(config["model"], "x")

    def test_a_server_claude_dropped_leaves_codex_too(self):
        config = tomllib.loads(self.merged(servers={"serena": SERENA}, before={"github"}))
        self.assertNotIn("github", config["mcp_servers"])

    def test_the_doc_limit_is_raised_unless_already_set(self):
        self.assertEqual(tomllib.loads(self.merged())["project_doc_max_bytes"], sync.CODEX_DOC_BYTES)
        self.assertEqual(tomllib.loads(self.merged("project_doc_max_bytes = 1\n"))["project_doc_max_bytes"], 1)

    def test_syncing_twice_changes_nothing(self):
        once = self.merged()
        self.assertEqual(self.merged(once, before={"github"}), once)


class OwnInstructions(Home):
    def setUp(self):
        super().setUp()
        self.put(sync.INSTRUCTIONS, "# Mine\n")
        own = mock.patch.object(sync, "OWN_INSTRUCTIONS", True)
        own.start()
        self.addCleanup(own.stop)

    def test_a_hand_written_file_stays_as_it_is(self):
        self.sync()
        self.assertEqual((self.home / sync.INSTRUCTIONS).read_text(), "# Mine\n")

    def test_one_longer_than_codex_reads_is_refused(self):
        self.put(sync.INSTRUCTIONS, "x" * (sync.AGENTS_MD_LIMIT + 1))
        self.assertEqual(self.sync("--check")[0], 1)


class Hooks(Home):
    def test_a_typescript_guard_runs_with_node(self):
        with mock.patch.object(sync, "GUARDS", [("Bash", "run.ts")]):
            hook = sync.codex_hooks(self.home)["hooks"]["PreToolUse"][0]["hooks"][0]
        self.assertEqual(hook["command"], "node %s/.claude/hooks/run.ts" % self.home)

    def test_the_other_agents_run_a_typescript_guard_through_the_adapter(self):
        with mock.patch.object(sync, "GUARDS", [("Bash", "run.ts")]):
            hook = sync.translated_hooks(self.home)[".cursor/hooks.json"]["hooks"]["preToolUse"][0]
        self.assertTrue(hook["command"].endswith("agent-hook.py cursor run.ts"))

    def test_only_codex_runs_a_shell_guard(self):
        with mock.patch.object(sync, "GUARDS", [("Bash", "guard.sh"), ("Bash", "guard.py")]):
            codex, others = json.dumps(sync.codex_hooks(self.home)), sync.translated_hooks(self.home)
        self.assertIn("guard.sh", codex)
        for config in others.values():
            self.assertNotIn("guard.sh", json.dumps(config))

    def test_a_guard_for_every_tool_has_no_matcher(self):
        with mock.patch.object(sync, "GUARDS", [("", "every-tool.py")]):
            groups = sync.codex_hooks(self.home)["hooks"]["PreToolUse"]
        every = [g for g in groups if any("every-tool" in h["command"] for h in g["hooks"])]
        self.assertEqual(len(every), 1)
        self.assertNotIn("matcher", every[0])


class Runs(Home):
    def test_check_fails_until_a_sync_and_passes_after(self):
        self.assertEqual(self.sync("--check")[0], 1)
        self.sync()
        self.assertEqual(self.sync("--check")[0], 0)

    def test_a_changed_file_is_backed_up_first(self):
        self.put(".cursor/mcp.json", '{"mcpServers": {}}')
        self.sync()
        backups = list((self.home / ".cursor").glob("mcp.json.bak-agent-layer-*"))
        self.assertEqual([b.read_text() for b in backups], ['{"mcpServers": {}}'])

    def test_a_codex_agent_whose_claude_agent_is_gone_is_removed(self):
        self.sync()
        mine = self.put(".codex/agents/handmade.toml", 'name = "handmade"\n')
        (self.home / sync.AGENTS_HOME / "locate.md").unlink()
        self.sync()
        self.assertFalse((self.home / ".codex/agents/locate.toml").exists())
        self.assertTrue(mine.exists())

    def test_the_session_hook_reports_a_failure_without_failing(self):
        self.put(".claude/CLAUDE.md", "x" * sync.AGENTS_MD_LIMIT)
        code, out = self.sync("--hook")
        self.assertEqual(code, 0)
        self.assertIn("over the", json.loads(out)["systemMessage"])


if __name__ == "__main__":
    unittest.main()
