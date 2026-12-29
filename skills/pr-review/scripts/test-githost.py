#!/usr/bin/env python3
"""Offline tests for githost.py: URL parsing, host detection, dry-run requests, the Bitbucket next-URL guard,
the normalizers on REST and GitHub MCP payloads, fetch filtering.

No request leaves the machine: CLI checks are stubbed and hosts are faked.

  python3 test-githost.py
"""
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.dont_write_bytecode = True
import githost  # noqa: E402

fails = []


def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"\n     -> {detail}"))
    if not cond:
        fails.append(name)


def raises(fn):
    try:
        fn()
    except githost.HostError as e:
        return str(e)
    return None


# Only gh exists and only for github.com; no Bitbucket token; no GITHOST_KIND.
githost.logged_in = lambda cli, host: cli == "gh" and host == "github.com"
githost.shutil.which = lambda cli: "/usr/local/bin/gh" if cli == "gh" else None
for var in ("BITBUCKET_ACCESS_TOKEN", "BITBUCKET_EMAIL", "BITBUCKET_API_TOKEN", "ATLASSIAN_USER_EMAIL", "ATLASSIAN_API_TOKEN", "GITHOST_KIND"):
    os.environ.pop(var, None)


class FakeHost(githost.Host):
    """Serves fixtures by path (query string dropped) and records every path asked for."""

    def __init__(self, where, routes):
        super().__init__(where)
        self.routes, self.asked = routes, []

    def get(self, path, raw=False):
        self.asked.append(path)
        return self.routes.get(path.split("?")[0])


def where(kind, owner="acme", repo="widgets", host=None):
    return {"kind": kind, "host": host or {"github": "github.com", "bitbucket": "bitbucket.org", "gitlab": "gitlab.com"}[kind],
            "owner": owner, "repo": repo, "number": None, "tool": "test", "missing": None}


# ---------- parsing and detection ----------
cases = {
    "git@github.com:acme/widgets.git": ("github.com", "acme", "widgets"),
    "ssh://git@gitlab.example.com:2222/group/sub/repo.git": ("gitlab.example.com", "group/sub", "repo"),
    "https://x-token-auth:secret@bitbucket.org/ws/repo.git": ("bitbucket.org", "ws", "repo"),
    "https://gitlab.com/g/r/-/tree/main": ("gitlab.com", "g", "r"),
}
for url, want in cases.items():
    check(f"parse_repo_url {url}", githost.parse_repo_url(url) == want, githost.parse_repo_url(url))
check("parse_repo_url rejects a non-URL", githost.parse_repo_url("not a url") is None)

d = githost.locate("https://github.com/acme/widgets/pull/14")
check("github.com PR URL: github, number, gh", (d["kind"], d["owner"], d["repo"], d["number"], d["tool"]) == ("github", "acme", "widgets", 14, "gh"), d)
d = githost.locate("https://bitbucket.org/acme/widgets/pull-requests/42")
check("bitbucket.org PR URL: bitbucket, no token named, Bitbucket MCP as stand-in",
      d["kind"] == "bitbucket" and d["number"] == 42 and d["tool"] is None and "BITBUCKET_API_TOKEN" in d["missing"] and "bb_get" in d["stand_in"], d)
os.environ.update(BITBUCKET_EMAIL="a@b.c", BITBUCKET_API_TOKEN="t")
check("bitbucket with an email and API token in the environment uses REST", githost.locate("https://bitbucket.org/acme/widgets/pull-requests/42")["tool"] == "rest")
os.environ.pop("BITBUCKET_EMAIL")
os.environ.pop("BITBUCKET_API_TOKEN")
d = githost.locate("https://gitlab.com/acme/platform/widgets/-/merge_requests/7")
check("gitlab.com MR URL with a subgroup: gitlab, owner keeps the subgroup, glab named as missing",
      (d["kind"], d["owner"], d["repo"], d["number"], d["tool"]) == ("gitlab", "acme/platform", "widgets", 7, None) and "glab" in d["missing"], d)
d = githost.locate("https://github.com/acme/widgets/tree/main/src")
check("a GitHub web URL with extra segments names the repo", (d["owner"], d["repo"]) == ("acme", "widgets"), d)
check("Bitbucket Server is refused", "Bitbucket Server" in (raises(lambda: githost.locate("https://git.corp.example/projects/K/repos/r/pull-requests/1")) or ""))
check("an unknown host is refused, not guessed", "cannot tell which host" in (raises(lambda: githost.locate("https://code.example.org/a/b")) or ""))
check("--kind places a self-hosted domain", githost.locate("https://code.example.org/a/b", kind="gitlab")["kind"] == "gitlab")
os.environ["GITHOST_KIND"] = "github"
check("GITHOST_KIND places a self-hosted domain", githost.locate("https://code.example.org/a/b")["kind"] == "github")
os.environ.pop("GITHOST_KIND")

# ---------- dry-run requests ----------
h = githost.Host(where("github"), dry=True)
githost.get_comments(h, 14)
check("github dry run: review comments, reviews and issue comments through gh api GET", h.requests == [
    "gh api --method GET 'repos/acme/widgets/pulls/14/comments?per_page=100&page=1'",
    "gh api --method GET 'repos/acme/widgets/pulls/14/reviews?per_page=100&page=1'",
    "gh api --method GET 'repos/acme/widgets/issues/14/comments?per_page=100&page=1'"], h.requests)
h = githost.Host(where("github", host="github.example.com"), dry=True)
githost.whoami(h)
check("GitHub Enterprise passes --hostname", h.requests == ["gh api --method GET --hostname github.example.com user"], h.requests)
h = githost.Host(where("bitbucket"), dry=True)
githost.get_comments(h, 42)
check("bitbucket dry run: one GET to api.bitbucket.org", len(h.requests) == 1 and h.requests[0].startswith(
    "GET https://api.bitbucket.org/2.0/repositories/acme/widgets/pullrequests/42/comments?pagelen=100"), h.requests)
h = githost.Host(where("gitlab", owner="acme/platform"), dry=True)
githost.get_comments(h, 7)
check("gitlab dry run: discussions through glab api GET with the encoded project", h.requests == [
    "glab api --method GET --hostname gitlab.com 'projects/acme%2Fplatform%2Fwidgets/merge_requests/7/discussions?per_page=100&page=1'"], h.requests)
h = githost.Host(where("gitlab", owner="acme/platform"), dry=True)
githost.get_file(h, "abc", "src/a b.ts")
check("gitlab file path is fully encoded", "repository/files/src%2Fa%20b.ts/raw?ref=abc" in h.requests[0], h.requests)

# ---------- Bitbucket next-URL guard ----------
bb = FakeHost(where("bitbucket"), {"/repositories/acme/widgets/pullrequests/1/comments": {"values": [{"id": 1}], "next": "https://evil.example/steal?page=2"}})
got = bb.all("/repositories/acme/widgets/pullrequests/1/comments")
check("a next link off api.bitbucket.org is not followed", got == [{"id": 1}] and len(bb.asked) == 1, bb.asked)
check("credentials are never sent off api.bitbucket.org",
      "refusing to send Bitbucket credentials" in (raises(lambda: githost.Host(where("bitbucket"))._get_bitbucket("https://evil.example/x", False)) or ""))

# ---------- normalizers ----------
rest_comments = [
    {"id": 1, "user": {"login": "rev"}, "created_at": "t1", "body": "root", "path": "a.ts", "line": 5, "commit_id": "new", "side": "RIGHT"},
    {"id": 2, "user": {"login": "me"}, "created_at": "t2", "body": "reply", "path": "a.ts", "line": 5, "commit_id": "new", "in_reply_to_id": 1},
    {"id": 3, "user": {"login": "rev"}, "created_at": "t3", "body": "outdated", "path": "a.ts", "line": None, "original_line": 9,
     "commit_id": "new", "original_commit_id": "old"},
    {"id": 4, "user": {"login": "rev"}, "created_at": "t4", "body": "removed line", "path": "a.ts", "line": 2, "side": "LEFT", "commit_id": "new"},
]
reviews = [{"id": 10, "user": {"login": "rev"}, "state": "COMMENTED", "body": "", "submitted_at": "t5"},
           {"id": 11, "user": {"login": "rev"}, "state": "APPROVED", "body": "", "submitted_at": "t6"}]
issue = [{"id": 20, "user": {"login": "bot[bot]"}, "created_at": "t7", "body": "table"}]
c = {x["id"]: x for x in githost.github_comments(rest_comments, reviews, issue)}
check("github REST: current line pairs with commit_id, outdated with original_commit_id",
      (c[1]["line"], c[1]["commit"], c[3]["line"], c[3]["commit"]) == (5, "new", 9, "old"), c)
check("github REST: LEFT side is the old side, replies keep their parent", c[4]["side"] == "old" and c[1]["side"] == "new" and c[2]["parent"] == 1, c)
check("github REST: empty COMMENTED reviews are dropped, approvals kept, issue comments kept",
      10 not in c and c[11]["review_state"] == "APPROVED" and c[20]["kind"] == "issue_comment", sorted(c))

with tempfile.TemporaryDirectory() as tmp:
    mcp = {"review_threads": [{"id": "PRRT_1", "comments": [
        {"body": "first", "path": "app/x.tsx", "line": 70, "original_line": 70, "author": "coderabbitai", "created_at": "t1",
         "html_url": "https://github.com/acme/widgets/pull/14#discussion_r1000000001"},
        {"body": "second", "path": "app/x.tsx", "line": 70, "author": "me", "created_at": "t2",
         "html_url": "https://github.com/acme/widgets/pull/14#discussion_r1000000002"}]}], "totalCount": 1}
    p = os.path.join(tmp, "threads.json")
    with open(p, "w") as f:
        json.dump(mcp, f)
    c = githost.github_comments(githost._load(p), [], [])
    check("github MCP review threads: ids from the link, the second comment replies to the first, author string read",
          [(x["id"], x["parent"], x["user"]) for x in c] == [(1000000001, 0, "coderabbitai"), (1000000002, 1000000001, "me")], c)
pr = githost.github_pr({"number": 14, "state": "closed", "merged": True, "user": {"login": "me"}, "head": {"sha": "h", "ref": "f"}, "base": {"ref": "main"}})
check("github PR from the MCP shape: merged flag gives MERGED, fetch_ref is pull/14/head", (pr["state"], pr["fetch_ref"]) == ("MERGED", "pull/14/head"), pr)

bpr = githost.bitbucket_pr({"id": 42, "state": "DECLINED", "author": {"display_name": "Ada Park", "uuid": "{u1}"},
                            "source": {"branch": {"name": "feat/x"}, "commit": {"hash": "abc"}, "repository": {"full_name": "fork/widgets"}},
                            "destination": {"branch": {"name": "main"}}, "links": {"html": {"href": "https://bitbucket.org/acme/widgets/pull-requests/42"}}})
check("bitbucket PR: display name for the record, uuid for the guard, DECLINED is CLOSED, fork named",
      (bpr["author"], bpr["author_id"], bpr["state"], bpr["fetch_ref"], bpr["head_repo"]) == ("Ada Park", "{u1}", "CLOSED", "feat/x", "fork/widgets"), bpr)
bc = {x["id"]: x for x in githost.bitbucket_comments([
    {"id": 1, "user": {"display_name": "Sam"}, "created_on": "t1", "content": {"raw": "inline"}, "inline": {"path": "a.ts", "to": 13, "from": None}},
    {"id": 2, "user": {"display_name": "Sam"}, "created_on": "t2", "content": {"raw": "on removed"}, "inline": {"path": "a.ts", "to": None, "from": 4}},
    {"id": 3, "user": {"display_name": "Ada Park"}, "created_on": "t3", "content": {"raw": "reply"}, "parent": {"id": 1}},
    {"id": 4, "user": {"display_name": "Sam"}, "created_on": "t4", "content": {"raw": ""}, "deleted": True}])}
check("bitbucket comments: new and old side, parent id, deleted flag, general comment kind",
      (bc[1]["side"], bc[1]["line"], bc[2]["side"], bc[2]["line"], bc[3]["parent"], bc[4]["deleted"], bc[4]["kind"]) == ("new", 13, "old", 4, 1, True, "comment"), bc)

gpr = githost.gitlab_pr({"iid": 7, "state": "opened", "author": {"username": "me"}, "sha": "h", "source_branch": "f", "target_branch": "main", "user_notes_count": 0})
check("gitlab MR: opened is OPEN, fetch_ref is merge-requests/7/head, note count kept",
      (gpr["state"], gpr["fetch_ref"], gpr["comment_count"]) == ("OPEN", "merge-requests/7/head", 0), gpr)
gc = githost.gitlab_comments([
    {"id": "d1", "notes": [{"id": 100, "system": True, "body": "added 1 commit", "author": {"username": "me"}}]},
    {"id": "d2", "notes": [{"id": 101, "system": True, "body": "approved this merge request", "author": {"username": "rev"}, "created_at": "t0"}]},
    {"id": "d3", "notes": [
        {"id": 102, "body": "root", "author": {"username": "rev"}, "created_at": "t1", "position": {"new_path": "a.py", "new_line": 3, "head_sha": "h"}},
        {"id": 103, "body": "reply", "author": {"username": "me"}, "created_at": "t2", "position": {"new_path": "a.py", "new_line": 3, "head_sha": "h"}}]},
    {"id": "d4", "notes": [{"id": 104, "body": "old", "author": {"username": "rev"}, "created_at": "t3", "position": {"old_path": "a.py", "old_line": 8}}]}])
g = {x["id"]: x for x in gc}
check("gitlab discussions: activity notes dropped, approval kept as a review, replies point at the first note, old side has no commit",
      100 not in g and g[101]["review_state"] == "APPROVED" and g[103]["parent"] == 102 and g[102]["commit"] == "h"
      and (g[104]["side"], g[104]["line"], g[104]["commit"]) == ("old", 8, None), g)

# ---------- fetch filtering ----------
gh = FakeHost(where("github"), {
    "user": {"login": "me"},
    "repos/acme/widgets/pulls": [
        {"number": 1, "state": "closed", "merged_at": "2026-01-01", "user": {"login": "me"}, "head": {"sha": "a"}, "base": {"ref": "main"}},
        {"number": 2, "state": "closed", "merged_at": "2026-01-02", "user": {"login": "other"}, "head": {"sha": "b"}, "base": {"ref": "main"}},
        {"number": 3, "state": "open", "merged_at": None, "user": {"login": "me"}, "head": {"sha": "c"}, "base": {"ref": "main"}},
        {"number": 4, "state": "closed", "merged_at": None, "user": {"login": "me"}, "head": {"sha": "d"}, "base": {"ref": "main"}}],
    "repos/acme/widgets/pulls/1/comments": [{"id": 9, "user": {"login": "rev"}, "body": "x", "path": "a.ts", "line": 1, "commit_id": "a"}],
})
out = githost.fetch(gh, "/nonexistent", include_open=True)
check("fetch keeps only the author's merged or open PRs that have comments", [p["number"] for p in out["prs"]] == [1] and out["author"] == "me", out)
check("fetch skips PRs by others and closed-unmerged ones without reading their comments",
      not any(p.startswith(("repos/acme/widgets/pulls/2/", "repos/acme/widgets/pulls/4/")) for p in gh.asked), gh.asked)
check("fetch --only and --skip narrow the list",
      githost.fetch(gh, "/x", include_open=True, only={3})["prs"] == [] and githost.fetch(gh, "/x", skip={1})["prs"] == [])
bbf = FakeHost(where("bitbucket"), {"/user": {"uuid": "{me}", "display_name": "Me"},
                                    "/repositories/acme/widgets/pullrequests": {"values": [
                                        {"id": 5, "state": "MERGED", "author": {"uuid": "{me}", "display_name": "Me"}, "comment_count": 0}]}})
out = githost.fetch(bbf, "/x")
check("bitbucket fetch skips a PR whose comment_count is 0 without fetching its comments",
      out["prs"] == [] and not any("/comments" in p for p in bbf.asked) and 'q=author.uuid%3D%22%7Bme%7D%22' in bbf.asked[1], bbf.asked)

# ---------- MCP route ----------
with tempfile.TemporaryDirectory() as tmp:
    repo = os.path.join(tmp, "repo")
    os.makedirs(repo)
    subprocess.run(["git", "-C", repo, "init", "-q"], check=True)
    subprocess.run(["git", "-C", repo, "remote", "add", "origin", "git@bitbucket.org:acme/widgets.git"], check=True)
    files = {"pr.json": {"id": 42, "title": "T", "state": "MERGED", "author": {"display_name": "Me", "uuid": "{me}"},
                         "source": {"branch": {"name": "f"}, "commit": {"hash": "abc"}}, "destination": {"branch": {"name": "main"}}},
             "comments.json": [{"values": [{"id": 1, "user": {"display_name": "Sam"}, "created_on": "t1", "content": {"raw": "why?"},
                                            "inline": {"path": "a.ts", "to": 3}}], "next": "p2"},
                               {"values": [{"id": 2, "user": {"display_name": "Me"}, "created_on": "t2", "content": {"raw": "because"},
                                            "parent": {"id": 1}}]}]}
    for name, data in files.items():
        with open(os.path.join(tmp, name), "w") as f:
            json.dump(data, f)
    r = subprocess.run([sys.executable, os.path.join(HERE, "githost.py"), "normalize", "--kind", "bitbucket", "--repo", repo,
                        "--pr", os.path.join(tmp, "pr.json"), "--comments", os.path.join(tmp, "comments.json")],
                       capture_output=True, text=True, env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"))
    norm = json.loads(r.stdout or "{}")
    check("normalize turns saved bb_get pages into JSON", r.returncode == 0 and len(norm["prs"][0]["comments"]) == 2, r.stderr + r.stdout)

print(f"\n{len(fails)} failing" if fails else "\nall passing")
sys.exit(1 if fails else 0)
