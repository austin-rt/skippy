#!/bin/bash
# budget.test.sh: budget.sh's verdict on a set load line, roster, session records, heavy-run claims and process listing.
here=$(dirname "$0"); fails=0
dir=$(mktemp -d); trap 'rm -r "$dir"' EXIT
mkdir "$dir/sessions" "$dir/claims"
# A load.sh line: CPU busy %, memory free %, pressure, cores, GB of RAM, verdict.
L() { echo "${6:-OK}: CPU $1% busy, $2% memory free (pressure ${3:-normal}), 0 swap-ins/s, swap 1.0 GB, load 2.00 on ${4:-8} cores, ${5:-32} GB RAM, Docker VM 4.0 of 7.8 GB free"; }
# name, Mac, load line, engineers' session ids, process listing (pid ppid rss-kB cpu% command), expected line start,
# expected text, then budget.sh's arguments. A "claude <id>" line is that session's process, and a "heavy-run.sh <kind>"
# line a heavy run that claimed that kind AGE seconds ago (0 when unset). The time is 10000.
check() {
  local name=$1 mac=$2 load=$3 ids=$4 ps=$5 want=$6 text=$7; shift 7
  rm -f "$dir/sessions"/*.json "$dir/claims"/*
  printf '{"engineers":[%s]}\n' "$(for i in $ids; do printf '{"sessionId":"%s"},' "$i"; done | sed 's/,$//')" > "$dir/roster.json"
  printf '%s\n' "$ps" > "$dir/ps"
  while read -r pid _ _ _ cmd; do
    case $cmd in
      "claude "*) printf '{"pid":%s,"sessionId":"%s","name":"engineer: %s"}\n' "$pid" "${cmd#claude }" "${cmd#claude }" > "$dir/sessions/${cmd#claude }.json";;
      *"heavy-run.sh "*) echo "${cmd##* }" > "$dir/claims/$((10000 - ${AGE:-0})).0-$pid";;
    esac
  done <<<"$ps"
  [ -n "${GONE:-}" ] && echo "$GONE" > "$dir/claims/2.0-99999"
  # proc-use.py's lines: pid, footprint in MB, CPU seconds used, and those with its ended children's
  printf '%s\n' "${USE:-}" > "$dir/use"
  local out; out=$(BUDGET_NOW=10000 BUDGET_MAC=$mac BUDGET_LOAD="$load" BUDGET_ROSTER="$dir/roster.json" BUDGET_SESSIONS="$dir/sessions" \
    BUDGET_CLAIMS="$dir/claims" BUDGET_PS="$dir/ps" BUDGET_USE="$dir/use" BUDGET_CALL=${CALL:-0} bash "$here/budget.sh" "$@")
  if [[ $out == "$want"* && $out == *"$text"* ]]; then echo "ok   $name"; else echo "FAIL $name: $out"; fails=$((fails + 1)); fi
}
same() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$3], got [$2]"; fails=$((fails + 1)); fi; }
three="100 1 512000 1.0 claude e1
200 1 512000 1.0 claude e2
300 1 512000 1.0 claude e3"
check "three light engineers each owe what they may grow into" pro "$(L 20 61)" "e1 e2 e3" "$three" \
  "ROOM:" "has 19.5 GB free, keeps 6.4 GB free and owes 3.0 GB to 3 engineers and 0 heavy runs, leaving 10.1 GB"
check "nothing starts while the load reads FULL" pro "$(L 50 61 normal 8 32 FULL)" "e1" "$three" "NO ROOM:" "load reads FULL: CPU 50%"
check "no engineer starts while memory pressure is above normal" pro "$(L 20 61 warn)" "e1" "$three" "NO ROOM:" "memory pressure is warn"
# The small Mac: warn, 23% busy, 46% free.
check "a browser run that fits starts at warn" air "$(L 23 46 warn 10 24)" "e1" "$three" "ROOM: a browser" "" --kind browser
check "a native build that does not fit waits at warn, with nothing else going" air "$(L 23 46 warn 10 24)" "" "" "NO ROOM: a native" "" --kind native
check "a Mac that swaps starts nothing at warn" air "$(L 23 46 warn 10 24 FULL)" "" "" "NO ROOM:" "load reads FULL" --kind browser
check "nothing starts while pressure could not be read" air "$(L 23 46 'level 3' 10 24)" "" "" "NO ROOM:" "memory pressure is level 3" --kind browser
CALL=1 check "the small Mac starts nothing during a call" air "$(L 20 61 normal 10 24)" "e1" "$three" "NO ROOM:" "this Mac is on a call"
CALL=1 check "the large Mac ignores the call reading" pro "$(L 20 61)" "e1" "$three" "ROOM:" ""
# 50% of 32 GB is 16384 MB, less the 6553 MB floor: 2695 owed leaves exactly 7136, an engineer's 1536 beside the 5600 of
# two browser runs.
fit="11 1 0 0 claude e1
12 1 386048 0 claude e2"
check "an engineer that fits exactly beside two browser runs has room" pro "$(L 20 50)" "e1 e2" "$fit" "ROOM: an engineer needs 1.5 GB beside 5.5 GB kept" "leaving 7.0 GB"
check "one megabyte short has no room" pro "$(L 20 50)" "e1 e2" "${fit/386048/385024}" "NO ROOM:" "owes 2.6 GB"
# A browser run going leaves one more to keep room for: 5495 owed leaves exactly 4336.
fit="11 1 0 0 claude e1
12 1 0 0 claude e2
13 1 0 0 claude e3
14 1 664576 0 claude e4
500 1 0 0.0 bash heavy-run.sh browser
501 500 2867200 300.0 camoufox"
check "a browser run going counts as one of the two an engineer leaves room for" pro "$(L 20 50)" "e1 e2 e3 e4" "$fit" "ROOM:" "beside 2.7 GB kept"
check "one megabyte short beside a browser run has no room" pro "$(L 20 50)" "e1 e2 e3 e4" "${fit/664576/663552}" "NO ROOM:" "beside 2.7 GB kept"
check "an engineer leaves room for one more run beside two going" pro "$(L 20 50)" "e1 e2 e3 e4" "${fit/664576/663552}
600 1 0 0.0 bash heavy-run.sh browser
601 600 2867200 300.0 camoufox" "NO ROOM:" "beside 2.7 GB kept"
check "an engineer past 1.5 GB owes nothing, and its heavy runs count on their own" pro "$(L 20 61)" "e1" \
"100 1 2200000 1.0 claude e1
101 100 1000 0.0 bash heavy-run.sh test
102 101 9000000 300.0 node vitest" "ROOM:" "owes 0.0 GB to 1 engineers and 1 heavy runs"
check "a designer and a gone engineer owe nothing" pro "$(L 20 61)" "e1 e2" "100 1 512000 1.0 claude d1" "ROOM:" "owes 0.0 GB to 0 engineers"
check "a session the new one replaces is left out" pro "$(L 20 61)" "e1 e2 e3" "$three" "ROOM:" "owes 2.0 GB to 2 engineers" --except e3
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
# A phone run's flows drive a browser or an app on the phone, so past its bundling it takes one core of the Mac at most.
phone="400 1 9000 0.0 /Applications/Python.app/Contents/MacOS/Python /Users/a/.claude/skills/team-system/scripts/phone_run.py android bash flows.sh
500 400 0 0.0 bash heavy-run.sh browser
501 500 1024000 0.0 node playwright
502 501 1024000 0.0 node expo start"
bundled=$'501 1000 40\n502 1000 80'
USE=$bundled check "a test run starts beside a phone run on the large Mac at 25% busy" pro "$(L 25 75)" "" "$phone" "ROOM:" "has 4.6 cores under 95% busy once 1.0 owed" --kind test
USE=$bundled check "an install starts beside a phone run on the large Mac at 33% busy" pro "$(L 33 75)" "" "$phone" "ROOM:" "has 4.0 cores" --kind install
# The small Mac: three engineers and an iPhone run, each with much of its memory compressed.
USE=$'100 344 9\n200 547 9\n300 1651 9\n501 1300 40\n502 1309 80' check "a browser run starts beside a phone run on the small Mac at 16% busy" \
  air "$(L 16 47 normal 10 24)" "e1 e2 e3" "100 1 394240 0.0 claude e1
200 1 400384 0.0 claude e2
300 1 838656 0.0 claude e3
${phone//1024000/873472}" "ROOM:" "to 3 engineers and 1 heavy runs (browser), leaving 4.8 GB" --kind browser
# The small Mac: five engineers and a phone run, with four runs waiting.
five="100 1 1350656 0.0 claude e1
200 1 514048 0.0 claude e2
300 1 365568 0.0 claude e3
410 1 337920 0.0 claude e4
420 1 307200 0.0 claude e5
${phone/400 1 /400 200 }"
ids="e1 e2 e3 e4 e5" full=$'501 1300 40\n502 1309 80'
USE=$full check "a browser run starts beside a phone run on an Air holding five engineers" \
  air "$(L 10 55 normal 10 24)" "$ids" "$five" "ROOM:" "leaving 6.7 GB" --kind browser
USE=$full check "a browser run starts beside a second phone run that began after the last engineer" \
  air "$(L 10 50 normal 10 24)" "$ids" "$five
700 1 0 0.0 bash heavy-run.sh browser" "ROOM:" "leaving 2.8 GB" --kind browser
USE=$full check "the line names the kind and session of each heavy run going" \
  air "$(L 10 55 normal 10 24)" "$ids" "$five" "" "1 heavy runs (browser of engineer: e2), leaving" --kind browser
USE=$full check "a browser run past the small Mac's free memory is refused" \
  air "$(L 10 35 normal 10 24)" "$ids" "$five" "NO ROOM:" "leaving 1.9 GB" --kind browser
USE=$full check "no engineer takes the room the others' runs need" \
  air "$(L 10 55 normal 10 24)" "$ids" "$five" "NO ROOM:" "needs 1.5 GB beside 2.7 GB kept"
USE=$bundled check "what a phone run owes falls by the CPU it uses now" pro "$(L 25 75)" "" "${phone/1024000 0.0 node playwright/1024000 40.0 node playwright}" \
  "ROOM:" "once 0.6 owed" --kind test
USE=$'501 1000 40\n502 1000 79' check "a phone run still bundling owes a browser's CPU" pro "$(L 25 75)" "" "$phone" "NO ROOM:" "once 3.0 owed" --kind test
USE=$bundled check "a native build on a phone's turn owes every core" pro "$(L 10 75)" "" "${phone/heavy-run.sh browser/heavy-run.sh native}" \
  "NO ROOM:" "once 8.0 owed" --kind native
# A phone's turn that builds the app and then plays its flows: only what runs below it says which of the two it does.
turn="${phone%%$'\n'*}
500 400 0 0.0 bash heavy-run.sh native
501 500 9000 0.0 bash -c npx expo run:ios && npx playwright test
502 501 2048000 0.0"
turn_test() { USE=${USED:-$'501 9 0\n502 2000 120'} check "$1" pro "$(L 25 75)" "" "$2" "$3" "$4" --kind test; }  # name, listing, verdict, text
turn_test "a phone's turn past its build owes what its flows do" "$turn node /a/node_modules/.bin/playwright test -c native.ts" "ROOM:" "owes 0.8 GB to 0 engineers and 1 heavy runs (browser), leaving 16.8 GB, and has 4.6 cores under 95% busy once 1.0 owed"
USED=$'501 9 0\n502 2000 119' turn_test "its flows owe a browser's CPU until they have bundled the app" "$turn node /a/node_modules/.bin/playwright test" "NO ROOM:" "once 3.0 owed"
turn_test "flows that Maestro plays count the same" "$turn /usr/bin/java -classpath /a/* maestro.cli.AppKt --device x test flow.yaml" "ROOM:" "once 1.0 owed"
turn_test "a turn that names its flows and still builds owes every core" "$turn node /a/node_modules/.bin/expo run:ios" "NO ROOM:" "once 8.0 owed"
playing="$turn npm exec playwright test
503 502 9000 0.0"
turn_test "WebDriverAgent started for the flows is no build" "$playing /X/xcodebuild test-without-building -xctestrun x" "ROOM:" "once 1.0 owed"
turn_test "an Xcode build beside its flows owes every core" "$playing /X/xcodebuild build-for-testing test-without-building -scheme x" "NO ROOM:" "once 8.0 owed"
turn_test "a turn claimed as an install that builds again owes a native build's cost" "${playing/heavy-run.sh native/heavy-run.sh install} /X/xcodebuild build -scheme x" "NO ROOM:" "(native), leaving"
turn_test "a Gradle build beside its flows owes every core" "$playing /j/java -classpath /a/gradle/wrapper/gradle-wrapper.jar org.gradle.wrapper.GradleWrapperMain assembleDebug" "NO ROOM:" "once 8.0 owed"
turn_test "a Gradle build on a Java whose path has a space owes every core" "$playing /A/ch-0/Android Studio.app/jbr/bin/java -classpath /a/gradle-wrapper.jar org.gradle.wrapper.GradleWrapperMain assembleDebug" "NO ROOM:" "once 8.0 owed"
turn_test "a turn claimed as a browser run owes a native build's cost while it builds" "${playing/heavy-run.sh native/heavy-run.sh browser} /X/xcodebuild build -scheme x" "NO ROOM:" "(native), leaving"
turn_test "a turn of flows claimed as a test run keeps a test run's cost" "${turn/heavy-run.sh native/heavy-run.sh test} node /a/node_modules/.bin/playwright test" "" "(test), leaving"
turn_test "a listing of the flows plays none" "$turn node /a/node_modules/.bin/playwright test --list" "NO ROOM:" "once 8.0 owed"
turn_test "another run's flows say nothing of it" "$turn node /a/node_modules/.bin/expo run:ios
600 1 9000 0.0 node /b/node_modules/.bin/playwright test" "NO ROOM:" "once 8.0 owed"
turn_test "a build and flows off a phone's turn owe every core" "${turn#*$'\n'} node /a/node_modules/.bin/playwright test" "NO ROOM:" "once 8.0 owed"
printf '%s\n' "$playing /X/xcodebuild test-without-building" > "$dir/ps"
same "--playing says yes of a turn that plays its flows, whatever the load" "$(BUDGET_PS="$dir/ps" BUDGET_LOAD="OVER: x" bash "$here/budget.sh" --playing 500)" yes
printf '%s\n' "$turn node /a/node_modules/.bin/expo run:ios" > "$dir/ps"
same "and nothing of one that builds" "$(BUDGET_PS="$dir/ps" bash "$here/budget.sh" --playing 500)" ""
USE=$bundled check "a browser on the Mac owes its CPU however long it runs" pro "$(L 25 75)" "" "${phone#*$'\n'}" "NO ROOM:" "once 3.0 owed" --kind test
USE=$bundled check "a session whose prompt names phone_run.py is no phone run" pro "$(L 25 75)" "" \
  "400 1 9000 0.0 /opt/claude --prompt read python phone_run.py
${phone#*$'\n'}" "NO ROOM:" "once 3.0 owed" --kind test
USE=$bundled check "nothing starts beside a phone run while the load reads OVER" pro "$(L 96 75 normal 8 32 OVER)" "" "$phone" "NO ROOM:" "load reads OVER" --kind test
# Resident memory leaves out what macOS compressed, and a footprint what a process shares.
USE=$'500 0 1\n501 2000 1' check "a run's compressed memory is taken off what it owes" air "$(L 16 50 normal 10 24)" "" \
"500 1 0 0.0 bash heavy-run.sh browser
501 500 512000 0.0 camoufox" "ROOM:" "owes 0.8 GB to 0 engineers and 1 heavy runs" --kind test
USE='100 1024 1' check "an engineer's compressed memory is taken off what it owes" air "$(L 16 55 normal 10 24)" "e1" \
  "100 1 512000 1.0 claude e1" "ROOM:" "owes 0.5 GB to 1 engineers"
# A test run is charged by what its last three minutes or more show, on two earlier readings: time, CPU seconds, twice.
server="500 1 1000 0.0 bash heavy-run.sh test
501 500 1024000 0.0 node storybook"
idle_test() { check "$1" pro "$(L 25 75)" "" "$server" "$2" "$3" --kind test; }  # name, verdict, text
# What the last check left on record for the server's claim, or none.
record() { cat "$dir/claims.idle"/*-500 2>/dev/null || echo none; }
recorded() { mkdir -p "$dir/claims.idle"; echo "$1" > "$dir/claims.idle/9100.0-500"; }
AGE=180 USE=$'500 2 0 0\n501 1000 17 17.9' idle_test "a run idle since its start three minutes ago owes no CPU" "ROOM:" "once 0.0 owed"
AGE=4000 USE=$'500 2 0 0\n501 1000 300 300' idle_test "a run other than a build that averaged under a tenth of a core for an hour owes no CPU" "ROOM:" "once 0.0 owed"
AGE=179 USE=$'500 2 0 0\n501 1000 0 0' idle_test "a run that began under three minutes ago owes its CPU, however little it has used" "NO ROOM:" "once 4.0 owed"
AGE=180 USE=$'500 2 0 0\n501 1000 18 18' idle_test "a run past a tenth of a core owes twice that" "ROOM:" "once 0.2 owed"
AGE=900 USE=$'500 2 0 1260.0\n501 1000 90 90' idle_test "a run whose ended children did the work owes for them" "NO ROOM:" "once 3.0 owed"
same "a run is recorded with its start and this reading" "$(record)" "9100 0 10000 1350 "
AGE=900 USE=$'500 2 0 0\n501 1000 2700 2700' idle_test "a run never owes more than its kind" "NO ROOM:" "once 4.0 owed"
recorded "9400 100 9900 100"
AGE=900 USE=$'500 2 0 0\n501 1000 200 200' idle_test "a run quiet for minutes that has worked since its last reading owes twice that" "NO ROOM:" "once 2.0 owed"
same "a reading under three minutes old is kept" "$(record)" "9400 100 9900 100"
recorded "9400 0 9900 540"
AGE=900 USE=$'500 2 0 0\n501 1000 540 540' idle_test "a run that has paused owes for the minutes before" "NO ROOM:" "once 1.8 owed"
recorded "9600 0 9820 100"
AGE=900 USE=$'500 2 0 0\n501 1000 100 100' idle_test "a run idle for its last reading's three minutes still counts the one before" "ROOM:" "once 0.5 owed"
same "and moves its readings on" "$(record)" "9820 100 10000 100 "
AGE=900 USE=$'500 2 0 0\n501 1000 100 100' check "CPU used now is taken off what a working run owes" pro "$(L 25 75)" "" \
  "${server/1024000 0.0/1024000 100.0}" "ROOM:" "once 1.0 owed" --kind test
recorded "9000 100 9900 100"
AGE=900 USE=$'500 2 0 0\n501 1000 90 90' idle_test "a run whose total fell owes its CPU" "NO ROOM:" "once 4.0 owed"
idle_test "the record of a claim that is gone" "NO ROOM:" "once 4.0 owed"
same "is cleared" "$(record)" none
AGE=900 idle_test "a run whose CPU could not be read owes its CPU" "NO ROOM:" "once 4.0 owed"
# The large Mac: a browser run and a test run an hour in, 30% busy, and one test file waiting.
AGE=3600 USE=$'500 2 0 0\n501 1000 2000 2000\n600 2 0 0\n601 1000 1000 1000' check "one test file starts beside two runs at work on a Mac at 30% busy" pro "$(L 30 77)" "" \
"500 1 1000 0.0 bash heavy-run.sh browser
501 500 1024000 90.0 camoufox
600 1 1000 0.0 bash heavy-run.sh test
601 600 1024000 40.0 node" "ROOM: a single run needs 1.1 GB and 1.6 cores" "once 1.3 owed" --kind single
# A run ahead that was refused room at 6000 keeps its turn from runs under 1000 seconds old. At 25% busy a browser's 3.0 cores
# leave 2.6, too few for a test run.
one() { echo "500 1 0 0.0 bash heavy-run.sh $1"; }
AGE=1000 check "a run goes past one that a run a quarter as old as its wait holds up" pro "$(L 25 75)" "" "$(one browser)" "ROOM: a install" "" --kind install --past "test:6000"
AGE=999 check "none goes past one that only a newer run which went past it holds up" pro "$(L 25 75)" "" "$(one browser)" \
  "NO ROOM: a test run ahead is due its turn" "" --kind install --past "test:6000"
AGE=500 check "a single still goes past it while that run is a longer one" pro "$(L 25 75)" "" "$(one browser)" "ROOM: a single" "" --kind single --past "test:6000"
AGE=500 check "a single waits once only singles hold the turn up" pro "$(L 40 75)" "" "$(one single)" "NO ROOM: a test run ahead is due its turn" "" --kind single --past "test:6000"
AGE=500 check "with nothing ahead a single starts beside another" pro "$(L 40 75)" "" "$(one single)" "ROOM: a single" "" --kind single
AGE=500 check "each run ahead keeps its turn" pro "$(L 40 75)" "" "$(one single)" "NO ROOM: a test run ahead is due its turn" "" --kind single --past "native:9900 test:6000"
AGE=500 check "a run too large for the Mac's free memory gets its turn once those that went past it end" air "$(L 16 45 normal 10 24)" "" "$(one single)" \
  "NO ROOM: a native run ahead is due its turn" "" --kind single --past "native:6000"
AGE=2000 check "a run that builds nothing starts with 5 GB left where a native build does not" air "$(L 16 41 normal 10 24)" "" "$(one docker)" "ROOM: a test" "leaving 5.0 GB" --kind test --past "native:9000"
AGE=2000 check "a native build does not start with 5 GB left" air "$(L 16 41 normal 10 24)" "" "$(one docker)" "NO ROOM: a native run needs 8.0 GB and 4.0 cores" "leaving 5.0 GB" --kind native
same "a kind's need is its cost, with four cores at most" "$(for k in single test emulator native; do bash "$here/budget.sh" --need $k; done | tr '\n' ',')" "1100 160,1200 400,3600 400,8192 400,"
native="${server/heavy-run.sh test/heavy-run.sh native}
900 1 300000 0.0 java org.gradle.launcher.daemon.bootstrap.GradleDaemon 9.3.1
901 900 300000 0.0 ninja"
native_test() { check "$1" pro "$(L 25 75)" "" "$native" "$2" "$3" --kind test; }  # name, verdict, text
recorded "9000 1000 9820 1000 900"
AGE=900 USE=$'500 2 0 0\n501 300 5 5\n900 300 900 900\n901 300 113 113' native_test "a native build whose Gradle daemon works owes every core" "NO ROOM:" "once 8.0 owed"
recorded "9000 1000 9820 1000 900"
AGE=900 USE=$'500 2 0 0\n501 300 5 5\n900 300 900 900\n901 300 112 112' native_test "a native build idle with its Gradle daemon owes no CPU" "ROOM:" "once 0.0 owed"
recorded "9000 1000 9820 1000 900,950"
AGE=900 USE=$'500 2 0 0\n501 300 5 5\n900 300 900 900\n901 300 112 112' native_test "a native build one of whose daemons ended owes every core" "NO ROOM:" "once 8.0 owed"
same "a native build is recorded with its daemons" "$(record)" "10000 1017 10000 1017 900"
AGE=4000 USE=$'500 2 0 0\n501 300 5 5\n900 300 13 13\n901 300 0 0' native_test "a native build unread for an hour that used 18 seconds of CPU owes every core" "NO ROOM:" "once 8.0 owed"
AGE=900 USE=$'500 2 0 0\n501 300 5 5' native_test "a native build whose daemon could not be read owes every core" "NO ROOM:" "once 8.0 owed"
AGE=900 USE=$'500 2 0 0\n501 1000 0 0' check "a phone run idle on the Mac still owes a browser's CPU until it has bundled" pro "$(L 25 75)" "" "$phone" "NO ROOM:" "once 3.0 owed" --kind test
sleep 60 & p=$!
read -r pid mb cpu _ <<<"$(ps -o pid= -p $p | /usr/bin/python3 "$here/proc-use.py")"; kill $p
[ "$pid" = $p ] && [[ $mb =~ ^[0-9]+$ ]] && [ "$cpu" = 0 ] && echo "ok   proc-use.py reads a live process" || { echo "FAIL proc-use.py: $pid $mb $cpu"; fails=$((fails + 1)); }
spin=$(/usr/bin/python3 -c 'import os, subprocess, sys, time
while time.process_time() < 2: pass
held = bytearray(200 << 20)
for i in range(200): held[i << 20:(i + 1) << 20] = os.urandom(1 << 20)
print(subprocess.run([sys.executable, sys.argv[1]], input=str(os.getpid()), capture_output=True, text=True).stdout)' "$here/proc-use.py")
read -r _ mb cpu _ <<<"$spin"
[ "${mb:-0}" -ge 200 ] && [ "$mb" -lt 300 ] && [ "${cpu:-0}" -ge 2 ] && [ "$cpu" -lt 5 ] && echo "ok   proc-use.py gives MB and CPU seconds" || { echo "FAIL proc-use.py units: $spin"; fails=$((fails + 1)); }
spawned=$(/usr/bin/python3 -c 'import os, subprocess, sys
subprocess.run([sys.executable, "-c", "import time\nwhile time.process_time() < 2: pass"])
print(subprocess.run([sys.executable, sys.argv[1]], input=str(os.getpid()), capture_output=True, text=True).stdout)' "$here/proc-use.py")
read -r _ _ cpu total <<<"$spawned"
[ "${cpu:-9}" -lt 2 ] && [ "${total%.*}" -ge 2 ] && [ "${total%.*}" -lt 5 ] && echo "ok   proc-use.py counts an ended child's CPU in the total alone" || { echo "FAIL proc-use.py ended child: $spawned"; fails=$((fails + 1)); }

out=$(BUDGET_LOAD="$(L 20 61)" bash "$here/budget.sh" --kind spaceship); rc=$?
[ "$rc" = 1 ] && [[ $out == *"no kind spaceship"* ]] && echo "ok   an unknown kind is refused" || { echo "FAIL an unknown kind: $rc $out"; fails=$((fails + 1)); }
[ "$fails" -eq 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
