import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HOOKS = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("settings", HOOKS / "settings.py")
settings = importlib.util.module_from_spec(spec)
spec.loader.exec_module(settings)


class Value(unittest.TestCase):
    def read(self, text, name, default):
        with tempfile.NamedTemporaryFile("w", suffix=".json") as f:
            f.write(text)
            f.flush()
            with mock.patch.dict(os.environ, {"SKIPPY_CONFIG": f.name}):
                return settings.value(name, default)

    def test_it_reads_a_setting_the_file_holds(self):
        self.assertEqual(self.read('{"trusted": ["~/work"]}', "trusted", ["~/code"]), ["~/work"])

    def test_the_default_stands_for_a_missing_name_a_value_of_another_type_and_a_file_that_is_no_object(self):
        self.assertEqual([self.read(text, "trusted", ["~/code"]) for text in ("{}", '{"trusted": 3}', "[]", "not json")], [["~/code"]] * 4)

    def test_the_default_stands_for_a_missing_file(self):
        with mock.patch.dict(os.environ, {"SKIPPY_CONFIG": "/nowhere/skippy.json"}):
            self.assertEqual(settings.value("trusted", ["~/code"]), ["~/code"])


class CdGitAllow(unittest.TestCase):
    def answer(self, command, tool="Bash"):
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "skippy.json"
            config.write_text(json.dumps({"trusted": [folder]}))
            out = subprocess.run([sys.executable, str(HOOKS / "cd-git-allow.py")], capture_output=True, text=True,
                                 input=json.dumps({"tool_name": tool, "tool_input": {"command": command.replace("TRUSTED", folder)}, "cwd": "/"}),
                                 env={**os.environ, "SKIPPY_CONFIG": str(config)}).stdout
        return json.loads(out)["hookSpecificOutput"]["permissionDecision"] if out else None

    def test_a_cd_into_a_trusted_folder_before_git_runs(self):
        self.assertEqual(self.answer("cd TRUSTED/app && git status"), "allow")

    def test_silent_when_one_cd_lands_elsewhere_or_in_a_variable(self):
        self.assertEqual([self.answer(c) for c in ("cd TRUSTED && cd /etc && git status", "cd $X && git status", "cd && git status")], [None] * 3)

    def test_silent_with_no_git_no_cd_or_another_tool(self):
        self.assertEqual([self.answer("cd TRUSTED && ls"), self.answer("git status"), self.answer("cd TRUSTED && git status", "Read")], [None] * 3)


if __name__ == "__main__":
    unittest.main()
