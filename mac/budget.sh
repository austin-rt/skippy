#!/bin/bash
# budget.sh [--kind <kind>] [--past "<kind>:<since> ..."] [--except <session id>] [--load <load.sh line>]
# budget.sh --need <kind>
# budget.sh --playing <heavy-run.sh pid>
# Whether this Mac has room for one more engineer, or with --kind for one more heavy run of that kind, as one line:
# "ROOM: ..." or "NO ROOM: ...". --except leaves out a session that the new one replaces, as a reopen of a running session
# does. --load takes a load.sh line already read, and load.sh is read otherwise. --past names the runs ahead in heavy-run.sh's
# line that the new one would go past, each with the time it was first refused room (its turn, below). --need prints what a
# kind needs to start, in MB and hundredths of a core. --playing prints yes when that run is a phone's turn past its build and
# playing its flows (playing, below), which then owes a browser run's cost, whatever its claim says.
# An engineer here is any long-lived agent session listed in the roster, the JSON file the settings name (roster), as
# {"engineers": [{"sessionId": "..."}]}. With no roster, only heavy runs count.
# Nothing starts while load.sh reads FULL or OVER (CPU, swap-ins, free memory or critical memory pressure), nor, on
# a Mac whose host name holds the settings' quietOnCalls, during a call (call.py), and no engineer while memory pressure reads warn. Past those gates, work starts light and grows, so several starts on one
# good reading would grow together: each running engineer still owes the room it may grow into, up to 1.5 GB, its heavy runs
# aside (to a heavy run, the engineers owe 1.5 GB together at most), and each heavy run in heavy-run.sh's claims owes its kind's cost, in memory and in CPU, less what it uses now. A
# flow run on a test phone (phone-run.sh) owes less CPU once it has bundled the app (phone_run, below), and any other run owes
# only what its last minutes show it to use (peak, below), so one left idle, such as a dev server, owes none. A newcomer starts
# when macOS's free memory, less the 20% load.sh keeps free and less what is owed, holds its memory, and the CPU left
# under load.sh's OVER line, less what is owed, holds its CPU. A heavy run with no other heavy run going needs only the
# gates, so one always moves, except at warn, where its memory has to fit. An engineer also leaves the memory of two browser runs, the ones going counted, and always of
# one more, so that the engineers a Mac holds can run a test beside phone runs, which go on for an hour.
# The line names each heavy run going by its kind and the session that started it.
# BUDGET_MAC, BUDGET_QUIET, BUDGET_ROSTER, BUDGET_SESSIONS, BUDGET_CLAIMS, BUDGET_PS (a `ps -axo pid=,ppid=,rss=,%cpu=,command=`
# listing), BUDGET_USE (proc-use.py's lines for it), BUDGET_LOAD, BUDGET_CALL (1 on a call) and BUDGET_NOW (the time, in
# seconds) are for the tests.
set -u
kind=engineer except="" load="" past="" need="" holder=""
while [ $# -gt 0 ]; do
  case $1 in
    --need) kind=${2:-} need=1; shift 2;;
    --playing) holder=${2:-0}; shift 2;;
    --past) past=${2:-}; shift 2;;
    --kind) kind=${2:-}; shift 2;;
    --except) except=${2:-}; shift 2;;
    --load) load=${2:-}; shift 2;;
    *) echo "usage: budget.sh [--kind <kind>] [--past \"<kind>:<since> ...\"] [--except <session id>] [--load <load.sh line>] | --need <kind> | --playing <heavy-run.sh pid>"; exit 1;;
  esac
done
load=${BUDGET_LOAD:-$load}
here=$(dirname "$(realpath "$0")")
setting() { jq -r --arg k "$1" '.[$k] // empty' "${SKIPPY_CONFIG:-$HOME/.claude/skippy.json}" 2>/dev/null; }
roster=${BUDGET_ROSTER:-$(setting roster)}; roster=${roster/#\~/$HOME}
sessions=${BUDGET_SESSIONS:-~/.claude/sessions}
claims=${BUDGET_CLAIMS:-${HEAVY_LOCK:-~/.cache/heavy-run.lock}.claims}
quiet=${BUDGET_QUIET:-$(setting quietOnCalls)}
mac=${BUDGET_MAC:-$(hostname -s)}

# What each kind needs at its peak: memory in MB by physical footprint, and CPU in hundredths of a core, measured on a
# 12-core Mac. A test run takes the four workers VITEST_MAX_WORKERS allows. A native build takes
# about 8 GB and every core it is given. Docker costs nothing here: it runs in Colima's
# VM, whose size macOS's free memory already leaves out, and shims/docker gives out the memory in it. An engineer's cost leaves out its heavy runs, which load.sh's size for a
# session includes. A single is one process's work, a type check or one test file: a type
# check of a large TypeScript app takes 1.1 GB and 1.6 cores.
cost() {
  case $1 in
    engineer)  echo "1536 0";;
    test)      echo "1200 400";;
    single)    echo "1100 160";;
    site)      echo "1000 200";;
    browser)   echo "2800 300";;
    install)   echo "1000 210";;
    simulator) echo "2700 220";;
    emulator)  echo "3600 560";;
    native)    echo "8192 all";;
    docker)    echo "0 0";;
    *) return 1;;
  esac
}
costs=$(cost "$kind") || { echo "budget.sh: no kind $kind"; exit 1; }
# What a kind needs to start. load.sh's FULL line keeps four cores free for one more check run, so no run needs more CPU.
start_need() { local mb cpu; read -r mb cpu <<<"$(cost "$1")"; [ "$cpu" = all ] || [ "$cpu" -gt 400 ] && cpu=400; echo "$mb $cpu"; }
[ -n "$need" ] && { start_need "$kind"; exit 0; }

snap=$(mktemp); use=$(mktemp); trap 'rm -f "$snap" "$use"' EXIT
snapshot() { if [ -n "${BUDGET_PS:-}" ]; then cat "$BUDGET_PS"; else ps -axo pid=,ppid=,rss=,%cpu=,command=; fi > "$snap"; }
# Whether a heavy run is on a test phone's turn: phone_run.py, a script of your own that gives them out, runs above it.
phone_run() {
  awk -v p="$1" '{pp[$1] = $2; if ($0 ~ /^ *[0-9]+ +[0-9]+ +[0-9]+ +[0-9.]+ +[^ ]*[Pp]ython[0-9.]* [^ ]*phone_run\.py/) phone[$1] = 1}
    END {while (p > 1 && p in pp && !(p in phone)) p = pp[p]; exit !(p in phone)}' "$snap"
}
# What a phone's turn does now: 0 when it plays its flows, Playwright or Maestro running below it and
# no build, 2 when a build runs below it, and 1 otherwise. Only a program's own process counts, since a shell's command line
# names what it has yet to run. xcodebuild's test-without-building builds nothing: it starts WebDriverAgent on the phone for
# the flows, and playwright's --list plays none.
playing() {
  phone_run "$1" && awk -v root="$1" '
    function below(p) {while (p in pp && p != root) p = pp[p]; return p == root}
    {pp[$1] = $2; n = split($5, path, "/"); name = path[n]}
    /^[0-9. ]+\/([^ ]| [^-])*\/java -/ {name = "java"}  # Android Studio has its Java in a folder with a space in its name
    name ~ /^(node|npm|npx|java)$/ && /[ \/]playwright(\/cli\.js)? test( |$)|maestro\.cli\.AppKt (.* )?test( |$)/ && !/ --list( |$)/ {flows[$1] = 1}
    name == "xcodebuild" && (!/ test-without-building( |$)/ || / (build|build-for-testing|test|archive|analyze|install|docbuild)( |$)/) ||
      name == "java" && /gradle-wrapper\.jar|GradleWrapperMain/ {builds[$1] = 1}
    END {for (p in builds) if (below(p)) exit 2
         for (p in flows) if (below(p)) exit 0
         exit 1}' "$snap"
}
[ -n "$holder" ] && { snapshot; playing "$holder" && echo yes; exit 0; }

[ -n "$load" ] || load=$(bash "$here/load.sh" --top 0 2>/dev/null)
load=${load%%$'\n'*}
verdict=${load%%:*}
if [ "$verdict" != OK ]; then echo "NO ROOM: the $mac's load reads ${load:-nothing}"; exit 0; fi
pressure=$(sed -n 's/.*(pressure \([^)]*\)).*/\1/p' <<<"$load")
# Warn is how full the compressor is, which idle processes fill and keep full for hours. A Mac at warn runs two browsers of
# 4.2 GB with nothing swapped out and under 110 swap-ins a second, where load.sh reads FULL at 1000.
# So a heavy run whose memory fits starts at warn, and an engineer, which stays for hours, waits for normal.
[ "$pressure" = normal ] || { [ "$pressure" = warn ] && [ "$kind" != engineer ]; } || { echo "NO ROOM: the $mac's memory pressure is ${pressure:-unread}: $load"; exit 0; }
if [ -n "$quiet" ] && [[ $(tr "[:upper:]" "[:lower:]" <<<"$mac") == *"$quiet"* ]]; then
  call=${BUDGET_CALL:-$(/usr/bin/python3 "$here/call.py" 2>/dev/null)}
  [ "$call" = 1 ] && { echo "NO ROOM: the $mac is on a call (a microphone is in use), so nothing new starts there"; exit 0; }
fi
busy=$(sed -n 's/^[A-Z]*: CPU \([0-9]*\)% busy.*/\1/p' <<<"$load")
free_pct=$(sed -n 's/.* \([0-9]*\)% memory free.*/\1/p' <<<"$load")
cores=$(sed -n 's/.* on \([0-9]*\) cores.*/\1/p' <<<"$load")
ram_gb=$(sed -n 's/.* \([0-9]*\) GB RAM.*/\1/p' <<<"$load")
[ -n "$busy" ] && [ -n "$free_pct" ] && [ -n "$cores" ] && [ -n "$ram_gb" ] ||
  { echo "NO ROOM: the $mac's load line could not be read: $load"; exit 0; }
cores_cost() { echo "${1/all/$((cores * 100))}"; }
read -r need_mb cpu_need <<<"$(start_need "$kind")"

snapshot
if [ -n "${BUDGET_USE:-}" ]; then cat "$BUDGET_USE" > "$use"; else /usr/bin/python3 "$here/proc-use.py" < "$snap" > "$use" 2>/dev/null; fi
# What a process and everything under it use: memory (MB), CPU now (hundredths of a core), the CPU seconds its live processes
# have spent, and the CPU seconds the whole run has spent, ended processes included, or nothing when unread. Memory
# is the larger of resident, which leaves out compressed pages, and footprint, which leaves out shared ones. With $2 set to 1,
# the subtrees of heavy-run.sh and phone-run.sh are left out, since a heavy run counts on its own.
usage() {
  awk -v root="$1" -v cut_heavy="$2" '
    FILENAME == ARGV[1] {foot[$1] = $2; spent[$1] = $3; total[$1] = $4; next}
    {pp[$1] = $2; r[$1] = $3; c[$1] = $4; if (cut_heavy && $1 != root && $0 ~ /heavy-run\.sh|phone-run\.sh|phone_run\.py/) cut[$1] = 1}
    END {for (q in r) {x = q; while (x != "" && x != root && x != 1 && x != 0 && !(x in cut)) x = pp[x]
                       if (x == root) {m += r[q]; u += c[q]; f += foot[q]; s += spent[q]; t += total[q]}}
         m /= 1024; printf "%d %d %d", (m > f ? m : f), u, s; if (total[root] != "") printf " %d", t}' "$use" "$snap"
}
# The most CPU, in hundredths of a core, that the run of claim $1 has used lately: over the last three minutes or more, since
# its last reading, or now ($3). $2 is the CPU seconds it has spent in all. Fails while there are not three minutes to go by,
# or when they are unread. $claims.idle holds two readings of each run, each its time and what the run had spent by then: the
# later is under three minutes old while anything reads it, and the earlier is the one before. A run not read before counts
# from its start, which its claim's name begins with.
peak() {
  local at="" was="" at2="" was2="" with="" f=$claims.idle/$1
  [ -n "$2" ] || return 1
  [ -f "$f" ] && read -r at was at2 was2 with < "$f"
  # Written by an older budget.sh: only two readings make a record.
  [ -n "$was2" ] || { at=${1%%.*} was=0 at2=$at was2=0 with=${4:-}; }
  # A total that fell is a child that ended uncounted. Other daemons than last time ($4) leave the totals not comparable.
  if [ "$2" -lt "$was2" ] || [ "$with" != "${4:-}" ]; then
    mkdir -p "$claims.idle"; echo "$now $2 $now $2 ${4:-}" > "$f"; return 1
  fi
  [ $((now - at2)) -ge 180 ] && { mkdir -p "$claims.idle"; echo "$at2 $was2 $now $2 ${4:-}" > "$f"; }
  [ $((now - at)) -ge 180 ] || return 1
  local most=$((($2 - was) * 100 / (now - at))) since=0
  [ $((now - at2)) -ge 10 ] && since=$((($2 - was2) * 100 / (now - at2)))
  [ "$since" -gt "$most" ] && most=$since
  [ "$3" -gt "$most" ] && most=$3
  # Over a long time unread, the average hides what a native build did lately, so any 18 seconds of CPU keep it from idle.
  [ "$5" = native ] && [ "$most" -lt 10 ] && [ $(($2 - was)) -ge 18 ] && most=10
  echo "$most"
}
now=${BUDGET_NOW:-$(date +%s)}
for f in "$claims.idle"/*; do [ -f "$f" ] && [ ! -f "$claims/${f##*/}" ] && rm -f "$f"; done
running() { awk -v p="$1" '$1 == p {found = 1} END {exit !found}' "$snap"; }

engineers=$(jq -r '.engineers[]?.sessionId // empty' "$roster" 2>/dev/null)
read -r engineer_mb _ <<<"$(cost engineer)"
read -r browser_mb _ <<<"$(cost browser)"
owed_mb=0 owed_cpu=0 n=0 runs=0 runs_mb=0 names="" going="" held=""
for f in "$sessions"/*.json; do
  [ -f "$f" ] || continue
  IFS=$'\t' read -r p sid name <<<"$(jq -r '[.pid // "-", .sessionId // "-", .name // "a session with no name"] | @tsv' "$f")"
  names+="$p $name"$'\n'
  grep -qxF -- "$sid" <<<"$engineers" && [ "$sid" != "$except" ] && running "$p" || continue
  read -r mb _ <<<"$(usage "$p" 1)"
  n=$((n + 1)); [ "$mb" -lt "$engineer_mb" ] && owed_mb=$((owed_mb + engineer_mb - mb))
done
# Engineers do not all grow at once: four grew by 1.5 GB together at most. So a heavy run
# leaves room for one engineer's growth, while a new engineer leaves it for each, since it stays for hours.
[ "$kind" != engineer ] && [ "$owed_mb" -gt "$engineer_mb" ] && owed_mb=$engineer_mb
# The name of the session above a heavy run, or nothing for one started over SSH, which has no session here.
owner() {
  awk -v p="$1" 'FILENAME == ARGV[1] {x = $1; sub(/^[^ ]* /, ""); if (x != "") name[x] = $0; next} {pp[$1] = $2}
    END {while (p > 1 && p in pp && !(p in name)) p = pp[p]; if (p in name) print name[p]}' <(printf '%s' "$names") "$snap"
}
# A claim is a file named <arrival>-<heavy-run.sh pid>, its first line the run's kind.
for f in "$claims"/*; do
  [ -f "$f" ] || continue
  p=${f##*-}; running "$p" || continue
  k=$(head -1 "$f")
  playing "$p"; case $?$k in 0test) ;; 0*) k=browser;; 2*) k=native;; esac
  c=$(cost "$k") || continue
  read -r c_mb c_cpu <<<"$(cores_cost "$c")"
  read -r mb cpu spent total <<<"$(usage "$p" 0)"
  # A phone run's browser or app is on the phone. Here it is busy only while Metro bundles the app, so it owes its kind's CPU
  # until its live processes have spent two minutes of CPU, and one core after that: past its bundling a run peaked at 0.6
  # cores. A Metro started again has spent none.
  if phone_run "$p"; then
    case $k in browser | test) [ "$spent" -ge 120 ] && c_cpu=100;; esac
  else
    # A native build works in daemons that are not under it, so it is idle only while they are too.
    daemons=""
    if [ "$k" = native ]; then
      for d in $(awk '/GradleDaemon|KotlinCompileDaemon|BuildService/ {print $1}' "$snap"); do
        read -r _ _ _ more <<<"$(usage "$d" 0)"; total=${total:+${more:+$((total + more))}}; daemons+="${daemons:+,}$d"
      done
    fi
    # Under a tenth of a core is idle. A run that works owes twice its peak, since a peak over minutes hides shorter bursts, and
    # never more than its kind's cost. A native build owes every core until it is idle, so that a quiet step of one, such as a
    # link, never lets a second start.
    if most=$(peak "${f##*/}" "$total" "$cpu" "$daemons" "$k"); then
      if [ "$most" -lt 10 ]; then c_cpu=0
      elif [ "$k" != native ] && [ $((most * 2)) -lt "$c_cpu" ]; then c_cpu=$((most * 2)); fi
    fi
  fi
  runs=$((runs + 1)) runs_mb=$((runs_mb + c_mb))
  who=$(owner "$p"); going+="${going:+, }$k${who:+ of $who}"
  [ "$mb" -lt "$c_mb" ] && owed_mb=$((owed_mb + c_mb - mb))
  [ "$cpu" -lt "$c_cpu" ] && owed_cpu=$((owed_cpu + c_cpu - cpu))
  held+="${f##*/} $k $((mb > c_mb ? mb : c_mb)) $((cpu > c_cpu ? cpu : c_cpu))"$'\n'
done

ram_mb=$((ram_gb * 1024))
free_mb=$((free_pct * ram_mb / 100)) floor_mb=$((ram_mb / 5))
room_mb=$((free_mb - floor_mb - owed_mb))
room_cpu=$((cores * (95 - busy) - owed_cpu))
# A run that others go past keeps its turn: nothing more goes past it once it would have room but for the runs that started
# after it was first refused. One of those counts until it has run a quarter as long as the refused run has waited. So a long
# one, such as a browser run, holds no line behind it for good, and the longer a run waits the more of them count, until it
# starts. A single ends within minutes, so to a single only the singles among those count: it may go past while a longer run
# still holds the turn up. The first of the runs in --past that is due its turn, or nothing.
due() {
  local ahead since at k mb cpu had_mb had_cpu left want_mb want_cpu
  for ahead in $past; do
    since=${ahead#*:} had_mb=$room_mb had_cpu=$room_cpu left=$runs
    while read -r at k mb cpu; do
      [ -n "$at" ] && [ $(((now - ${at%%.*}) * 4)) -lt $((now - since)) ] && { [ "$kind" != single ] || [ "$k" = single ]; } || continue
      had_mb=$((had_mb + mb)) had_cpu=$((had_cpu + cpu)) left=$((left - 1))
    done <<<"$held"
    read -r want_mb want_cpu <<<"$(start_need "${ahead%%:*}")"
    [ "$left" -le 0 ] || { [ "$had_mb" -ge "$want_mb" ] && [ "$had_cpu" -ge "$want_cpu" ]; } && { echo "${ahead%%:*}"; return; }
  done
}
gb() { awk -v m="$1" 'BEGIN {printf "%.1f", m / 1024}'; }
co() { awk -v c="$1" 'BEGIN {printf "%.1f", c / 100}'; }
if [ "$kind" = engineer ]; then
  kept_mb=$((2 * browser_mb - runs_mb)); [ "$kept_mb" -lt "$browser_mb" ] && kept_mb=$browser_mb
  what="an engineer needs $(gb "$need_mb") GB beside $(gb "$kept_mb") GB kept for heavy runs"; need_mb=$((need_mb + kept_mb))
else what="a $kind run needs $(gb "$need_mb") GB"; fi
line="$what and $(co "$cpu_need") cores. The $mac has $(gb "$free_mb") GB free, keeps $(gb "$floor_mb") GB free and owes $(gb "$owed_mb") GB to $n engineers and $runs heavy runs${going:+ ($going)}, leaving $(gb "$room_mb") GB, and has $(co "$room_cpu") cores under 95% busy once $(co "$owed_cpu") owed are taken off"
turn=$(due)
if [ -n "$turn" ]; then echo "NO ROOM: a $turn run ahead is due its turn once the runs that went past it end. $line"
elif [ "$kind" != engineer ] && [ "$runs" = 0 ] && [ "$pressure" = normal ]; then echo "ROOM: no other heavy run is going and the load reads OK. $line"
elif [ "$room_mb" -ge "$need_mb" ] && [ "$room_cpu" -ge "$cpu_need" ]; then echo "ROOM: $line"
else echo "NO ROOM: $line"; fi
