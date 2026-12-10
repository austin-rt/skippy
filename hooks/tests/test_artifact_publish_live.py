"""Tests for artifact-publish-live.py: a republish is refused until the session read the live version and each text
file it sends, since its last publish to that artifact."""
import json
import os
import subprocess
import tempfile
import unittest

HOOK = os.path.join(os.path.dirname(__file__), "..", "artifact-publish-live.py")
P = "mcp__claude-artifacts__"
SLUG = "slug-1"


class Transcript:
    """A made-up transcript: each call is a tool_use line and a tool_result line holding a JSON summary."""

    def __init__(self):
        self.lines, self.n = [], 0

    def call(self, tool, args, result, error=False):
        self.n += 1
        uid = f"toolu_{self.n}"
        self.lines.append({"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": uid, "name": P + tool, "input": args}]}})
        self.lines.append({"type": "user", "message": {"content": [
            {"type": "tool_result", "tool_use_id": uid, "is_error": error,
             "content": [{"type": "text", "text": json.dumps(result)}]}]}})
        return self

    def read(self, tool, version, slug=SLUG, **args):
        return self.call(tool, {"slug": slug, **args}, {"slug": slug, "version": version})

    def listed(self, version, paths):
        return self.call("list_files", {"slug": SLUG}, {"slug": SLUG, "version": version,
                                                         "files": [{"path": p} for p in paths]})

    def published(self, version):
        return self.call("publish_files", {"slug": SLUG, "base_version": "x", "files": []},
                         {"slug": SLUG, "version": version, "seq": 2})


def run(transcript, tool, args):
    with tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False) as f:
        for line in transcript.lines:
            f.write(json.dumps(line) + "\n")
    try:
        out = subprocess.run(["python3", HOOK], input=json.dumps({
            "tool_name": P + tool, "tool_input": args, "transcript_path": f.name}),
            capture_output=True, text=True, check=True).stdout
    finally:
        os.unlink(f.name)
    return json.loads(out)["hookSpecificOutput"]["permissionDecisionReason"] if out.strip() else None


def files(base, *paths):
    return {"slug": SLUG, "base_version": base, "files": [{"as": p, "path": "/x/" + p} for p in paths]}


class ArtifactPublishLive(unittest.TestCase):
    def test_a_new_artifact_passes(self):
        self.assertIsNone(run(Transcript(), "publish_files", {"files": [{"as": "index.html", "path": "/x"}]}))

    def test_a_republish_with_no_read_is_refused_naming_get_artifact(self):
        self.assertIn(f"get_artifact on {SLUG}, which must answer version v1", run(Transcript(), "publish_files", files("v1", "img/a.webp")))

    def test_a_read_at_another_version_is_refused(self):
        self.assertIn("must answer version v1", run(Transcript().read("get_artifact", "v0"), "publish_files", files("v1", "img/a.webp")))

    def test_images_need_only_the_live_version(self):
        self.assertIsNone(run(Transcript().read("get_artifact", "v1"), "publish_files", files("v1", "img/a.webp")))

    def test_a_text_file_not_read_is_refused_by_name(self):
        reason = run(Transcript().read("get_artifact", "v1"), "publish_files", files("v1", "data.json", "img/a.webp"))
        self.assertEqual(reason.split("Read: ")[1].split(". Then")[0], "read_file of data.json at version v1")

    def test_a_text_file_read_at_the_live_version_passes(self):
        t = Transcript().read("read_file", "v1", path="data.json")
        self.assertIsNone(run(t, "publish_files", files("v1", "data.json")))

    def test_read_file_with_paths_covers_each_path(self):
        t = Transcript().read("read_file", "v1", paths=["data.json", "index.html"])
        self.assertIsNone(run(t, "publish_files", files("v1", "data.json", "index.html")))

    def test_a_text_file_read_at_an_older_version_is_refused(self):
        t = Transcript().read("read_file", "v0", path="data.json").read("get_artifact", "v1")
        self.assertIn("read_file of data.json at version v1", run(t, "publish_files", files("v1", "data.json")))

    def test_a_publish_since_the_reads_needs_them_again(self):
        t = Transcript().read("read_file", "v1", path="data.json").published("v2")
        self.assertIn("must answer version v2", run(t, "publish_files", files("v2", "data.json")))

    def test_a_new_text_file_passes_once_list_files_shows_it_is_not_live(self):
        t = Transcript().listed("v1", ["index.html", "data.json"])
        self.assertIsNone(run(t, "publish_files", files("v1", "notes.json")))

    def test_a_live_text_file_list_files_shows_still_needs_its_read(self):
        t = Transcript().listed("v1", ["index.html", "data.json"])
        self.assertIn("read_file of data.json", run(t, "publish_files", files("v1", "data.json")))

    def test_a_read_of_another_artifact_does_not_count(self):
        t = Transcript().read("read_file", "v1", slug="slug-2", path="data.json")
        self.assertIn("must answer version v1", run(t, "publish_files", files("v1", "data.json")))

    def test_a_read_that_errored_does_not_count(self):
        t = Transcript().call("get_artifact", {"slug": SLUG}, {"slug": SLUG, "version": "v1"}, error=True)
        self.assertIn("must answer version v1", run(t, "publish_files", files("v1", "img/a.webp")))

    def test_publish_version_needs_the_page_read(self):
        t = Transcript().read("get_artifact", "v1")
        self.assertIn("read_file of index.html at version v1", run(t, "publish_version", {"slug": SLUG, "base_version": "v1", "content": "x"}))

    def test_publish_version_passes_after_read_artifact(self):
        t = Transcript().read("read_artifact", "v1")
        self.assertIsNone(run(t, "publish_version", {"slug": SLUG, "base_version": "v1", "content": "x"}))

    def test_edit_version_is_not_gated(self):
        self.assertIsNone(run(Transcript(), "edit_version", {"slug": SLUG, "base_version": "v1", "edits": []}))


if __name__ == "__main__":
    unittest.main()
