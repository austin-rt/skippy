#!/bin/bash
# Tests for pr-watch.sh: bash pr-watch.test.sh. A stand-in gh answers each call with the next of the case's answers,
# repeating the last one, and PR_WATCH_INTERVAL is 0, so each case runs at once.
here=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fails=0
mkdir -p "$t/bin"
cat > "$t/bin/gh" <<'EOF'
#!/bin/bash
n=$(cat "$GH_DIR/calls" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "$GH_DIR/calls"
f=$GH_DIR/$n; [ -e "$f" ] || f=$(ls "$GH_DIR" | grep -E '^[0-9]+$' | sort -n | tail -1 | sed "s|^|$GH_DIR/|")
[ -e "$f.fail" ] && { echo "HTTP 502: Bad Gateway" >&2; exit 1; }
[ -e "$f.notice" ] && echo "A new release of gh is available" >&2
cat "$f"
EOF
chmod +x "$t/bin/gh"
export PATH=$t/bin:$PATH PR_WATCH_INTERVAL=0 GH_DIR=$t/answers PR_WATCH_STATE=$t/state
open='{"state":"OPEN","mergeable":"MERGEABLE","reviews":[],"comments":[],"statusCheckRollup":[]}'
# answers <json>...: the stand-in's answers, one per call. A fresh watch each time, unless KEEP is set.
answers() { [ -n "$KEEP" ] || rm -rf -- "${PR_WATCH_STATE:?}"; rm -rf -- "${GH_DIR:?}"; mkdir -p "$GH_DIR"; local i=0; for a in "$@"; do i=$((i + 1)); printf %s "$a" > "$GH_DIR/$i"; done; }
with() { jq -c "$1" <<<"$open"; }
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$3], got [$2]"; fails=$((fails + 1)); fi; }
run() { out=$(PR_WATCH_LIMIT=${limit:-60} bash "$here/pr-watch.sh" acme/app 7); printf '%s|%s' "$?" "$out"; }

answers "$open" "$(with '.reviews = [{"author":{"login":"review-bot"},"state":"CHANGES_REQUESTED"}]')"
check "a new review" "$(run)" "0|acme/app#7: new review by review-bot: CHANGES_REQUESTED"

answers "$(with '.reviews = [{"author":{"login":"a"},"state":"APPROVED"}]')" \
  "$(with '.reviews = [{"author":{"login":"a"},"state":"APPROVED"}] | .comments = [{"author":{"login":"review-bot"}}]')"
check "a new comment, past a review already there at the start" "$(run)" "0|acme/app#7: new comment by review-bot"

answers "$open" "$(with '.statusCheckRollup = [{"name":"lint","conclusion":"SUCCESS"},{"name":"test","conclusion":"FAILURE"}]')"
check "a failed check run" "$(run)" "0|acme/app#7: failed check: test"

answers "$open" "$(with '.statusCheckRollup = [{"context":"ci/deploy","state":"ERROR"}]')"
check "a failed status" "$(run)" "0|acme/app#7: failed check: ci/deploy"

answers "$open" "$(with '.mergeable = "CONFLICTING"')"
check "a merge conflict" "$(run)" "0|acme/app#7: merge conflict"

answers "$open" "$(with '.state = "MERGED"')"
check "merged" "$(run)" "0|acme/app#7: merged"

answers "$open" "$(with '.state = "CLOSED"')"
check "closed" "$(run)" "0|acme/app#7: closed"

answers "$open" "$(with '.statusCheckRollup = [{"name":"test","conclusion":"SUCCESS"},{"name":"e2e","status":"IN_PROGRESS","conclusion":""}]')" \
  "$(with '.state = "MERGED"')"
check "a passing and a running check do not end the wait" "$(run)$(cat "$GH_DIR/calls")" "0|acme/app#7: merged3"

answers "$open" "x" "$(with '.state = "MERGED"')"; touch "$GH_DIR/2.fail"
check "a failed gh call mid-wait is retried" "$(run)" "0|acme/app#7: merged"

answers "$open"
check "no change gives up" "$(limit=0 run)" "3|acme/app#7: no change in 0 minutes, gave up"

answers "$open" "x"; touch "$GH_DIR/2.fail"
check "giving up names the last gh error" "$(PR_WATCH_INTERVAL=1 limit=2 run)" \
  "3|acme/app#7: no change in 0 minutes, gave up. Last gh error: HTTP 502: Bad Gateway"

answers "x"; touch "$GH_DIR/1.fail"
check "an unreadable pull request at the start" "$(run)" "2|acme/app#7: cannot read the pull request: HTTP 502: Bad Gateway"

failing='.statusCheckRollup = [{"name":"test","conclusion":"FAILURE","detailsUrl":"https://ci/run/1"}]'
answers "$(with "$failing")" "$(with "$failing")" \
  "$(with '.statusCheckRollup = [{"name":"test","conclusion":"FAILURE","detailsUrl":"https://ci/run/2"}]')"
check "a check failed at the start does not end the wait, and its failed rerun does" "$(run)$(cat "$GH_DIR/calls")" \
  "0|acme/app#7: failed check: test3"

answers "$(with '.mergeable = "CONFLICTING"')" "$(with '.mergeable = "CONFLICTING"')" "$(with '.state = "MERGED"')"
check "a conflict there at the start does not end the wait" "$(run)" "0|acme/app#7: merged"

answers "$open" "$(with '.state = "MERGED"')"; touch "$GH_DIR/1.notice" "$GH_DIR/2.notice"
check "a notice from gh on stderr does not spoil its answer" "$(run)" "0|acme/app#7: merged"

answers "not json"
check "an answer that is not JSON at the start" "$(run)" "2|acme/app#7: cannot read the pull request: gh answered without JSON"

answers "$open" "$(with '.reviews = [{"author":{"login":"review-bot"},"state":"COMMENTED"}] | .comments = [{"author":{"login":"ada-rt"}}]')"
check "everything new goes in one line" "$(run)" "0|acme/app#7: new review by review-bot: COMMENTED, new comment by ada"

review='.reviews = [{"author":{"login":"review-bot"},"state":"COMMENTED"}]'
answers "$open" "$(with "$review")"; run >/dev/null
KEEP=1 answers "$(with "$review | .comments = [{\"author\":{\"login\":\"ada-rt\"}}]")"
check "a restart reports what landed after the last notice" "$(run)$(cat "$GH_DIR/calls")" "0|acme/app#7: new comment by ada1"

answers "$open" "$(with "$review")"; run >/dev/null
KEEP=1 answers "$(with '.state = "MERGED"')"; run >/dev/null
check "a merge clears what the watch knew" "$(ls "$PR_WATCH_STATE")" ""

answers "$open" "$(with '.mergeable = "CONFLICTING"')"; run >/dev/null
KEEP=1 answers "$open" "$(with '.mergeable = "CONFLICTING"')"
check "a conflict that returns after it was fixed is reported again" "$(run)" "0|acme/app#7: merge conflict"

# Ready to merge. The stand-in answers the watch's reads of the head's runs and the branch's required checks from the
# same queue, in that order.
rules='{"data":{"repository":{"pullRequest":{"baseRef":{"rules":{"nodes":[{"parameters":{}},{"parameters":{"requiredStatusChecks":[{"context":"checks"}]}}]}}}}}}'
run2='{"id":2,"workflow_id":1,"event":"pull_request","head_branch":"release/x","conclusion":"success"}'
runs="{\"workflow_runs\":[$run2]}"
job='"detailsUrl":"https://github.com/acme/app/actions/runs/2/job/5"'
approval='.headRefOid = "h1" | .reviews = [{"author":{"login":"review-bot"},"state":"APPROVED","commit":{"oid":"h1"}}]'
passed=".statusCheckRollup = [{\"name\":\"checks\",\"conclusion\":\"SUCCESS\",$job}]"
running=".statusCheckRollup = [{\"name\":\"checks\",\"conclusion\":\"\",$job}]"
done=$(with "$approval | $passed")
# Merged, and good runs and required checks too, so a watch that goes on when it should not says ready and fails its case.
merged=$(jq -c --argjson r "$rules" --argjson n "$runs" '.state = "MERGED" | . + $r + $n' <<<"$open") limit=5
# silent <name> <json>: a first watch of this pull request says nothing until it merges.
silent() { answers "$2" "$merged"; check "$1" "$(run)" "0|acme/app#7: merged"; }
ready="0|acme/app#7: ready to merge"

answers "$(with "$approval | $running")" "$runs" "$rules" "$done" "$runs" "$rules"
check "the last check passes on an approved pull request" "$(run)" "$ready"

KEEP=1 answers "$done" "$runs" "$rules" "$(with "$approval | $passed | .mergeable = \"UNKNOWN\"")" "$done" "$runs" "$rules" "$merged"
check "ready to merge is said once" "$(run)" "0|acme/app#7: merged"

KEEP=1 answers "$done" "$runs" "$rules"; run >/dev/null
KEEP=1 answers "$(with "$approval | $passed | .headRefOid = \"h2\" | .reviews[0].commit.oid = \"h2\"")" "$runs" "$rules"
check "a new commit that got ready between two watches" "$(run)" "$ready"

answers "$(with "$passed")" "$done" "$runs" "$rules"
check "the approval comes after the checks" "$(run)" "0|acme/app#7: new review by review-bot: APPROVED, ready to merge"

answers "$done" "$runs" "$rules"
check "a first watch of a pull request that is already ready" "$(run)" "$ready"

answers "$done" "$(jq -c '.workflow_runs[0] as $r | {workflow_runs: [range(1000) | $r + {id: (2 - .), pad: ("x" * 2000)}]}' <<<"$runs")" "$rules"
check "a head with more runs than one command argument holds" "$(run)" "$ready"

answers "$done" "$runs" "$rules"; run >/dev/null
KEEP=1 answers "$(with "$approval | $running")" "$runs" "$rules" "$done" "$runs" "$rules"
check "a check that runs again and passes is a new notice" "$(run)" "$ready"

answers "$done" "$runs" "$rules"; run >/dev/null
KEEP=1 answers "$(with "$approval | $passed | .mergeable = \"CONFLICTING\"")"; run >/dev/null
KEEP=1 answers "$done" "$runs" "$rules"
check "ready again once a conflict is gone is a new notice" "$(run)" "$ready"

answers "$done" "x" "$done" "$runs" "$rules"; touch "$GH_DIR/2.fail"
check "a failed read of the runs is retried" "$(run)" "$ready"

answers "$done" "$runs" "x" "$done" "$runs" "$rules"; touch "$GH_DIR/3.fail"
check "a failed read of the required checks is retried" "$(run)" "$ready"

old='{"id":1,"workflow_id":1,"event":"pull_request","head_branch":"release/x","conclusion":"cancelled"}'
answers "$(with "$approval | $passed | .statusCheckRollup += [{\"context\":\"ci/x\",\"state\":\"SUCCESS\"}, {\"name\":\"deploy\",\"conclusion\":\"SKIPPED\",$job},
  {\"name\":\"checks\",\"conclusion\":\"FAILURE\",\"detailsUrl\":\"https://github.com/acme/app/actions/runs/1/job/4\"}]")" \
  "{\"workflow_runs\":[$run2,$old]}" "$rules"
check "a passed status, a skipped job and the failed job of a run a newer one replaced" "$(run)" "$ready"

answers "$(with "$approval | $passed | .reviews += [{\"author\":{\"login\":\"review-bot\"},\"state\":\"COMMENTED\",\"commit\":{\"oid\":\"h1\"}}]")" "$runs" "$rules"
check "a comment after the approval leaves it standing" "$(run)" "$ready"

silent "auto-merge on" "$(with "$approval | $passed | .autoMergeRequest = {\"mergeMethod\":\"MERGE\"}")"
silent "a draft" "$(with "$approval | $passed | .isDraft = true")"
silent "no approval" "$(with "$passed | .headRefOid = \"h1\"")"
silent "a dismissed approval" "$(with "$approval | $passed | .reviews[0].state = \"DISMISSED\"")"
silent "a dismissed change request after an approval" \
  "$(with "$approval | $passed | .reviews += [{\"author\":{\"login\":\"review-bot\"},\"state\":\"DISMISSED\",\"commit\":{\"oid\":\"h1\"}}]")"
silent "an approval of an older commit" "$(with "$approval | $passed | .headRefOid = \"h2\"")"
silent "an approval by someone other than the review bot" "$(with "$approval | $passed | .reviews[0].author.login = \"b\"")"
silent "another reviewer's request for changes" \
  "$(with "$approval | $passed | .reviews += [{\"author\":{\"login\":\"b\"},\"state\":\"CHANGES_REQUESTED\",\"commit\":{\"oid\":\"h1\"}}]")"
silent "a mergeable state GitHub is still working out" "$(with "$approval | $passed | .mergeable = \"UNKNOWN\"")"
silent "a check still running beside the required one" "$(with "$approval | $passed | .statusCheckRollup += [{\"name\":\"e2e\",\"conclusion\":\"\",$job}]")"
silent "a pending status" "$(with "$approval | $passed | .statusCheckRollup += [{\"context\":\"ci/x\",\"state\":\"PENDING\"}]")"
silent "a failed check beside the required one" "$(with "$approval | $passed | .statusCheckRollup += [{\"name\":\"e2e\",\"conclusion\":\"FAILURE\",$job}]")"
silent "a required check GitHub has not listed yet" "$(with "$approval | $passed | .statusCheckRollup[0].name = \"verify\"")"
silent "a required check that was skipped" "$(with "$approval | $passed | .statusCheckRollup[0].conclusion = \"SKIPPED\"")"

# unready <name> <run>: this run beside the good one keeps the pull request from being ready.
unready() { answers "$done" "{\"workflow_runs\":[$run2,$2]}" "$rules" "$merged"; check "$1" "$(run)" "0|acme/app#7: merged"; }
unready "a run with no job listed yet" '{"id":3,"workflow_id":2,"event":"pull_request","head_branch":"release/x","conclusion":null}'
unready "a failed older run of the same workflow for a push" '{"id":1,"workflow_id":1,"event":"push","head_branch":"release/x","conclusion":"failure"}'
unready "a failed older run of the same workflow on another branch" '{"id":1,"workflow_id":1,"event":"pull_request","head_branch":"fix/y","conclusion":"failure"}'

[ $fails -eq 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
