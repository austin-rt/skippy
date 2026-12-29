import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent.parent / "rm-guard.py"


def decision(command, home=None):
    out = subprocess.run([sys.executable, str(HOOK)], capture_output=True, text=True,
                         env={**os.environ, "HOME": home or os.environ["HOME"]},
                         input=json.dumps({"tool_name": "Bash", "tool_input": {"command": command}})).stdout.strip()
    return json.loads(out)["hookSpecificOutput"]["permissionDecision"] if out else "allow"


class KeepsSsh(unittest.TestCase):
    def test_removing_a_key_is_refused(self):
        for command in ("rm -f ~/.ssh/other-mac ~/.ssh/other-mac.pub", "rm -rf ~/.ssh", "rm $HOME/.ssh/id_rsa",
                        "mv ~/.ssh/other-mac /tmp/old", "shred -u ~/.ssh/other-mac", "unlink ~/.ssh/other-mac",
                        "bash -c 'rm -f ~/.ssh/other-mac'", "cd /tmp && sudo rm ${HOME}/.ssh/config"):
            self.assertEqual(decision(command), "deny", command)

    def test_overwriting_an_existing_file_is_refused(self):
        with tempfile.TemporaryDirectory() as home:
            config = Path(home, ".ssh", "config")
            config.parent.mkdir()
            config.touch()
            self.assertEqual(decision("echo x > ~/.ssh/config", home), "deny")
            self.assertEqual(decision("cp /tmp/k ~/.ssh/config", home), "deny")

    def test_appending_reading_and_a_new_name_run(self):
        for command in ("echo 'Host x' >> ~/.ssh/config", "cat ~/.ssh/config", "ssh-keygen -l -f ~/.ssh/other-mac",
                        "cp /tmp/k ~/.ssh/a-key-that-does-not-exist-yet", "rm -f /tmp/.ssh-note"):
            self.assertEqual(decision(command), "allow", command)


class RmGuard(unittest.TestCase):
    def test_an_unguarded_variable_in_an_rm_path_is_refused(self):
        self.assertEqual(decision('rm -rf -- "$T/$d"'), "deny")

    def test_a_braced_variable_without_the_guard_is_refused(self):
        self.assertEqual(decision('rm -f "${PW}/file"'), "deny")

    def test_guarded_variables_run(self):
        self.assertEqual(decision('rm -rf -- "${T:?}/${d:?}"'), "allow")

    def test_a_guard_on_one_variable_does_not_cover_another(self):
        self.assertEqual(decision('rm -rf -- "${T:?}/$d"'), "deny")

    def test_a_literal_path_runs(self):
        self.assertEqual(decision("rm -rf /private/tmp/claude-501/scratch/out"), "allow")

    def test_rm_inside_bash_c_is_refused(self):
        self.assertEqual(decision("bash -c 'rm -f /private/tmp/x'"), "deny")

    def test_a_command_substitution_in_an_rm_path_is_refused(self):
        self.assertEqual(decision('rm -f "$(ls -t | tail -1)"'), "deny")

    def test_rm_through_xargs_with_a_variable_is_refused(self):
        self.assertEqual(decision('echo x | xargs rm -f "$D"'), "deny")

    def test_a_variable_elsewhere_in_the_line_runs(self):
        self.assertEqual(decision('echo "$HOME"; rm -f /private/tmp/x'), "allow")

    def test_the_word_rm_in_a_message_runs(self):
        self.assertEqual(decision('git commit -m "rm the old $T file"'), "allow")


if __name__ == "__main__":
    unittest.main()
