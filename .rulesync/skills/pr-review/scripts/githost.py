#!/usr/bin/env python3
"""Read-only adapter for pull requests on any supported git host.

Every host request that pr-review makes goes through this file, so the per-host
commands live in one place. It only issues GET requests and has no code path that writes to a host.

Hosts and the tool used for each:
  github     gh CLI, for github.com and any GitHub Enterprise host gh is logged in to
  bitbucket  Bitbucket Cloud REST API, with a token from the environment (see bitbucket_auth)
  gitlab     glab CLI, for gitlab.com and any self-hosted GitLab glab is logged in to
When the tool is missing, `detect` names what to install and which MCP server can stand in
(../hosts.md). Nothing is guessed: an unknown host stops with an error.

Subcommands (JSON on stdout unless noted):
  detect [URL|PATH]                     host kind, owner, repo, PR number, the tool to use or what is missing
  whoami [--repo R]                     {id, name} of the authenticated user 
  pr REF                                one PR, normalized, with fetch_ref (the refspec that fetches its head)
  files REF                             changed files with status and line counts
  comments REF                          every comment on the PR, normalized, replies linked by parent id
  prs [--repo R] [--state S] [--mine]   PR list; S is a comma list of open, merged, closed
  fetch PATH [--include-open] [--only N,N] [--skip N,N]
                                        the authenticated user's PRs that have comments, as JSON
  file --ref SHA [--repo R] PATH        a file's text at a commit (raw text, not JSON)
  search [--repo R] [--all-repos] QUERY code search in the repo, or across its owner with --all-repos
  endpoints [--kind K]                  the GET paths used here, for an MCP stand-in to call
  normalize --kind K --pr F [--comments F] [--reviews F] [--issue-comments F] [--repo R]
                                        raw REST or MCP payloads saved to files, turned into the same JSON
REF is a PR URL, or a PR number with --repo. R is a local checkout or a repo URL (default: the current directory).
--dry-run prints the requests a subcommand would send, without sending them or needing credentials.
--kind, or GITHOST_KIND in the environment, sets the host kind for a self-hosted domain detection cannot place.
"""
import argparse
import base64
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
KINDS = ("github", "bitbucket", "gitlab")
BITBUCKET_API = "https://api.bitbucket.org/2.0"

# Base paths for every request, per host. Filters (state, author) are appended by the functions below.
ENDPOINTS = {
    "github": {
        "user": "user",
        "pulls": "repos/{owner}/{repo}/pulls?state={state}",
        "pull": "repos/{owner}/{repo}/pulls/{number}",
        "files": "repos/{owner}/{repo}/pulls/{number}/files",
        "review_comments": "repos/{owner}/{repo}/pulls/{number}/comments",
        "reviews": "repos/{owner}/{repo}/pulls/{number}/reviews",
        "issue_comments": "repos/{owner}/{repo}/issues/{number}/comments",
        "file": "repos/{owner}/{repo}/contents/{path}?ref={ref}",
        "search": "search/code?q={query}",
    },
    "bitbucket": {
        "user": "/user",
        "pulls": "/repositories/{owner}/{repo}/pullrequests?{states}",
        "pull": "/repositories/{owner}/{repo}/pullrequests/{number}",
        "files": "/repositories/{owner}/{repo}/pullrequests/{number}/diffstat",
        "comments": "/repositories/{owner}/{repo}/pullrequests/{number}/comments",
        "file": "/repositories/{owner}/{repo}/src/{ref}/{path}",
        "search": "/workspaces/{owner}/search/code?search_query={query}",
    },
    "gitlab": {
        "user": "user",
        "pulls": "projects/{project}/merge_requests?state={state}",
        "pull": "projects/{project}/merge_requests/{number}",
        "files": "projects/{project}/merge_requests/{number}/diffs",
        "discussions": "projects/{project}/merge_requests/{number}/discussions",
        "file": "projects/{project}/repository/files/{path}/raw?ref={ref}",
        "search": "projects/{project}/search?scope=blobs&search={query}",
        "group_search": "groups/{group}/search?scope=blobs&search={query}",
    },
}

STAND_IN = {
    "github": "the GitHub MCP (mcp__github__*)",
    "bitbucket": "the Bitbucket MCP (bb_get)",
    "gitlab": "a GitLab MCP server",
}

PR_URLS = [
    ("github", re.compile(r"^https?://(?P<host>[^/]+)/(?P<path>[^/]+/[^/]+)/pull/(?P<number>\d+)")),
    ("bitbucket", re.compile(r"^https?://(?P<host>[^/]+)/(?P<path>[^/]+/[^/]+)/pull-requests/(?P<number>\d+)")),
    ("gitlab", re.compile(r"^https?://(?P<host>[^/]+)/(?P<path>.+?)/-/merge_requests/(?P<number>\d+)")),
]
BITBUCKET_SERVER = re.compile(r"/projects/[^/]+/repos/[^/]+|/scm/")


class HostError(Exception):
    pass


# ---------- where the repo lives ----------

def parse_repo_url(url):
    """(host, owner, repo) from a git remote or web URL, or None. owner keeps GitLab subgroups as a/b."""
    url = (url or "").strip()
    m = re.match(r"^[a-z][\w.+-]*://(?:[^@/]+@)?(?P<host>[^/:]+)(?::\d+)?/(?P<path>.+)$", url, re.I)
    if not m:
        m = re.match(r"^(?:[^@/]+@)?(?P<host>[^/:]+):(?P<path>[^/].*)$", url)
    if not m:
        return None
    path = re.sub(r"(\.git)?/*$", "", m.group("path"))
    path = path.split("/-/")[0]
    parts = [p for p in path.split("/") if p]
    if len(parts) < 2:
        return None
    return m.group("host").lower(), "/".join(parts[:-1]), parts[-1]


def origin_url(path):
    r = subprocess.run(["git", "-C", path, "remote", "get-url", "origin"], capture_output=True, text=True)
    if r.returncode != 0:
        raise HostError(f"{path} has no origin remote: {r.stderr.strip()}")
    return r.stdout.strip()


def logged_in(cli, host):
    if not shutil.which(cli):
        return False
    try:
        r = subprocess.run([cli, "auth", "status", "--hostname", host], capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return r.returncode == 0


def bitbucket_auth():
    """Authorization header value for Bitbucket Cloud, or None.

    BITBUCKET_ACCESS_TOKEN is a repository or workspace access token (Bearer). Otherwise an Atlassian account email
    plus a scoped API token (Basic), under BITBUCKET_* or the ATLASSIAN_* names the Bitbucket MCP server uses.
    """
    bearer = os.environ.get("BITBUCKET_ACCESS_TOKEN")
    if bearer:
        return "Bearer " + bearer
    email = os.environ.get("BITBUCKET_EMAIL") or os.environ.get("ATLASSIAN_USER_EMAIL")
    token = os.environ.get("BITBUCKET_API_TOKEN") or os.environ.get("ATLASSIAN_API_TOKEN")
    if email and token:
        return "Basic " + base64.b64encode(f"{email}:{token}".encode()).decode()
    return None


def resolve_kind(host, url, forced=None):
    forced = forced or os.environ.get("GITHOST_KIND")
    if forced:
        if forced not in KINDS:
            raise HostError(f"unknown host kind {forced!r}; use one of {', '.join(KINDS)}")
        return forced
    if host == "github.com" or host.endswith(".ghe.com"):
        return "github"
    if host == "bitbucket.org":
        return "bitbucket"
    if host == "gitlab.com" or "gitlab" in host or "/-/merge_requests/" in url:
        return "gitlab"
    if "bitbucket" in host or BITBUCKET_SERVER.search(url):
        raise HostError(f"{host} looks like Bitbucket Server or Data Center; only Bitbucket Cloud is supported")
    if logged_in("gh", host):
        return "github"
    if logged_in("glab", host):
        return "gitlab"
    return None


def pick_tool(kind, host):
    """(tool, None) when the host can be read from here, else (None, what is missing)."""
    if kind == "github":
        if not shutil.which("gh"):
            return None, "gh is not installed (brew install gh, then gh auth login)"
        if not logged_in("gh", host):
            return None, f"gh is not logged in to {host} (gh auth login --hostname {host})"
        return "gh", None
    if kind == "gitlab":
        if not shutil.which("glab"):
            return None, "glab is not installed (brew install glab, then glab auth login)"
        if not logged_in("glab", host):
            return None, f"glab is not logged in to {host} (glab auth login --hostname {host})"
        return "glab", None
    if bitbucket_auth():
        return "rest", None
    return None, ("no Bitbucket Cloud token in the environment: set BITBUCKET_EMAIL and BITBUCKET_API_TOKEN "
                  "(a scoped Atlassian API token with read:account, read:repository:bitbucket and "
                  "read:pullrequest:bitbucket), or BITBUCKET_ACCESS_TOKEN (a repository or workspace access token)")


def locate(spec=None, kind=None):
    """Where a PR URL, repo URL or local checkout lives: kind, host, owner, repo, number, tool."""
    spec = spec or os.getcwd()
    expanded = os.path.expanduser(spec)
    if os.path.isdir(expanded):
        url, source = origin_url(expanded), f"origin of {expanded}"
    else:
        url, source = spec, "url"
    number = None
    for _, rx in PR_URLS:
        m = rx.match(url)
        if m:
            host, path, number = m.group("host").lower(), m.group("path"), int(m.group("number"))
            owner, _, repo = path.rpartition("/")
            break
    else:
        parsed = parse_repo_url(url)
        if not parsed:
            raise HostError(f"cannot read a host and repo from {url!r}")
        host, owner, repo = parsed
    found = resolve_kind(host, url, kind)
    if found is None:
        raise HostError(f"cannot tell which host {host} is; pass --kind github|bitbucket|gitlab "
                        f"or log the matching CLI in to {host}")
    if found in ("github", "bitbucket") and "/" in owner:
        # a web URL such as .../owner/repo/tree/main: only the first two segments name the repo
        owner, repo = f"{owner}/{repo}".split("/")[:2]
    tool, missing = pick_tool(found, host)
    return {"kind": found, "host": host, "owner": owner, "repo": repo, "number": number, "source": source,
            "tool": tool, "missing": missing, "stand_in": None if tool else STAND_IN[found]}


# ---------- requests ----------

class Host:
    def __init__(self, where, dry=False):
        self.kind, self.host, self.owner, self.repo = where["kind"], where["host"], where["owner"], where["repo"]
        self.tool, self.missing, self.dry = where["tool"], where["missing"], dry
        self.requests = []

    @property
    def project(self):
        return urllib.parse.quote(f"{self.owner}/{self.repo}", safe="")

    def path(self, name, **kw):
        fields = {"owner": self.owner, "repo": self.repo, "project": self.project}
        fields.update(kw)
        return ENDPOINTS[self.kind][name].format(**fields)

    def get(self, path, raw=False):
        if self.kind == "bitbucket":
            return self._get_bitbucket(path, raw)
        cli = "gh" if self.kind == "github" else "glab"
        argv = [cli, "api", "--method", "GET"]
        if self.kind == "gitlab" or self.host != "github.com":
            argv += ["--hostname", self.host]
        if raw and self.kind == "github":
            argv += ["-H", "Accept: application/vnd.github.raw+json"]
        argv.append(path)
        if self.dry:
            self.requests.append(" ".join(shlex.quote(a) for a in argv))
            return None
        if not self.tool:
            raise HostError(f"cannot read {self.host}: {self.missing}. Stand-in: {STAND_IN[self.kind]}")
        r = subprocess.run(argv, capture_output=True, text=True, timeout=180)
        if r.returncode != 0:
            raise HostError(f"{cli} api {path} failed: {(r.stderr or r.stdout).strip()[:600]}")
        return r.stdout if raw else json.loads(r.stdout or "null")

    def _get_bitbucket(self, path, raw):
        url = path if path.startswith("https://") else BITBUCKET_API + path
        if not url.startswith(BITBUCKET_API + "/"):
            raise HostError(f"refusing to send Bitbucket credentials to {url}")
        auth = bitbucket_auth()
        if self.dry:
            self.requests.append(f"GET {url}" + ("" if auth else "   (no token set, would stop here)"))
            return None
        if not auth:
            raise HostError(f"cannot read bitbucket.org: {self.missing}. Stand-in: {STAND_IN['bitbucket']}")
        req = urllib.request.Request(url, method="GET", headers={
            "Authorization": auth, "Accept": "*/*" if raw else "application/json", "User-Agent": "githost.py"})
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                body = resp.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")[:600]
            hint = (" Bitbucket rejects classic unscoped Atlassian tokens; use a scoped API token with read:account, "
                    "read:repository:bitbucket and read:pullrequest:bitbucket." if e.code == 401 else "")
            raise HostError(f"GET {url} returned {e.code}: {detail}{hint}")
        return body if raw else json.loads(body or "null")

    def all(self, path, per_page=100):
        """Every item across pages."""
        sep = "&" if "?" in path else "?"
        out = []
        if self.kind == "bitbucket":
            url = f"{path}{sep}pagelen={per_page}"
            while url:
                data = self.get(url) or {}
                out += data.get("values") or []
                nxt = data.get("next")
                url = nxt if nxt and nxt.startswith(BITBUCKET_API + "/") else None
            return out
        page = 1
        while True:
            items = self.get(f"{path}{sep}per_page={per_page}&page={page}") or []
            out += items
            if len(items) < per_page:
                return out
            page += 1


# ---------- normalizers (one per host; also fed by `normalize` with MCP output) ----------

def _login(c):
    u = c.get("user") or c.get("author")
    if isinstance(u, dict):
        return u.get("login") or u.get("username") or u.get("display_name") or ""
    return u or ""


def github_pr(p):
    merged = bool(p.get("merged_at") or p.get("merged"))
    state = "MERGED" if merged else ("OPEN" if p.get("state") == "open" else "CLOSED")
    head, base, login = p.get("head") or {}, p.get("base") or {}, _login(p)
    number = p.get("number")
    return {"number": number, "title": p.get("title") or "", "state": state, "author": login, "author_id": login,
            "head_sha": head.get("sha") or "", "head_ref": head.get("ref") or "",
            "head_repo": (head.get("repo") or {}).get("full_name") or "",
            "base_ref": base.get("ref") or "", "base_sha": base.get("sha") or "",
            "merged_at": p.get("merged_at") or "", "url": p.get("html_url") or "",
            "description": p.get("body") or "", "fetch_ref": f"pull/{number}/head", "comment_count": None}


def _github_thread_comments(threads):
    """MCP review_threads to REST-shaped review comments: first comment is the root, the rest reply to it."""
    out = []
    for t in threads:
        root = None
        for c in t.get("comments") or []:
            cid = c.get("id")
            m = re.search(r"discussion_r(\d+)", c.get("html_url") or "")
            if m:
                cid = int(m.group(1))
            out.append({**c, "id": cid, "in_reply_to_id": root, "created_at": c.get("created_at")})
            root = root or cid
    return out


def github_comments(review_comments, reviews, issue_comments):
    out = []
    flat = []
    for c in review_comments or []:
        flat += _github_thread_comments([c]) if "comments" in c and "body" not in c else [c]
    for c in flat:
        line, commit = c.get("line"), c.get("commit_id")
        if line is None:
            line, commit = c.get("original_line"), c.get("original_commit_id")
        out.append({"id": c.get("id"), "kind": "review_comment", "user": _login(c), "created": c.get("created_at") or "",
                    "body": c.get("body") or "", "path": c.get("path"), "line": line,
                    "side": "old" if c.get("side") == "LEFT" else "new", "commit": commit,
                    "parent": c.get("in_reply_to_id") or 0})
    for r in reviews or []:
        if (r.get("body") or "") == "" and r.get("state") not in ("APPROVED", "CHANGES_REQUESTED"):
            continue
        out.append({"id": r.get("id"), "kind": "review", "user": _login(r), "created": r.get("submitted_at") or "",
                    "body": r.get("body") or "", "review_state": r.get("state"), "parent": 0})
    for c in issue_comments or []:
        out.append({"id": c.get("id"), "kind": "issue_comment", "user": _login(c), "created": c.get("created_at") or "",
                    "body": c.get("body") or "", "parent": 0})
    return out


def bitbucket_pr(p):
    author, src, dst = p.get("author") or {}, p.get("source") or {}, p.get("destination") or {}
    state = {"MERGED": "MERGED", "OPEN": "OPEN"}.get(p.get("state"), "CLOSED")
    head_ref = (src.get("branch") or {}).get("name") or ""
    return {"number": p.get("id"), "title": p.get("title") or "", "state": state,
            "author": author.get("display_name") or "", "author_id": author.get("uuid") or "",
            "head_sha": (src.get("commit") or {}).get("hash") or "", "head_ref": head_ref,
            "head_repo": (src.get("repository") or {}).get("full_name") or "",
            "base_ref": (dst.get("branch") or {}).get("name") or "", "base_sha": (dst.get("commit") or {}).get("hash") or "",
            "merged_at": "", "url": ((p.get("links") or {}).get("html") or {}).get("href") or "",
            "description": p.get("description") or "", "fetch_ref": head_ref, "comment_count": p.get("comment_count")}


def bitbucket_comments(values):
    out = []
    for c in values or []:
        inline = c.get("inline") or {}
        to, frm = inline.get("to"), inline.get("from")
        out.append({"id": c.get("id"), "kind": "review_comment" if inline.get("path") else "comment",
                    "user": (c.get("user") or {}).get("display_name") or "", "created": c.get("created_on") or "",
                    "body": (c.get("content") or {}).get("raw") or "", "path": inline.get("path"), "line": to or frm,
                    "side": "new" if to else ("old" if frm else None), "parent": (c.get("parent") or {}).get("id") or 0,
                    "deleted": bool(c.get("deleted"))})
    return out


def gitlab_pr(p):
    author, refs = p.get("author") or {}, p.get("diff_refs") or {}
    state = {"merged": "MERGED", "opened": "OPEN", "locked": "OPEN"}.get(p.get("state"), "CLOSED")
    number = p.get("iid")
    return {"number": number, "title": p.get("title") or "", "state": state,
            "author": author.get("username") or "", "author_id": author.get("username") or "",
            "head_sha": p.get("sha") or refs.get("head_sha") or "", "head_ref": p.get("source_branch") or "",
            "head_repo": "", "base_ref": p.get("target_branch") or "", "base_sha": refs.get("base_sha") or "",
            "merged_at": p.get("merged_at") or "", "url": p.get("web_url") or "", "description": p.get("description") or "",
            "fetch_ref": f"merge-requests/{number}/head", "comment_count": p.get("user_notes_count")}


GITLAB_REVIEW_NOTES = (("approved this merge request", "APPROVED"), ("requested changes", "CHANGES_REQUESTED"))


def gitlab_comments(discussions):
    """Discussions to comments. System notes are activity events, not comments, so only approvals are kept."""
    out = []
    for d in discussions or []:
        root = None
        for n in d.get("notes") or []:
            who = (n.get("author") or {}).get("username") or ""
            if n.get("system"):
                body = n.get("body") or ""
                for prefix, state in GITLAB_REVIEW_NOTES:
                    if body.startswith(prefix):
                        out.append({"id": n.get("id"), "kind": "review", "user": who, "created": n.get("created_at") or "",
                                    "body": "", "review_state": state, "parent": 0})
                continue
            pos = n.get("position") or {}
            new_line, old_line = pos.get("new_line"), pos.get("old_line")
            path = (pos.get("new_path") or pos.get("old_path")) if pos else None
            out.append({"id": n.get("id"), "kind": "review_comment" if path else "comment", "user": who,
                        "created": n.get("created_at") or "", "body": n.get("body") or "", "path": path,
                        "line": new_line or old_line, "side": "new" if new_line else ("old" if old_line else None),
                        "commit": pos.get("head_sha") if new_line else None, "parent": root or 0})
            root = root or n.get("id")
    return out


NORMALIZE_PR = {"github": github_pr, "bitbucket": bitbucket_pr, "gitlab": gitlab_pr}


# ---------- operations ----------

def whoami(h):
    u = h.get(h.path("user")) or {}
    if h.kind == "bitbucket":
        return {"id": u.get("uuid"), "name": u.get("display_name")}
    if h.kind == "gitlab":
        return {"id": u.get("username"), "name": u.get("name") or u.get("username")}
    return {"id": u.get("login"), "name": u.get("name") or u.get("login")}


def get_pr(h, number):
    return NORMALIZE_PR[h.kind](h.get(h.path("pull", number=number)) or {"number": number, "id": number, "iid": number})


def get_comments(h, number):
    if h.kind == "github":
        return github_comments(h.all(h.path("review_comments", number=number)), h.all(h.path("reviews", number=number)),
                               h.all(h.path("issue_comments", number=number)))
    if h.kind == "bitbucket":
        return bitbucket_comments(h.all(h.path("comments", number=number)))
    return gitlab_comments(h.all(h.path("discussions", number=number)))


def _diff_counts(diff):
    lines = (diff or "").splitlines()
    return (sum(1 for l in lines if l.startswith("+") and not l.startswith("+++")),
            sum(1 for l in lines if l.startswith("-") and not l.startswith("---")))


def get_files(h, number):
    if h.kind == "github":
        return [{"path": f.get("filename"), "status": f.get("status"), "additions": f.get("additions"),
                 "deletions": f.get("deletions"), "previous_path": f.get("previous_filename")}
                for f in h.all(h.path("files", number=number))]
    if h.kind == "bitbucket":
        return [{"path": (d.get("new") or d.get("old") or {}).get("path"), "status": d.get("status"),
                 "additions": d.get("lines_added"), "deletions": d.get("lines_removed"),
                 "previous_path": (d.get("old") or {}).get("path") if d.get("status") == "renamed" else None}
                for d in h.all(h.path("files", number=number))]
    out = []
    for d in h.all(h.path("files", number=number)):
        status = ("added" if d.get("new_file") else "removed" if d.get("deleted_file")
                  else "renamed" if d.get("renamed_file") else "modified")
        add, rem = _diff_counts(d.get("diff"))
        out.append({"path": d.get("new_path"), "status": status, "additions": add, "deletions": rem,
                    "previous_path": d.get("old_path") if status == "renamed" else None})
    return out


def list_prs(h, states, author=None):
    """PRs in any of `states` (open, merged, closed), optionally by one author id."""
    if h.kind == "github":
        api_state = "open" if states == {"open"} else ("closed" if "open" not in states else "all")
        prs = [github_pr(p) for p in h.all(h.path("pulls", state=api_state))]
    elif h.kind == "bitbucket":
        wanted = {"open": ["OPEN"], "merged": ["MERGED"], "closed": ["DECLINED", "SUPERSEDED"]}
        path = h.path("pulls", states="&".join(f"state={s}" for st in sorted(states) for s in wanted[st]))
        if author:
            path += "&q=" + urllib.parse.quote(f'author.uuid="{author}"')
        prs = [bitbucket_pr(p) for p in h.all(path, per_page=50)]
    else:
        prs = []
        for st in sorted(states):
            path = h.path("pulls", state={"open": "opened"}.get(st, st))
            if author:
                path += "&author_username=" + urllib.parse.quote(author)
            prs += [gitlab_pr(p) for p in h.all(path)]
    prs = [p for p in prs if p["state"].lower() in states and (not author or p["author_id"] == author)]
    return sorted(prs, key=lambda p: p["number"] or 0)


def fetch(h, repo_path, include_open=False, only=None, skip=None):
    """The authenticated user's merged (and optionally open) PRs that have comments, as JSON."""
    me = whoami(h)["id"] or ("<you>" if h.dry else None)
    if not me:
        raise HostError("could not read the authenticated user")
    states = {"merged", "open"} if include_open else {"merged"}
    prs = list_prs(h, states, author=me)
    skip = set(skip or [])
    out = []
    for pr in prs:
        n = pr["number"]
        if (only and n not in only) or n in skip or pr.get("comment_count") == 0:
            continue
        comments = get_comments(h, n)
        if not any(not c.get("deleted") for c in comments):
            continue
        entry = {k: v for k, v in pr.items() if k not in ("description", "comment_count")}
        entry["comments"] = comments
        out.append(entry)
        print(f"fetched pr-{n} ({len(comments)} comments)", file=sys.stderr)
    return {"host": h.host, "kind": h.kind, "owner": h.owner, "repo": h.repo, "author": me, "prs": out}


def get_file(h, ref, path):
    if h.kind == "gitlab":
        return h.get(h.path("file", path=urllib.parse.quote(path, safe=""), ref=urllib.parse.quote(ref)), raw=True)
    return h.get(h.path("file", path=urllib.parse.quote(path, safe="/"), ref=urllib.parse.quote(ref)), raw=True)


def search(h, query, all_repos=False):
    if h.kind == "github":
        scopes = [f"org:{h.owner}", f"user:{h.owner}"] if all_repos else [f"repo:{h.owner}/{h.repo}"]
        for i, scope in enumerate(scopes):
            try:
                data = h.get(h.path("search", query=urllib.parse.quote(f"{query} {scope}")) + "&per_page=50") or {}
                break
            except HostError:
                if i == len(scopes) - 1:
                    raise
        return [{"repo": (i.get("repository") or {}).get("full_name"), "path": i.get("path"), "url": i.get("html_url")}
                for i in data.get("items") or []]
    if h.kind == "bitbucket":
        q = query if all_repos else f"{query} repo:{h.repo}"
        out = []
        for v in h.all(h.path("search", query=urllib.parse.quote(q)), per_page=50):
            f = v.get("file") or {}
            lines = [l.get("line") for m in v.get("content_matches") or [] for l in m.get("lines") or [] if l.get("segments")]
            out.append({"repo": (((f.get("commit") or {}).get("repository")) or {}).get("full_name"),
                        "path": f.get("path"), "line": lines[0] if lines else None})
        return out
    name = "group_search" if all_repos else "search"
    path = h.path(name, group=urllib.parse.quote(h.owner, safe=""), query=urllib.parse.quote(query))
    return [{"repo": r.get("project_id"), "path": r.get("path"), "line": r.get("startline"), "snippet": r.get("data")}
            for r in (h.get(path + "&per_page=50") or [])]


def _load(path):
    if not path:
        return []
    with open(path) as f:
        data = json.load(f)
    if isinstance(data, dict):
        for key in ("values", "items", "review_threads", "result"):
            if key in data:
                return _load_value(data[key])
        return [data]
    return _load_value(data)


def _load_value(v):
    """A list of items, or a list of pages each holding values/items, flattened to items."""
    if isinstance(v, dict):
        return v.get("values") or v.get("items") or v.get("review_threads") or [v]
    out = []
    for x in v or []:
        if isinstance(x, dict) and any(k in x for k in ("values", "review_threads")) and "id" not in x:
            out += x.get("values") or x.get("review_threads") or []
        elif isinstance(x, list):
            out += x
        else:
            out.append(x)
    return out


def normalize(kind, where, pr_file, comments_file=None, reviews_file=None, issue_comments_file=None):
    with open(pr_file) as f:
        raw_pr = json.load(f)
    pr = NORMALIZE_PR[kind](raw_pr)
    if kind == "github":
        comments = github_comments(_load(comments_file), _load(reviews_file), _load(issue_comments_file))
    elif kind == "bitbucket":
        comments = bitbucket_comments(_load(comments_file))
    else:
        comments = gitlab_comments(_load(comments_file))
    entry = {k: v for k, v in pr.items() if k not in ("description", "comment_count")}
    entry["comments"] = comments
    return {"host": where["host"], "kind": kind, "owner": where["owner"], "repo": where["repo"], "prs": [entry]}


# ---------- CLI ----------

def _ids(s):
    return {int(x) for x in s.split(",") if x.strip()} if s else set()


def _ref(args):
    """Host and PR number from REF (a PR URL, or a number with --repo)."""
    if re.fullmatch(r"#?\d+", args.ref):
        where = locate(args.repo, args.kind)
        where["number"] = int(args.ref.lstrip("#"))
    else:
        where = locate(args.ref, args.kind)
        if where["number"] is None:
            raise HostError(f"{args.ref!r} is not a pull request URL")
    return where


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--kind", choices=KINDS, help="host kind, for a self-hosted domain detection cannot place")
    ap.add_argument("--dry-run", action="store_true", help="print the requests instead of sending them")
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--kind", choices=KINDS, default=argparse.SUPPRESS)
    common.add_argument("--dry-run", action="store_true", default=argparse.SUPPRESS)
    sub = ap.add_subparsers(dest="cmd", required=True)

    def cmd(name):
        return sub.add_parser(name, parents=[common])

    p = cmd("detect"); p.add_argument("target", nargs="?")
    p = cmd("whoami"); p.add_argument("--repo")
    for name in ("pr", "files", "comments"):
        p = cmd(name); p.add_argument("ref"); p.add_argument("--repo")
    p = cmd("prs"); p.add_argument("--repo"); p.add_argument("--state", default="open"); p.add_argument("--mine", action="store_true")
    p = cmd("fetch"); p.add_argument("repo_path"); p.add_argument("--include-open", action="store_true")
    p.add_argument("--only", default=""); p.add_argument("--skip", default="")
    p = cmd("file"); p.add_argument("path"); p.add_argument("--ref", required=True); p.add_argument("--repo")
    p = cmd("search"); p.add_argument("query"); p.add_argument("--repo"); p.add_argument("--all-repos", action="store_true")
    cmd("endpoints")
    p = cmd("normalize"); p.add_argument("--pr", required=True); p.add_argument("--comments")
    p.add_argument("--reviews"); p.add_argument("--issue-comments"); p.add_argument("--repo")
    a = ap.parse_args(argv)

    try:
        if a.cmd == "endpoints":
            out = {k: ENDPOINTS[k] for k in ([a.kind] if a.kind else KINDS)}
            print(json.dumps(out, indent=1))
            return 0
        if a.cmd == "detect":
            print(json.dumps(locate(a.target, a.kind), indent=1))
            return 0
        if a.cmd == "normalize":
            where = locate(a.repo, a.kind)
            print(json.dumps(normalize(a.kind or where["kind"], where, a.pr, a.comments, a.reviews, a.issue_comments), indent=1))
            return 0
        if a.cmd in ("pr", "files", "comments"):
            where = _ref(a)
        else:
            where = locate(getattr(a, "repo", None) or getattr(a, "repo_path", None), a.kind)
        h = Host(where, dry=a.dry_run)
        if a.cmd == "whoami":
            result = whoami(h)
        elif a.cmd == "pr":
            result = get_pr(h, where["number"])
        elif a.cmd == "files":
            result = get_files(h, where["number"])
        elif a.cmd == "comments":
            result = get_comments(h, where["number"])
        elif a.cmd == "prs":
            states = {s.strip() for s in a.state.split(",") if s.strip()}
            bad = states - {"open", "merged", "closed"}
            if bad:
                raise HostError(f"unknown state(s) {', '.join(sorted(bad))}")
            result = list_prs(h, states, author=whoami(h)["id"] if a.mine else None)
            result = [{k: p[k] for k in ("number", "title", "state", "author", "url", "head_ref", "base_ref")} for p in result]
        elif a.cmd == "fetch":
            result = fetch(h, os.path.expanduser(a.repo_path), a.include_open, _ids(a.only), _ids(a.skip))
        elif a.cmd == "file":
            result = get_file(h, a.ref, a.path)
            if not a.dry_run:
                sys.stdout.write(result or "")
                return 0
        else:
            result = search(h, a.query, a.all_repos)
        if a.dry_run:
            result = {"dry_run": True, "kind": h.kind, "host": h.host, "tool": h.tool, "missing": h.missing,
                      "requests": h.requests}
        print(json.dumps(result, indent=1))
        return 0
    except HostError as e:
        print(f"githost: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
