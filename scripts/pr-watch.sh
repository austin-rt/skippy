#!/bin/bash
# pr-watch.sh <owner/repo> <number>
# Waits on one pull request and exits with one line when it changes: a new review, a new comment, a failed check, a
# merge conflict, merged or closed. Run it in the background: the session that starts it spends nothing until it exits,
# and its exit is the notice. GitHub cannot push to this Mac, so the script asks it every PR_WATCH_INTERVAL seconds (60)
# and gives up after PR_WATCH_LIMIT seconds (7200) with a line saying so. A failed gh call is retried on the next round.
# Exits 0 on a change, 1 on bad usage, 2 when the pull request cannot be read at the start, 3 on giving up.
[ $# -eq 2 ] || { echo "usage: pr-watch.sh <owner/repo> <number>"; exit 1; }
repo=$1 pr=$2
interval=${PR_WATCH_INTERVAL:-60} limit=${PR_WATCH_LIMIT:-7200}
view() { gh pr view "$pr" -R "$repo" --json state,mergeable,reviews,comments,statusCheckRollup 2>&1; }

now=$(view) || { echo "$repo#$pr: cannot read the pull request: $now"; exit 2; }
# Reviews and comments already there when the watch starts are known, so only later ones count.
reviews=$(jq '.reviews | length' <<<"$now") comments=$(jq '.comments | length' <<<"$now")
start=$SECONDS err=
while :; do
  line=$(jq -r --argjson r "$reviews" --argjson c "$comments" '
    [.statusCheckRollup[]?
      | select((.conclusion // .state) | IN("FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"))
      | .name // .context] as $failed
    | if .state == "MERGED" then "merged"
      elif .state == "CLOSED" then "closed"
      elif (.reviews | length) > $r then .reviews[$r] | "new review by \(.author.login): \(.state)"
      elif (.comments | length) > $c then .comments[$c] | "new comment by \(.author.login)"
      elif ($failed | length) > 0 then "failed check: \($failed | join(", "))"
      elif .mergeable == "CONFLICTING" then "merge conflict"
      else empty end' <<<"$now")
  [ -n "$line" ] && { echo "$repo#$pr: $line"; exit 0; }
  if [ $((SECONDS - start)) -ge "$limit" ]; then
    echo "$repo#$pr: no change in $((limit / 60)) minutes, gave up${err:+. Last gh error: $err}"; exit 3
  fi
  sleep "$interval"
  if out=$(view); then now=$out err=; else err=$out; fi
done
