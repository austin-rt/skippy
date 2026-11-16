import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent.parent / "hooks" / "repo-rules.py"


def run(payload, tmp):
    """The hook's (decision, the context it attaches, stdout) for one event, with its state kept under tmp."""
    done = subprocess.run([sys.executable, str(HOOK)], input=json.dumps(payload), capture_output=True, text=True,
                          check=True, env={**os.environ, "TMPDIR": str(tmp)})
    out = done.stdout.strip()
    answer = json.loads(out)["hookSpecificOutput"] if out.startswith("{") else {}
    return answer.get("permissionDecision"), answer.get("additionalContext") or "", out


class RepoRules(unittest.TestCase):
    def setUp(self):
        self.base = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.base)
        self.root = self.base / "work"
        self.root.mkdir()
        (self.root / ".agent-workspace").write_text("")
        for repo, rules in (("api", "api rule one"), ("web-app", "web-app rule"),
                            ("web-app-native", "native rule"), ("postgres", None)):
            (self.root / repo / ".git").mkdir(parents=True)
            if rules:
                (self.root / repo / "AGENTS.md").write_text(rules)
        (self.root / "plugin").mkdir()
        self.tmp = self.base / "tmp"
        self.tmp.mkdir()

    def call(self, tool, tool_input, session="s1", cwd=None, agent_id=None):
        payload = {"hook_event_name": "PreToolUse", "session_id": session, "tool_name": tool,
                   "tool_input": tool_input, "cwd": str(cwd or self.root)}
        if agent_id:
            payload["agent_id"] = agent_id
        return run(payload, self.tmp)

    def event(self, name, session="s1", **extra):
        return run({"hook_event_name": name, "session_id": session, "cwd": str(self.root), **extra}, self.tmp)

    def read(self, path, **kw):
        return self.call("Read", {"file_path": str(path)}, **kw)

    def test_the_first_call_into_a_repository_is_held_with_its_rules(self):
        decision, reason, _ = self.read(self.root / "api" / "src" / "a.ts")
        self.assertEqual(decision, "deny")
        self.assertIn("--- api/AGENTS.md ---\napi rule one", reason)

    def test_the_next_call_into_the_same_repository_runs(self):
        self.read(self.root / "api" / "a.ts")
        self.assertIsNone(self.read(self.root / "api" / "b.ts")[0])

    def test_a_second_repository_gets_its_own_rules(self):
        self.read(self.root / "api" / "a.ts")
        reason = self.read(self.root / "web-app" / "a.ts")[1]
        self.assertIn("web-app rule", reason)
        self.assertNotIn("api rule one", reason)

    def test_a_repository_without_a_rules_file_runs(self):
        self.assertIsNone(self.read(self.root / "postgres" / "x.sql")[0])

    def test_claude_md_stands_in_when_a_repository_has_no_agents_md(self):
        (self.root / "postgres" / "CLAUDE.md").write_text("postgres rule")
        self.assertIn("--- postgres/CLAUDE.md ---\npostgres rule", self.read(self.root / "postgres" / "x.sql")[1])

    def test_a_repository_without_rules_beside_one_with_rules_gives_only_those(self):
        reason = self.call("Bash", {"command": "ls postgres api"})[1]
        self.assertIn("api rule one", reason)
        self.assertNotIn("postgres/", reason)

    def test_a_workspace_folder_that_is_not_a_clone_belongs_to_no_repository(self):
        (self.root / "plugin" / "AGENTS.md").write_text("plugin rule")
        self.assertIsNone(self.read(self.root / "plugin" / "hooks.json")[0])

    def test_a_bash_word_naming_a_repository_touches_it(self):
        self.assertIn("api rule one", self.call("Bash", {"command": "git -C api status"})[1])

    def test_a_repository_named_inside_a_quoted_message_is_not_touched(self):
        self.assertIsNone(self.call("Bash", {"command": "git commit -m 'fix api login'"})[0])

    def test_a_session_folder_inside_a_repository_touches_it(self):
        self.assertEqual(self.call("Bash", {"command": "ls"}, cwd=self.root / "api")[0], "deny")

    def test_a_glob_pattern_touches_the_repository_it_names(self):
        self.assertEqual(self.call("Glob", {"pattern": "api/**/*.ts"})[0], "deny")

    def test_a_grep_pattern_is_text_not_a_path(self):
        self.assertIsNone(self.call("Grep", {"pattern": "api/handler"})[0])

    def test_text_in_a_field_that_is_not_a_path_is_not_a_touch(self):
        self.assertIsNone(self.call("Write", {"file_path": str(self.root / "plugin" / "x.md"),
                                              "content": str(self.root / "api" / "a.ts")})[0])

    def test_a_codebase_memory_project_name_maps_to_the_longest_matching_repository(self):
        project = str(self.root).strip("/").replace("/", "-") + "-web-app-native"
        reason = self.call("mcp__codebase-memory__search_code", {"project": project, "pattern": "x"})[1]
        self.assertIn("native rule", reason)
        self.assertNotIn("web-app rule", reason)

    def test_a_serena_call_touches_the_repository_serena_was_pointed_at(self):
        self.call("mcp__serena__activate_project", {"project": str(self.root / "api")})
        self.call("Bash", {"command": "ls"})
        self.read(self.root / "web-app" / "a.ts")
        self.assertIsNone(self.call("mcp__serena__find_symbol", {"name_path": "x"})[0])
        self.event("SessionStart", source="compact")
        self.assertIn("api rule one", self.call("mcp__serena__find_symbol", {"name_path": "x"})[1])

    def test_a_serena_call_before_any_project_touches_nothing(self):
        self.assertIsNone(self.call("mcp__serena__find_symbol", {"name_path": "x"})[0])

    def test_a_worktree_outside_the_workspace_counts_as_its_repository(self):
        worktree = self.base / "cache" / "api-12"
        worktree.mkdir(parents=True)
        (worktree / ".git").write_text("gitdir: %s/api/.git/worktrees/api-12\n" % self.root)
        self.assertIn("api rule one", self.read(worktree / "src" / "a.ts")[1])

    def test_rules_it_cannot_read_hold_every_call_into_that_repository(self):
        (self.root / "api" / "AGENTS.md").write_bytes(b"\xff\xfe\xfa")
        first, reason, _ = self.read(self.root / "api" / "a.ts")
        self.assertIn("could not read the rules of api", reason)
        self.assertEqual(self.read(self.root / "api" / "a.ts")[0], "deny")

    def test_rules_it_can_read_still_arrive_beside_a_repository_it_cannot_read(self):
        (self.root / "postgres" / "AGENTS.md").write_bytes(b"\xff\xfe\xfa")
        context = self.call("Bash", {"command": "ls postgres api"})[1]
        self.assertIn("could not read the rules of postgres", context)
        self.assertIn("api rule one", context)

    def test_the_way_to_the_rest_of_long_rules_comes_before_them(self):
        (self.root / "api" / "AGENTS.md").write_text("x" * 12000)
        self.assertTrue(self.read(self.root / "api" / "a.ts")[1].startswith("If this context is cut off"))

    def test_before_a_compaction_it_asks_the_summary_to_drop_the_rules_it_gave(self):
        self.read(self.root / "api" / "a.ts")
        self.read(self.root / "web-app" / "a.ts")
        self.assertIn("out of the summary: api, web-app.", self.event("PreCompact", trigger="auto")[2])

    def test_before_a_compaction_with_nothing_given_it_says_nothing(self):
        self.assertEqual(self.event("PreCompact", trigger="auto")[2], "")

    def test_after_a_compaction_the_next_call_gets_the_rules_again(self):
        self.read(self.root / "api" / "a.ts")
        self.event("SessionStart", source="compact")
        self.assertEqual(self.read(self.root / "api" / "a.ts")[0], "deny")

    def test_a_session_start_that_is_not_a_compaction_keeps_what_was_given(self):
        self.read(self.root / "api" / "a.ts")
        self.event("SessionStart", source="resume")
        self.assertIsNone(self.read(self.root / "api" / "a.ts")[0])

    def test_a_subagent_gets_the_rules_its_parent_already_had(self):
        self.read(self.root / "api" / "a.ts")
        self.assertEqual(self.read(self.root / "api" / "a.ts", agent_id="a1")[0], "deny")

    def test_the_end_of_a_session_removes_its_record(self):
        self.read(self.root / "api" / "a.ts")
        self.read(self.root / "api" / "a.ts", agent_id="a1")
        self.event("SessionEnd")
        self.assertEqual(list((self.tmp / "skippy-repo-rules").iterdir()), [])

    def test_outside_a_workspace_it_gives_no_decision(self):
        outside = self.base / "elsewhere"
        outside.mkdir()
        self.assertIsNone(self.read(self.root / "api" / "a.ts", cwd=outside)[0])

    def test_a_codex_patch_gives_the_rules_of_each_repository_it_changes(self):
        patch = ("*** Begin Patch\n*** Update File: api/src/a.ts\n@@\n-a\n+b\n"
                 "*** Add File: web-app/b.ts\n+c\n*** End Patch\n")
        decision, reason, _ = self.call("apply_patch", {"command": patch})
        self.assertEqual(decision, "deny")
        self.assertIn("api rule one", reason)
        self.assertIn("web-app rule", reason)


if __name__ == "__main__":
    unittest.main()
