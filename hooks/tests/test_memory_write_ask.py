import importlib.util
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent.parent / "memory-write-ask.py"
spec = importlib.util.spec_from_file_location("memory_write_ask", HOOK)
hook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)

MEM = "~/.claude/projects/-Users-ada-code-work/memory"
CWD = "/Users/ada/code/work"


def writes(command):
    return hook.shell_write(command, CWD)


class Asks(unittest.TestCase):
    def test_redirect_into_a_memory_file(self):
        self.assertTrue(writes(f"echo x > {MEM}/a.md"))

    def test_append_redirect_with_no_space(self):
        self.assertTrue(writes(f"echo x >>{MEM}/a.md"))

    def test_rm_of_a_memory_file(self):
        self.assertTrue(writes(f"rm {MEM}/a.md"))

    def test_mv_out_of_memory_removes_it(self):
        self.assertTrue(writes(f"mv {MEM}/a.md /tmp/a.md"))

    def test_cp_into_memory(self):
        self.assertTrue(writes(f"cp /tmp/a.md {MEM}/a.md"))

    def test_cp_into_memory_with_target_option(self):
        self.assertTrue(writes(f"cp -t {MEM} /tmp/a.md"))

    def test_sed_in_place_on_a_memory_file(self):
        self.assertTrue(writes(f"sed -i '' 's/a/b/' {MEM}/a.md"))

    def test_python_heredoc_writing_a_memory_file(self):
        self.assertTrue(writes(f"python3 - <<'EOF'\nopen('{MEM}/a.md', 'w').write('x')\nEOF"))

    def test_bash_c_redirect_into_memory(self):
        self.assertTrue(writes(f"bash -c 'echo x > {MEM}/a.md'"))

    def test_cat_heredoc_into_a_memory_file(self):
        self.assertTrue(writes(f"cat > {MEM}/a.md <<'EOF'\nhello\nEOF"))


def file_tool_answer(role):
    import contextlib, io, json, sys
    sys.stdin = io.StringIO(json.dumps({"agent_type": role, "tool_name": "Write",
                                        "tool_input": {"file_path": "/Users/x/.claude/projects/p/memory/a.md"}}))
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        hook.main()
    return out.getvalue()


class FileTools(unittest.TestCase):
    def test_the_lead_is_asked(self):
        self.assertIn('"ask"', file_tool_answer("lead"))

    def test_an_engineer_writes_with_no_prompt(self):
        self.assertEqual(file_tool_answer("engineer"), "")


class Runs(unittest.TestCase):
    def test_reading_a_memory_file_into_elsewhere(self):
        self.assertIsNone(writes(f"cat {MEM}/a.md > /tmp/out.txt"))

    def test_cp_out_of_memory(self):
        self.assertIsNone(writes(f"cp {MEM}/a.md /tmp/a.md"))

    def test_grep_memory_then_remove_something_else(self):
        self.assertIsNone(writes(f"grep -l x {MEM}/*.md; rm /tmp/scratch.txt"))

    def test_python_reading_a_memory_file(self):
        self.assertIsNone(writes(f"python3 -c \"print(open('{MEM}/a.md').read())\""))

    def test_stderr_to_stdout_is_not_a_file(self):
        self.assertIsNone(writes(f"cat {MEM}/a.md 2>&1"))


if __name__ == "__main__":
    unittest.main()
