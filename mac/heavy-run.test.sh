#!/bin/bash
# Tests for heavy-run.sh: bash heavy-run.test.sh. Each case runs the script with a fake load check and a fake list of
# running stacks, in a temp folder. HEAVY_WAIT is 0, so a wait that never ends gives up at once with exit 3.
here=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fails=0
unset HEAVY_RUN_HELD  # set when heavy-run.sh runs this file, and each run below would then start at once
export HEAVY_LOCK=$t/lock HEAVY_HELD=$t/held HEAVY_LOAD=$t/load.sh HEAVY_STACKS=$t/stacks HEAVY_WAIT=0 HEAVY_BUDGET=$t/budget.sh
export LOAD_DOCKER_VM="printf '%s\n' 8000000 8000000 1 none"  # Docker's VM with plenty of memory free (load.sh)
load() { printf '#!/bin/bash\necho "%s: test"\n' "$1" > "$t/load.sh"; }
# The room check logs its arguments and answers "$1: test". Asked for a kind's need, it answers what budget.sh does.
budget() { printf '#!/bin/bash\n[[ $1 == --need || $1 == --playing ]] && exec bash "%s/budget.sh" "$@"\necho "$*" >> %s/budget.log\necho "%s: test"\n' "$here" "$t" "$1" > "$t/budget.sh"; }
reset() { rm -rf "$t/lock" "$t/lock.docker" "$t/held" "$t/held.since" "$t/held.devices"; : > "$t/stacks"; load OK; }
budget ROOM
# A live pid that is not this shell, standing in for another session. It has to outlive the whole file, which takes minutes.
sleep 3600 & other=$!; trap 'kill $other 2>/dev/null; rm -rf "$t"' EXIT
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$3], got [$2]"; fails=$((fails + 1)); fi; }
run() { HEAVY_SESSION=$1 bash "$here/heavy-run.sh" "${@:2}" >/dev/null 2>&1; printf %s $?; }

reset
check "a boot records the simulator against its session" \
  "$(run $$ "echo 'simulator A' >> $t/stacks; : xcrun simctl boot A"; cat "$t/held/$$")" "0simulator A"
check "the lock is free after the boot ends" "$([ -d "$t/lock" ] && echo held || echo free)" free

reset; echo "simulator A" > "$t/stacks"; mkdir -p "$t/held"; echo "simulator A" > "$t/held/$other"
check "another session's command runs beside a held simulator when the load is OK" "$(run $$ "true")" 0

reset; echo "simulator A" > "$t/stacks"; mkdir -p "$t/held"; echo "simulator A" > "$t/held/$other"; load FULL
check "another session's command waits while the load is FULL" "$(run $$ true)" 3

reset; echo "simulator A" > "$t/stacks"; mkdir -p "$t/held"; echo "simulator A" > "$t/held/$$"; load FULL
check "the holding session's own command skips the load check" "$(run $$ "true")" 0

reset; echo "simulator A" > "$t/stacks"; mkdir -p "$t/held"; echo "simulator A" > "$t/held/$other"
check "a shutdown from a session holding nothing is refused while another holds one" "$(run $$ "xcrun simctl shutdown A")" 4

reset; echo "simulator A" > "$t/stacks"; mkdir -p "$t/held"; echo "simulator A" > "$t/held/$other"
check "the holder's shutdown runs and clears its record" \
  "$(run $other ": > $t/stacks; : xcrun simctl shutdown A")$([ -e "$t/held/$other" ] && echo kept || echo cleared)" 0cleared

reset; mkdir -p "$t/held"; echo "simulator A" > "$t/held/999999"; echo "simulator A" > "$t/stacks"
check "a record whose session ended is cleared" "$(run $$ "true")$([ -e "$t/held/999999" ] && echo kept || echo cleared)" 0cleared

reset; mkdir -p "$t/lock"; echo $other > "$t/lock/pid"; echo "simulator A" > "$t/lock/stacks"
echo "simulator A" > "$t/stacks"
check "stacks under the old lock move to their session's record" "$(run $$ "true"; cat "$t/held/$other")" "0simulator A"

reset; mkdir -p "$t/lock"; echo $other > "$t/lock/pid"; echo $other > "$t/lock/run"
check "a command waits while another command holds the lock" "$(run $$ true)" 3

lockstate() { [ -d "$t/lock" ] && echo held || echo free; }
reset; mkdir -p "$t/lock"
check "an empty lock left by a holder that died is reclaimed" "$(run $$ true)$(lockstate)" 0free

reset; mkdir -p "$t/lock"; echo $other > "$t/lock/pid"; echo "a build" > "$t/lock/what"
check "a lock with no run file is reclaimed though its session lives" "$(run $$ true)$(lockstate)" 0free

reset; mkdir -p "$t/lock"; echo 999999 > "$t/lock/run"
check "a lock whose run names a dead process is reclaimed" "$(run $$ true)$(lockstate)" 0free

reset; mkdir -p "$t/lock"; echo $other > "$t/lock/run"; echo "Thu Jan  1 00:00:00 1970" > "$t/lock/start"
check "a lock whose run pid now belongs to another process is reclaimed" "$(run $$ true)$(lockstate)" 0free

reset; mkdir -p "$t/lock"; echo $other > "$t/lock/run"; LC_ALL=C TZ=UTC ps -o lstart= -p $other > "$t/lock/start"
check "a live holder's lock is not taken" "$(run $$ true)$(lockstate)" 3held

# A docker call in a run, with no memory free in Docker's VM and then with plenty. What follows it is still the run.
mkdir -p "$t/dockerbin"; printf '#!/bin/bash\n' > "$t/dockerbin/docker"; chmod +x "$t/dockerbin/docker"
slot_after_docker() { PATH=$t/dockerbin:$PATH DOCKER_ROOM_WAIT=0 LOAD_DOCKER_VM="printf '%s\n' 8000000 $1 1 none" \
  run $$ "docker run -d alpine; echo \$? \$([ -d $t/lock ] && echo held || echo free) > $t/slot" >/dev/null; cat "$t/slot"; }
reset; check "a docker call that waits for memory in Docker's VM gives up its run's slot" "$(slot_after_docker 0)" "3 free"
reset; check "a docker call that has it keeps the slot" "$(slot_after_docker 8000000)" "0 held"

reset; TZ=UTC HEAVY_SESSION=$other bash "$here/heavy-run.sh" "sleep 3" >/dev/null 2>&1 & holder=$!
until [ -s "$t/lock/run" ]; do sleep 0.1; done
check "a waiter in another time zone does not take a live holder's lock" "$(TZ=Asia/Tokyo run $$ true)" 3
wait $holder

# A process that takes the guard and an empty lock the way take_lock does, then runs $1 while it still holds the guard.
holding() {
  rm -f "$t/lock.taken"
  bash -c 'exec 9>>"$1.guard"; perl -MFcntl=:flock -e "open(my \$f, q(>&=), 9) or exit 1; flock(\$f, LOCK_EX) or exit 1"
    mkdir "$1"; : > "$1.taken"; eval "$2"' _ "$t/lock" "$1" &
  until [ -e "$t/lock.taken" ]; do sleep 0.1; done
}
reset; holding "sleep 2; echo $other > $t/lock/run; LC_ALL=C TZ=UTC ps -o lstart= -p $other > $t/lock/start"
check "a lock still being written by its holder is not reclaimed" "$(run $$ true)$(lockstate)" 3held
wait $!

reset; holding "exec sleep 300"; kill -9 $!
check "a holder killed before it writes the lock does not stop the queue" "$(run $$ true)$(lockstate)" 0free

# An adb whose every emulator has booted, as the AVD named in $t/avd.
avd_adb() { mkdir -p "$1"; printf '#!/bin/bash\ncase "$*" in *"emu avd name") cat "%s/avd"; echo OK;; *) echo 1;; esac\n' "$t" > "$1/adb"; chmod +x "$1/adb"; }
# Starts a launch of the AVD $1 that runs until $t/stop exists and then exits 7, while the rest of the arguments come up, and
# returns once heavy-run.sh says whether it booted.
launch() {
  rm -f "$t/stop" "$t/out"; printf '%s\n' "${@:2}" > "$t/coming"
  HEAVY_SESSION=$$ HEAVY_BOOT_WAIT=${boot_wait:-5} bash "$here/heavy-run.sh" \
    "cat $t/coming >> $t/stacks; : emulator -avd $1; until [ -e $t/stop ]; do sleep 0.1; done; exit 7" > "$t/out" 2>&1 & launch=$!
  until grep -q booted "$t/out" 2>/dev/null; do sleep 0.1; done
}
avd_adb "$t/bin"; echo test_pixel > "$t/avd"
reset; PATH="$t/bin:$PATH" launch test_pixel "emulator emulator-5554"
check "an emulator launch is recorded against its session once it boots" "$(cat "$t/held/$$")" "emulator emulator-5554"
check "a booted emulator frees the slot while its launch keeps running" \
  "$([ -d "$t/lock" ] && echo held || echo free) $(ps -p $launch >/dev/null && echo running || echo ended)" "free running"
touch "$t/stop"; wait $launch
check "the launch ends with the emulator's own status once it exits" "$?" 7

reset; avd_adb "$t/sdk/platform-tools"
PATH=/usr/bin:/bin:/usr/sbin:/sbin ANDROID_HOME=$t/sdk launch test_pixel "emulator emulator-5554"
check "a boot is seen through the SDK's adb when adb is not on the PATH" "$(grep -c 'emulator-5554 booted' "$t/out")" 1
touch "$t/stop"; wait $launch

# What another session starts while a command runs stays out of this session's record.
reset; PATH="$t/bin:$PATH" launch test_pixel "simulator SIM-B" "emulator emulator-5554"
check "a simulator another session boots during an emulator launch is not held by it" "$(cat "$t/held/$$")" "emulator emulator-5554"
touch "$t/stop"; wait $launch

reset; boot_wait=2 PATH="$t/bin:$PATH" launch another_pixel "emulator emulator-5554"; touch "$t/stop"; wait $launch
check "an emulator launch that boots none holds nothing, though another session's emulator came up" \
  "$? $([ -e "$t/held/$$" ] && echo held || echo nothing)" "1 nothing"

reset; PATH="$t/bin:$PATH" launch '$(emulator -list-avds | head -1)' "emulator emulator-5554"
check "an emulator launch whose AVD only the shell can name is recorded once it boots" "$(cat "$t/held/$$")" "emulator emulator-5554"
touch "$t/stop"; wait $launch

reset
check "an emulator launch that ends at once, its AVD taken by another session, holds nothing" \
  "$(PATH="$t/bin:$PATH" HEAVY_BOOT_WAIT=3 run $$ "echo 'emulator emulator-5554' >> $t/stacks; : emulator -avd test_pixel")$([ -e "$t/held/$$" ] && echo held || echo nothing)" 1nothing

# An xcrun that names two simulators. The second one's name begins with the first's.
mkdir -p "$t/names"
printf '#!/bin/bash\necho "    iPhone 16 (SIM-A) (Booted) "\necho "    iPhone 16 Pro (SIM-B) (Booted) "\n' > "$t/names/xcrun"; chmod +x "$t/names/xcrun"
holds() {  # what the session holds after command $1, when the rest of the arguments came up while it ran
  printf '%s\n' "${@:2}" > "$t/coming"
  PATH="$t/names:$PATH" run $$ "cat $t/coming >> $t/stacks; : $1" >/dev/null; tr '\n' ' ' 2>/dev/null < "$t/held/$$"
}
two=("simulator SIM-A" "simulator SIM-B")
reset; check "a simulator booted by its id is held, and one another session boots is not" \
  "$(holds "xcrun simctl boot SIM-A" "${two[@]}")" "simulator SIM-A "
reset; check "a simulator booted by its name is held, and one whose name begins with it is not" \
  "$(holds "xcrun simctl boot 'iPhone 16'" "${two[@]}")" "simulator SIM-A "
reset; check "and the other way round" "$(holds 'xcrun simctl boot "iPhone 16 Pro"' "${two[@]}")" "simulator SIM-B "
reset; check "a simulator whose id only the shell can work out is held" \
  "$(holds 'xcrun simctl boot $(cat the-id)' "simulator SIM-B")" "simulator SIM-B "
reset; check "a simulator Expo picks is held" "$(holds "expo run:ios" "simulator SIM-B")" "simulator SIM-B "
reset; check "a simulator another session boots during an expo run on a named one is not held" \
  "$(holds "expo run:ios --device SIM-A" "${two[@]}")" "simulator SIM-A "
reset; check "a simulator another session boots during an expo run for Android is not held" \
  "$(holds "expo run:android" "simulator SIM-B")" ""
reset; check "a simulator another session boots during a stack start is not held" \
  "$(holds "docker compose -p app up -d" "simulator SIM-B")" ""
# Once another run has the slot, only what the command names itself is its own.
gone="echo $other > $t/lock/run"
reset; check "a simulator that comes up after the slot went to another run is not held by a name only the shell can work out" \
  "$(holds "expo run:ios --device \"\$IOS_DEVICE\"; $gone" "simulator SIM-B")" ""
reset; check "and one the command names is" "$(holds "xcrun simctl boot SIM-A; $gone" "${two[@]}")" "simulator SIM-A "

# The Mac's own process list, less every Maestro, Appium or xcodebuild that is not a stand-in of this file: a real one of
# another session's keeps the devices below up.
mkdir -p "$t/down"
printf '#!/bin/bash\ncase "$*" in "-axww -o pid=,command=") /bin/ps "$@" | awk '"'"'!/[Mm]aestro|[Aa]ppium|xcodebuild/ || /HEAVYTEST-%s/'"'"' ;; *) exec /bin/ps "$@" ;; esac\n' $$ |
  tee "$t/names/ps" > "$t/down/ps"; chmod +x "$t/names/ps" "$t/down/ps"

# What a down reaches. Session $$ asks, and $other holds what $1 says while both simulators and the stack are up.
downs() {
  reset; mkdir -p "$t/held"; printf '%s\n' "simulator SIM-A" "simulator SIM-B" "emulator emulator-5554" "emulator emulator-55540" app > "$t/stacks"
  echo "$1" > "$t/held/$other"; [ -n "${mine:-}" ] && echo "$mine" > "$t/held/$$"
  PATH="$t/names:$PATH" run $$ ": $2"
}
check "a session's own simulator, on no record, goes down while another session holds a stack" "$(downs app "xcrun simctl shutdown SIM-B")" 0
check "and while another session holds another simulator" "$(downs "simulator SIM-A" "xcrun simctl shutdown SIM-B && xcrun simctl delete SIM-B")" 0
check "a simulator another session holds stays up, whatever its id is quoted with" "$(downs "simulator SIM-A" "xcrun simctl shutdown \"SIM-A\"")" 4
check "and when the session holds one of its own" "$(mine="simulator SIM-B" downs "simulator SIM-A" "xcrun simctl shutdown SIM-A")" 4
check "and beside its own in one call" "$(downs "simulator SIM-A" "xcrun simctl delete SIM-B SIM-A")" 4
check "and by its name" "$(downs "simulator SIM-B" "xcrun simctl shutdown iPhone\\ 16\\ Pro")" 4
for all in "shutdown all" "erase all" "shutdown booted" 'shutdown $SIM' 'shutdown "$(cat sim)"'; do
  check "a simctl $all is refused while another session holds a simulator" "$(downs "simulator SIM-A" "xcrun simctl $all")" 4
done
for each in "xargs" "xargs -I% -n1" "xargs -I ID"; do
  check "so is one whose ids come from a pipe, through $each" "$(downs "simulator SIM-A" "cat sims | $each xcrun simctl shutdown ID 2>/dev/null")" 4
done
check "and through a shell that xargs starts" "$(downs "simulator SIM-A" "cat sims | xargs -I% \\
  sh -c 'echo %; xcrun simctl shutdown %'")" 4
check "a name right before a redirection is read whole" "$(downs "simulator SIM-A" "xcrun simctl shutdown 'iPhone 16'>/dev/null")" 4
check "a session's own goes down with its errors sent away" "$(downs "simulator SIM-A" "xcrun simctl shutdown SIM-B 2>/dev/null")" 0
check "a session's own simulator goes down by a variable the command sets" "$(downs "simulator SIM-A" 'ID=SIM-B; xcrun simctl shutdown "$ID"')" 0
check "another session's stays up by one" "$(downs "simulator SIM-A" 'ID="SIM-A"; xcrun simctl shutdown ${ID}')" 4
check "a variable set more than once is only the shell's to know" \
  "$(downs "simulator SIM-A" 'ID=SIM-B; xcrun simctl shutdown $ID; for ID in $(cat sims); do xcrun simctl shutdown $ID; done')" 4
check "so is one set to more than a plain word" "$(downs "simulator SIM-A" 'ID="iPhone 16"; xcrun simctl shutdown "$ID"')" 4
check "a simctl delete unavailable takes down nothing that is up" "$(downs "simulator SIM-A" "xcrun simctl delete unavailable")" 0
check "a simctl shutdown all is refused while a simulator up is on no record" "$(downs app "xcrun simctl shutdown all")" 4
check "and runs when every one up is the session's own" "$(mine=$'simulator SIM-A\nsimulator SIM-B' downs app "xcrun simctl shutdown all")" 0
check "a session's own simulator goes down by a name that holds another's" "$(downs "simulator SIM-A" "xcrun simctl shutdown 'iPhone 16 Pro'")" 0
check "a simulator another session held that is down by now holds nothing up" \
  "$(mine=$'simulator SIM-A\nsimulator SIM-B' downs "simulator SIM-C" "xcrun simctl shutdown all")" 0
check "a session's own emulator goes down while another session holds one" "$(downs "emulator emulator-55540" "adb -s emulator-5554 emu kill")" 0
check "one another session holds stays up" "$(downs "emulator emulator-5554" "adb -s emulator-5554 emu kill")" 4
check "an emu kill that names no emulator is refused then" "$(downs "emulator emulator-5554" "adb emu kill")" 4
check "or whose serial is part a variable" "$(downs "emulator emulator-5554" 'for p in 5554 5556; do adb -s emulator-$p emu kill; done')" 4
check "or comes from a pipe" "$(downs "emulator emulator-5554" 'echo 5554 | xargs -I{} adb -s emulator-{} emu kill')" 4
check "one stays up when adb's path is quoted" "$(downs "emulator emulator-5554" "'/x/adb' -s emulator-5554 emu kill")" 4
check "one named inside quotes stays up too" "$(downs "emulator emulator-5554" "bash -c 'adb -s emulator-5554 emu kill'")" 4
check "so is one that only the shell can name" "$(downs "emulator emulator-5554" "adb -s \$(adb devices | awk '/emulator/{print \$1}') emu kill")" 4
check "a refused down says whose it is and how to name one's own" "$(downs app true >/dev/null; echo "simulator SIM-A" > "$t/held/$other"
  PATH="$t/names:$PATH" HEAVY_SESSION=$$ bash "$here/heavy-run.sh" ": xcrun simctl shutdown SIM-A")" \
  "heavy-run: not run. It would take down simulator SIM-A, which another session holds (pid $other). Name your own device by its id, and call docker by its name alone."

# A simulator on no record that a run uses. $other asks, which has no process of its own, so the run is another session's
# unless it carries the same session id.
used() { # the run's session id, the asking session's pid, the run's words
  reset; echo "simulator SIM-B" > "$t/stacks"
  IOS_DEVICE=${4-SIM-B} CLAUDE_CODE_SESSION_ID=$1 node -e 'setTimeout(() => {}, 300000)' -- "${3:-}" HEAVYTEST-$$ & user=$!
  until ps -p $user -o comm= | grep -q node; do sleep 0.1; done
  CLAUDE_CODE_SESSION_ID=asking PATH="$t/names:$PATH" run "$2" ": xcrun simctl shutdown SIM-B"; kill $user
}
check "a simulator on no record stays up while another session's run uses it" "$(used theirs $other)" 4
check "and goes down when a run the session left behind uses it" "$(used asking $other)" 0
check "and when a run under the session uses it" "$(used theirs $$)" 0
perl -e 'sleep 300' -- "/x/CoreSimulator/Devices/SIM-B/data/Containers/Bundle/Application/G/maestro-driver-iosUITests-Runner.app/maestro-driver-iosUITests-Runner" HEAVYTEST-$$ & runner=$!
check "a simulator with a test runner on it stays up while another session's Maestro runs" "$(used theirs $other maestro.cli.AppKt none)" 4
check "and goes down when that Maestro is the session's own" "$(used asking $other maestro.cli.AppKt none)" 0
check "and when that Maestro names another device" "$(used theirs $other "maestro.cli.AppKt --device emulator-5554" none)" 0
check "and when what another session runs only names Maestro's folder" "$(used theirs $other ".maestro/login.yaml" none)" 0
kill $runner
check "and while another session's Maestro runs on another device" "$(used theirs $other maestro.cli.AppKt none)" 0
reset; echo "simulator SIM-B" > "$t/stacks"
(exec -a xcodebuild perl -e 'sleep 300' -- build -destination 'generic/platform=iOS Simulator' HEAVYTEST-$$) & user=$!
check "and while another session builds for no simulator in particular" "$(PATH="$t/names:$PATH" run $other ": xcrun simctl shutdown SIM-B")" 0
kill $user

# Stacks go through shims/docker, whose own cases are in docker-room.test.sh.
mkdir -p "$t/stack"; printf '#!/bin/bash\ncase "$*" in *" ls -q") cat "$HEAVY_STACKS";; esac\n' > "$t/stack/docker"; chmod +x "$t/stack/docker"
stack_down() { reset; mkdir -p "$t/held"; printf 'app\nmine\n' > "$t/stacks"; echo "$1" > "$t/held/$other"; PATH="$t/stack:$PATH" run $$ "docker compose -p $2 down"; }
check "a session's own stack, on no record, goes down while another session holds a simulator" "$(stack_down "simulator SIM-A" mine)" 0
check "and while another session holds another stack" "$(stack_down app mine)" 0
check "a stack another session holds stays up" "$(stack_down app app)" 4
past() { reset; mkdir -p "$t/held"; echo app > "$t/stacks"; echo "$1" > "$t/held/$other"; run $$ ": $2"; }
check "and when the command goes past the shim by docker's path" "$(past app "/usr/local/bin/docker compose -p app down")" 4
check "or by a path the shell knows" "$(past app 'D=/usr/local/bin; "$D"/docker compose -p app down')" 4
check "or in a login shell" "$(past app "bash -lc 'docker compose -p app down'")" 4
check "or in one by its long option" "$(past app "bash --login -c 'docker compose -p app down'")" 4
check "or in one with an option that takes a value" "$(past app "bash -o pipefail -lc 'docker compose -p app down'")" 4
check "or by a quoted path" "$(past app '"/usr/local/bin/docker" compose -p app down')" 4
check "or by its path with docker's own options" "$(past app "/usr/local/bin/docker --context default compose -p app down")" 4
check "or to remove it" "$(past app "/usr/local/bin/docker compose -p app rm -s -f")" 4
check "a folder named docker is not docker's path" "$(past app "cd /x/docker && docker compose -p mine down")" 0
check "nor is ssh -l a login shell here" "$(past app "ssh -l deploy box docker compose -p mine down")" 0
check "which runs while another session holds no stack" "$(past "simulator SIM-A" "bash -lc 'docker compose -p app down'")" 0
up='app
emulator emulator-5554
simulator SIM-A'
reset; mkdir -p "$t/held" "$t/deaf"; echo "$up" > "$t/held/$other"
printf '#!/bin/bash\nexit 1\n' | tee "$t/deaf/xcrun" "$t/deaf/adb" > "$t/deaf/docker"; chmod +x "$t/deaf/"*
check "what is up stays on record when the probes answer with an error" \
  "$(HEAVY_STACKS='' HOME="$t/home" PATH="$t/deaf:$PATH" run $$ true; cat "$t/held/$other")" "0$up"
reset; printf '#!/bin/bash\ndocker compose -p app up -d; echo app >> "$HEAVY_STACKS"\n' > "$t/up.sh"
check "a stack a script starts is held by the session that ran it" "$(PATH="$t/stack:$PATH" run $$ "bash $t/up.sh"; cat "$t/held/$$")" "0app"
reset; mkdir -p "$t/held" "$t/held.since"; echo gone > "$t/held/$$"; echo 100 > "$t/held.since/$$"; load FULL
check "a session whose held stack is down by now waits on the load like everyone" "$(run $$ true)" 3

reset; PATH="$t/bin:$PATH" HEAVY_BOOT_WAIT=1 run $$ ": emulator -avd test_pixel; sleep 30$$" >/dev/null
check "an emulator that never boots is ended with its launch" "$(pgrep -f "sleep 30$$" || echo gone)" gone

reset; mkdir -p "$t/held.devices"; echo 100 > "$t/held.devices/emulator_emulator-5554"
PATH="$t/bin:$PATH" launch test_pixel "emulator emulator-5554"
check "an emulator booted under the name of one taken down earlier counts its time from the new boot" \
  "$([ "$(cat "$t/held.devices/emulator_emulator-5554")" -gt 100 ] && echo new || echo old)" new
touch "$t/stop"; wait $launch

reset; echo "emulator emulator-5554" > "$t/stacks"; mkdir -p "$t/held"; echo "emulator emulator-5554" > "$t/held/$other"
check "another session's emu kill is refused while the emulator is held" "$(run $$ "adb -s emulator-5554 emu kill")" 4

reset; mkdir -p "$t/bin"; printf '#!/bin/bash\necho 0\n' > "$t/bin/adb"; chmod +x "$t/bin/adb"
check "an emulator that never boots fails the launch" "$(PATH="$t/bin:$PATH" HEAVY_BOOT_WAIT=1 run $$ ": emulator -avd test_pixel")" 1

sleep 3600 & third=$!; trap 'kill $other $third 2>/dev/null; rm -rf "$t"' EXIT
hold() { mkdir -p "$t/held" "$t/held.since"; echo "$2" >> "$t/held/$1"; echo "$3" > "$t/held.since/$1"; echo "$2" >> "$t/stacks"; }

reset; rm -rf "$t/held.since"; hold $other "simulator A" 100; hold $$ "simulator B" 200; load FULL
check "a holder that is not the oldest waits on the load like everyone" "$(run $$ "true")" 3

reset; rm -rf "$t/held.since"; hold $$ "simulator A" 100; hold $other "simulator B" 200; load FULL
check "the oldest holder runs on a full Mac" "$(run $$ "true")" 0

# Stand-ins for taking a device down: each removes the device from the list of running stacks.
printf '#!/bin/bash\n[ "$1 $2" = "simctl shutdown" ] && grep -vxF "simulator $3" "$HEAVY_STACKS" > "$HEAVY_STACKS.tmp"; mv "$HEAVY_STACKS.tmp" "$HEAVY_STACKS"\n' > "$t/down/xcrun"
printf '#!/bin/bash\n[ "$3 $4" = "emu kill" ] && grep -vxF "emulator $2" "$HEAVY_STACKS" > "$HEAVY_STACKS.tmp"; mv "$HEAVY_STACKS.tmp" "$HEAVY_STACKS"\n' > "$t/down/adb"
chmod +x "$t/down/xcrun" "$t/down/adb"

reset; rm -rf "$t/held.since"; hold $other "simulator A" 100
check "a second device waits while one is up and under the time limit" "$(PATH="$t/down:$PATH" run $$ ": xcrun simctl boot C")" 3

reset; echo "emulator emulator-5554" > "$t/stacks"
check "a device started outside heavy-run counts toward the limit" "$(run $$ ": xcrun simctl boot C")" 3

reset; hold $other "emulator emulator-t$$" 100; mkdir -p "$t/held.devices"; echo 100 > "$t/held.devices/emulator_emulator-t$$"
check "an idle device up past the time limit is taken down for a waiting device, which then starts" \
  "$(PATH="$t/down:$PATH" run $$ ": xcrun simctl boot C")$(cat "$t/stacks" "$t/held/$other" 2>/dev/null)" 0

reset; hold $other "emulator emulator-t$$" 100; mkdir -p "$t/held.devices"; echo 100 > "$t/held.devices/emulator_emulator-t$$"
mkdir -p "$t/lock"; echo $third > "$t/lock/run"
check "a device taken down is cleared from its session's record while the waiter still waits on the lock" \
  "$(PATH="$t/down:$PATH" run $$ ": xcrun simctl boot C")$([ -e "$t/held/$other" ] && echo kept || echo cleared)" 3cleared

# A run on a device, found through the process list: ids no real device has, so no real run matches them.
# A flow run is node (Playwright), and the stand-in is too: ps shows no environment for some of the system's own
# programs, such as sleep and bash.
sim=HEAVYTEST-$$-SIM; sim2=HEAVYTEST-$$-SIM2
past() { mkdir -p "$t/held.devices"; echo "$2" > "$t/held.devices/simulator_$1"; }
up() { grep -cxF "simulator $1" "$t/stacks"; }
reset; hold $other "simulator $sim" 100; past $sim 100
IOS_DEVICE=$sim node -e 'setTimeout(() => {}, 300000)' & user=$!
out=$(HEAVY_SESSION=$$ PATH="$t/down:$PATH" bash "$here/heavy-run.sh" ": xcrun simctl boot C" 2>&1; echo "exit $?")
check "a device a run names in its environment is not taken down, however long it has been up" "$(tail -1 <<<"$out") $(up $sim)" "exit 3 1"
check "the waiting device says what uses the one that is up" \
  "$(grep -c "^heavy-run: waiting\..*simulator $sim stays up while pid $user (node) uses it" <<<"$out")" 1
kill $user
check "a device whose run just ended stays up for the limit" "$(PATH="$t/down:$PATH" run $$ ": xcrun simctl boot C") $(up $sim)" "3 1"

for minutes in 14 16; do
  reset; hold $other "simulator $sim" 100; past $sim $(($(date +%s) - minutes * 60))
  check "an idle device up $minutes minutes $([ $minutes = 14 ] && echo stays || echo gives way)" \
    "$(PATH="$t/down:$PATH" run $$ ": xcrun simctl boot C") $(up $sim)" "$([ $minutes = 14 ] && echo 3 1 || echo 0 0)"
done

reset; hold $other "simulator $sim" 100; past $sim 100
perl -e 'sleep 300' -- --device $sim & user=$!
check "a device a run names in its command line is not taken down" "$(PATH="$t/down:$PATH" run $$ ": xcrun simctl boot C") $(up $sim)" "3 1"
kill $user

reset; hold $other "simulator $sim" 100; past $sim 100
perl -e 'sleep 300' -- "/x/CoreSimulator/Devices/$sim/data/var/run/launchd_bootstrap.plist" & user=$!
SIMULATOR_UDID=$sim node -e 'setTimeout(() => {}, 300000)' & daemon=$!
check "the simulator's own processes do not keep it up" "$(PATH="$t/down:$PATH" run $$ ": xcrun simctl boot C") $(up $sim)" "0 0"
kill $user $daemon

reset; hold $other "simulator $sim" 100; past $sim 100
perl -e 'sleep 300' -- "/x/CoreSimulator/Devices/$sim/data/Containers/Bundle/Application/G/maestro-driver-iosUITests-Runner.app/maestro-driver-iosUITests-Runner" & user=$!
check "a UI-test runner inside the simulator keeps it up, as Maestro's driver with no --device does" \
  "$(PATH="$t/down:$PATH" run $$ ": xcrun simctl boot C") $(up $sim)" "3 1"
kill $user

reset; hold $other "simulator $sim" 100; past $sim 100
(exec -a xcodebuild perl -e 'sleep 300' -- test -destination 'platform=iOS Simulator,name=iPhone 17' HEAVYTEST-$$) & user=$!
check "an xcodebuild aimed at a simulator by name keeps it up" "$(PATH="$t/down:$PATH" run $$ ": xcrun simctl boot C") $(up $sim)" "3 1"
kill $user

reset; hold $other "simulator $sim" 100; past $sim 100
(exec -a claude perl -e 'sleep 300' -- --agent engineer "Item: the simulator $sim") & user=$!
perl -e 'sleep 300' -- "/Applications/Xcode.app/Contents/Applications/DeviceHub.app/Contents/MacOS/DeviceHub" "$sim" & hub=$!
check "a session's prompt and the simulator window naming a device do not keep it up" \
  "$(PATH="$t/down:$PATH" run $$ ": xcrun simctl boot C") $(up $sim)" "0 0"
kill $user $hub

# An adb that answers the activity dump with a running instrumentation, reading its input as adb shell does, and takes an
# emulator down like the one above.
mkdir -p "$t/instr"
printf '#!/bin/bash\n[ "$3 $4 $5" = "shell dumpsys activity" ] && { cat >/dev/null; echo "  Active instrumentation:"; exit; }\nexec "%s/down/adb" "$@"\n' "$t" > "$t/instr/adb"
chmod +x "$t/instr/adb"
reset; hold $other "emulator emulator-t$$" 100; mkdir -p "$t/held.devices"; echo 100 > "$t/held.devices/emulator_emulator-t$$"
check "an instrumentation on the emulator keeps it up, as Maestro or Appium with no --device does" \
  "$(PATH="$t/instr:$t/down:$PATH" run $$ ": xcrun simctl boot C") $(grep -c "emulator-t$$" "$t/stacks")" "3 1"

reset; hold $other "emulator emulator-t$$" 100; mkdir -p "$t/held.devices"; echo 100 > "$t/held.devices/emulator_emulator-t$$"
ANDROID_DEVICE=emulator-t$$ node -e 'setTimeout(() => {}, 300000)' & user=$!
out=$(HEAVY_SESSION=$$ PATH="$t/instr:$t/down:$PATH" bash "$here/heavy-run.sh" ": xcrun simctl boot C" 2>&1)
check "a run that names the emulator and runs an instrumentation on it is named once, on the waiting line" \
  "$(grep "^heavy-run: waiting\." <<<"$out" | grep -c "stays up while pid $user (node) uses it; running now")" 1
kill $user

reset; hold $other "emulator emulator-t$$" 100; hold $third "simulator $sim" 200
mkdir -p "$t/held.devices"; echo 100 > "$t/held.devices/emulator_emulator-t$$"; echo 200 > "$t/held.devices/simulator_$sim"
check "an idle device past the limit goes while an older emulator runs an instrumentation" \
  "$(HEAVY_MAX_DEVICES=2 PATH="$t/instr:$t/down:$PATH" run $$ ": xcrun simctl boot C") $(grep -c "emulator-t$$" "$t/stacks") $(up $sim)" "0 1 0"

reset; hold $other "simulator $sim" 100; hold $third "simulator $sim2" 200; past $sim 100; past $sim2 200
IOS_DEVICE=$sim node -e 'setTimeout(() => {}, 300000)' & user=$!
check "an idle device past the limit goes for a waiting one while an older one in use stays" \
  "$(HEAVY_MAX_DEVICES=2 PATH="$t/down:$PATH" run $$ ": xcrun simctl boot C") $(up $sim) $(up $sim2)" "0 1 0"
kill $user

reset; rm -rf "$t/held.since"; printf '#!/bin/bash\necho "OK: CPU 65%% busy, 40%% memory free"\n' > "$t/load.sh"
check "a device waits while CPU is over the device line, though the Mac reads OK" "$(run $$ "xcrun simctl boot C")" 3
check "a plain command runs at the same load" "$(run $$ "true")" 0

reset
check "a short job frees the lock when it ends" "$(run $$ "true"; [ -d "$t/lock" ] && echo held || echo free)" 0free

# Waiters take the slot in the order they asked for it. A ticket is named <arrival time>.<waiter pid> and holds the
# waiter's session and whether its command is a device, the command, and the waiter's start time.
sleep 3600 & queued=$!; trap 'kill $other $third $queued 2>/dev/null; rm -rf "$t"' EXIT
ticket() {  # pid session device [start time], the start time read from the pid when not given
  mkdir -p "$t/lock.waiting"
  printf '%s %s\n%s\n%s\n' "$2" "$3" "waiting command" "${4-$(LC_ALL=C TZ=UTC ps -o lstart= -p "$1")}" > "$t/lock.waiting/1000000000.000000.$1"
}
reset() { rm -rf "$t/lock" "$t/lock.waiting" "$t/held" "$t/held.since" "$t/held.devices"; : > "$t/stacks"; load OK; }
tickets() { ls "$t/lock.waiting" 2>/dev/null | wc -l | tr -d ' '; }

reset; sleep 300 & holder=$!; mkdir -p "$t/lock"; echo $holder > "$t/lock/run"; : > "$t/order"
HEAVY_WAIT=3 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" "echo first >> $t/order" >/dev/null 2>&1 & first=$!
until [ "$(tickets)" = 1 ]; do sleep 0.1; done
HEAVY_WAIT=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" "echo second >> $t/order" >/dev/null 2>&1 & second=$!
until [ "$(tickets)" = 2 ]; do sleep 0.1; done
kill $holder; wait $first $second
check "a later waiter that polls first still goes after an earlier one, once a killed holder frees the slot" \
  "$(tr '\n' ' ' < "$t/order")" "first second "

reset; ticket 999999 $other 0 "Wed Dec  9 10:00:00 2026"
check "a dead waiter's ticket is skipped and cleared" \
  "$(run $$ true)$([ -e "$t/lock.waiting/1000000000.000000.999999" ] && echo kept || echo cleared)" 0cleared

reset; ticket $queued $other 0 "Thu Jan  1 00:00:00 1970"
check "a ticket whose pid was reused by another process is skipped" "$(run $$ true)" 0

reset; hold $other "simulator A" 100; hold $third "emulator emulator-5554" 200; ticket $queued $other 1
check "an earlier device waiter the device rules refuse does not hold up a plain command" "$(run $$ true)" 0

reset; hold $$ "simulator A" 100; load FULL; ticket $queued $other 0
check "the oldest holder goes ahead of an earlier waiter on a full Mac" "$(run $$ true)" 0

reset; mkdir -p "$t/lock"; echo $other > "$t/lock/run"
check "a waiter that gives up leaves no ticket" "$(run $$ true)$(tickets)" 30

# A load check that counts its readings.
counted() { printf '#!/bin/bash\necho x >> "%s/loadreads"\necho "%s: test"\n' "$t" "$1" > "$t/load.sh"; rm -f "$t/loadreads"; }
loadreads() { cat "$t/loadreads" 2>/dev/null | wc -l | tr -d ' '; }
reset; counted OK; ticket $queued $other 0
check "a run behind an earlier one waits without reading the load" "$(run $$ true) $(loadreads)" "3 0"
reset; counted OK; ticket $queued $other 1
check "a device behind an earlier device waits without reading the load" "$(run $$ ": xcrun simctl boot C") $(loadreads)" "3 0"
reset; hold $third "simulator $sim" 100; past $sim 100; ticket $queued $other 0
check "the first device in line has an idle one taken down though a plain run is ahead of it" \
  "$(PATH="$t/down:$PATH" run $$ ": xcrun simctl boot C") $(up $sim)" "3 0"

# Probes that read the Mac itself, through stand-ins: docker and adb answer at once, and xcrun hangs past the limit.
mkdir -p "$t/probe" "$t/late"
printf '#!/bin/bash\n' > "$t/probe/docker"
printf '#!/bin/bash\necho "List of devices attached"\n' > "$t/probe/adb"
printf '#!/bin/bash\nexec sleep 5\n' > "$t/probe/xcrun"
cp "$t/probe/docker" "$t/probe/adb" "$t/late/"; printf '#!/bin/bash\necho "== Devices =="\n' > "$t/late/xcrun"
chmod +x "$t/probe/"* "$t/late/"*
probed() {  # bin folder, command: the run's output, then its exit status
  env -u HEAVY_STACKS PATH="$1:$PATH" HEAVY_PROBE_SECONDS=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" "$2" 2>&1; echo "exit $?"
}
ran() { [ -e "$t/ran" ] && echo ran || echo unstarted; }

reset; rm -f "$t/ran"; out=$(probed "$t/probe" "touch $t/ran")
check "a hung probe ends the run with exit 5" "$(tail -1 <<<"$out")" "exit 5"
check "a hung probe is named" "$(grep -c "probe failed: 'xcrun simctl list devices booted' ran past 1s" <<<"$out")" 1
check "a hung probe leaves the command unstarted" "$(ran)" unstarted

# A docker that never answers, beside a simctl and an adb that do.
mkdir -p "$t/nodocker"; cp "$t/late/adb" "$t/late/xcrun" "$t/nodocker/"; printf '#!/bin/bash\nexec sleep 5\n' > "$t/nodocker/docker"; chmod +x "$t/nodocker/docker"
reset; rm -f "$t/ran"; mkdir -p "$t/held"; echo proj-a > "$t/held/$other"
check "a device starts while Docker does not answer" "$(probed "$t/nodocker" "touch $t/ran; : xcrun simctl boot A" | tail -1) $(ran)" "exit 0 ran"
check "a stack on record stays on record through a device start" "$(cat "$t/held/$other")" proj-a
reset; rm -f "$t/ran"
check "a stack does not start while Docker does not answer" \
  "$(probed "$t/nodocker" "touch $t/ran; : docker compose up -d; : xcrun simctl boot A" | tail -1) $(ran)" "exit 5 unstarted"

reset; rm -f "$t/ran"
check "a take-down is not run while a probe hangs" "$(probed "$t/probe" "touch $t/ran; : xcrun simctl shutdown A" | tail -1) $(ran)" "exit 5 unstarted"

reset; rm -f "$t/ran"; printf '#!/bin/bash\nexec sleep 5\n' > "$t/load.sh"
check "a hung load check ends the run with its command unstarted" \
  "$(HEAVY_PROBE_SECONDS=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" "touch $t/ran" >/dev/null 2>&1; echo "exit $?") $(ran)" "exit 5 unstarted"

reset
check "the probes read a Mac that answers, and the command runs" "$(probed "$t/late" "true" | tail -1)" "exit 0"
check "a probe that hangs once the command has run keeps the command's own status" \
  "$(probed "$t/late" "cp $t/probe/xcrun $t/late/xcrun; exit 7" | tail -1)" "exit 7"

# Check runs (--check): a lock and a queue of their own, the load check alone, and the lock freed HEAVY_CHECK_HOLD
# seconds after the start.
reset() { rm -rf "$t/lock" "$t/lock.waiting" "$t/lock.check" "$t/lock.check.waiting" "$t/held" "$t/held.since" "$t/held.devices"; : > "$t/stacks"; load OK; }
crun() { HEAVY_SESSION=$1 bash "$here/heavy-run.sh" --check "${@:2}" >/dev/null 2>&1; printf %s $?; }
checklock() { [ -d "$t/lock.check" ] && echo held || echo free; }
checktickets() { ls "$t/lock.check.waiting" 2>/dev/null | wc -l | tr -d ' '; }
holdlock() { mkdir -p "$1"; echo "$2" > "$1/run"; LC_ALL=C TZ=UTC ps -o lstart= -p "$2" > "$1/start"; echo "a run" > "$1/what"; }

reset
check "a check passes on its command's output and exit status" \
  "$(HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check 'echo out; exit 7' 2>/dev/null | grep -v '^heavy-run:'; echo "exit ${PIPESTATUS[0]}")" "out
exit 7"
check "a check passes its input on to the command" "$(echo in | HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check cat | grep -v '^heavy-run:')" in

reset; load FULL
check "a check waits while the load is FULL" "$(crun $$ true)$(checktickets)" 30

reset; holdlock "$t/lock" $other
check "a check runs while a build holds the slot" "$(crun $$ true)" 0

reset; holdlock "$t/lock.check" $other
check "a build runs while a check holds its lock" "$(run $$ true)" 0
check "a check waits while the last check to start holds the check lock" "$(crun $$ true)" 3

reset; mkdir -p "$t/lock.check"; echo 999999 > "$t/lock.check/run"
check "a check lock whose run died is reclaimed" "$(crun $$ true)$(checklock)" 0free

reset; rm -f "$t/ran"
check "a check reads no device or Docker probe, so one that hangs does not stop it" \
  "$(probed_check() { env -u HEAVY_STACKS PATH="$t/probe:$PATH" HEAVY_PROBE_SECONDS=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check "touch $t/ran" >/dev/null 2>&1; echo "exit $?"; }; probed_check) $(ran)" "exit 0 ran"

# The purge of Docker's disk after a run, through a stand-in in a home folder of its own.
mkdir -p "$t/home/.claude/disk-guard"; echo "touch $t/pruned" > "$t/home/.claude/disk-guard/prune.sh"
pruned() {
  reset; rm -f "$t/pruned"
  env -u HEAVY_STACKS HOME="$t/home" PATH="$t/dockerbin:$t/nodevices:$PATH" HEAVY_SESSION=$$ bash "$here/heavy-run.sh" "$@" >/dev/null 2>&1
  for _ in 1 2 3 4 5 6 7 8 9 10; do [ -e "$t/pruned" ] && break; sleep 0.1; done
  [ -e "$t/pruned" ] && echo pruned || echo left
}
mkdir -p "$t/nodevices"; cp "$t/probe/adb" "$t/nodevices/"; printf '#!/bin/bash\n' > "$t/nodevices/xcrun"; chmod +x "$t/nodevices/xcrun"
check "a build that used Docker purges its disk once it ends" "$(pruned "docker build .")" pruned
check "a check that used Docker purges its disk once it ends" "$(pruned --check "docker run alpine")" pruned
check "a check that used no Docker leaves its disk alone" "$(pruned --check true)" left

reset; rm -f "$t/started"
HEAVY_CHECK_HOLD=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check "touch $t/started; sleep 4" >/dev/null 2>&1 & running=$!
until [ -e "$t/started" ]; do sleep 0.1; done; sleep 2
check "a check frees its lock after the hold while its command still runs" \
  "$(checklock) $(ps -p $running >/dev/null && echo running || echo ended)" "free running"
wait $running

reset; rm -f "$t/started" "$t/ran"
HEAVY_CHECK_HOLD=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check "touch $t/started; sleep 6" >/dev/null 2>&1 & running=$!
until [ -e "$t/started" ]; do sleep 0.1; done
check "a check starts behind a running one once its hold ends" \
  "$(HEAVY_WAIT=1 crun $$ "touch $t/ran") $(ran) $(ps -p $running >/dev/null && echo running || echo ended)" "0 ran running"
wait $running
reset; SECONDS=0
check "a check that ends before the hold frees its lock as it ends" "$(HEAVY_CHECK_HOLD=30 crun $$ true)$(checklock) $([ $SECONDS -lt 10 ] && echo soon || echo late)" "0free soon"

reset; printf '#!/bin/bash\necho x >> "%s/loadreads"\necho "OK: test"\n' "$t" > "$t/load.sh"; rm -f "$t/loadreads"
mkdir -p "$t/lock.check.waiting"; printf '%s 0\n%s\n%s\n' $other "an earlier check" "$(LC_ALL=C TZ=UTC ps -o lstart= -p $queued)" > "$t/lock.check.waiting/1000000000.000000.$queued"
check "a check behind an earlier waiter waits without reading the load" "$(crun $$ true) $(cat "$t/loadreads" 2>/dev/null | wc -l | tr -d ' ')" "3 0"
reset; holdlock "$t/lock.check" $other; printf '#!/bin/bash\necho x >> "%s/loadreads"\necho "OK: test"\n' "$t" > "$t/load.sh"; rm -f "$t/loadreads"
check "a check waiting on the check lock waits without reading the load" "$(crun $$ true) $(cat "$t/loadreads" 2>/dev/null | wc -l | tr -d ' ')" "3 0"
reset; printf '#!/bin/bash\nsleep 30\n' > "$t/load.sh"; rm -f "$t/ran"
check "a check whose load check hangs ends with exit 5 before its command starts" \
  "$(HEAVY_PROBE_SECONDS=1 crun $$ "touch $t/ran") $(ran)" "5 unstarted"

reset; sleep 300 & holder=$!; holdlock "$t/lock.check" $holder; : > "$t/order"
HEAVY_WAIT=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check "echo first >> $t/order" >/dev/null 2>&1 & first=$!
until [ "$(checktickets)" = 1 ]; do sleep 0.1; done
HEAVY_WAIT=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check "echo second >> $t/order" >/dev/null 2>&1 & second=$!
until [ "$(checktickets)" = 2 ]; do sleep 0.1; done
kill $holder; wait $first $second
check "check waiters start in the order they arrived" "$(tr '\n' ' ' < "$t/order")" "first second "

# A ps that counts its calls, for the check that waits behind $queued's ticket.
mkdir -p "$t/count"; printf '#!/bin/bash\necho x >> "%s/pscalls"\nexec /bin/ps "$@"\n' "$t" > "$t/count/ps"; chmod +x "$t/count/ps"
pscalls() { wc -l < "$t/pscalls" | tr -d ' '; }
ahead_ticket() { mkdir -p "$t/lock.check.waiting"; printf '%s 0\n%s\n%s\n' $other "an earlier check" "$2" > "$t/lock.check.waiting/1000000000.000000.$1"; }
reset; ahead_ticket $queued "$(LC_ALL=C TZ=UTC ps -o lstart= -p $queued)"; : > "$t/pscalls"; rm -f "$t/ran"
PATH="$t/count:$PATH" HEAVY_WAIT=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check "touch $t/ran" >/dev/null 2>&1 & waiter=$!
until [ "$(checktickets)" = 2 ]; do sleep 0.1; done; sleep 2; calls=$(pscalls); sleep 4
check "a check in line reads no process while the one ahead of it lives" "$(($(pscalls) - calls)) $(ran)" "0 unstarted"
ahead_ticket $queued "Thu Jan  1 00:00:00 1970"; SECONDS=0; wait $waiter
check "a check in line finds within a minute that the pid ahead of it is another process's now" "$(ran) $([ $SECONDS -lt 60 ] && echo soon || echo late)" "ran soon"

reset; sleep 300 & holder=$!; ahead_ticket $holder "$(LC_ALL=C TZ=UTC ps -o lstart= -p $holder)"; rm -f "$t/ran"
HEAVY_WAIT=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check "touch $t/ran" >/dev/null 2>&1 & waiter=$!
until [ "$(checktickets)" = 2 ]; do sleep 0.1; done; sleep 2; kill -9 $holder; SECONDS=0; wait $waiter
check "a check starts at once when the one ahead of it was killed" "$(ran) $([ $SECONDS -lt 10 ] && echo soon || echo late)" "ran soon"

reset; rm -f "$t/started"
HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check "touch $t/started; perl -e 'sleep 300' -- check-run-$$ | cat" >/dev/null 2>&1 & running=$!
until [ -e "$t/started" ]; do sleep 0.1; done; sleep 0.5
kill -TERM $running; wait $running; status=$?; sleep 0.5
check "ending a running check ends its command and frees its lock" \
  "$status $(pgrep -f "check-run-$$" >/dev/null && echo left || echo gone) $(checklock)" "143 gone free"

reset; load FULL; rm -f "$t/ran"
HEAVY_WAIT=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check "touch $t/ran" >/dev/null 2>&1 & waiter=$!
until [ "$(checktickets)" = 1 ]; do sleep 0.1; done
kill -TERM $waiter; wait $waiter; status=$?; sleep 1.5
check "ending a waiting check leaves no ticket and never starts its command" "$status $(checktickets) $(ran)" "143 0 unstarted"

# --rerun: the newest recorded run reads the load every HEAVY_RERUN_EVERY seconds and stops itself after two OVER.
export HEAVY_LOG=$t/log HEAVY_CHECK_HOLD=1
reset() { rm -rf "$t/lock" "$t/lock.reruns" "$t/lock.check" "$t/lock.check.waiting" "$t/held" "$t/held.since" "$t/held.devices"
  : > "$t/stacks"; : > "$t/log"; : > "$t/starts"; load OK; }
# A load check that gives the verdicts in $1, one per reading, and the last one from then on.
sequence() { printf '%s\n' $1 > "$t/seq"; : > "$t/reads"
  printf '#!/bin/bash\necho r >> %s/reads; v=$(sed -n "$(wc -l < %s/reads | tr -d " ")p" %s/seq); echo "${v:-$(tail -1 %s/seq)}: test"\n' \
    "$t" "$t" "$t" "$t" > "$t/load.sh"; }
rrun() { HEAVY_WAIT=${WAIT:-1} HEAVY_RERUN_EVERY=${EVERY:-1} HEAVY_SESSION=$1 bash "$here/heavy-run.sh" --check --rerun "${@:2}"; }
starts() { grep -c "^$1$" "$t/starts"; }
within() { local n=0; until eval "$2"; do sleep 0.1; n=$((n + 1)); [ $n -ge $(($1 * 10)) ] && return 1; done; }

reset
EVERY=2 rrun $other "echo a >> $t/starts; perl -e 'sleep 25' -- older-$$; echo older done" > "$t/a.out" 2>&1 & a=$!
within 10 '[ "$(starts a)" = 1 ]'; sleep 1.5
EVERY=2 rrun $$ "echo b >> $t/starts; perl -e 'sleep 8' -- newer-$$; echo newer done" > "$t/b.out" 2>&1 & b=$!
within 10 '[ "$(starts b)" = 1 ]'; load OVER
within 15 'grep -q stopped "$t/log"'; load OK
check "at OVER the newest run stops, the older goes on, and the log names the one stopped" \
  "$(pgrep -f "^perl.*newer-$$" >/dev/null && echo left || echo gone) $(pgrep -f "^perl.*older-$$" >/dev/null && echo running || echo ended) $(grep -c "stopped test run of pid $$: OVER: test" "$t/log")" \
  "gone running 1"
wait $b; bstatus=$?; wait $a; astatus=$?
check "the stopped run starts again once there is room and ends as an undisturbed run does" \
  "$bstatus $(starts b) $(grep -c '^newer done$' "$t/b.out") $(grep -c "restarted test run of pid $$: OK: test" "$t/log") $astatus $(starts a)" "0 2 1 1 0 1"
check "the stopped run's output says it stopped and starts again" \
  "$(grep -c '^heavy-run: stopped at OVER (OVER: test). It starts again from the beginning once there is room.$' "$t/b.out")" 1

reset; sequence "OK OVER OK OVER OK OVER OK OVER OK"
check "an OVER reading between two OK ones stops nothing" \
  "$(rrun $$ "echo c >> $t/starts; sleep 5" >/dev/null 2>&1; echo $?) $(starts c) $(wc -l < "$t/log" | tr -d ' ')" "0 1 0"

reset; sequence "OK OVER OVER OK OVER OVER OK OVER"
check "a run stopped twice finishes on its third start with the load still OVER" \
  "$(rrun $$ "echo d >> $t/starts; sleep 4; exit 6" >/dev/null 2>&1; echo $?) $(starts d) $(grep -c stopped "$t/log")" "6 3 2"

reset; sequence "OK OVER"
check "a check without --rerun is never stopped" \
  "$(HEAVY_WAIT=1 HEAVY_RERUN_EVERY=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check "echo e >> $t/starts; sleep 4" >/dev/null 2>&1; echo $?) $(starts e) $(wc -l < "$t/log" | tr -d ' ') $(ls "$t/lock.reruns" 2>/dev/null | wc -l | tr -d ' ')" "0 1 0 0"

reset; sequence "OK OVER"; mkdir -p "$t/lock.reruns"; printf '%s\n%s\n' $other "Thu Jan  1 00:00:00 1970" > "$t/lock.reruns/9999999999.000000-999999"
check "a record whose heavy-run.sh ended is cleared, and a stopped run that cannot wait gives up" \
  "$(WAIT=0 rrun $$ "echo f >> $t/starts; sleep 6" >/dev/null 2>&1; echo $?) $(starts f) $(grep -c stopped "$t/log") $(ls "$t/lock.reruns" | wc -l | tr -d ' ')" "3 1 1 0"

reset; sequence "OK OVER"
check "a stopped run leaves no process behind, its children included" \
  "$(WAIT=0 rrun $$ "perl -e 'sleep 60' -- child-$$ & perl -e 'sleep 60' -- main-$$" >/dev/null 2>&1; echo $?) $(pgrep -f "^perl.*(child|main)-$$" | wc -l | tr -d ' ')" "3 0"

reset; rm -f "$t/started"
HEAVY_WAIT=1 HEAVY_RERUN_EVERY=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check --rerun "touch $t/started; perl -e 'sleep 300' -- rerun-run-$$ | cat" >/dev/null 2>&1 & running=$!
within 10 '[ -e "$t/started" ]'; kill -TERM $running; wait $running; status=$?; sleep 2.5
check "ending a running --rerun check ends its command and leaves no record" \
  "$status $(pgrep -f "^perl.*rerun-run-$$" >/dev/null && echo left || echo gone) $(find "$t/lock.reruns" -type f 2>/dev/null | wc -l | tr -d ' ')" "143 gone 0"

reset; sequence "OK OVER OVER OVER"
HEAVY_WAIT=1 HEAVY_RERUN_EVERY=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check --rerun "echo g >> $t/starts; perl -e 'sleep 300' -- stopped-run-$$" >/dev/null 2>&1 & running=$!
within 15 'grep -q stopped "$t/log"'; kill -TERM $running; wait $running; status=$?
check "ending a stopped --rerun check while it waits again leaves no process, ticket or record" \
  "$status $(pgrep -f "^perl.*stopped-run-$$" >/dev/null && echo left || echo gone) $(find "$t/lock.reruns" "$t/lock.check.waiting" -type f | wc -l | tr -d ' ')" "143 gone 0"

reset; sequence "OK OVER OVER OK"
check "the log carries the run's kind and session, never its command" \
  "$(rrun $$ "TOKEN=secret-$$ sleep 3" >/dev/null 2>&1; echo $?) $(grep -c "stopped test run of pid $$:" "$t/log") $(grep -c "secret-$$" "$t/log")" "0 1 0"

reset() { rm -rf "$t/lock" "$t/lock.claims" "$t/budget.log" "$t/lock.check" "$t/held" "$t/held.since" "$t/held.devices"; : > "$t/stacks"; load OK; budget ROOM; }
reset
check "a run's claim names its kind while it runs, and goes when it ends" \
  "$(run $$ ": ./gradlew assembleDebug; head -1 $t/lock.claims/*-* > $t/kind")$(cat "$t/kind") $(ls "$t/lock.claims" | wc -l | tr -d ' ')" "0native 0"
printf '#!/bin/bash\n"$T/android/gradlew" -p "$T/android" assembleRelease\n' > "$t/build.sh"
reset
check "a script's native build is named from the script" "$(run $$ "bash $t/build.sh; head -1 $t/lock.claims/*-* > $t/kind")$(cat "$t/kind")" "0native"
# Each command starts with ":", so its words are read for the kind and never run.
for case in "browser:--check : ~/.local/bin/browser-python shots.py" "test:--check : npx vitest run" "emulator:: emulator -avd Pixel -no-window" \
  "site:--check : npx astro build" "install:: npm ci" "docker:: docker compose build" "test:--check : make lint-all" "install:: make image"; do
  reset; HEAVY_SESSION=$$ bash "$here/heavy-run.sh" ${case#*:} >/dev/null 2>&1
  check "a ${case%%:*} run asks for a ${case%%:*} room" "$(cut -d' ' -f2 "$t/budget.log")" "${case%%:*}"
done
# The script ends at its first line, so what it names is read and never run.
printf 'process.exit(0);\nspawn(\n  "xcodebuild",\n  ["test-without-building", "-xctestrun", "x"]);\n' > "$t/proxy.mjs"
printf 'exit\nnpm ci\n' > "$t/install.sh"
while IFS='|' read -r want line; do  # kind|command
  reset; HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check "$line" >/dev/null 2>&1
  check "its room is a $want's: ${line//$t\//}" "$(cut -d' ' -f2 "$t/budget.log")" "$want"
done <<KINDS
single|: npx tsc --noEmit -p .
test|: npx eslint .
single|: npm run -s typecheck
single|: node --test test/credentials.test.ts > $t/out.log 2>&1
single|: node --import tsx --test --test-reporter spec a.test.ts; echo "exit \$?"
single|: npx vitest run "src/a.test.tsx" || true
single|: bash ~/.claude/skills/team-system/scripts/time-limit.sh 300 npx tsc -p . | tee $t/out.log
single|: npm --prefix app run typecheck
test|: npm --prefix app run test
test|: node --test 'infra/*.test.ts'
test|: node --test a.test.ts b.test.ts
test|: node --test
test|: node --test test a.test.ts
test|: npx vitest run src/a.test.ts src/components
test|: npx vitest --run src/components src/a.test.ts
test|: npx vitest run --bail $t src/a.test.ts
test|: npx tsc -p . && : npm test
test|: npx tsc -p . && : pnpm build
test|: npx tsc -p . && : make check
site|: npx tsc -p . && : npx astro build
install|: npx tsc -p . && : npm ci
test|node $t/proxy.mjs off
native|zsh -l $t/build.sh
native|KEEP=1 bash $t/build.sh
native|cd $t && bash build.sh
native|source $t/build.sh
install|zsh -l $t/install.sh
test|: xcodebuild -xctestrun x test-without-building
native|: xcodebuild build test-without-building -scheme App
native|: xcodebuild test-without-building build-for-testing
native|: xcodebuild test-without-building; : xcodebuild -scheme App build
KINDS
# What `npm test` runs is in the package.json of the folder it runs in.
npm_kind() { mkdir -p "$t/pkg"; echo "{\"scripts\":{\"test\":\"$1\"}}" > "$t/pkg/package.json"; reset
  (cd "$t/pkg" && HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check "$2" >/dev/null 2>&1); cut -d' ' -f2 "$t/budget.log"; }
check "one file named to a test script that is a runner alone is a single's" "$(npm_kind "jest --passWithNoTests" ": npm test -- src/a.test.ts")" single
check "that script with no file named is a test's" "$(npm_kind "jest --passWithNoTests" ": npm test")" test
check "one file named to a script that names its own files is a test's" "$(npm_kind "node --test b.test.ts" ": npm test -- a.test.ts")" test
check "a test script run after a cd is a test's" "$(npm_kind "jest" "cd $t; : npm test -- a.test.ts")" test
reset; budget "NO ROOM"
check "a heavy command waits while its kind has no room" "$(run $$ true) $(ls "$t/lock.claims" 2>/dev/null | wc -l | tr -d ' ')" "3 0"
reset; budget "NO ROOM"
check "a check waits while its kind has no room" "$(run $$ --check true) $(lockstate)" "3 free"
reset; budget "NO ROOM"; echo "simulator A" > "$t/stacks"; mkdir -p "$t/held"; echo "simulator A" > "$t/held/$$"
check "the session holding the oldest run skips the room check too" "$(run $$ true) $([ -e "$t/budget.log" ] && echo read || echo unread)" "0 unread"
reset; load "OK: CPU 10% busy"
check "the room check gets the load line the run read" "$(run $$ true; cat "$t/budget.log")" "0--kind install --load OK: CPU 10% busy: test"
reset; mkdir -p "$t/lock.claims"; printf 'native\nThu Jan  1 00:00:00 1970\n' > "$t/lock.claims/1.000000-$other"
check "a claim whose run ended is cleared" "$(run $$ true) $(ls "$t/lock.claims" | wc -l | tr -d ' ')" "0 0"
reset; mkdir -p "$t/lock"; echo $other > "$t/lock/run"; LC_ALL=C TZ=UTC ps -o lstart= -p $other > "$t/lock/start"; budget "NO ROOM"
check "a heavy-run.sh inside a run that has its room runs at once" "$(HEAVY_RUN_HELD=1 run $$ "exit 6") $([ -e "$t/budget.log" ] && echo read || echo unread)" "6 unread"

# A phone's turn that holds the slot: $t/turn/phone_run.py runs a script, the slot's holder, whose one program stands in for
# the flows or the build. $1 is the lock it holds.
mkdir -p "$t/turn"; printf 'import subprocess, sys\nsubprocess.run(["bash", sys.argv[1]])\n' > "$t/turn/phone_run.py"
echo 'setTimeout(() => {}, 300000)' | tee "$t/turn/playwright" > "$t/turn/expo"
phone_turn() {
  rm -f "$t/turn/pid"; printf 'echo $$ > %s/turn/pid\n%s\n' "$t" "$2" > "$t/turn/run.sh"
  python3 "$t/turn/phone_run.py" "$t/turn/run.sh" & turn=$!
  within 10 '[ -s "$t/turn/pid" ] && pgrep -P "$(cat "$t/turn/pid")" >/dev/null'; holder=$(cat "$t/turn/pid"); holdlock "$1" $holder
}
end_turn() { pkill -P $holder; wait $turn; } 2>/dev/null
reset; phone_turn "$t/lock" "node $t/turn/playwright test; exit"
check "a run takes the slot of a phone's turn that plays its flows, which goes on" \
  "$(run $$ "cat $t/lock/what > $t/kind")$(cat "$t/kind") $(ps -p $holder >/dev/null && echo playing) $(lockstate)" "0install run of pid $$ playing free"
reset; budget "NO ROOM"; holdlock "$t/lock" $holder
check "a run with no room leaves that turn the slot" "$(run $$ true) $(lockstate)" "3 held"
reset; holdlock "$t/lock.check" $holder
check "a check still waits for a turn of flows alone to free the check lock" "$(crun $$ true)" 3
end_turn
reset; phone_turn "$t/lock" "node $t/turn/expo run:ios; exit"
check "a run waits while a phone's turn still builds" "$(run $$ true) $(lockstate)" "3 held"
end_turn

# A run goes past ones ahead of it that were refused room three minutes ago or more and need more than it does.
reset() { rm -rf "$t/lock" "$t/lock.waiting" "$t/lock.claims" "$t/budget.log" "$t/lock.check" "$t/lock.check.waiting" "$t/held" "$t/held.since" "$t/held.devices"
  : > "$t/stacks"; load OK; budget ROOM; }
# The ticket of the live run $2 in line $1 (lock or lock.check), the $3rd to arrive, a device when $4 is 1: its kind, MB, CPU
# and when it was refused room, or a ticket with no such line when $5 is empty.
ahead_of() { mkdir -p "$t/$1.waiting"
  { printf '%s %s\n%s\n%s\n%s\n' $other "$4" "run $3" "$(LC_ALL=C TZ=UTC ps -o lstart= -p "$2")" "NO ROOM: test"; [ -z "$5" ] || echo "$5"; } > "$t/$1.waiting/100000000$3.000000.$2"; }
ago() { echo $(($(date +%s) - $1)); }
one="npx tsc -p ."  # a single, 1100 MB and 1.6 cores
past() { crun $$ ": $one"; grep -o -- '--past.*' "$t/budget.log" 2>/dev/null | sed -E 's/:[0-9]+/:T/g; s/^/ /'; }
reset; ahead_of lock.check $queued 1 0 "native 8192 400 $(ago 181)"
check "a smaller check goes past one refused three minutes ago, and says so to the room check" "$(past)" "0 --past native:T"
reset; ahead_of lock.check $queued 1 0 "native 8192 400 $(ago 181)"
check "a test run goes past a build that needs more memory and as much CPU" "$(crun $$ ": npx vitest run")" 0
reset; ahead_of lock.check $queued 1 0 "native 8192 400 $(ago 170)"
check "it waits until those three minutes are up" "$(past)" 3
reset; ahead_of lock.check $queued 1 0 "native 8192 400 0"
check "it waits behind one that was not refused room" "$(past)" 3
reset; ahead_of lock.check $queued 1 0 "single 1100 160 $(ago 900)"
check "it waits behind one that needs as little" "$(past)" 3
reset; ahead_of lock.check $queued 1 0 "site 1000 200 $(ago 900)"
check "it goes past one that needs less memory and more CPU" "$(past)" "0 --past site:T"
reset; ahead_of lock.check $queued 1 0 ""
check "it waits behind a ticket that does not say what its run needs" "$(past)" 3
reset; ahead_of lock.check $queued 1 0 "test 1200 400 $(ago 900)"; ahead_of lock.check $third 2 0 "native 8192 400 0"
check "it goes past one not refused that needs all a refused one does" "$(past)" "0 --past test:T"
reset; ahead_of lock.check $queued 1 0 "native 8192 400 $(ago 900)"; ahead_of lock.check $third 2 0 "test 1200 400 0"
check "it waits behind one not refused that needs less than the refused one" "$(past)" 3
reset; ahead_of lock.check $queued 1 0 "native 8192 400 $(ago 900)"; ahead_of lock.check $third 2 0 "test 1200 400 $(ago 5)"
check "it goes past each once that one was refused too" "$(past)" "0 --past native:T test:T"
reset; ahead_of lock.check $queued 1 0 "native 8192 400 $(ago 900)"; load FULL
check "it goes past none on a full Mac" "$(past)" 3
reset; ahead_of lock $queued 1 0 "native 8192 400 $(ago 181)"
check "a smaller install goes past a build refused room" "$(run $$ ": npm ci") $(grep -c -- '--past native:' "$t/budget.log")" "0 1"
reset; ahead_of lock $queued 1 0 "native 8192 400 $(ago 170)"
check "an install waits until the build's three minutes are up" "$(run $$ ": npm ci")" 3
reset; ahead_of lock $queued 1 1 "emulator 3600 400 $(ago 181)"
check "an install goes past a device refused room" "$(run $$ ": npm ci")" 0
reset; ahead_of lock $queued 1 0 "native 8192 400 $(ago 5)"
check "a check says which earlier build waiting for the slot was refused room" "$(past)" "0 --past native:T"
reset; ahead_of lock $queued 1 0 "native 8192 400 0"
check "it says nothing of a build that was not refused room" "$(past)" 0
reset; ahead_of lock $queued 1 0 "native 8192 400 $(ago 5)"; perl -pi -e 's/^NO ROOM: test/another command runs/' "$t/lock.waiting"/*
check "it says nothing of a build that waits for the slot by now" "$(past)" 0
reset; ahead_of lock $queued 1 0 "native 8192 400 $(ago 5)"; mv "$t/lock.waiting"/* "$t/lock.waiting/9999999999.000000.$queued"
check "it says nothing of a build that came after it" "$(past)" 0
reset; ahead_of lock.check $queued 1 0 "browser 2800 300 $(ago 5)"
check "a build says which earlier check was refused room" "$(run $$ ": ./gradlew x") $(grep -c -- '--past browser:' "$t/budget.log")" "0 1"
reset; budget "NO ROOM"; HEAVY_WAIT=1 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check ": npx vitest run" >/dev/null 2>&1 & waiter=$!
within 10 'grep -qE "^test 1200 400 [1-9]" "$t/lock.check.waiting"/*.$waiter 2>/dev/null'; at=$(sed -n 5p "$t/lock.check.waiting"/*.$waiter); sleep 3
check "a refused run's ticket gives its need and keeps the time it was first refused" \
  "$([ -n "$at" ] && [ "$(sed -n 5p "$t/lock.check.waiting"/*.$waiter)" = "$at" ] && echo kept)" kept
HEAVY_WAIT=1 HEAVY_PASS=6 HEAVY_SESSION=$$ bash "$here/heavy-run.sh" --check ": $one" >/dev/null 2>&1 & small=$!
printf '#!/bin/bash\n[ "$1" = --need ] && exec bash "%s/budget.sh" "$@"\n[ "$2" = single ] && echo "ROOM: test" || echo "NO ROOM: test"\n' "$here" > "$t/budget.sh"
SECONDS=0; wait $small
check "a check waiting in line starts within a minute once it may go past, while the larger one waits" \
  "$([ $SECONDS -lt 60 ] && echo soon || echo late) $(checktickets)" "soon 1"
budget ROOM; wait $waiter
check "the larger one starts once it has room" "$(checktickets)" 0

# heavy-queue.sh show lists each run waiting here, with the verdict the run acted on. $other is a session with a name,
# and $third one without.
reset() { rm -rf "$t/lock" "$t/lock.waiting" "$t/lock.claims" "$t/lock.check" "$t/lock.check.waiting" "$t/held" "$t/held.since" "$t/held.devices"
  : > "$t/stacks"; load OK; budget ROOM; }
export HEAVY_QUEUE=$t/queue.json HEAVY_SESSIONS=$t/sessions
mkdir -p "$t/sessions"; echo '{"name":"engineer: queue"}' > "$t/sessions/$other.json"
queue() { bash "$here/heavy-queue.sh" show | jq -c "$1"; }
shown() { within 10 "[ \"\$(queue '$1')\" = '$2' ]"; queue "$1"; }  # what show gives, once it says $2 or 10 seconds pass
waiting_run() { HEAVY_WAIT=1 HEAVY_SESSION=$1 bash "$here/heavy-run.sh" "${@:2}" >/dev/null 2>&1 & waiter=$!; }
stop_waiter() { kill -TERM "$1"; wait "$1"; } 2>/dev/null

reset
check "show with nothing waiting prints the empty form" "$(queue .)" '{"slots":[],"queue":[],"running":null}'

reset; load OVER; waiting_run $other "make one"
want='["engineer: queue","install run (make) of engineer: queue",0,"OVER: test; running now: nothing"]'
check "show lists a waiting heavy run with its session, kind, wait and verdict" \
  "$(shown '.queue[0] | [.session, .what, .waited_minutes, .holds]' "$want")" "$want"
load FULL
check "show follows the verdict as the waiting run reads a new one" \
  "$(shown '.queue[0].holds' '"FULL: test; running now: nothing"')" '"FULL: test; running now: nothing"'
load OK; budget "NO ROOM"
check "show gives the room check's verdict when that is what holds the run" \
  "$(shown '.queue[0].holds' '"NO ROOM: test; running now: nothing"')" '"NO ROOM: test; running now: nothing"'
stop_waiter $waiter

reset; printf '#!/bin/bash\nexit 1\n' > "$t/budget.sh"; waiting_run $other "make one"
want='"NO ROOM: the room check gave no answer; running now: nothing"'
check "show says so when the room check gives no answer" "$(shown '.queue[0].holds' "$want")" "$want"
stop_waiter $waiter

reset; holdlock "$t/lock" $other; waiting_run $other "make one"
want='"WAIT: another heavy run holds the slot; running now: a run"'
check "show names the run in the slot when that is what holds the next one" "$(shown '.queue[0].holds' "$want")" "$want"
stop_waiter $waiter

reset; load OVER; waiting_run $third --check "npx vitest"; first=$waiter
within 10 '[ "$(checktickets)" = 1 ]'; waiting_run $other --check "npx jest"
want='[["pid '$third'","test run (npx) of pid '$third'","OVER: test"],["engineer: queue","test run (npx) of engineer: queue","An earlier check goes first: test run (npx) of pid '$third'"]]'
check "show lists waiting checks in the order they arrived, each with what holds it" \
  "$(shown '[.queue[] | [.session, .what, .holds]]' "$want")" "$want"
stop_waiter $waiter; stop_waiter $first

reset; ticket $queued $other 0
check "show gives the whole minutes since a run arrived" \
  "$(queue '.queue[0].waited_minutes')" "$((($(date +%s) - 1000000000) / 60))"

reset; ticket $queued $other 0 "Thu Jan  1 00:00:00 1970"
check "show leaves out a ticket whose waiter died" "$(queue .queue)" "[]"

reset; load OVER; waiting_run $third "make -C ~/.cache/claude-sessions/00000002-0000-4000-8000-000000000000/x"
want='"session 00000002-0000-4000-8000-000000000000"'
check "show names a run started over SSH by the session id in its folder" "$(shown '.queue[0].session' "$want")" "$want"
stop_waiter $waiter
reset; ticket $queued $third 0; perl -pi -e 's|^waiting command$|docker build in /x/claude-sessions/00000002-0000-4000-8000-000000000000/y|' "$t/lock.waiting"/*
check "show names a docker call started over SSH by the session id in its folder" "$(queue '.queue[0].session')" "$want"

reset; ticket $queued $other 0; echo '{"slots":[],"queue":[{"session":"by hand"}]}' > "$HEAVY_QUEUE"
check "show keeps the entries put in by hand, first" "$(queue '[.queue[].session]')" '["by hand","engineer: queue"]'

# A run's command can carry a secret, so other sessions are told its kind and its session, and no word of it.
secret=Zq7-mVx2Lp9w
told() { HEAVY_SESSION=$$ bash "$here/heavy-run.sh" "$@" 2>&1; }
reset; load OVER; waiting_run $other "PASS='two $secret' make one"; within 10 '[ "$(tickets)" = 1 ]'
check "a run is told the kind and session of the one waiting ahead of it" "$(told true)" \
  "heavy-run: waiting. WAIT: an earlier waiter goes first: install run (make) of engineer: queue; running now: nothing
heavy-run: gave up waiting. WAIT: an earlier waiter goes first: install run (make) of engineer: queue; running now: nothing"
check "a waiting run's ticket holds nothing of its command" "$(cat "$t/lock.waiting"/* | grep -c "$secret")" 0
stop_waiter $waiter

reset; load OVER; waiting_run $other --check "PASS='two $secret' vitest"; within 10 '[ "$(checktickets)" = 1 ]'
check "a check is told the kind and session of the one waiting ahead of it" "$(told --check true)" \
  "heavy-run: waiting. An earlier check goes first: test run (vitest) of engineer: queue
heavy-run: gave up waiting. An earlier check goes first: test run (vitest) of engineer: queue"
stop_waiter $waiter

reset; rm -f "$t/started"; waiting_run $other "PASS='two $secret'; touch $t/started; sleep 8; : make"; within 10 '[ -e "$t/started" ]'
check "a run is told the kind and session of the one in the slot" "$(told true)" \
  "heavy-run: waiting. WAIT: another heavy run holds the slot; running now: install run (make) of engineer: queue
heavy-run: gave up waiting. WAIT: another heavy run holds the slot; running now: install run (make) of engineer: queue"
check "show gives the kind and session of the run in the slot" "$(queue .running.what)" '"install run (make) of engineer: queue"'
stop_waiter $waiter

reset; rm -f "$t/started"; waiting_run $other --check "PASS='two $secret'; touch $t/started; sleep 8; : vitest"; within 10 '[ -e "$t/started" ]'
check "a check is told the kind and session of the one that just started" "$(told --check true)" \
  "heavy-run: waiting. An earlier check goes first: test run (vitest) of engineer: queue
heavy-run: gave up waiting. An earlier check goes first: test run (vitest) of engineer: queue"
stop_waiter $waiter

[ $fails = 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
