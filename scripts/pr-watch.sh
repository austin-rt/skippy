#!/bin/bash
# pr-watch.sh <owner/repo> <number>
# Waits on one pull request and exits with one line naming everything that changed since its last notice: new
# reviews, new comments, newly failed checks, a new merge conflict, merged or closed. Run it in the background and start
# it again each time it exits while the pull request is open: the session that starts it spends nothing until it exits,
# and its exit is the notice. What it has reported is kept in PR_WATCH_STATE (~/.cache/pr-watch), so anything that
# lands between one exit and the next start is reported at once, your own replies included. A first watch takes what
# is there at its start as known. GitHub cannot push to this Mac, so the script asks it every PR_WATCH_INTERVAL seconds
# (60) and gives up after PR_WATCH_LIMIT seconds (7200) with a line saying so. A failed gh call is retried on the next
# round. Exits 0 on a change, 1 on bad usage, 2 when the pull request cannot be read at the start, 3 on giving up.
[ $# -eq 2 ] || { echo "usage: pr-watch.sh <owner/repo> <number>"; exit 1; }
repo=$1 pr=$2
interval=${PR_WATCH_INTERVAL:-60} limit=${PR_WATCH_LIMIT:-7200}
state_dir=${PR_WATCH_STATE:-~/.cache/pr-watch}
state=$state_dir/${repo//\//_}_$pr.json
mkdir -p "$state_dir"
errors=$(mktemp); trap 'rm -f "$errors"' EXIT
# A read counts only when gh exits 0 with JSON on stdout. gh's stderr (an update notice, an error) is kept apart.
view() {
  local out
  out=$(gh pr view "$pr" -R "$repo" --json state,mergeable,reviews,comments,statusCheckRollup 2>"$errors") &&
    jq -e . >/dev/null 2>&1 <<<"$out" && printf %s "$out"
}
error() { local e; e=$(tr '\n' ' ' <"$errors"); e=${e% }; echo "${e:-gh answered without JSON}"; }
failed='[.statusCheckRollup[]?
  | select((.conclusion // .state) | IN("FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"))
  | {name: (.name // .context), run: ((.name // .context) + " " + (.detailsUrl // .targetUrl // .startedAt // ""))}]'
summary="{reviews: (.reviews | length), comments: (.comments | length), failed: [$failed[].run],
  conflict: (.mergeable == \"CONFLICTING\")}"

now=$(view) || { echo "$repo#$pr: cannot read the pull request: $(error)"; exit 2; }
known=$(jq -ce . "$state" 2>/dev/null) || known=$(jq -c "$summary" <<<"$now")
start=$SECONDS err=
while :; do
  line=$(jq -r --argjson k "$known" "
    if .state == \"MERGED\" then \"merged\"
    elif .state == \"CLOSED\" then \"closed\"
    else [(.reviews[\$k.reviews:][] | \"new review by \(.author.login): \(.state)\"),
          (.comments[\$k.comments:][] | \"new comment by \(.author.login)\"),
          ([$failed[] | select(.run | IN(\$k.failed[]) | not) | .name] | select(length > 0) | \"failed check: \(join(\", \"))\"),
          (select(.mergeable == \"CONFLICTING\" and (\$k.conflict | not)) | \"merge conflict\")]
      | select(length > 0) | join(\", \") end" <<<"$now")
  if [ -n "$line" ]; then
    case $line in merged | closed) rm -f "$state" ;; *) jq -c "$summary" <<<"$now" >"$state" ;; esac
    echo "$repo#$pr: $line"; exit 0
  fi
  # A conflict reported once is known until the pull request reads mergeable again, so the next one sends a notice.
  known=$(jq -c --argjson k "$known" '$k + {conflict: ($k.conflict and .mergeable != "MERGEABLE")}' <<<"$now")
  if [ $((SECONDS - start)) -ge "$limit" ]; then
    echo "$known" >"$state"
    echo "$repo#$pr: no change in $((limit / 60)) minutes, gave up${err:+. Last gh error: $err}"; exit 3
  fi
  sleep "$interval"
  if out=$(view); then now=$out err=; else err=$(error); fi
done
