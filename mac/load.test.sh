#!/bin/bash
# load.test.sh: load.sh's verdict on macOS, and what its line says of Docker's VM, with the VM's reading fixed.
here=$(dirname "$0"); fails=0
check() { # name, macOS verdict, VM reading (total kB, available kB, uptime s, last kill s or none), expected line start, expected text
  local out; out=$(LOAD_MAC_VERDICT=$2 LOAD_DOCKER_VM="printf '%s\n' $3" bash "$here/load.sh" --top 0)
  if [[ $out == "$4"* && $out == *"$5"* ]]; then echo "ok   $1"; else echo "FAIL $1: $out"; fails=$((fails + 1)); fi
}
check "a VM with room shows its free memory" OK "8110568 4000000 9000 none" "OK:" "Docker VM 3.8 of 7.7 GB free"
check "a VM short of memory leaves an OK Mac OK" OK "8110568 1400000 9000 none" "OK:" "Docker VM 1.3 of 7.7 GB free"
check "an out-of-memory kill five minutes ago leaves an OK Mac OK, and shows" OK "8110568 4000000 9000 8700" "OK:" "free, its last out-of-memory kill 5 min ago"
check "a VM under 0.5 GB free is marked over its limit, and leaves the Mac's verdict" OK "8110568 524287 9000 8900" "OK:" "0.5 of 7.7 GB free, OVER its limit, its last out-of-memory kill 1 min ago"
out=$(LOAD_MAC_VERDICT=OK LOAD_DOCKER_VM="printf '%s\n' 8110568 524288 9000 none" bash "$here/load.sh" --top 0)
if [[ $out == *"0.5 of 7.7 GB free" ]]; then echo "ok   a VM with 0.5 GB free is not marked"; else echo "FAIL a VM with 0.5 GB free is not marked: $out"; fails=$((fails + 1)); fi
out=$(LOAD_DOCKER_VM="printf '%s\n' 8110568 4000000 9000 none; exit 7" bash "$here/load.sh" --docker-vm); status=$?
if [[ $out == "8110568 4000000 9000 none "* && $status == 7 ]]; then echo "ok   --docker-vm gives the VM's reading alone, with the read's own exit status"; else echo "FAIL --docker-vm: exit $status: $out"; fails=$((fails + 1)); fi
check "a VM it cannot read changes nothing" OK "" "OK:" "Docker VM unread"

# --until-over, on a set list of readings: OVER, FULL and OK are made through the share of the CPU busy, and VM is an OK Mac
# whose Docker VM is over its limit. The stand-ins take away the minute between readings and the three seconds of each.
stubs=$(mktemp -d); trap 'rm -r "$stubs"' EXIT
echo 'echo "$1" >> "$STUBS/slept"' > "$stubs/sleep"
# shellcheck disable=SC2016
echo 'v=$(sed -n "$(wc -l < "$STUBS/reads" | tr -d " ")p" "$STUBS/verdicts")' > "$stubs/reading"
# shellcheck disable=SC2016
echo 'echo read >> "$STUBS/reads"; . "$STUBS/reading"; case "$v" in OVER) b=95;; FULL) b=60;; *) b=5;; esac
printf "h\nh\nh\n%s 0 0\n" $b' > "$stubs/iostat"
# shellcheck disable=SC2016
echo 'case "$*" in "-o ppid= -p "*) echo "$STUB_PARENT";; *) exec /bin/ps "$@";; esac' > "$stubs/ps"
# shellcheck disable=SC2016
echo '. "$STUBS/reading"; [ "$v" = VM ] && free=400000 || free=4000000; printf "%s\n" 8110568 $free 9000 none' > "$stubs/vm"
# shellcheck disable=SC2016
echo 'case "$*" in "-n hw.ncpu") echo 8;; *) exec /usr/sbin/sysctl "$@";; esac' > "$stubs/sysctl"
echo 'echo "Swapins: 5."' > "$stubs/vm_stat"
echo 'echo "System-wide memory free percentage: 50%"' > "$stubs/memory_pressure"
chmod +x "$stubs"/*
watch() { # name, readings, expected count of readings, exit status, line start, [parent pid], [macOS verdict]
  local out status reads
  printf '%s\n' $2 > "$stubs/verdicts"; : > "$stubs/reads"; : > "$stubs/slept"
  out=$(STUBS=$stubs STUB_PARENT=${6:-500} PATH=$stubs:$PATH LOAD_MAC_VERDICT=${7:-} LOAD_DOCKER_VM="$stubs/vm" \
    "$here/time-limit.sh" 60 bash "$here/load.sh" --until-over 2>&1); status=$?
  reads=$(wc -l < "$stubs/reads" | tr -d ' ')
  if [[ $reads == "$3" && $status == "$4" && $out == "$5"* ]]; then echo "ok   $1"
  else echo "FAIL $1: $reads readings, exit $status: $out"; fails=$((fails + 1)); fi
}
watch "the watch returns at the third reading in a row with Docker's VM over its limit, on an OK Mac" "VM VM VM VM" 3 0 "OK:"
full9="FULL FULL FULL FULL FULL FULL FULL FULL FULL"
watch "the watch returns at the third OVER in a row" "OVER OVER OVER OVER" 3 0 "OVER:"
if [[ $(sort -u "$stubs/slept") == 60 ]]; then echo "ok   the watch reads once a minute"; else echo "FAIL the watch reads once a minute: $(sort -u "$stubs/slept")"; fails=$((fails + 1)); fi
watch "an OK reading starts the count of OVER again" "OVER OVER OK OVER OVER OVER" 6 0 "OVER:"
watch "a FULL reading starts the count of OVER again" "OVER OVER FULL OVER OVER OVER" 6 0 "OVER:"
watch "FULL readings alone never end the watch" "$full9 $full9 FULL FULL OVER OVER OVER" 23 0 "OVER:"
watch "a reading with no verdict ends the watch as failed" "OK" 1 1 "load.sh gave no verdict: BROKEN:" 500 BROKEN
watch "the watch ends once what started it is gone" "OVER OVER OVER" 0 1 "" 1

# macOS's CPU verdict, on a set core count and share busy, with paging and memory fixed at no load.
cpu=$stubs/cpu; mkdir "$cpu"
# shellcheck disable=SC2016
echo 'case "$*" in "-n hw.ncpu") echo "$STUB_CORES";; *) exec /usr/sbin/sysctl "$@";; esac' > "$cpu/sysctl"
# shellcheck disable=SC2016
echo 'printf "h\nh\nh\n"; for i in 1 2 3 4; do echo "$STUB_BUSY 0 0"; done' > "$cpu/iostat"
echo 'echo "Swapins: 5."' > "$cpu/vm_stat"
echo 'echo "System-wide memory free percentage: 50%"' > "$cpu/memory_pressure"
chmod +x "$cpu"/*
cpu() { # name, cores, busy percent, expected line start
  local out; out=$(STUB_CORES=$2 STUB_BUSY=$3 PATH=$cpu:$PATH LOAD_DOCKER_VM=true bash "$here/load.sh" --top 0 | head -1)
  if [[ $out == "$4"* ]]; then echo "ok   $1"; else echo "FAIL $1: $out"; fails=$((fails + 1)); fi
}
cpu "8 cores with four free and five points to grow read OK" 8 44 OK:
cpu "8 cores read FULL once four cores and five points are not free" 8 45 FULL:
cpu "10 cores with four free and five points to grow read OK" 10 54 OK:
cpu "10 cores read FULL once four cores and five points are not free" 10 55 FULL:
cpu "95 percent busy reads OVER" 10 95 OVER:
exit $((fails > 0))
