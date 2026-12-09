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
check "giving up names the last gh error" "$(PR_WATCH_INTERVAL=1 limit=1 run)" \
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

[ $fails -eq 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
