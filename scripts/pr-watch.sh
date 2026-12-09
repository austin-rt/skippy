#!/bin/bash
# pr-watch.sh <owner/repo> <number>
# Waits on one pull request and exits with one line when it changes: a new review, a new comment, a newly failed
# check, a new merge conflict, merged or closed. Run it in the background and start it again each time it exits while
# the pull request is open: the session that starts it spends nothing until it exits, and its exit is the notice.
# Reviews, comments, failed checks and a conflict already there at the start are known, and so are the signed-in gh
# user's own reviews and comments. GitHub cannot push to this Mac, so the script asks it every PR_WATCH_INTERVAL
# seconds (60) and gives up after PR_WATCH_LIMIT seconds (7200) with a line saying so. A failed gh call is retried on the
# next round. Exits 0 on a change, 1 on bad usage, 2 when the pull request cannot be read at the start, 3 on giving up.
[ $# -eq 2 ] || { echo "usage: pr-watch.sh <owner/repo> <number>"; exit 1; }
repo=$1 pr=$2
interval=${PR_WATCH_INTERVAL:-60} limit=${PR_WATCH_LIMIT:-7200}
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

now=$(view) || { echo "$repo#$pr: cannot read the pull request: $(error)"; exit 2; }
me=$(gh api user -q .login 2>/dev/null)
known=$(jq -c "{reviews: (.reviews | length), comments: (.comments | length), failed: [$failed[].run],
  conflict: (.mergeable == \"CONFLICTING\")}" <<<"$now")
start=$SECONDS err=
while :; do
  line=$(jq -r --argjson k "$known" --arg me "$me" "
    ([.reviews[\$k.reviews:][] | select(.author.login != \$me)][0]) as \$review
    | ([.comments[\$k.comments:][] | select(.author.login != \$me)][0]) as \$comment
    | [$failed[] | select(.run | IN(\$k.failed[]) | not) | .name] as \$new
    | if .state == \"MERGED\" then \"merged\"
      elif .state == \"CLOSED\" then \"closed\"
      elif \$review then \"new review by \(\$review.author.login): \(\$review.state)\"
      elif \$comment then \"new comment by \(\$comment.author.login)\"
      elif (\$new | length) > 0 then \"failed check: \(\$new | join(\", \"))\"
      elif .mergeable == \"CONFLICTING\" and (\$k.conflict | not) then \"merge conflict\"
      else empty end" <<<"$now")
  [ -n "$line" ] && { echo "$repo#$pr: $line"; exit 0; }
  if [ $((SECONDS - start)) -ge "$limit" ]; then
    echo "$repo#$pr: no change in $((limit / 60)) minutes, gave up${err:+. Last gh error: $err}"; exit 3
  fi
  sleep "$interval"
  if out=$(view); then now=$out err=; else err=$(error); fi
done
