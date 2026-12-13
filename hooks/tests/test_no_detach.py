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

    def test_an_ampersand_after_an_escaped_backslash_is_refused(self):
        self.assertEqual(decision("sleep 60 \\\\&"), "deny")

    def test_an_ampersand_in_a_process_substitution_or_expansion_substitution_is_refused(self):
        for command in ("cat <((sleep 60 &))", "echo ${x:-$(sleep 60 &)}", "echo ${x//$y/$(sleep 60 &)}",
                        "echo ${x:-$} ; sleep 60 & echo }"):
            self.assertEqual(decision(command), "deny", command)

    def test_an_ampersand_between_quoted_parens_is_refused(self):
        for command in ('echo "((" ; sleep 60 & echo "))"', "echo '((' ; sleep 60 & echo '))'",
                        "echo '$((' ; sleep 60 & echo '))'"):
            self.assertEqual(decision(command), "deny", command)

    def test_an_ampersand_hidden_by_arithmetic_lookalikes_is_refused(self):
        for command in ('echo "\\$((" ; sleep 60 & echo "))"', 'echo "$$((" ; sleep 60 & echo "))"',
                        'echo "\\$((" $(sleep 60 > /dev/null 2>&1 &) "))"',
                        'echo $(( \\( ) ; sleep 60 > /dev/null 2>&1 & echo "))" )'):
            self.assertEqual(decision(command), "deny", command)

    def test_an_ampersand_after_an_ansi_c_escaped_quote_is_refused(self):
        self.assertEqual(decision("echo $'\\'' ; sleep 60 & echo"), "deny")

    def test_an_ampersand_in_a_command_expansion_with_braces_or_quotes_is_refused(self):
        for command in ('echo ${ echo "}"; sleep 60 & }', "echo \"${ echo '}'; sleep 60 & }\"",
                        'echo "${ { { sleep 60 & }; }; }"', "echo ${ echo \\}; sleep 60 & }"):
            self.assertEqual(decision(command), "deny", command)

    def test_a_command_inside_arithmetic_is_read(self):
        for command in ("echo $(( $(true; sleep 60 &) + 1 ))", "echo $(( ${ sleep 60 & } + 1 ))",
                        'echo "$(( ${ sleep 60 & } + 1 ))"', "(( ${a[$(sleep 60 &)]} ))",
                        "echo $(( ${a[$(sleep 60 &)]} ))", "echo $(( sleep 60 & ${x-$y)} ))"):
            self.assertEqual(decision(command), "deny", command)

    def test_an_ampersand_in_a_substitution_in_an_unquoted_heredoc_is_refused(self):
        for command in ("cat <<EOF\n$(sleep 60 &)\nEOF", "cat <<EOF\n${ sleep 60 & }\nEOF",
                        "cat <<EOF\n$(( a & b )) $(sleep 60 &)\nEOF", "cat <<EOF\n$(( sleep 60 & ${x-)} ))\nEOF"):
            self.assertEqual(decision(command), "deny", command)

    def test_an_ampersand_after_a_pid_and_brace_is_refused(self):
        self.assertEqual(decision("echo $${x ; sleep 60 & echo }"), "deny")

    def test_an_ampersand_in_a_bash_command_expansion_is_refused(self):
        for command in ("echo ${ sleep 60 & }", "echo ${| sleep 60 & REPLY=x; }", 'echo "${ sleep 60 & }"',
                        'echo "${| sleep 60 & REPLY=x; }"', 'echo "${x:-${ sleep 60 & }}"', "echo ${ nohup sleep 60; }"):
            self.assertEqual(decision(command), "deny", command)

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

    def test_an_ampersand_with_a_wait_is_refused(self):
        for command in ("a & b & wait", "( sleep 100 & ); wait", "server & sleep 3 && curl -sf localhost:8080 && wait",
                        "sleep 100 & if false; then wait; fi"):
            self.assertEqual(decision(command), "deny", command)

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
                        "gh api 'search?q=a&per_page=5'", "echo $'a & b'", "echo $'it\\'s a & b'"):
            self.assertEqual(decision(command), "allow", command)

    def test_arithmetic_runs(self):
        for command in ("echo $(( 6 & 3 ))", 'echo "$(( 6 & 3 ))"', "echo $$$(( 6 & 3 ))", "(( x = 6 & 3 ))",
                        "echo $(( 6 &\n3 ))", "echo $(( 6 & \\\n3 ))",
                        "for (( i=0; (i & 4) == 0 && i<2; i++ )); do echo $i; done", "echo $(( $x & 3 ))",
                        'echo "$(( ${x:-6} & 3 ))"', "(( ${a[$i]} & 1 ))", "cat <<EOF\n$(( a & b ))\nEOF"):
            self.assertEqual(decision(command), "allow", command)

    def test_an_ampersand_in_a_parameter_expansion_runs(self):
        for command in ("echo ${x//&/and}", "echo $$${x//&/and}", "echo ${x//&/$y}"):
            self.assertEqual(decision(command), "allow", command)

    def test_an_ampersand_in_a_heredoc_fed_to_cat_runs(self):
        self.assertEqual(decision("cat > f.md <<'EOF'\nTesting & infra\nserver &\nEOF"), "allow")

    def test_a_substitution_in_a_quoted_heredoc_runs(self):
        for command in ("cat > f.md <<'EOF'\nRun `$(server &)` then `npm run dev &`\nEOF", "cat <<EOF\n\\$(sleep 60 &)\nEOF"):
            self.assertEqual(decision(command), "allow", command)

    def test_a_literal_brace_after_an_escape_or_a_pid_runs(self):
        for command in ('echo "\\${ a & b }"', 'echo "$${ a & b }"'):
            self.assertEqual(decision(command), "allow", command)

    def test_an_ampersand_in_a_comment_runs(self):
        self.assertEqual(decision("ls # start it with server &"), "allow")

    def test_nohup_as_an_argument_runs(self):
        self.assertEqual(decision("git grep -n nohup"), "allow")

    def test_a_tracked_script_runs_as_written(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "dev.sh").write_text("emulator > log 2>&1 &\nexec expo start\n")
            for args in (["init", "-q"], ["add", "dev.sh"]):
                subprocess.run(["git", "-C", folder, *args], check=True, capture_output=True)
            self.assertEqual(decision("bash dev.sh", cwd=folder), "allow")


if __name__ == "__main__":
    unittest.main()
