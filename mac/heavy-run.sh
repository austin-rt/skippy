#!/bin/bash
# heavy-run.sh [--check [--rerun]] <command...>
# Runs one heavy command (an install, a build, an image or a stack) when the Mac has room: it waits until the load
# check says OK and no other heavy command is running, runs the command, and frees the lock. One command at a time on
# the Mac. Waiters take the slot in the order they arrived, the earliest one the rules and its room let run first. Exits with the
# command's own status. heavy-gate.py sends heavy commands here.
# With --check, the command is a check run (a test run, a site build, a browser) and never holds or waits on that slot:
# it reads only the load check, starts once it says OK, and frees its own lock 15 seconds later or when the command ends,
# so the next check reads a load that includes this one. Any number run together while the Mac has room. Check waiters
# go in the order they arrived, and only the earliest runs the load check, every 10 seconds. heavy-gate.py sends check
# runs here.
# With --check --rerun, the check is safe to start again (a test runner, a site build). It runs under time-limit.sh and
# is recorded in $lock.reruns. Once a minute, the heavy-run.sh whose run is the newest recorded reads the load check, and
# after two OVER in a row stops its own run, logs it in ~/Library/Logs/heavy-run.log and waits for room again as a new
# arrival. A run is stopped twice at most, then runs to its end, and the exit status is its last run's.
# A stack (shims/docker records it at the docker call, however deep in a script) or a simulator booted (`xcrun simctl boot`,
# `expo run:ios`) stays recorded as held by the Claude session that started it, until that session takes it down through here
# (`docker compose ... down` or `stop`, `xcrun simctl shutdown`) or ends. A device that comes up meanwhile and that the
# command did not start is not recorded as held by it (`ours`). A held stack does not stop other sessions'
# commands: what it costs shows in the load check, which every new command waits on. The session holding the oldest
# stack skips the load check, so one run always moves on a full Mac. A device (simulator, emulator, expo run) also needs
# fewer than HEAVY_MAX_DEVICES emulators and simulators up, however they started, and CPU under HEAVY_DEVICE_CPU.
# One up longer than HEAVY_DEVICE_MINUTES is taken down for a device waiting behind it. The minutes start again each time
# a waiting device sees a run use it (device_user): a flow run's IOS_DEVICE or ANDROID_DEVICE, Maestro, xcodebuild, Appium
# or idb_companion. Otherwise a down that reaches what another session holds is refused (exit 4), a device here and a stack in
# shims/docker, and any other down runs, whatever else is held.
# An emulator launch (`emulator -avd <name>`) runs until the emulator exits, so start it with the Bash tool's
# run_in_background and end it with TaskStop or `adb -s <serial> emu kill`.
# Past the load check, each run needs room for its kind (budget.sh): a native build, an emulator, a simulator, a browser,
# a test run, a site build, an install or Docker, named by its command or the script it runs. It reads that room and,
# finding it, writes its claim under one lock, so two runs never start on the same room, and its claim stays in
# $lock.claims until it ends: what a running run may still grow into counts against the next one, so two native builds
# never start together. A run refused that room holds the ones behind it for HEAVY_PASS seconds, three minutes. After that one
# that needs less memory or less CPU than each run ahead of it may start when it has room (passes), and budget.sh keeps the
# turn of those it goes past. The turn of a test phone, given out by a script of your own named phone-run.sh, that builds the app and then plays its flows holds the slot
# only until the flows play: from then on the next run with room takes it (take_lock), and budget.sh counts the turn as its
# flows, or as a native build when it builds again, which waits for nothing. A heavy-run.sh inside a run that has its room, such as a script that calls it again, runs its
# command at once.
# Memory in Docker's VM is held at each docker call instead, wherever in the command it is: one that builds an image or starts
# a container waits there until the VM has room (shims/docker). Its run gives up the slot then, and HEAVY_CHECK_HOLD
# seconds into a container that stays in the foreground, which can be up for hours.
# Each probe (docker, xcrun simctl, adb, the load check) runs under time-limit.sh. One that runs past HEAVY_PROBE_SECONDS
# is named on stderr, and the run ends with exit 5 before its command starts.
check=; rerun=
[ "${1:-}" = --check ] && { check=1; shift; [ "${1:-}" = --rerun ] && { rerun=1; shift; }; }
[ $# -gt 0 ] || { echo "usage: heavy-run.sh [--check [--rerun]] <command...>"; exit 1; }
lock=${HEAVY_LOCK:-~/.cache/heavy-run.lock}  # HEAVY_LOCK, HEAVY_HELD, HEAVY_LOAD, HEAVY_SESSION, HEAVY_STACKS,
held=${HEAVY_HELD:-~/.cache/heavy-run.held}  # HEAVY_CHECK_HOLD and HEAVY_WAIT are for heavy-run.test.sh, where HEAVY_WAIT=0 gives up a wait at once
here=$(dirname "$(realpath "$0")")
load=${HEAVY_LOAD:-$here/load.sh}
wait_s=${HEAVY_WAIT:-30}
reruns=$lock.reruns                            # one record per --rerun run that can still be stopped: <start time>-<pid>
if [ -n "$check" ]; then lock=$lock.check; wait_s=${HEAVY_WAIT:-10}; fi
hold_s=${HEAVY_CHECK_HOLD:-15}
every_s=${HEAVY_RERUN_EVERY:-60}               # HEAVY_RERUN_EVERY and HEAVY_LOG are for heavy-run.test.sh too
log=${HEAVY_LOG:-~/Library/Logs/heavy-run.log}
probe_s=${HEAVY_PROBE_SECONDS:-60}
limit=$here/time-limit.sh
PATH=$PATH:${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools  # a Claude Bash call's PATH often lacks adb
PATH=$(cd "$here/../shims" && pwd):$PATH  # docker, which waits for memory in its VM
since_dir=$held.since                          # when each session's first held stack started, so the oldest is known
max_devices=${HEAVY_MAX_DEVICES:-1}            # one emulator or simulator per Mac: two beside the rest push a 24 GB Mac into swap
device_cpu=${HEAVY_DEVICE_CPU:-60}             # a device starts only below this CPU share, so it lands under load.sh's 80
device_minutes=${HEAVY_DEVICE_MINUTES:-15}     # a device this long past its record in $seen_dir, and in no run, is taken down for one waiting
seen_dir=$held.devices                         # when each running emulator or simulator came up, or a waiter last saw it used
waiting=$lock.waiting                          # one ticket per waiter: <arrival time>.<waiter pid>
mkdir -p "$(dirname "$lock")" "$held" "$since_dir" "$waiting" "$seen_dir"
cmd="$*"
[ -n "${HEAVY_RUN_HELD:-}" ] && { bash -c "$cmd"; exit $?; }
export HEAVY_RUN_HELD=$$                       # shims/docker frees this run's slot by it
budget=${HEAVY_BUDGET:-$here/budget.sh}  # HEAVY_BUDGET is for heavy-run.test.sh
claims=${HEAVY_LOCK:-~/.cache/heavy-run.lock}.claims  # budget.sh reads them from the same path
pass_s=${HEAVY_PASS:-180}                      # HEAVY_PASS is for heavy-run.test.sh
claim=
# Whether the command $1 does one process's work at a time: type checks and runs of one named test file, beside nothing but the
# shell's own small commands. Anything else in it, known or not, makes it no single: a lint of a large repository takes 2 GB.
single() {
  local text part word words last files any=
  local start='^[[:space:]]*(([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*|([^[:space:]]*/)?(time|env|npx|bunx|npm|pnpm|yarn|bun|node|c8)|((ba)?sh[[:space:]]+)?[^[:space:]]*/time-limit\.sh[[:space:]]+[0-9]+|(--prefix|--filter|--dir|-C)[[:space:]]+[^[:space:]]+|:|exec|run|-[^[:space:]]+)[[:space:]]+)*([^[:space:]]*/)?'
  local runner="$start(vitest|jest|node[[:space:]]+(.*[[:space:]])?--test)([[:space:]]|\$)"
  local light="$start(tsc|typecheck|type-check)([[:space:]]|\$)"
  local small='^[[:space:]]*((cd|echo|printf|set|export|exit|true|sleep|tee|head|tail|grep|sed|cat|wc)([[:space:]].*)?|:|[A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*|#.*)?[[:space:]]*$'
  text=$(sed -E 's/[0-9]*[<>]+&?[[:space:]]*[^][:space:];&|()<>]*//g' <<<"$1")
  # A package's test script that is a runner alone, such as "vitest run", runs only the file named after it. One that names
  # its own files runs the whole suite. With a cd in the command, this folder's package.json is not its own.
  local npm_test='(npm|pnpm|yarn)[[:space:]]+(run[[:space:]]+)?test([[:space:]]+--)?([[:space:]]|$)'
  local moves='(^|[[:space:];&|(])cd[[:space:]]'
  if ! [[ $text =~ $moves ]] && [[ $text =~ $npm_test ]]; then
    word=${BASH_REMATCH[0]} part=$(jq -r '.scripts.test // empty' package.json 2>/dev/null)
    [[ $part =~ ^(jest|vitest)([[:space:]]+(run|-[^[:space:]]+))*$ ]] && text=${text/"$word"/$part }
  fi
  while IFS= read -r part; do
    part=${part//[\"\']/}
    if [[ $part =~ $runner ]]; then
      files=0 last=
      read -ra words <<<"${part#"${BASH_REMATCH[0]}"}"
      for word in "${words[@]}"; do
        if [[ $word == *[*?{]* ]]; then return 1
        elif [[ $word =~ \.(test|spec)\.[cm]?[jt]sx?$ ]]; then files=$((files + 1))
        elif [[ $word == -* || $word == run ]]; then :
        # A word after an option is that option's value, unless it is a folder, whose every test would run.
        elif [[ $last != -* || $last == --run || $last == --coverage || $word == */ ]] || [ -d "$word" ]; then return 1
        fi
        last=$word
      done
      [ $files = 1 ] || return 1; any=1
    elif [[ $part =~ $light ]]; then any=1
    elif ! [[ $part =~ $small ]]; then return 1
    fi
  done < <(tr ';&|()' '\n' <<<"$text")
  [ -n "$any" ]
}
# What the run is, for its room (budget.sh): the costliest kind its command, or a script it starts, names. The scripts are the
# ones heavy-gate.py reads to send it here, and a file among its first two words, such as one it sources.
run_kind() {
  local text=$cmd w f
  read -ra w <<<"$cmd"
  while IFS= read -r f; do
    f=${f%%[;&|]*}; f=${f/#\~/$HOME}; [ -f "$f" ] && grep -Iq . "$f" 2>/dev/null && text+=$'\n'$(head -c 200000 "$f")
  done < <(printf '%s\n' "${w[@]:0:2}"; python3 "$here/../hooks/heavy-gate.py" --scripts "$cmd")
  local native='gradlew|xcodebuild|expo[[:space:]]+run:|fastlane|eas[[:space:]]+build'
  local emulator='(^|[[:space:]/])emulator[[:space:]]+(.*[[:space:]])?(-avd[[:space:]]|@)'
  local test='vitest|jest|c8[[:space:]]|node[[:space:]]+--test|(^|[[:space:]:])(test|e2e|coverage)([[:space:]:]|$)'
  local site='(astro|next|vite|storybook)[[:space:]]+build|run[[:space:]]+build|(make|expo)[[:space:]]+export|export-web'
  local install='(npm|pnpm|yarn|bun)[[:space:]]+(ci|install|i|add)([[:space:]]|$)|pod[[:space:]]+install|prebuild'
  # xcodebuild's test-without-building starts what is built already, so with no build action beside it, it is no build.
  local started=$'xcodebuild([^[:alnum:]]+|[^;&|\n]*[[:space:]])test-without-building[^;&|\n]*'
  local builds=$'[[:space:]"\'](build|build-for-testing|test|archive|analyze|install|docbuild)([[:space:]"\']|$)'
  while [[ $text =~ $started ]]; do
    f=${BASH_REMATCH[0]}; [[ $f =~ $builds ]] && { echo native; return; }
    text=${text/"$f"/}
  done
  if [[ $text =~ $native ]]; then echo native
  elif [[ $text =~ $emulator ]]; then echo emulator
  elif [[ $text =~ simctl[[:space:]]+boot ]]; then echo simulator
  elif [[ $text =~ browser-python|camoufox|playwright ]]; then echo browser
  elif single "$cmd"; then echo single
  elif [[ $text =~ $test ]]; then echo test
  elif [[ $text =~ $site ]]; then echo site
  elif [[ $text =~ $install ]]; then echo install
  elif [[ $text =~ docker|colima|compose ]]; then echo docker
  elif [ -n "$check" ]; then echo test
  else echo install; fi
}
rkind=$(run_kind)

# The Claude session this runs under: the nearest `claude` process above this one, or this script when there is none.
session_pid() {
  local p=$$ c
  while [ "${p:-1}" -gt 1 ]; do
    c=$(ps -o comm= -p "$p" 2>/dev/null); [ "$(basename "$c")" = claude ] && { echo "$p"; return; }
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
  done
  echo $$
}
me=${HEAVY_SESSION:-$(session_pid)}
mine=$held/$me
# What this run is to every other session, in the lock, its ticket and the log, such as "test run (vitest) of api-fix": its kind, the
# first of these tools its command names, and its session. Never another word of the command, since any can carry a secret.
label() {
  local tools='npm|pnpm|yarn|bun|npx|make|docker|colima|vitest|jest|playwright|browser-python|xcodebuild|gradlew|fastlane|eas|expo|pod|emulator|xcrun|adb'
  local tool="(^|[^[:alnum:]_.-])($tools)([^[:alnum:]_.-]|\$)" name sessions=${HEAVY_SESSIONS:-~/.claude/sessions}
  [[ $cmd =~ $tool ]] && tool=" (${BASH_REMATCH[2]})" || tool=
  name=$(jq -r '.name // empty | gsub("\n"; " ")' "$sessions/$me.json" 2>/dev/null)
  # A run started over SSH from the other Mac has no session here, but works in ~/.cache/claude-sessions/<session id>/.
  [ -z "$name" ] && [[ $cmd =~ claude-sessions/([0-9a-f-]{36}) ]] && name="session ${BASH_REMATCH[1]}"
  echo "$rkind run$tool of ${name:-pid $me}"
}
what=$(label)
alive() { [ -n "$1" ] && ps -p "$1" >/dev/null 2>&1; }
# A process's start time, the same whatever time zone and locale the reader runs in.
started() { LC_ALL=C TZ=UTC ps -o lstart= -p "$1" 2>/dev/null; }
# Runs a probe or a take-down under the time limit, and names it on stderr when the limit stops it.
limited() {
  bash "$limit" "$probe_s" "$@" 2>/dev/null; local rc=$?
  [ $rc = 124 ] && echo "heavy-run: probe failed: '$*' ran past ${probe_s}s and was stopped" >&2
  return $rc
}
# What can stay up once its command ends, into $stacks: running compose projects, booted simulators and emulators, one
# per line. A probe that runs past its limit fails the read, since a partial list would undercount the devices up. A device
# start does not ask Docker, which may not answer, and takes the stacks on record as still up. A probe that answers with an
# error leaves what is on record of its kind as still up too.
scan() {
  if [ -n "${HEAVY_STACKS:-}" ]; then stacks=$(sort "$HEAVY_STACKS" 2>/dev/null); return; fi
  local compose sims emus rc=1 failed=
  if [ -z "$device" ] || [[ "$cmd" =~ $compose_call ]]; then
    compose=$(limited docker compose ls -q); rc=$?; [ $rc = 124 ] && return 1
  fi
  [ $rc = 0 ] || failed='[^ ]*$'
  sims=$(limited xcrun simctl list devices booted); rc=$?; [ $rc = 124 ] && return 1
  [ $rc = 0 ] || failed+='|simulator '
  emus=$(limited adb devices); rc=$?; [ $rc = 124 ] && return 1
  [ $rc = 0 ] || failed+='|emulator '
  stacks=$({ echo "$compose"
    sed -n 's/.*(\([0-9A-F-]\{36\}\)) (Booted).*/simulator \1/p' <<<"$sims"
    awk '$1 ~ /^emulator-[0-9]+$/ {print "emulator " $1}' <<<"$emus"
    [ -z "$failed" ] || cat "$held"/* 2>/dev/null | grep -E "^(${failed#|})"; } | sed '/^$/d' | sort -u)
}
# Reads $stacks before a command starts, and ends the run with its command unstarted when a probe hangs.
scan_or_stop() { scan || { echo "heavy-run: not run. A probe hung, so what is up on this Mac is unknown"; exit 5; }; }
free_lock() { rm -f "$lock/pid" "$lock/run" "$lock/start" "$lock/what" "$lock/stacks"; rmdir "$lock" 2>/dev/null; }
# The lock folder is taken, freed and reclaimed only under this flock, which the kernel releases when its holder dies, so a
# folder seen under it with no live run was abandoned part way, and no reclaim acts on a reading another process outdated.
guard() { exec 9>>"$lock.guard"; perl -MFcntl=:flock -e 'open(my $f, ">&=", 9) or exit 1; flock($f, LOCK_EX) or exit 1'; }
unguard() { exec 9>&-; }
# The lock's run is alive and is the process that took the lock, not a later one given its pid. A lock written before
# the start file existed has only its pid to go on.
holder_alive() {
  local run start; run=$(cat "$lock/run" 2>/dev/null); start=$(cat "$lock/start" 2>/dev/null)
  alive "$run" && { [ -z "$start" ] || [ "$(started "$run")" = "$start" ]; }
}
# Tickets of waiters that died, and a lock whose run died.
clear_queue() {
  local f p
  for f in "$waiting"/*; do  # a dead waiter's pid can be reused, so a live one must still have the start time it wrote
    [ -f "$f" ] || continue
    p=$(started "${f##*.}"); [ -n "$p" ] && [ "$p" = "$(sed -n 3p "$f" 2>/dev/null)" ] || rm -f "$f"
  done
  for f in "$claims"/*; do
    [ -f "$f" ] || continue
    p=$(started "${f##*-}"); [ -n "$p" ] && [ "$p" = "$(sed -n 2p "$f" 2>/dev/null)" ] || rm -f "$f"
  done
  [ -d "$lock" ] || return
  guard; [ -d "$lock" ] && ! holder_alive && free_lock; unguard
}
# Writes this waiter's ticket with what holds it ($1), unless the ticket says so already. Written whole and then moved in,
# so another waiter never reads it half written and clears it as a dead one's.
write_ticket() {
  local now=${1//$'\n'/ }
  [ -e "$ticket" ] && [ "$now $refused" = "$holds $wrote" ] && return
  holds=$now wrote=$refused
  printf '%s %s\n%s\n%s\n%s\n%s\n' "$me" "${device:-0}" "$what" "$(started $$)" "$holds" "$rkind $need_mb $need_cpu $refused" \
    > "$waiting/.new-$$" && mv "$waiting/.new-$$" "$ticket"
}
# First come, first served: a ticket per waiter, named <arrival time>.<waiter pid>, holding its session and whether its
# command is a device, what it is (label), the waiter's start time, what holds it, which heavy-queue.sh show reads, and its kind,
# the memory and CPU it needs, and when it was first refused that room, or 0.
enqueue() {
  refused=0 wrote= past=
  [ -n "${need_cpu:-}" ] || read -r need_mb need_cpu <<<"$(limited bash "$budget" --need "$rkind")"
  # With its need unread it goes past nothing.
  [[ ${need_mb:-} =~ ^[0-9]+$ && ${need_cpu:-} =~ ^[0-9]+$ ]] || need_mb=999999 need_cpu=9999
  ticket=$waiting/$(perl -MTime::HiRes=time -e 'printf "%.6f", time').$$
  write_ticket "its first load check"
  trap 'rm -f "$ticket" "$waiting/.new-$$"; drop_claim; [ -n "${record:-}" ] && rm -f "$record" "$record.handle"; guard; [ "$(cat "$lock/run" 2>/dev/null)" = $$ ] && free_lock; unguard' EXIT
}
# Whether this run may look for room past the waiters ahead of it, whose tickets are $@ in order. The first has been refused
# room for $pass_s, each needs more than this run in memory or in CPU, and each was refused room itself or needs all that a
# refused one ahead of it does. $past gets the refused ones, for budget.sh to keep their turn.
passes() {
  local f mb cpu since kind small known i first=1 now; local refusals=()
  past= now=$(date +%s)
  for f; do
    since=; { read -r _; read -r _; read -r _; read -r _; read -r kind mb cpu since; } 2>/dev/null < "$f"
    [ -e "$f" ] || continue  # it started or ended meanwhile
    [ -n "$since" ] && { [ "$need_mb" -lt "$mb" ] || [ "$need_cpu" -lt "$cpu" ]; } || { past=; return 1; }
    if [ "$since" -gt 0 ]; then
      [ -n "$first" ] && [ $((now - since)) -lt "$pass_s" ] && return 1
      refusals+=("$mb $cpu"); past+="${past:+ }$kind:$since"
    else
      known=
      for i in "${refusals[@]}"; do [ "$mb" -ge "${i% *}" ] && [ "$cpu" -ge "${i#* }" ] && known=1; done
      [ -n "$known" ] || { past=; return 1; }
    fi
    first=
  done
}
# Takes the lock when it is free. A phone's turn that has built the app and plays its flows gives up the slot to a run with room.
take_lock() {
  local rc=1; guard
  [ -z "$check" ] && [ -d "$lock" ] && [ "$(limited bash "$budget" --playing "$(cat "$lock/run" 2>/dev/null)")" = yes ] && free_lock
  mkdir "$lock" 2>/dev/null && { started $$ > "$lock/start"; echo $$ > "$lock/run"; echo "$me" > "$lock/pid"; echo "$what" > "$lock/what"; rc=0; }
  unguard; return $rc
}
# The runs in the other line, the slot's or the checks', that came before this one and wait for room, as budget.sh's --past
# takes them: both lines start on the same room. One that waits for the slot or a device by now has no turn to keep here.
other_turns() {
  local f held kind mb cpu since other turns=
  if [ -n "$check" ]; then other=${lock%.check}.waiting; else other=$lock.check.waiting; fi
  for f in "$other"/*; do
    [ -f "$f" ] && [[ ${f##*/} < ${ticket##*/} ]] && kill -0 "${f##*.}" 2>/dev/null || continue
    since=; { read -r _; read -r _; read -r _; read -r held; read -r kind mb cpu since; } 2>/dev/null < "$f"
    [ "${since:-0}" -gt 0 ] && [ "${held%%:*}" = "NO ROOM" ] && turns+="${turns:+ }$kind:$since"
  done
  echo "$turns"
}
# Reads the room for this run's kind from the load line $1 and, finding it, writes this run's claim, both under the claims
# lock, with budget.sh's line in $room. With $2 set, the run skips the room check, as the oldest holder does.
claim_room() {
  local rc=1 turns; room=
  turns=$(other_turns); turns=$past${past:+${turns:+ }}$turns
  exec 8>>"$claims.guard"; perl -MFcntl=:flock -e 'open(my $f, ">&=", 8) or exit 1; flock($f, LOCK_EX) or exit 1'
  if [ -z "${2:-}" ]; then
    room=$(limited bash "$budget" --kind "$rkind" --load "$1" ${turns:+--past "$turns"}); [ $? = 124 ] && room="NO ROOM: the room check hung"
    room=${room%%$'\n'*}; room=${room:-NO ROOM: the room check gave no answer}
    [ "${room%%:*}" != ROOM ] && [ "$refused" = 0 ] && refused=$(date +%s)
  fi
  if [ -n "${2:-}" ] || [ "${room%%:*}" = ROOM ]; then
    mkdir -p "$claims"; claim=$claims/$(perl -MTime::HiRes=time -e 'printf "%.6f", time')-$$
    # Written whole and then moved in, so a reader never takes it half written for a dead run's.
    printf '%s\n%s\n' "$rkind" "$(started $$)" > "$claims/.new-$$" && mv "$claims/.new-$$" "$claim" && rc=0
  fi
  exec 8>&-; return $rc
}
drop_claim() { [ -n "$claim" ] && rm -f "$claim"; claim=; }

tree() { local c; for c in $(pgrep -P "$1"); do tree "$c"; done; echo "$1"; }
# The newest --rerun run still going, once the records of runs whose heavy-run.sh ended are cleared.
newest_rerun() {
  local f n=
  for f in "$reruns"/*; do
    [ -f "$f" ] && [[ $f != *.handle ]] || continue
    [ "$(started "${f##*-}")" = "$(sed -n 2p "$f")" ] || { rm -f "$f" "$f.handle"; continue; }
    n=$f
  done
  echo "$n"
}
# One line in the log.
note() {
  mkdir -p "$(dirname "$log")"; echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $1 $what: $2" >> "$log"
}
# Docker's images, build cache and anonymous volumes pile up, so each run that used Docker purges them once it ends.
prune_docker() {
  [[ "$cmd" =~ (docker|colima) ]] && [ -z "${HEAVY_STACKS:-}" ] && { nohup /bin/bash "${HEAVY_PRUNE:-$here/prune.sh}" >/dev/null 2>&1 & }
}
# A check run starts as this script's child, so ending its whole task with TaskStop ends the command, and ending this
# script alone ends the command and every process it started, such as each side of a pipe. A --rerun run stopped twice
# or fewer is recorded, and the newest recorded one stops itself after two OVER readings in a row, into $stopped.
run_check() {
  local child s=0 over=0 v rc
  stopped=; record=
  if [ -n "$rerun" ] && [ "$stops" -lt 2 ]; then
    mkdir -p "$reruns"; record=$reruns/$(perl -MTime::HiRes=time -e 'printf "%.6f", time')-$$
    # Written whole and then moved in, so another run never reads it half written and clears it as ended.
    printf '%s\n%s\n' "$me" "$(started $$)" > "$reruns/.new-$$" && mv "$reruns/.new-$$" "$record"
    TIME_LIMIT_PIDFILE=$record.handle bash "$limit" "${HEAVY_RERUN_LIMIT:-86400}" bash -c "$cmd" <&0 & child=$!
  else
    bash -c "$cmd" <&0 & child=$!
  fi
  trap 'kill $(tree "$child") 2>/dev/null; exit 143' TERM
  trap 'kill $(tree "$child") 2>/dev/null; exit 130' INT
  trap 'kill $(tree "$child") 2>/dev/null; exit 129' HUP
  while kill -0 "$child" 2>/dev/null && { [ -n "$record" ] || [ $s -lt "$hold_s" ]; }; do
    sleep 1; s=$((s + 1))
    [ $s = "$hold_s" ] && { guard; [ "$(cat "$lock/run" 2>/dev/null)" = $$ ] && free_lock; unguard; }
    [ -n "$record" ] && [ $((s % every_s)) = 0 ] || continue
    [ "$(newest_rerun)" = "$record" ] || { over=0; continue; }
    v=$(limited bash "$load" --top 0); v=${v%%$'\n'*}
    if [ "${v%%:*}" = OVER ]; then over=$((over + 1)); else over=0; fi
    [ $over -ge 2 ] && bash "$limit" stop "$record.handle" 2>/dev/null && { stopped=$v; break; }
  done
  guard; [ "$(cat "$lock/run" 2>/dev/null)" = $$ ] && free_lock; unguard
  wait "$child"; rc=$?
  [ -n "$record" ] && rm -f "$record" "$record.handle"; record=
  return $rc
}
# Waits for its turn and an OK load, and returns holding the check lock, or ends the run.
await_check() {
  local i=0 told= first pause pid seen= same=0 passing= f ahead
  enqueue
  while :; do
    # A check behind another, or behind the check lock, asks once a second, so it looks with nothing but the shell itself: a
    # process or more per ticket each time took a tenth of a core for every check in line. While the same live process is
    # ahead there is nothing new to do. Twice a minute it looks in full, for a pid that another process was given since and
    # for a turn to go past the ones ahead.
    for first in "$waiting"/*; do break; done
    pid=${first##*.}
    [ "$first" = "$ticket" ] && { pid=; read -r pid < "$lock/run"; } 2>/dev/null
    if [ -z "$passing" ] && [ -n "$pid" ] && [ "$first $pid" = "$seen" ] && [ $same -lt 30 ] && kill -0 "$pid" 2>/dev/null; then
      same=$((same + 1)); sleep 1; continue
    fi
    seen="$first $pid" same=0
    clear_queue
    ahead=(); for f in "$waiting"/*; do [ "$f" = "$ticket" ] && break; ahead+=("$f"); done
    first=${ahead[0]:-$ticket} passing= past=
    [ "$first" != "$ticket" ] && passes "${ahead[@]}" && passing=1
    if { [ -n "$passing" ] || [ "$first" = "$ticket" ]; } && [ ! -d "$lock" ]; then
      i=$((i + 1))
      verdict=$(limited bash "$load" --top 0); [ $? = 124 ] && { echo "heavy-run: not run. The load check hung"; exit 5; }
      verdict=${verdict%%$'\n'*}
      if [ "${verdict%%:*}" = OK ] && claim_room "$verdict"; then
        if take_lock; then
          rm -f "$ticket"
          echo "heavy-run: go ($verdict)"
          return
        fi
        drop_claim; room="WAIT: another check took the turn"
      fi
      [ "${verdict%%:*}" = OK ] && verdict=${room:-$verdict}
      write_ticket "$verdict"
      [ $((i % 20)) = 1 ] && echo "heavy-run: waiting. $verdict"
      # The load check costs more than a second of CPU, and several can be looking past the first.
      pause=$((passing ? wait_s * 3 : wait_s))
    else
      write_ticket "An earlier check goes first: $(if [ -n "$passing" ] || [ "$first" = "$ticket" ]; then cat "$lock/what"; else sed -n 2p "$first"; fi 2>/dev/null)"
      [ -n "$told" ] || { told=1; echo "heavy-run: waiting. $holds"; }
      pause=$((passing ? wait_s : 1))
    fi
    [ "$wait_s" = 0 ] && break
    sleep "$pause"
  done
  echo "heavy-run: gave up waiting. $holds"
  exit 3
}
if [ -n "$check" ]; then
  stops=0
  while :; do
    await_check
    [ "$stops" -gt 0 ] && note restarted "$verdict"
    run_check; rc=$?
    drop_claim
    [ -n "$stopped" ] || { prune_docker; exit $rc; }
    stops=$((stops + 1)); note stopped "$stopped"
    echo "heavy-run: stopped at OVER ($stopped). It starts again from the beginning once there is room."
  done
fi

compose_call='(docker["'\'']?([[:space:]]+-[^[:space:]]+([[:space:]]+[^[:space:]-][^[:space:]]*)?)*[[:space:]]+compose|docker-compose["'\'']?)([[:space:]]|$)'
compose_rm='compose["'\'']?[[:space:]]([^;&|]*[[:space:]])?rm[[:space:]]'
kind=plain
if [[ "$cmd" =~ $compose_call ]]; then
  [[ "$cmd" =~ [[:space:]](down|stop|kill)([^[:alnum:]_.-]|$) || "$cmd" =~ $compose_rm ]] && kind=down
fi
simctl='xcrun[[:space:]]+simctl[[:space:]]+'
if [[ "$cmd" =~ ${simctl}(shutdown|erase|delete)([[:space:]]|$) ]]; then kind=down
elif [[ "$cmd" =~ ${simctl}boot([[:space:]]|$) || "$cmd" =~ expo[[:space:]]+run:(ios|android) ]]; then kind=up
fi
# An Android emulator runs in the foreground until it is killed, so heavy-run.sh frees the slot once it boots and runs on
# until it exits (run_cmd). It is held like a booted simulator, and `adb ... emu kill` takes it down.
emulator_launch=
if [[ "$cmd" =~ (^|[[:space:]/])emulator[[:space:]]+(.*[[:space:]])?(-avd[[:space:]]|@) ]]; then kind=up; emulator_launch=1
elif [[ "$cmd" =~ (^|[^[:alnum:]_.-])adb[\"\']?[[:space:]].*emu[[:space:]]+kill([^[:alnum:]_.-]|$) ]]; then kind=down
fi
device=
[[ -n "$emulator_launch" || "$cmd" =~ ${simctl}boot([[:space:]]|$) || "$cmd" =~ expo[[:space:]]+run:(ios|android) ]] && device=1

# Colima serves every session's containers and image builds, and a build has no container until it ends, so a stop or
# delete is refused while any other session holds a heavy slot in the manager's record.
if [[ "$cmd" =~ (^|[[:space:]/])colima[[:space:]]+(stop|delete)([[:space:]]|$) ]]; then
  queue=${HEAVY_QUEUE:-$(jq -r '.heavyQueue // empty' "${SKIPPY_CONFIG:-$HOME/.claude/skippy.json}" 2>/dev/null)}
  queue=${queue:-~/.cache/heavy-queue.json} queue=${queue/#\~/$HOME}
  my_name=$(jq -r '.name // empty' ~/.claude/sessions/"$me".json 2>/dev/null)
  others=$(jq -r --arg n "$my_name" '[.slots[] | select(.session != $n) | "\(.session) (\(.slot): \(.what))"] | join(", ")' "$queue" 2>/dev/null)
  if [ -n "$others" ]; then
    echo "heavy-run: not run. Colima is shared and other sessions hold heavy slots: $others"; exit 4
  fi
  bash -c "$cmd"; exit $?
fi

# Stacks held under the old single lock move to their session's own record.
if [ -s "$lock/stacks" ]; then
  owner=$(cat "$lock/pid" 2>/dev/null)
  [ -n "$owner" ] && { cat "$lock/stacks" "$held/$owner" 2>/dev/null | sort -u > "$held/$owner.tmp"; mv "$held/$owner.tmp" "$held/$owner"; }
  rm -f "$lock/stacks"
fi

# Records whose session ended, and a lock whose command's script died.
clear_stale() {
  local f p run
  for f in "$held"/*; do
    [ -f "$f" ] || continue
    p=$(basename "$f"); [[ "$p" =~ ^[0-9]+$ ]] || continue
    alive "$p" && continue
    [ -s "$f" ] && echo "heavy-run: the session that started $(tr '\n' ' ' < "$f")ended without taking it down; its record is cleared"
    rm -f "$f" "$since_dir/$p"
  done
  clear_queue
}
# Every emulator and simulator up on the Mac counts, however it started. A physical phone is neither.
held_devices() { grep -cE '^(simulator|emulator) ' <<<"$stacks"; }
# Records when each running device ($1, one per line) was first seen, and forgets the ones no longer up.
note_devices() {
  local d f now; now=$(date +%s)
  while read -r d; do [ -n "$d" ] && f=$seen_dir/${d// /_} && { [ -s "$f" ] || echo "$now" > "$f"; }; done \
    <<<"$(grep -E '^(simulator|emulator) ' <<<"$1")"
  for f in "$seen_dir"/*; do [ -f "$f" ] && ! grep -qxF "$(basename "$f" | tr _ ' ')" <<<"$1" && rm -f "$f"; done
}
# What uses the device "$1 $2" (simulator or emulator, then its id), as "pid <pid> (<program>)", or nothing when no run
# does. A run is a process that names the device in its command line or environment, a UI-test runner inside the
# simulator (Maestro's driver, Appium's WebDriverAgent, an xcodebuild UI test), an xcodebuild aimed at a simulator by
# name, or an instrumentation on the emulator (Maestro, Appium, Espresso). The simulator's own processes (SIMULATOR_UDID
# in their environment, or a path under /CoreSimulator/), the simulator window, the adb server, heavy-run and a Claude session's prompt name it without running on it. Only the program is
# printed, since a command line can carry a secret. With $3 set to this session's own pids, only another
# session's processes count: none of those pids, and none that carries this session's id, as what a stopped run left does. A
# test runner on the device carries no session, so it counts while another session's Maestro, Appium or xcodebuild runs
# that names no other device.
device_user() {
  local env names args found
  env=$(ps -axwwE -o pid=,command= 2>/dev/null); names=$(ps -axo pid=,comm= 2>/dev/null); args=$(ps -axww -o pid=,command= 2>/dev/null)
  found=$(KIND=$1 DEVICE=$2 OWN=${3:-} OWN_ID="CLAUDE_CODE_SESSION_ID=${CLAUDE_CODE_SESSION_ID:-none}" awk 'FNR == 1 { f++ }
    f == 1 { own[$1] = ENVIRON["OWN"] && (index(ENVIRON["OWN"], " " $1 " ") || index($0, ENVIRON["OWN_ID"]))
      if (index($0, ENVIRON["DEVICE"])) named[$1] = !/ SIMULATOR_UDID=/; next }
    f == 2 { pid = $1; sub(/^ *[0-9]+ /, ""); n = split($0, p, "/"); name[pid] = p[n]; next }
    { pid = $1; sub(/^ *[0-9]+ /, ""); split($0, w, " "); n = split(w[1], p, "/"); prog = p[n]; sim = ENVIRON["KIND"] == "simulator" }
    sim && index($0, "/CoreSimulator/Devices/" ENVIRON["DEVICE"] "/") && /-Runner\.app\// && ENVIRON["OWN"] { runner = 1; next }
    own[pid] || prog == "claude" { next }
    (prog ~ /^(maestro|appium|xcodebuild)$/ || /maestro\.cli\.|^[^ ]*node .*appium/) && !/--(device|udid)[= ]|id=|generic\/platform=/ { driver = "pid " pid " (" name[pid] ")" }
    sim && index($0, "/CoreSimulator/Devices/" ENVIRON["DEVICE"] "/") && /-Runner\.app\// ||
    sim && prog == "xcodebuild" && /[^\/]platform=iOS Simulator/ && !/id=/ ||
    named[pid] && !/\/CoreSimulator\/|Simulator\.app\/|DeviceHub\.app\/|heavy-run\.sh|fork-server/ {
      print "pid " pid " (" name[pid] ")"; done = 1; exit }
    END { if (!done && driver && ENVIRON["OWN"] && (runner || !sim)) print (sim ? "" : "driver ") driver }' \
    <(echo "$env") <(echo "$names") <(echo "$args"))
  [[ -n "$found" && "$found" != "driver "* ]] && { echo "$found"; return; }
  [ "$1" = emulator ] && [[ -n "$found" || -z "${3:-}" ]] && limited adb -s "$2" shell dumpsys activity processes </dev/null | grep -q 'Active instrumentation' &&
    echo "an instrumentation on $2"
}
# The device longest past device_minutes since it came up or a waiter last saw a run use it. With none, says what uses the
# ones in use and fails.
expired_device() {
  local f at d user busy=
  note_devices "$stacks"
  while read -r at d; do
    user=$(device_user $d)
    if [ -n "$user" ]; then
      date +%s > "$seen_dir/${d// /_}"; busy=${busy:-"$d stays up while $user uses it"}
    elif [ "$at" -le $(($(date +%s) - device_minutes * 60)) ]; then
      echo "$d"; return 0
    fi
  done < <(for f in "$seen_dir"/*; do [ -f "$f" ] && echo "$(cat "$f") $(basename "$f" | tr _ ' ')"; done | sort -n)
  [ -z "$busy" ] || { echo "$busy"; return 1; }
}
take_down() { case $1 in simulator) limited xcrun simctl shutdown "$2" ;; emulator) limited adb -s "$2" emu kill ;; esac; }
# The device the command names after a pattern ($1, with no groups in it), or nothing when it names none.
named() {
  tr '\n' ' ' <<<"$cmd" | sed -nE "s/.*($1)('([^']*)'|\"([^\"]*)\"|([^][:space:];&|()\"']+)).*/\3\4\5/p"
}
# Whether the command started the device "$1 $2" (its kind, then its id) that came up while it ran. It did unless the command
# says otherwise: it starts no device of that kind, or names another. A name that only the shell can work out ($X, a
# substitution) says nothing, and once the slot is gone (take_lock) another run may have started it.
ours() {
  local want name
  case $1 in
    simulator)
      [[ "$cmd" =~ ${simctl}boot([[:space:]]|$) || "$cmd" =~ expo[[:space:]]+run:ios ]] || return
      want=$(named 'simctl +boot +|expo +run:ios.* -d +|expo +run:ios.* --device[= ]+')
      name=$(limited xcrun simctl list devices booted </dev/null | sed -n "s/^ *\(.*\) ($2) (Booted).*/\1/p") ;;
    emulator)
      [[ -n "$emulator_launch" || "$cmd" =~ expo[[:space:]]+run:android ]] || return
      want=$(named '-avd +| @|expo +run:android.* -d +|expo +run:android.* --device[= ]+')
      name=$(limited adb -s "$2" emu avd name </dev/null | head -1 | tr -d '\r') ;;
  esac
  if [[ -z "$want" || "$want" == -* || "$want" == *[\$\`\\]* ]]; then has_slot; else [[ "$want" == "$2" || "$want" == "$name" ]]; fi
}
has_slot() { [ "$(cat "$lock/run" 2>/dev/null)" = $$ ]; }
# Keeps only the held stacks that are still up ($1).
prune_held() {
  local f
  for f in "$held"/*; do
    [ -f "$f" ] && [[ "$(basename "$f")" =~ ^[0-9]+$ ]] || continue
    comm -12 <(sort -u "$f") <(echo "$1") | sed '/^$/d' > "$f.tmp"; mv "$f.tmp" "$f"
    [ -s "$f" ] || rm -f "$f" "$since_dir/$(basename "$f")"
  done
}
# The session whose held stack started first. Its commands skip the load check, so one run always moves when the Mac
# is full, and finishing it frees the load for the rest.
oldest_holder() {
  local f p
  for f in "$held"/*; do
    p=$(basename "$f"); [[ "$p" =~ ^[0-9]+$ ]] && [ -s "$f" ] || continue
    echo "$(cat "$since_dir/$p" 2>/dev/null || echo 0) $p"
  done | sort -n | head -1 | cut -d' ' -f2
}
# Whether a shutdown in the command reaches the device "$1 $2": it names the device by its id or its name, or, with $loose set,
# it takes them all or says which only to the shell ($X, xargs). A variable that the command sets once, to a plain word, is
# that word.
reaches() {
  local text calls names name longer
  loose=; text=$(perl -0pe 'for my $v (/(?:^|[\s;&|(])([A-Za-z_]\w*)=/g) {
      my @uses = /(?<![\w\$\{])$v(?!\w)/g;
      next unless @uses == 1 && /(?:^|[\s;&|(])$v=(["\x27]?)([\w.-]+)\1(?=[\s;&|)]|$)/;
      my $word = $2; s/\$(?:$v(?!\w)|\{$v\})/$word/g }
    s/(?<![^\s;&|()])(?<!\\\s)\d+(?=[<>])//g' <<<"$cmd" | tr -d "\"'\\\\" |  # the 2 of 2>, not of "iPhone 12">
    sed -E 's/&?[<>]+&?[[:space:]]*[^][:space:];&|()<>]*//g')
  local piped="xargs .*$([ "$1" = simulator ] && echo simctl || echo 'emu +kill')"
  tr '\n' ' ' <<<"$text" | grep -qE "$piped" && { loose=1; return; }
  if [ "$1" = simulator ]; then
    calls=$(grep -oE 'simctl +(shutdown|erase|delete)([^;&|)a-zA-Z][^;&|)]*)?' <<<"$text") || return 1
    names=$(limited xcrun simctl list devices </dev/null | tr -d "\"'\\\\")
    name=$(sed -n "s/^ *\(.*\) ($2) (.*/\1/p" <<<"$names" | head -1)
    if [ -z "$name" ] || grep -qE '[$`*{]|^simctl +[a-z]+ *($|all|booted)' <<<"$calls"; then loose=1; return; fi
    text=${text#*simctl}
    # "iPhone 16" is in "iPhone 16 Pro" too, which is another device.
    while read -r longer; do [[ "$longer" == *"$name"* && "$longer" != "$name" ]] && text=${text//"$longer"/}; done \
      <<<"$(sed -nE 's/^ *(.*) \([0-9A-Za-z-]+\) \(.*/\1/p' <<<"$names")"
    grep -qiF -e "$2" -e "$name" <<<"$text"
  else
    calls=$(grep -oE 'emu +kill' <<<"$text" | grep -c .); [ "$calls" -gt 0 ] || return 1
    [ "$(grep -oE -- '-s +emulator-[0-9]+ +emu +kill' <<<"$text" | grep -c .)" = "$calls" ] || { loose=1; return; }
    grep -qwF -- "$2" <<<"$text"
  fi
}
# What the command would take down that is not this session's, of what is up: a device another session holds, and one on no
# record that a run of another session uses, or that the command does not name. A stack is for shims/docker to judge, so one
# that another session holds counts only where the command goes past the shim, by docker's path or in a login shell.
others_reached() {
  local f what kind id user own loose past='/docker["'\'']?[[:space:]]+(compose|-)|/docker-compose["'\'']?[[:space:]]+[^[:space:];&|)]'
  past+='|(^|[^[:alnum:]_.-])(ba|z|da|k)?sh([[:space:]]+(-[a-z]*o[[:space:]]+[a-z]+|-[^[:space:]]+))*[[:space:]]+(-[a-z]*l|--login)'
  for f in "$held"/*; do
    [[ $(basename "$f") =~ ^[0-9]+$ && $(basename "$f") != "$me" ]] || continue
    while read -r what; do
      grep -qxF -- "$what" <<<"$stacks" || continue
      case $what in
        "simulator "* | "emulator "*) reaches $what ;;
        *) [[ "$cmd" =~ $compose_call && "$cmd" =~ $past ]] ;;
      esac && echo "$what, which another session holds (pid $(basename "$f"))"
    done < "$f"
  done
  # This session's processes, from ps, since pgrep leaves out its own ancestors, such as the shell that names the device.
  own=$(ps -axo pid=,ppid= | awk -v me="$me" '{ up[$1] = $2 }
    END { for (p in up) { for (q = p; q > 1 && q != me; q = up[q]) {}; if (q == me) printf " %s", p }; print " " }')
  while read -r kind id; do
    [ -n "$id" ] && ! grep -qsxF "$kind $id" "$held"/* && reaches "$kind" "$id" || continue
    user=$(device_user "$kind" "$id" "$own")
    if [ -n "$user" ]; then echo "$kind $id, which another session's run uses ($user)"
    elif [ -n "$loose" ]; then echo "$kind $id, which is on no session's record"; fi
  done <<<"$(grep -E '^(simulator|emulator) ' <<<"$stacks")"
}

# Records the devices that came up since $1 against this session, and forgets what went down. shims/docker records the stacks.
record_started() {
  local after up
  scan || return
  after=$stacks
  up=$(comm -13 <(echo "$1") <(echo "$after") | grep -E '^(simulator|emulator) ')
  # A device can come back under the name of one taken down earlier, whose first-seen record may remain.
  while read -r d; do [ -n "$d" ] && date +%s > "$seen_dir/${d// /_}"; done <<<"$up"
  if [ "$kind" = up ]; then
    up=$(while read -r d; do [ -n "$d" ] && ours $d && echo "$d"; done <<<"$up")
    [ -n "$up" ] && { [ -s "$mine" ] || date +%s > "$since_dir/$me"; echo "$up" >> "$mine"; }
  fi
  prune_held "$after"; note_devices "$after"
}
# Runs the command and records what it left up, or took down, against the sessions that hold them. An emulator launch
# runs as this script's child: once it boots the slot is freed and the script waits on it, so the background task that
# ran heavy-run.sh holds the emulator, and TaskStop, `adb emu kill` or the session's exit ends it.
run_cmd() {
  local before rc emulator booted
  scan_or_stop; before=$stacks
  # Event-driven upkeep in place of a timer: unlock iOS signing right before an iOS build.
  [[ "$cmd" =~ (xcodebuild|expo[[:space:]]+run:ios|eas[[:space:]]+build|fastlane) ]] && [ -z "${HEAVY_STACKS:-}" ] && [ -x ~/.local/bin/ios-signing-unlock ] && ~/.local/bin/ios-signing-unlock  # your own, where a build needs its keychain open
  if [ -n "$emulator_launch" ]; then
    bash -c "$cmd" >/dev/null 2>&1 & emulator=$!
    rc=1
    for _ in $(seq "${HEAVY_BOOT_WAIT:-180}"); do  # until its emulator answers as booted, or the launch ends
      scan || break
      new=$(comm -13 <(echo "$before") <(echo "$stacks") | sed -n 's/^emulator //p' |
        while read -r e; do ours emulator "$e" && { echo "$e"; break; }; done)
      booted=; [ -n "$new" ] && booted=$(limited adb -s "$new" shell getprop sys.boot_completed | tr -d '\r')
      alive "$emulator" || break  # read last, so another session's emulator never counts for a launch that ended at once
      [ "$booted" = 1 ] && { rc=0; break; }
      sleep 2
    done
    if [ $rc != 0 ]; then
      kind=plain  # it started nothing that stays up
      echo "heavy-run: no emulator booted"; pkill -P "$emulator" 2>/dev/null; kill "$emulator" 2>/dev/null; wait "$emulator"
    else
      record_started "$before"
      guard; [ "$(cat "$lock/run" 2>/dev/null)" = $$ ] && free_lock; unguard
      echo "heavy-run: emulator $new booted. The slot is free, and this run holds the emulator until it exits: stop it with TaskStop or adb -s $new emu kill"
      wait "$emulator"; rc=$?
      scan && { prune_held "$stacks"; note_devices "$stacks"; }
      return $rc
    fi
  else
    bash -c "$cmd"; rc=$?
  fi
  prune_docker
  record_started "$before"
  [ -s "$mine" ] && echo "heavy-run: $(tr '\n' ' ' < "$mine")stays held by this session until it takes it down through heavy-run.sh (docker compose down, xcrun simctl shutdown)"
  return $rc
}

clear_stale

if [ "$kind" = down ]; then
  scan_or_stop; others=$(others_reached)
  if [ -n "$others" ]; then
    echo "heavy-run: not run. It would take down ${others//$'\n'/, and }. Name your own device by its id, and call docker by its name alone."
    exit 4
  fi
  run_cmd; exit $?
fi

# The verdict for a command of session $1, a device when $2 is 1, from this round's load check.
verdict_for() {
  local v n busy
  if [ -s "$held/$1" ] && [ "$(oldest_holder)" = "$1" ]; then v="OK: this session holds the oldest run, $(tr '\n' ' ' < "$held/$1")"
  else v=$load_verdict; fi
  if [ "$2" = 1 ]; then  # a device needs room for itself, not only a Mac under its line
    n=$(held_devices); busy=$(sed -n 's/^[A-Z]*: CPU \([0-9]*\)% busy.*/\1/p' <<<"$v")
    if [ "$n" -ge "$max_devices" ]; then v="FULL: $n emulators or simulators up, at most $max_devices, each taken down for a waiting one after ${device_minutes} minutes once no run uses it"
    elif [ -n "$busy" ] && [ "$busy" -ge "$device_cpu" ]; then v="FULL: CPU ${busy}% busy, a device starts under ${device_cpu}%"
    fi
  fi
  echo "$v"
}
# Whether a waiter that the rules let run now goes before this one, what it is in $first. A waiter they refuse, such as a
# device while two are held, does not hold up the ones behind it, and neither do the ones this run passes.
ahead() {
  local f s d v; local allowed=()
  past=
  for f in "$waiting"/*; do
    [ "$f" = "$ticket" ] && break
    [ -f "$f" ] && read -r s d < "$f" || continue
    v=$(verdict_for "$s" "$d"); [ "${v%%:*}" = OK ] && allowed+=("$f")
  done
  [ ${#allowed[@]} = 0 ] && return 1
  passes "${allowed[@]}" && return 1
  first=$(sed -n 2p "${allowed[0]}")
}

# Whether an earlier waiter goes before this one whatever the Mac's load and devices are, what it is in $first: one of the
# same sort, a device or not, since the rules let it run whenever they let this one, unless this run passes it. The session
# with the oldest held stack goes past the line, so nothing is before it.
behind() {
  local f s d; local same=()
  [ -s "$mine" ] && [ "$(oldest_holder)" = "$me" ] && return 1
  for f in "$waiting"/*; do
    [ "$f" = "$ticket" ] && break
    [ -f "$f" ] && read -r s d < "$f" || continue
    [ "$d" = "${device:-0}" ] && same+=("$f")
  done
  [ ${#same[@]} = 0 ] && return 1
  passes "${same[@]}" && return 1
  first=$(sed -n 2p "${same[0]}")
}

# The slot goes to the earliest waiter the rules and its room let run, not to whoever polls first. Only the first in line of
# each sort, and one that may go past it, reads the load, Docker and the devices, so a long line costs the Mac what a short one
# does.
enqueue
i=0
while :; do
  i=$((i + 1))
  clear_stale
  if behind; then
    verdict="WAIT: an earlier waiter goes first: $first"
    write_ticket "$verdict; running now: $(cat "$lock/what" 2>/dev/null || echo nothing)"
    [ $((i % 10)) = 1 ] && echo "heavy-run: waiting. $holds"
    [ "$wait_s" = 0 ] && break
    sleep "$wait_s"; continue
  fi
  scan_or_stop; prune_held "$stacks"
  load_verdict=$(limited bash "$load" --top 0); [ $? = 124 ] && { echo "heavy-run: not run. The load check hung"; exit 5; }
  load_verdict=${load_verdict%%$'\n'*}
  in_use=
  if [ -n "$device" ] && [ "$(held_devices)" -ge "$max_devices" ]; then
    if ! old=$(expired_device); then in_use="; $old"
    elif [ -n "$old" ]; then
      echo "heavy-run: taking down $old: it is past the ${device_minutes}-minute device limit, no run uses it, and this device waits for its place"
      take_down $old && { scan_or_stop; prune_held "$stacks"; continue; }
    fi
  fi
  verdict=$(verdict_for "$me" "${device:-0}")
  [ "${verdict%%:*}" = OK ] && ahead && verdict="WAIT: an earlier waiter goes first: $first"
  if [ "${verdict%%:*}" = OK ]; then
    skip=; [[ $verdict == "OK: this session holds the oldest run"* ]] && skip=1
    if claim_room "$load_verdict" "$skip"; then
      if take_lock; then
        rm -f "$ticket"
        echo "heavy-run: go ($verdict)"
        run_cmd; exit $?
      fi
      drop_claim; room="WAIT: another heavy run holds the slot"
    fi
    verdict=${room:-$verdict}
  fi
  write_ticket "${verdict}${in_use}; running now: $(cat "$lock/what" 2>/dev/null || echo nothing)"
  [ $((i % 10)) = 1 ] && echo "heavy-run: waiting. $holds"
  [ "$wait_s" = 0 ] && break
  sleep "$wait_s"
done
echo "heavy-run: gave up waiting. $holds"
exit 3
