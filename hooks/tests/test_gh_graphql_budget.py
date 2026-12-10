import json
import subprocess
import sys
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent.parent / "gh-graphql-budget.py"


def decision(command):
    out = subprocess.run([sys.executable, str(HOOK)], capture_output=True, text=True,
                         input=json.dumps({"tool_name": "Bash", "tool_input": {"command": command}})).stdout.strip()
    return json.loads(out)["hookSpecificOutput"]["permissionDecision"] if out else "allow"


class ItemList(unittest.TestCase):
    def test_a_whole_project_read_is_refused(self):
        self.assertEqual(decision("gh project item-list 1 --owner acme --limit 5000 --format json"), "deny")

    def test_every_limit_spelling_is_read(self):
        for command in ("gh project item-list 5 --owner acme --limit=500", "gh project item-list 5 -L 500",
                        "gh project item-list 5 -L500"):
            self.assertEqual(decision(command), "deny", command)

    def test_a_read_inside_another_shell_or_a_chain_is_refused(self):
        self.assertEqual(decision("cd /tmp && bash -c 'gh project item-list 1 --limit 2000'"), "deny")

    def test_one_page_runs(self):
        self.assertEqual(decision("gh project item-list 5 --owner acme --limit 100"), "allow")

    def test_the_default_limit_runs(self):
        self.assertEqual(decision("gh project item-list 1 --owner acme --format json"), "allow")

    def test_a_filtered_read_runs_at_any_limit(self):
        for command in ("gh project item-list 1 --owner acme --query 'has:priority -status:Released' --limit 500",
                        "gh project item-list 1 --query='status:Done' --limit 5000"):
            self.assertEqual(decision(command), "allow", command)

    def test_other_gh_project_commands_run(self):
        self.assertEqual(decision("gh project field-list 1 --owner acme --limit 500"), "allow")


if __name__ == "__main__":
    unittest.main()
