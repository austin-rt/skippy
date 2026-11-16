import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent.parent / "hooks" / "context-handoff.py"


def usage_line(tokens):
    return json.dumps({"message": {"usage": {"input_tokens": tokens}}}) + "\n"


class ContextHandoff(unittest.TestCase):
    def setUp(self):
        self.base = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.base)
        self.root = self.base / "work"
        self.root.mkdir()
        (self.root / ".agent-workspace").write_text("")
        self.tmp = self.base / "tmp"
        self.tmp.mkdir()
        self.scratch = self.base / "scratch"
        self.scratch.mkdir()
        self.handoff = self.scratch / "task-handoff.md"
        self.transcript = self.base / "session.jsonl"
        self.transcript.write_text(usage_line(500000))

    def run_event(self, event, cwd=None, **extra):
        payload = {"hook_event_name": event, "session_id": "s1", "cwd": str(cwd or self.root),
                   "transcript_path": str(self.transcript), "scratchpad_dir": str(self.scratch), **extra}
        done = subprocess.run([sys.executable, str(HOOK)], input=json.dumps(payload), capture_output=True, text=True,
                              env={**os.environ, "TMPDIR": str(self.tmp)})
        out = json.loads(done.stdout)["hookSpecificOutput"] if done.stdout.strip() else {}
        return done.returncode, out

    def compact(self, trigger="auto", **kw):
        return self.run_event("PreCompact", trigger=trigger, **kw)[0]

    def tool(self, **kw):
        return self.run_event("PreToolUse", tool_name="Bash", **kw)[1]

    def test_an_auto_compaction_waits_for_the_handoff(self):
        self.assertEqual(self.compact(), 2)

    def test_a_written_handoff_releases_the_compaction_and_leaves_disk(self):
        self.compact()
        self.handoff.write_text("TASK HANDOFF: x")
        self.assertEqual(self.compact(), 0)
        self.assertFalse(self.handoff.exists())

    def test_a_manual_compaction_is_not_held(self):
        self.assertEqual(self.compact(trigger="manual"), 0)

    def test_the_compaction_goes_ahead_after_the_last_hold(self):
        for _ in range(8):
            self.assertEqual(self.compact(), 2)
        self.assertEqual(self.compact(), 0)

    def test_a_compaction_from_an_earlier_cycle_starts_the_holds_again(self):
        for _ in range(8):
            self.compact()
        with self.transcript.open("a") as f:
            f.write(json.dumps({"subtype": "compact_boundary"}) + "\n")
        self.assertEqual(self.compact(), 2)

    def test_a_subagent_compacting_is_not_held(self):
        sub = self.base / "session" / "subagents" / "agent-1.jsonl"
        sub.parent.mkdir(parents=True)
        sub.write_text(usage_line(900000))
        self.assertEqual(self.compact(), 0)

    def test_a_held_compaction_asks_once_for_the_handoff_with_the_plugin_skill(self):
        self.compact()
        first = self.tool()
        self.assertEqual(first["permissionDecision"], "deny")
        self.assertIn("skippy:compaction-handoff", first["permissionDecisionReason"])
        self.assertIn(str(self.handoff), first["permissionDecisionReason"])
        self.assertEqual(self.tool(), {})

    def test_at_the_end_of_a_turn_the_ask_is_context(self):
        self.compact()
        self.assertIn("skippy:compaction-handoff", self.run_event("Stop")[1]["additionalContext"])

    def test_with_no_compaction_waiting_nothing_is_asked(self):
        self.assertEqual(self.tool(), {})

    def test_the_handoff_comes_back_after_the_compaction_without_repository_rules(self):
        self.compact()
        self.handoff.write_text("TASK HANDOFF: x")
        self.compact()
        context = self.run_event("SessionStart", source="compact")[1]["additionalContext"]
        self.assertTrue(context.endswith("TASK HANDOFF: x"))
        self.assertIn("Rules from a repository's own AGENTS.md are not carried over", context)
        self.assertEqual(self.run_event("SessionStart", source="compact")[1], {})

    def test_a_compaction_that_was_not_released_keeps_the_hold_and_its_ask(self):
        self.compact()
        self.run_event("SessionStart", source="compact")
        self.assertEqual(self.tool()["permissionDecision"], "deny")

    def test_the_end_of_a_session_removes_the_handoff(self):
        self.compact()
        self.handoff.write_text("draft")
        self.run_event("SessionEnd")
        self.assertFalse(self.handoff.exists())
        self.assertEqual(list((self.tmp / "skippy-context-handoff").iterdir()), [])

    def test_a_subagent_call_gets_no_ask(self):
        self.compact()
        self.assertEqual(self.tool(agent_id="a1"), {})

    def test_outside_a_workspace_it_gives_no_decision(self):
        outside = self.base / "elsewhere"
        outside.mkdir()
        self.assertEqual(self.compact(cwd=outside), 0)

    def test_a_codex_compaction_is_not_held(self):
        self.assertEqual(self.compact(turn_id="t1"), 0)


if __name__ == "__main__":
    unittest.main()
