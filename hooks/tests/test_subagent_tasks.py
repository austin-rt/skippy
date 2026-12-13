import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parent.parent / "subagent-tasks.py"


def run_hook(transcript, stop_hook_active=False):
    payload = {"hook_event_name": "SubagentStop", "agent_transcript_path": str(transcript),
               "stop_hook_active": stop_hook_active}
    out = subprocess.run([sys.executable, str(HOOK)], capture_output=True, text=True, input=json.dumps(payload)).stdout
    return json.loads(out) if out.strip() else None


def started(task_id, output):
    """A transcript line holding the tool result Claude Code writes for a Bash call with run_in_background."""
    text = ("Command running in background with ID: %s. Output is being written to: %s. You will be notified when it "
            "completes." % (task_id, output))
    return json.dumps({"type": "user", "message": {"role": "user", "content": [
        {"type": "tool_result", "tool_use_id": "toolu_x", "content": text}]}})


class SubagentTasks(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.dir = Path(self.folder.name)
        self.servers = []

    def tearDown(self):
        for server in self.servers:
            if server.poll() is None:
                server.kill()
            server.wait()
        self.folder.cleanup()

    def task(self, task_id, alive):
        """A task's output file, held open by a live process when alive, as a running background task's is."""
        output = self.dir / ("%s.output" % task_id)
        output.touch()
        if alive:
            with open(output, "w") as handle:
                self.servers.append(subprocess.Popen(["sleep", "60"], stdout=handle, start_new_session=True))
        return output

    def transcript(self, *lines):
        path = self.dir / "agent.jsonl"
        path.write_text("\n".join(lines) + "\n")
        return path

    def test_a_running_task_blocks_the_stop_and_is_named(self):
        transcript = self.transcript(started("bsrv1", self.task("bsrv1", alive=True)))
        result = run_hook(transcript)
        self.assertEqual(result["decision"], "block")
        self.assertIn("bsrv1", result["reason"])

    def test_only_the_running_task_is_named(self):
        transcript = self.transcript(started("bdone", self.task("bdone", alive=False)),
                                     started("blive", self.task("blive", alive=True)))
        reason = run_hook(transcript)["reason"]
        self.assertIn("blive", reason)
        self.assertNotIn("bdone", reason)

    def test_tasks_that_ended_let_the_stop_go(self):
        transcript = self.transcript(started("bdone", self.task("bdone", alive=False)))
        self.assertIsNone(run_hook(transcript))

    def test_a_transcript_with_no_background_task_lets_the_stop_go(self):
        self.assertIsNone(run_hook(self.transcript(json.dumps({"type": "user", "message": {"content": "hi"}}))))

    def test_a_second_stop_ends_what_is_still_running(self):
        transcript = self.transcript(started("bsrv2", self.task("bsrv2", alive=True)))
        result = run_hook(transcript, stop_hook_active=True)
        self.assertIn("bsrv2", result["systemMessage"])
        self.servers[0].wait(timeout=5)
        self.assertIsNotNone(self.servers[0].poll())

    def test_a_first_stop_ends_nothing(self):
        transcript = self.transcript(started("bsrv3", self.task("bsrv3", alive=True)))
        run_hook(transcript)
        time.sleep(0.2)
        self.assertIsNone(self.servers[0].poll())


if __name__ == "__main__":
    unittest.main()
