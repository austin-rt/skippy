# Git hosts

How `pr-review` reaches a pull request on any host. Scripted reads go through `scripts/githost.py`, which holds every request path (`githost.py endpoints` prints them). This page covers which tool to use, the MCP stand-ins, linked tickets, and what is never called.

## Pick the tool, in this order

`githost.py detect <PR URL or local checkout>` names the host kind and whether its tool works. A self-hosted domain it cannot place takes `--kind github|bitbucket|gitlab` or `GITHOST_KIND`.

| Host | Use first | Then | When neither works |
|---|---|---|---|
| GitHub (github.com, Enterprise) | `gh` through `githost.py` | the GitHub MCP (`mcp__github__*`) | stop: install `gh` and run `gh auth login`, or connect the GitHub MCP |
| Bitbucket Cloud | the Bitbucket MCP (`bb_get`) when connected | `githost.py` REST with a token from the environment | stop: connect the Bitbucket MCP, or set the token below |
| GitLab (gitlab.com, self-hosted) | `glab` through `githost.py` | a GitLab MCP server | stop: install `glab` and run `glab auth login`, or connect a GitLab MCP |
| Bitbucket Server or Data Center, anything else | none | none | stop: not supported |

To check whether an MCP is connected, look its tools up with ToolSearch: `select:mcp__github__pull_request_read` for GitHub, `bb_get` for Bitbucket, `+gitlab merge request` for GitLab. When the tool for a host is missing, name the CLI or MCP that is missing and stop. Never guess what the host would return.

Bitbucket REST credentials for `githost.py`, read from the environment and never written anywhere:
- `BITBUCKET_EMAIL` and `BITBUCKET_API_TOKEN`, or the `ATLASSIAN_USER_EMAIL` and `ATLASSIAN_API_TOKEN` names the Bitbucket MCP server uses. The token must be a scoped Atlassian API token with `read:account`, `read:repository:bitbucket` and `read:pullrequest:bitbucket`. Bitbucket rejects a classic unscoped token with a 401.
- Or `BITBUCKET_ACCESS_TOKEN`, a repository or workspace access token. It cannot read `/user`, so `whoami` and `fetch` need the email and API token instead.

## Read only, on every host

Never post, reply, approve, request changes, resolve, merge, close, edit or push. `githost.py` only sends GET requests. These are never called:
- **GitHub MCP:** `add_comment_to_pending_review`, `add_issue_comment`, `add_reply_to_pull_request_comment`, `pull_request_review_write`, `update_pull_request`, `update_pull_request_branch`, `merge_pull_request`, `create_*`, `push_files`, `delete_*`, `issue_write`.
- **gh:** `gh pr review|comment|merge|close|edit|ready`, `gh issue comment|edit|close`, and any `gh api` call with `-f`, `-F` or a method other than GET.
- **glab:** `glab mr note|approve|merge|update|close`.
- **Bitbucket MCP:** `bb_post`, `bb_put`, `bb_patch`, `bb_delete`.

## Through an MCP stand-in

| Read | GitHub MCP | Bitbucket MCP (`bb_get` path) | GitLab MCP |
|---|---|---|---|
| the PR | `pull_request_read` method `get` | `/repositories/<ws>/<repo>/pullrequests/<id>` | get merge request |
| changed files | `pull_request_read` method `get_files` | `.../pullrequests/<id>/diffstat` | merge request diffs |
| the diff | `pull_request_read` method `get_diff` | `.../pullrequests/<id>/diff` | merge request diffs |
| comments | `pull_request_read` methods `get_review_comments`, `get_reviews`, `get_comments` | `.../pullrequests/<id>/comments`, following `next` | merge request discussions |
| the signed-in user | `get_me` | `/user` | current user |
| a file at a commit | `get_file_contents` with `sha` | `/repositories/<ws>/<repo>/src/<commit>/<path>` | repository file raw at `ref` |
| code search | `search_code` with `repo:` or `org:` | `/workspaces/<ws>/search/code?search_query=...` | project or group blob search |
| the author's PRs | `search_pull_requests` with `is:pr author:@me repo:<owner>/<repo>` | `.../pullrequests?state=MERGED&state=OPEN&q=author.uuid="<uuid>"` | merge requests with `author_username` |

The exact `bb_get` paths are the `bitbucket` entries of `githost.py endpoints --kind bitbucket`.

To feed the record from an MCP, save each payload unfiltered (for `bb_get`: `outputFormat` json and no `jq`), one file per call. A file can hold one page or a list of pages. GitHub review threads are accepted as `get_review_comments` returns them. Then, per PR:

```
python3 githost.py normalize --kind <kind> --repo <checkout> --pr pr.json --comments comments.json \
  [--reviews reviews.json --issue-comments issue-comments.json] > pr-<number>.json
```

`--reviews` and `--issue-comments` are GitHub only. For GitLab, `--comments` takes the discussions.

## The PR head in a local clone

`githost.py pr <ref>` returns `fetch_ref`:
- **GitHub:** `pull/<n>/head`, which also covers PRs from forks.
- **GitLab:** `merge-requests/<n>/head`.
- **Bitbucket:** the source branch name. When `head_repo` differs from the repo, the branch lives in that fork: fetch it from the fork's URL.

`git fetch origin <base> "+<fetch_ref>:refs/remotes/origin/pr/<n>"` then leaves the head at `origin/pr/<n>`.

## Comments pasted by hand

- **GitHub:** a review comment can target a line, a range or the whole file.
- **Bitbucket:** an inline comment takes a path with no line for file-level feedback.
- **GitLab:** there is no file-level comment. Anchor on the first changed line and say the comment covers the file.

## Tickets

- Take the key from the branch name or the PR title (`[A-Z][A-Z0-9]+-\d+`), or a same-host issue reference (`#123`, "Closes #123").
- **Jira:** the Atlassian MCP when connected. Find its tools with ToolSearch (`jira issue`).
- **Linear:** the Linear MCP when connected (`linear issue`).
- **Same-host issues:** `gh issue view`, `glab issue view`, or the host MCP's issue read.
- When the tracker has no connected tool, say so and continue without the ticket.

A ticket cited in anything written for a person is an inline link (the Writing style rules).
