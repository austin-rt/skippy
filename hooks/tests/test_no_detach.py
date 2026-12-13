import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent.parent / "no-detach.py"


def decision(command, cwd=None):
    payload = {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": cwd or tempfile.gettempdir()}
    out = subprocess.run([sys.executable, str(HOOK)], capture_output=True, text=True, input=json.dumps(payload)).stdout
    return json.loads(out)["hookSpecificOutput"]["permissionDecision"] if out.strip() else "allow"


class RefusesDetaching(unittest.TestCase):
    def test_a_trailing_ampersand_is_refused(self):
        self.assertEqual(decision("node lambda/local.ts > server.log 2>&1 &"), "deny")

    def test_an_ampersand_in_a_subshell_is_refused(self):
        self.assertEqual(decision("( vite preview > log 2>&1 & echo $! > server.pid )"), "deny")

    def test_an_ampersand_between_commands_is_refused(self):
        self.assertEqual(decision("npx http-server out & sleep 2; curl -s localhost:8080"), "deny")

    def test_nohup_is_refused(self):
        self.assertEqual(decision("nohup idb_companion --udid X > /tmp/idb.log 2>&1"), "deny")

    def test_nohup_behind_a_runner_is_refused(self):
        self.assertEqual(decision("env A=1 nohup server"), "deny")

    def test_disown_is_refused(self):
        self.assertEqual(decision("server; disown"), "deny")

    def test_setsid_is_refused(self):
        self.assertEqual(decision("setsid server"), "deny")

    def test_an_ampersand_in_bash_c_is_refused(self):
        self.assertEqual(decision("bash -c 'sleep 60 &'"), "deny")

    def test_an_ampersand_in_eval_is_refused(self):
        self.assertEqual(decision("eval 'sleep 60 &'"), "deny")

    def test_nohup_in_a_quoted_substitution_is_refused(self):
        self.assertEqual(decision('x="$(nohup server)"'), "deny")

    def test_an_ampersand_in_a_heredoc_fed_to_a_shell_is_refused(self):
        self.assertEqual(decision("bash <<'EOF'\nsleep 60 &\nEOF"), "deny")

    def test_a_subshell_job_with_a_wait_outside_it_is_refused(self):
        self.assertEqual(decision("( sleep 100 & ); wait"), "deny")

    def test_a_wait_in_another_subshell_is_refused(self):
        self.assertEqual(decision("( sleep 100 & ); ( wait )"), "deny")

    def test_a_wait_in_a_nested_subshell_is_refused(self):
        self.assertEqual(decision("sleep 100 & ( wait )"), "deny")

    def test_a_wait_that_names_other_jobs_is_refused(self):
        self.assertEqual(decision("sleep 100 & echo started; wait 999"), "deny")
        self.assertEqual(decision("sleep 100 & sleep 1 & wait $!"), "deny")

    def test_a_wait_the_shell_can_skip_is_refused(self):
        for command in ("sleep 100 & false || wait", "server & sleep 3 && curl -sf localhost:8080 && wait",
                        "sleep 100 & if true; then wait; fi", "sleep 100 & echo x | wait"):
            self.assertEqual(decision(command), "deny", command)

    def test_a_wait_in_a_case_branch_is_refused(self):
        self.assertEqual(decision("sleep 100 & ( case x in a) wait;; esac )"), "deny")
        self.assertEqual(decision("sleep 100 & ( case x in a) ;; esac; wait )"), "deny")

    def test_a_wait_before_the_job_is_refused(self):
        self.assertEqual(decision("wait; sleep 100 &"), "deny")

    def test_zsh_ampersand_bang_is_refused(self):
        self.assertEqual(decision("sleep 60 &!"), "deny")

    def test_an_untracked_scratch_script_that_backgrounds_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "start.sh").write_text("#!/bin/sh\nserver > log 2>&1 &\n")
            self.assertEqual(decision("bash start.sh", cwd=folder), "deny")
            self.assertEqual(decision("sh %s/start.sh" % folder), "deny")


class LetsTheRestRun(unittest.TestCase):
    def test_operators_with_an_ampersand_in_them_run(self):
        for command in ("make && make test", "cmd 2>&1 | tail", "cmd &> out.log", "cmd >&2", "cmd |& tee log",
                        "exec 3<&0", "echo a\\&b"):
            self.assertEqual(decision(command), "allow", command)

    def test_quoted_ampersands_run(self):
        for command in ("echo 'a & b'", 'echo "a & b"', "curl 'https://x.test/?a=1&b=2'",
                        "gh api 'search?q=a&per_page=5'"):
            self.assertEqual(decision(command), "allow", command)

    def test_arithmetic_runs(self):
        self.assertEqual(decision("echo $(( 6 & 3 ))"), "allow")

    def test_jobs_that_are_waited_for_run(self):
        self.assertEqual(decision("a & b & wait"), "allow")
        self.assertEqual(decision("for f in a b; do convert $f & done; wait"), "allow")
        self.assertEqual(decision("( a & b & wait ); echo both"), "allow")

    def test_an_ampersand_in_a_heredoc_fed_to_cat_runs(self):
        self.assertEqual(decision("cat > f.md <<'EOF'\nTesting & infra\nserver &\nEOF"), "allow")

    def test_an_ampersand_in_a_comment_runs(self):
        self.assertEqual(decision("ls # start it with server &"), "allow")

    def test_nohup_as_an_argument_runs(self):
        self.assertEqual(decision("git grep -n nohup"), "allow")

    def test_a_scratch_script_that_waits_runs(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "both.sh").write_text("a &\nb &\nwait\n")
            self.assertEqual(decision("bash both.sh", cwd=folder), "allow")

    def test_a_tracked_script_runs_as_written(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "dev.sh").write_text("emulator > log 2>&1 &\nexec expo start\n")
            for args in (["init", "-q"], ["add", "dev.sh"]):
                subprocess.run(["git", "-C", folder, *args], check=True, capture_output=True)
            self.assertEqual(decision("bash dev.sh", cwd=folder), "allow")


if __name__ == "__main__":
    unittest.main()
