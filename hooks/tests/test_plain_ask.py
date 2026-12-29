import contextlib
import io
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import plain_ask  # noqa: E402

COMMAND = 'tmux send-keys -t rm-x "/exit" Enter'


def answer(command=COMMAND, description="End this session: send /exit to its own tmux window", why="it closes itself"):
    data = {"tool_name": "Bash", "tool_input": {"command": command, "description": description, "run_in_background": True}}
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        plain_ask.hold(data, why)
    return json.loads(out.getvalue())["hookSpecificOutput"]


class Asks(unittest.TestCase):
    def test_the_prompt_shows_the_description_above_the_command_it_runs(self):
        self.assertEqual(answer()["updatedInput"]["command"],
                         '# End this session: send /exit to its own tmux window\ntmux send-keys -t rm-x "/exit" Enter')

    def test_the_call_keeps_its_other_inputs(self):
        self.assertIs(answer()["updatedInput"]["run_in_background"], True)

    def test_a_description_on_several_lines_stays_one_comment_line(self):
        self.assertEqual(answer(description="End this session:\nsend /exit to its tmux")["updatedInput"]["command"],
                         '# End this session: send /exit to its tmux\n' + COMMAND)

    def test_the_reason_gives_the_description_then_why_it_needs_a_go(self):
        self.assertEqual(answer()["permissionDecisionReason"],
                         "End this session: send /exit to its own tmux window. Needs your go: it closes itself.")


class Refuses(unittest.TestCase):
    def test_a_call_with_no_description(self):
        self.assertEqual(answer(description="")["permissionDecision"], "deny")

    def test_a_description_too_short_to_say_what_it_changes(self):
        self.assertEqual(answer(description="exit the session")["permissionDecision"], "deny")

    def test_a_description_that_only_repeats_the_command(self):
        self.assertEqual(answer(description='tmux send-keys -t rm-x "/exit"')["permissionDecision"], "deny")

    def test_the_refusal_names_why_the_user_is_asked(self):
        self.assertIn("(it closes itself)", answer(description="")["permissionDecisionReason"])


if __name__ == "__main__":
    unittest.main()
