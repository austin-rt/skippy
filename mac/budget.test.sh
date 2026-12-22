#!/bin/bash
# budget.test.sh: budget.sh's verdict on a set load line, roster, session records, heavy-run claims and process listing.
here=$(dirname "$0"); fails=0
dir=$(mktemp -d); trap 'rm -r "$dir"' EXIT
mkdir "$dir/sessions" "$dir/claims"
# A load.sh line: CPU busy %, memory free %, pressure, cores, GB of RAM, verdict.
L() { echo "${6:-OK}: CPU $1% busy, $2% memory free (pressure ${3:-normal}), 0 swap-ins/s, swap 1.0 GB, load 2.00 on ${4:-8} cores, ${5:-32} GB RAM, Docker VM 4.0 of 7.8 GB free"; }
# name, Mac, load line, engineers' session ids, process listing (pid ppid rss-kB cpu% command), expected line start,
# expected text, then budget.sh's arguments. A "claude <id>" line is that session's process, and a "heavy-run.sh <kind>"
# line a heavy run that claimed that kind.
check() {
  local name=$1 mac=$2 load=$3 ids=$4 ps=$5 want=$6 text=$7; shift 7
  rm -f "$dir/sessions"/*.json "$dir/claims"/*
  printf '{"engineers":[%s]}\n' "$(for i in $ids; do printf '{"sessionId":"%s"},' "$i"; done | sed 's/,$//')" > "$dir/roster.json"
  printf '%s\n' "$ps" > "$dir/ps"
  while read -r pid _ _ _ cmd; do
    case $cmd in
      "claude "*) printf '{"pid":%s,"sessionId":"%s"}\n' "$pid" "${cmd#claude }" > "$dir/sessions/${cmd#claude }.json";;
      *"heavy-run.sh "*) echo "${cmd##* }" > "$dir/claims/1.0-$pid";;
    esac
  done <<<"$ps"
  [ -n "${GONE:-}" ] && echo "$GONE" > "$dir/claims/2.0-99999"
  local out; out=$(BUDGET_MAC=$mac BUDGET_LOAD="$load" BUDGET_ROSTER="$dir/roster.json" BUDGET_SESSIONS="$dir/sessions" \
    BUDGET_CLAIMS="$dir/claims" BUDGET_PS="$dir/ps" BUDGET_CALL=${CALL:-0} bash "$here/budget.sh" "$@")
  if [[ $out == "$want"* && $out == *"$text"* ]]; then echo "ok   $name"; else echo "FAIL $name: $out"; fails=$((fails + 1)); fi
}
three="100 1 512000 1.0 claude e1
200 1 512000 1.0 claude e2
300 1 512000 1.0 claude e3"
check "three light engineers each owe what they may grow into" pro "$(L 20 61)" "e1 e2 e3" "$three" \
  "ROOM:" "has 19.5 GB free, keeps 6.4 GB free and owes 4.5 GB to 3 engineers and 0 heavy runs, leaving 8.6 GB"
check "nothing starts while the load reads FULL" pro "$(L 50 61 normal 8 32 FULL)" "e1" "$three" "NO ROOM:" "load reads FULL: CPU 50%"
check "nothing starts while memory pressure is above normal" pro "$(L 20 61 warn)" "e1" "$three" "NO ROOM:" "memory pressure is warn"
CALL=1 check "the small Mac starts nothing during a call" air "$(L 20 61 normal 10 24)" "e1" "$three" "NO ROOM:" "this Mac is on a call"
CALL=1 check "the large Mac ignores the call reading" pro "$(L 20 61)" "e1" "$three" "ROOM:" ""
# 50% of 32 GB is 16384 MB, less the 6553 MB floor: 7783 owed leaves exactly 2048.
fit="11 1 0 0 claude e1
12 1 0 0 claude e2
13 1 0 0 claude e3
14 1 418816 0 claude e4"
check "an engineer that fits exactly has room" pro "$(L 20 50)" "e1 e2 e3 e4" "$fit" "ROOM:" "leaving 2.0 GB"
check "one megabyte short has no room" pro "$(L 20 50)" "e1 e2 e3 e4" "${fit/418816/417792}" "NO ROOM:" "owes 7.6 GB"
check "an engineer past 2 GB owes nothing, and its heavy runs count on their own" pro "$(L 20 61)" "e1" \
"100 1 2200000 1.0 claude e1
101 100 1000 0.0 bash heavy-run.sh test
102 101 9000000 300.0 node vitest" "ROOM:" "owes 0.0 GB to 1 engineers and 1 heavy runs"
check "a designer and a gone engineer owe nothing" pro "$(L 20 61)" "e1 e2" "100 1 512000 1.0 claude d1" "ROOM:" "owes 0.0 GB to 0 engineers"
check "a session the new one replaces is left out" pro "$(L 20 61)" "e1 e2 e3" "$three" "ROOM:" "owes 3.0 GB to 2 engineers" --except e3
check "a heavy run with no other going needs only the gates" pro "$(L 40 25)" "e1 e2 e3" "$three" "ROOM: no other heavy run is going" "" --kind emulator
check "an engineer has no such pass" pro "$(L 40 25)" "e1 e2 e3" "$three" "NO ROOM:" "" --kind engineer
check "a running browser owes its cost less its footprint" pro "$(L 20 61)" "" \
"500 1 1000 0.0 bash heavy-run.sh browser
501 500 716800 300.0 camoufox" "ROOM:" "owes 2.1 GB to 0 engineers and 1 heavy runs" --kind test
check "a native build owes every core of the Mac it runs on" air "$(L 20 61 normal 10 24)" "" \
"500 1 1000 0.0 bash heavy-run.sh native
501 500 8400000 600.0 java gradle" "NO ROOM:" "has 3.5 cores under 95% busy once 4.0 owed" --kind test
GONE=native check "a heavy run whose process ended owes nothing" pro "$(L 20 61)" "" "1 1 0 0 bash heavy-run.sh docker" \
  "ROOM:" "owes 0.0 GB to 0 engineers and 1 heavy runs" --kind test
check "a native build still starting holds off a second one" pro "$(L 10 61)" "" \
"500 1 1000 0.0 bash heavy-run.sh native
501 500 4200000 50.0 java gradle" "NO ROOM:" "has -0.7 cores under 95% busy once 7.5 owed are taken off" --kind native
check "the second build starts once the first uses its CPU and the load still reads OK" pro "$(L 10 61)" "" \
"500 1 1000 0.0 bash heavy-run.sh native
501 500 4200000 800.0 java gradle" "ROOM:" "has 6.8 cores" --kind native
# 8 cores at 45% busy leave exactly 4.0 cores under 95%, the most a run needs.
check "a run whose CPU fits exactly has room" pro "$(L 45 61)" "" "500 1 0 0 bash heavy-run.sh docker" "ROOM:" "has 4.0 cores" --kind native
check "a hundredth of a core short has no room" pro "$(L 45 61)" "" "500 1 0 0 bash heavy-run.sh docker
600 1 0 0 bash heavy-run.sh install
601 600 1100000 209.0 npm" "NO ROOM:" "has 4.0 cores under 95% busy once 0.0 owed" --kind test
out=$(BUDGET_LOAD="$(L 20 61)" bash "$here/budget.sh" --kind spaceship); rc=$?
[ "$rc" = 1 ] && [[ $out == *"no kind spaceship"* ]] && echo "ok   an unknown kind is refused" || { echo "FAIL an unknown kind: $rc $out"; fails=$((fails + 1)); }
[ "$fails" -eq 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
