#!/bin/bash
# Tests for heavy-run.sh: bash heavy-run.test.sh. Each case runs the script with a fake load check and a fake list of
# running stacks, in a temp folder. HEAVY_WAIT is 0, so a wait that never ends gives up at once with exit 3.
here=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
fails=0
export HEAVY_LOCK=$t/lock HEAVY_HELD=$t/held HEAVY_LOAD=$t/load.sh HEAVY_STACKS=$t/stacks HEAVY_WAIT=0
load() { printf '#!/bin/bash\necho "%s: test"\n' "$1" > "$t/load.sh"; }
reset() { rm -rf "$t/lock" "$t/held" "$t/held.since" "$t/held.devices"; : > "$t/stacks"; load OK; }
# A live pid that is not this shell, standing in for another session.
sleep 300 & other=$!; trap 'kill $other 2>/dev/null; rm -rf "$t"' EXIT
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

reset; mkdir -p "$t/bin"; printf '#!/bin/bash\necho 1\n' > "$t/bin/adb"; chmod +x "$t/bin/adb"
check "an emulator launch returns once it boots and is recorded against its session" \
  "$(PATH="$t/bin:$PATH" HEAVY_BOOT_WAIT=5 run $$ "echo 'emulator emulator-5554' >> $t/stacks; : emulator -avd test_pixel"; cat "$t/held/$$")" "0emulator emulator-5554"
check "the lock is free while the emulator runs" "$([ -d "$t/lock" ] && echo held || echo free)" free

reset; mkdir -p "$t/sdk/platform-tools"; printf '#!/bin/bash\necho 1\n' > "$t/sdk/platform-tools/adb"; chmod +x "$t/sdk/platform-tools/adb"
check "a boot is seen through the SDK's adb when adb is not on the PATH" \
  "$(PATH=/usr/bin:/bin:/usr/sbin:/sbin ANDROID_HOME=$t/sdk HEAVY_BOOT_WAIT=5 run $$ "echo 'emulator emulator-5554' >> $t/stacks; : emulator -avd test_pixel")" 0

reset; rm -f "$t/stop" "$t/out"
HEAVY_SESSION=$$ PATH="$t/bin:$PATH" HEAVY_BOOT_WAIT=5 bash "$here/heavy-run.sh" \
  "echo 'emulator emulator-5554' >> $t/stacks; : emulator -avd test_pixel; until [ -e $t/stop ]; do sleep 0.1; done; exit 7" \
  > "$t/out" 2>&1 & launch=$!
until grep -q booted "$t/out" 2>/dev/null; do sleep 0.1; done
check "a booted emulator frees the slot while its launch keeps running" \
  "$([ -d "$t/lock" ] && echo held || echo free) $(ps -p $launch >/dev/null && echo running || echo ended)" "free running"
touch "$t/stop"; wait $launch
check "the launch ends with the emulator's own status once it exits" "$?" 7

reset; PATH="$t/bin:$PATH" HEAVY_BOOT_WAIT=1 run $$ ": emulator -avd test_pixel; sleep 30$$" >/dev/null
check "an emulator that never boots is ended with its launch" "$(pgrep -f "sleep 30$$" || echo gone)" gone

reset; mkdir -p "$t/held.devices"; echo 100 > "$t/held.devices/emulator_emulator-5554"
PATH="$t/bin:$PATH" HEAVY_BOOT_WAIT=5 run $$ "echo 'emulator emulator-5554' >> $t/stacks; : emulator -avd test_pixel" >/dev/null
check "an emulator booted under the name of one taken down earlier counts its time from the new boot" \
  "$([ "$(cat "$t/held.devices/emulator_emulator-5554")" -gt 100 ] && echo new || echo old)" new

reset; echo "emulator emulator-5554" > "$t/stacks"; mkdir -p "$t/held"; echo "emulator emulator-5554" > "$t/held/$other"
check "another session's emu kill is refused while the emulator is held" "$(run $$ "adb -s emulator-5554 emu kill")" 4

reset; mkdir -p "$t/bin"; printf '#!/bin/bash\necho 0\n' > "$t/bin/adb"; chmod +x "$t/bin/adb"
check "an emulator that never boots fails the launch" "$(PATH="$t/bin:$PATH" HEAVY_BOOT_WAIT=1 run $$ ": emulator -avd test_pixel")" 1

sleep 300 & third=$!; trap 'kill $other $third 2>/dev/null; rm -rf "$t"' EXIT
hold() { mkdir -p "$t/held" "$t/held.since"; echo "$2" >> "$t/held/$1"; echo "$3" > "$t/held.since/$1"; echo "$2" >> "$t/stacks"; }

reset; rm -rf "$t/held.since"; hold $other "simulator A" 100; hold $$ "simulator B" 200; load FULL
check "a holder that is not the oldest waits on the load like everyone" "$(run $$ "true")" 3

reset; rm -rf "$t/held.since"; hold $$ "simulator A" 100; hold $other "simulator B" 200; load FULL
check "the oldest holder runs on a full Mac" "$(run $$ "true")" 0

# Stand-ins for taking a device down: each removes the device from the list of running stacks.
mkdir -p "$t/down"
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

# A run on a device, found through the real process list: ids no real device has, so only a run on every simulator, such
# as an xcodebuild aimed at one by name, matches them.
# A flow run is node (Playwright), and the stand-in is too: ps shows no environment for some of the system's own
# programs, such as sleep and bash.
sim=HEAVYTEST-$$-SIM; sim2=HEAVYTEST-$$-SIM2
past() { mkdir -p "$t/held.devices"; echo "$2" > "$t/held.devices/simulator_$1"; }
up() { grep -cxF "simulator $1" "$t/stacks"; }
reset; hold $other "simulator $sim" 100; past $sim 100
IOS_DEVICE=$sim node -e 'setTimeout(() => {}, 300000)' & user=$!
out=$(HEAVY_SESSION=$$ PATH="$t/down:$PATH" bash "$here/heavy-run.sh" ": xcrun simctl boot C" 2>&1; echo "exit $?")
check "a device a run names in its environment is not taken down, however long it has been up" "$(tail -1 <<<"$out") $(up $sim)" "exit 3 1"
check "the waiting device says what uses the one past the limit" \
  "$(grep -c "^heavy-run: waiting\..*simulator $sim is past the 60-minute device limit, and stays up while pid $user (node) uses it" <<<"$out")" 1
kill $user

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
(exec -a xcodebuild perl -e 'sleep 300' -- test -destination 'platform=iOS Simulator,name=iPhone 17') & user=$!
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
sleep 300 & queued=$!; trap 'kill $other $third $queued 2>/dev/null; rm -rf "$t"' EXIT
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

[ $fails = 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
