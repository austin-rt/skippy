#!/bin/bash
# budget.test.sh: budget.sh's verdict on a set roster, set session records and a set process listing.
here=$(dirname "$0"); fails=0
dir=$(mktemp -d); trap 'rm -r "$dir"' EXIT
mkdir "$dir/sessions"
session() { # session id, pid
  printf '{"pid":%s,"sessionId":"%s"}\n' "$2" "$1" > "$dir/sessions/$1.json"
}
check() { # name, Mac, engineers' session ids, process listing, expected line start, expected text, [a record "<id> <pid>" with no process]
  rm -f "$dir/sessions"/*.json
  local ids; ids=$(printf '"%s",' $3); ids=${ids%,}
  printf '{"engineers":[%s]}\n' "$(sed 's/"\([^",]*\)"/{"sessionId":"\1"}/g' <<<"$ids")" > "$dir/roster.json"
  printf '%s\n' "$4" > "$dir/ps"
  while read -r pid ppid _ cmd; do
    [[ $cmd == claude* ]] && session "${cmd#claude }" "$pid"
  done <<<"$4"
  [ -n "${7:-}" ] && session ${7}
  local out; out=$(BUDGET_MAC=$2 BUDGET_ROSTER="$dir/roster.json" BUDGET_SESSIONS="$dir/sessions" BUDGET_PS="$dir/ps" \
    bash "$here/budget.sh" $EXCEPT)
  if [[ $out == "$5"* && $out == *"$6"* ]]; then echo "ok   $1"; else echo "FAIL $1: $out"; fails=$((fails + 1)); fi
}
# Each claude line is a session, named by its session id. rss is in kB.
check "a light engineer counts at 2 GB and a designer at its footprint" pro "e1" \
"100 1 512000 claude e1
200 1 524288 claude d1" "ROOM:" "sessions hold 2.5 of the Mac's 18.0 GB, with 1 engineers"
check "an engineer past 2 GB counts at its footprint, with its children" pro "e1" \
"100 1 2097152 claude e1
101 100 1048576 node mcp-server" "ROOM:" "sessions hold 3.0 of"
check "what runs under heavy-run.sh or phone-run.sh is left out" pro "e1" \
"100 1 512000 claude e1
101 100 1000 bash /Users/x/.claude/skills/team-system/scripts/heavy-run.sh --check npm test
102 101 9000000 node vitest
103 100 1000 bash phone-run.sh android maestro test
104 103 9000000 java maestro" "ROOM:" "sessions hold 2.0 of"
check "a session whose process is gone takes nothing" pro "e1 e2" \
"100 1 512000 claude e1" "ROOM:" "sessions hold 2.0 of" "e2 200"
check "the last engineer that fits the budget exactly has room" pro "e1 e2 e3 e4 e5 e6 e7 e8" \
"$(for i in 1 2 3 4 5 6 7 8; do echo "$i 1 1000 claude e$i"; done)" "ROOM:" "sessions hold 16.0 of the Mac's 18.0 GB, with 8 engineers"
check "one megabyte past the budget has no room" pro "e1 e2 e3 e4 e5 e6 e7 e8" \
"$(for i in 1 2 3 4 5 6 7 8; do echo "$i 1 1000 claude e$i"; done)
9 1 1024 claude d1" "NO ROOM:" "sessions hold 16.0 of"
check "the small Mac's budget is smaller" air "e1 e2 e3 e4 e5 e6" \
"$(for i in 1 2 3 4 5 6; do echo "$i 1 1000 claude e$i"; done)" "NO ROOM:" "sessions hold 12.0 of the Mac's 12.0 GB"
EXCEPT="--except e6" check "a session the new one replaces is left out" air "e1 e2 e3 e4 e5 e6" \
"$(for i in 1 2 3 4 5 6; do echo "$i 1 1000 claude e$i"; done)" "ROOM:" "sessions hold 10.0 of the Mac's 12.0 GB"
[ "$fails" -eq 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
