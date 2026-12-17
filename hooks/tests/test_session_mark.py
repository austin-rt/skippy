import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent.parent / "session-mark.py"
SESSION = "00000001-0000-4000-8000-000000000000"


def run_hook(payload):
    return subprocess.run([sys.executable, str(HOOK)], input=json.dumps(payload), capture_output=True, text=True)


class SessionMark(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name)

    def scratchpad(self, *parts):
        path = self.root.joinpath(*parts, "scratchpad")
        path.mkdir(parents=True)
        return path

    def test_a_scratchpad_without_the_session_id_gets_a_session_file_naming_it(self):
        pad = self.scratchpad("s", "000000000000")
        run_hook({"session_id": SESSION, "scratchpad_dir": str(pad)})
        self.assertEqual((pad.parent / "session").read_text(), SESSION)

    def test_a_scratchpad_whose_path_carries_the_session_id_gets_no_file(self):
        pad = self.scratchpad("-Users-ada-code-work", SESSION)
        run_hook({"session_id": SESSION, "scratchpad_dir": str(pad)})
        self.assertFalse((pad.parent / "session").exists())

    def test_input_with_no_scratchpad_writes_nothing_and_exits_0(self):
        done = run_hook({"session_id": SESSION})
        self.assertEqual((done.returncode, list(self.root.iterdir())), (0, []))

    def test_a_session_file_naming_another_session_is_replaced(self):
        pad = self.scratchpad("s", "1")
        (pad.parent / "session").write_text("old")
        run_hook({"session_id": SESSION, "scratchpad_dir": str(pad)})
        self.assertEqual((pad.parent / "session").read_text(), SESSION)

    def test_a_scratchpad_folder_that_is_gone_fails_open(self):
        done = run_hook({"session_id": SESSION, "scratchpad_dir": str(self.root / "s/9/scratchpad")})
        self.assertEqual((done.returncode, done.stdout), (0, ""))


if __name__ == "__main__":
    unittest.main()
