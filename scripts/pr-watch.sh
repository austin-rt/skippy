#!/bin/bash
# pr-watch.sh <owner/repo> <number>
# Waits on one pull request and exits with one line naming everything that changed since its last notice: new
# reviews, new comments, newly failed checks, a new merge conflict, ready to merge, merged or closed. Run it in the
# background and start it again each time it exits while the pull request is open: the session that starts it spends
# nothing until it exits, and its exit is the notice. What it has reported is kept in PR_WATCH_STATE (~/.cache/pr-watch),
# so anything that lands between one exit and the next start is reported at once, your own replies included. A first watch
# takes what is there at its start as known, except that the pull request is ready to merge. Only one with auto-merge off
# gets that notice, when its head is approved and every check there passed, and again only once a watch saw it stop being so. GitHub cannot push to a laptop, so the script asks it every PR_WATCH_INTERVAL seconds (60) and
# gives up after PR_WATCH_LIMIT seconds (7200) with a line saying so. A failed gh call is retried on the next round.
# The approval is any reviewer's, or only one of PR_WATCH_APPROVERS (login,login) where a review bot decides.
# Exits 0 on a change, 1 on bad usage, 2 when the pull request cannot be read at the start, 3 on giving up.
[ $# -eq 2 ] || { echo "usage: pr-watch.sh <owner/repo> <number>"; exit 1; }
repo=$1 pr=$2
approvers=$(jq -nc --arg a "${PR_WATCH_APPROVERS-}" '$a | split(",")')
interval=${PR_WATCH_INTERVAL:-60} limit=${PR_WATCH_LIMIT:-7200}
state_dir=${PR_WATCH_STATE:-~/.cache/pr-watch}
state=$state_dir/${repo//\//_}_$pr.json
mkdir -p "$state_dir"
errors=$(mktemp); trap 'rm -f "$errors"' EXIT
# A read counts only when gh exits 0 with JSON on stdout. gh's stderr (an update notice, an error) is kept apart.
view() {
  local out
  out=$(gh pr view "$pr" -R "$repo" --json state,isDraft,autoMergeRequest,headRefOid,mergeable,reviews,comments,statusCheckRollup 2>"$errors") &&
    jq -e . >/dev/null 2>&1 <<<"$out" && printf %s "$out"
}
error() { local e; e=$(tr '\n' ' ' <"$errors"); e=${e% }; echo "${e:-gh answered without JSON}"; }
failed='[.statusCheckRollup[]?
  | select((.conclusion // .state) | IN("FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"))
  | {name: (.name // .context), run: ((.name // .context) + " " + (.detailsUrl // .targetUrl // .startedAt // ""))}]'
summary="{reviews: (.reviews | length), comments: (.comments | length), failed: [$failed[].run],
  conflict: (.mergeable == \"CONFLICTING\"), ready: \$ready}"
# Ready is the head commit that is ready to merge, or null, when its head is approved, nobody asks for changes and every check passed.
# no: not ready. same: as it was known. ask: the runs and the branch's required checks decide.
# mergeStateStatus cannot say it: it reads BLOCKED while a rule its merge may go past is unmet.
readiness='.headRefOid as $head
  | [.reviews[] | select(.state | IN("APPROVED", "CHANGES_REQUESTED", "DISMISSED"))] | group_by(.author.login) | map(last)
  | any(.[]; .state == "CHANGES_REQUESTED") or (any(.[]; .state == "APPROVED" and .commit.oid == $head
      and (.author.login as $by | $approvers | length == 0 or any(. == $by))) | not)'
readiness="if .state != \"OPEN\" or .isDraft or .autoMergeRequest or .mergeable == \"CONFLICTING\" or ($readiness) then \"no\"
  elif .mergeable != \"MERGEABLE\" then \"same\" else \"ask\" end"
rules='query($owner: String!, $name: String!, $pr: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $pr) {
  baseRef { rules(first: 100) { nodes { parameters { ... on RequiredStatusChecksParameters { requiredStatusChecks { context } } } } } } } } }'
# Only the newest run of a workflow, event and branch counts, since the rollup keeps the jobs of one it replaced.
all_passed='([$runs[].id] - [$runs | group_by([.workflow_id, .event, .head_branch])[] | max_by(.id).id]) as $old
  | [.statusCheckRollup[]? | select(any((.detailsUrl // "") | scan("/actions/runs/([0-9]+)/")[0] | tonumber; IN($old[])) | not)] as $checks
  | if all(($runs[] | select(.id | IN($old[]) | not)), $checks[];
        .conclusion // .state // "" | ascii_downcase | IN("success", "neutral", "skipped"))
      and $required - [$checks[] | select((.conclusion // .state) | IN("SUCCESS", "NEUTRAL")) | .name // .context] == []
    then .headRefOid else null end'
# Sets ready, and err when a read fails, which leaves ready as it was known until the next round.
read_ready() {
  local runs required
  ready=$(jq -c .ready <<<"$known")
  case $(jq -r --argjson approvers "$approvers" "$readiness" <<<"$now") in
    no) ready=null ;;
    ask)
      runs=$(gh api "repos/$repo/actions/runs?head_sha=$(jq -r .headRefOid <<<"$now")&per_page=100" --paginate 2>"$errors") &&
        runs=$(jq -sc '[.[].workflow_runs[] | {id, workflow_id, event, head_branch, conclusion}]' <<<"$runs" 2>/dev/null) &&
        required=$(gh api graphql -f query="$rules" -f owner="${repo%/*}" -f name="${repo#*/}" -F pr="$pr" 2>"$errors") &&
        required=$(jq -c '[.data.repository.pullRequest.baseRef.rules.nodes[].parameters.requiredStatusChecks[]?.context]' \
          <<<"$required" 2>/dev/null) || { err=$(error); return; }
      ready=$(jq -c --argjson runs "$runs" --argjson required "$required" "$all_passed" <<<"$now") ;;
  esac
}

now=$(view) || { echo "$repo#$pr: cannot read the pull request: $(error)"; exit 2; }
known=$(jq -ce . "$state" 2>/dev/null) || known=$(jq -c --argjson ready null "$summary" <<<"$now")
start=$SECONDS err=
while :; do
  read_ready
  line=$(jq -r --argjson k "$known" --argjson ready "$ready" "
    if .state == \"MERGED\" then \"merged\"
    elif .state == \"CLOSED\" then \"closed\"
    else [(.reviews[\$k.reviews:][] | \"new review by \(.author.login): \(.state)\"),
          (.comments[\$k.comments:][] | \"new comment by \(.author.login)\"),
          ([$failed[] | select(.run | IN(\$k.failed[]) | not) | .name] | select(length > 0) | \"failed check: \(join(\", \"))\"),
          (select(.mergeable == \"CONFLICTING\" and (\$k.conflict | not)) | \"merge conflict\"),
          (select(\$ready != null and \$ready != \$k.ready) | \"ready to merge\")]
      | select(length > 0) | join(\", \") end" <<<"$now")
  if [ -n "$line" ]; then
    case $line in merged | closed) rm -f "$state" ;; *) jq -c --argjson ready "$ready" "$summary" <<<"$now" >"$state" ;; esac
    echo "$repo#$pr: $line"; exit 0
  fi
  # A conflict reported once is known until the pull request reads mergeable again, so the next one sends a notice.
  known=$(jq -c --argjson k "$known" --argjson ready "$ready" \
    '$k + {conflict: ($k.conflict and .mergeable != "MERGEABLE"), ready: $ready}' <<<"$now")
  if [ $((SECONDS - start)) -ge "$limit" ]; then
    echo "$known" >"$state"
    echo "$repo#$pr: no change in $((limit / 60)) minutes, gave up${err:+. Last gh error: $err}"; exit 3
  fi
  sleep "$interval"
  if out=$(view); then now=$out err=; else err=$(error); fi
done
