import importlib.util
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HOOK = Path(__file__).resolve().parent.parent / "codebase-memory-first.py"
spec = importlib.util.spec_from_file_location("codebase_memory_first", HOOK)
hook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hook)

REPO = Path(os.path.realpath(tempfile.mkdtemp()))
subprocess.run(["git", "init", "-q", str(REPO)], check=True)
(REPO / ".gitignore").write_text("/holds.md\n")
(REPO / "holds.md").write_text("x\n")
(REPO / "code.ts").write_text("x\n")
(REPO / "sub").mkdir()
(REPO / "pat").write_text("x\n")
OUTSIDE = Path(tempfile.mkdtemp())
(OUTSIDE / "notes.txt").write_text("x\n")
NOTES = str(OUTSIDE / "notes.txt")


def tearDownModule():
    shutil.rmtree(REPO)
    shutil.rmtree(OUTSIDE)


def reads(command, cwd=REPO):
    return hook.shell_reads(command, str(cwd))[0]


class Denies(unittest.TestCase):
    def test_cat_of_a_repo_file(self):
        self.assertEqual(reads(f"cat {REPO}/code.ts", OUTSIDE), str(REPO))

    def test_grep_of_a_repo_file_after_its_pattern(self):
        self.assertEqual(reads("grep foo code.ts"), str(REPO))

    def test_rg_with_no_path_searches_the_repo(self):
        self.assertEqual(reads("rg foo"), str(REPO))

    def test_recursive_grep_with_no_path_searches_the_repo(self):
        self.assertEqual(reads("grep -rn foo"), str(REPO))

    def test_input_redirect_from_a_repo_file(self):
        self.assertEqual(reads(f"grep foo < {REPO}/code.ts", OUTSIDE), str(REPO))

    def test_cd_into_the_repo_then_cat(self):
        self.assertEqual(reads(f"cd {REPO} && cat code.ts", OUTSIDE), str(REPO))


class Setup(unittest.TestCase):
    """~/.claude and what git keeps in it, in a home folder of its own."""

    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.claude = Path(os.path.realpath(home.name), ".claude")
        (self.claude / ".git" / "modules" / "package").mkdir(parents=True)
        patched = mock.patch.dict(os.environ, HOME=home.name)
        patched.start()
        self.addCleanup(patched.stop)

    def nested(self, gitdir):
        folder = self.claude / "package"
        folder.mkdir()
        (folder / ".git").write_text(f"gitdir: {gitdir}\n")
        (folder / "rule.md").write_text("x\n")
        return folder

    def test_a_submodule_of_the_setup_is_read_like_any_folder(self):
        folder = self.nested("../.git/modules/package")
        self.assertIsNone(hook.repository(folder / "rule.md"))

    def test_a_worktree_of_another_repository_inside_the_setup_is_not(self):
        folder = self.nested(REPO / ".git" / "worktrees" / "package")
        with mock.patch.object(hook, "ignored", return_value=False):
            self.assertEqual(hook.repository(folder / "rule.md"), str(folder))


class Allows(unittest.TestCase):
    def test_grep_pattern_dot_is_not_the_folder(self):
        self.assertIsNone(reads(f"grep -c . {NOTES}"))

    def test_grep_pattern_naming_a_repo_folder_on_piped_input(self):
        self.assertIsNone(reads("ls | grep -i sub"))

    def test_rg_fed_by_a_pipe(self):
        self.assertIsNone(reads("echo x | rg foo"))

    def test_plain_grep_with_no_file_reads_standard_input(self):
        self.assertIsNone(reads("grep foo"))

    def test_value_of_an_option_is_not_the_pattern(self):
        self.assertIsNone(reads(f"grep -m 1 pat {NOTES}"))

    def test_heredoc_body_is_not_a_command(self):
        self.assertIsNone(reads("python3 - <<'EOF'\ngrep foo code.ts\nEOF"))

    def test_rg_fed_by_a_here_string(self):
        self.assertIsNone(reads('rg foo <<< "x"'))

    def test_reader_fed_by_a_heredoc(self):
        self.assertIsNone(reads("cat <<EOF\nhello\nEOF"))


class Main(unittest.TestCase):
    def run_hook(self, tool, tool_input, cwd=REPO):
        import io
        import contextlib
        import sys
        out = io.StringIO()
        stdin = sys.stdin
        sys.stdin = io.StringIO(json.dumps({"tool_name": tool, "tool_input": tool_input, "cwd": str(cwd)}))
        try:
            with contextlib.redirect_stdout(out):
                hook.main()
        finally:
            sys.stdin = stdin
        return out.getvalue()

    def test_read_of_a_repo_file_is_denied(self):
        self.assertIn('"deny"', self.run_hook("Read", {"file_path": str(REPO / "code.ts")}))

    def test_read_of_a_picture_in_a_repo_runs(self):
        self.assertEqual(self.run_hook("Read", {"file_path": str(REPO / "shot.png")}), "")

    def test_read_of_a_file_git_ignores_runs(self):
        self.assertEqual(self.run_hook("Read", {"file_path": str(REPO / "holds.md")}), "")


class IgnoredFiles(unittest.TestCase):
    def test_cat_of_a_file_git_ignores(self):
        self.assertIsNone(reads(f"cat {REPO}/holds.md", OUTSIDE))

    def test_cat_of_an_ignored_and_a_tracked_file_is_denied(self):
        self.assertEqual(reads("cat holds.md code.ts"), str(REPO))


if __name__ == "__main__":
    unittest.main()
