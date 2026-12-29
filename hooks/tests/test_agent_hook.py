"""Tests for agent-hook.py, which runs a hook for Cursor, Copilot or Kiro."""
import importlib.util
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent.parent / "agent-hook.py"
spec = importlib.util.spec_from_file_location("agent_hook", HOOK)
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)


def shell(command, **rest):
    return {"tool_name": "Shell", "tool_input": {"command": command}, "cwd": "/work", **rest}


def run(agent, script, payload):
    done = subprocess.run([sys.executable, str(HOOK), agent, script], input=json.dumps(payload), capture_output=True, text=True,
                          env={**os.environ, "SKIPPY_CONFIG": os.devnull})
    return done.returncode, done.stdout


class CursorFolder(unittest.TestCase):
    def test_an_empty_cwd_is_the_workspace_cursor_opened(self):
        call = adapter.claude_call(shell("cat README.md", cwd="", workspace_roots=["/work/repo"]))
        self.assertEqual(call["cwd"], "/work/repo")

    def test_a_given_cwd_wins_over_the_workspace(self):
        call = adapter.claude_call(shell("ls", cwd="/work/repo/sub", workspace_roots=["/work/repo"]))
        self.assertEqual(call["cwd"], "/work/repo/sub")


class Refusals(unittest.TestCase):
    def test_a_typescript_hook_refuses_in_the_agents_own_format(self):
        code, out = run("cursor", "run.ts", shell("git push --no-verify"))
        self.assertEqual((code, json.loads(out)["permission"]), (0, "deny"))

    def test_copilot_reads_a_refusal_from_the_exit_code_too(self):
        self.assertEqual(run("copilot", "run.ts", shell("git push --no-verify"))[0], 2)

    def test_a_call_no_hook_refuses_gets_no_answer(self):
        self.assertEqual(run("cursor", "run.ts", shell("git status")), (0, ""))

    def test_a_script_outside_the_hooks_folder_does_not_run(self):
        self.assertEqual(run("cursor", "../hooks/run.ts", shell("git push --no-verify")), (0, ""))


if __name__ == "__main__":
    unittest.main()
