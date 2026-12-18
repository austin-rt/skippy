#!/bin/bash
# load.test.sh: load.sh's Docker VM verdict, with the VM's reading and macOS's verdict fixed.
here=$(dirname "$0"); fails=0
check() { # name, macOS verdict, VM reading (total kB, available kB, uptime s, last kill s or none), expected line start, expected text
  local out; out=$(LOAD_MAC_VERDICT=$2 LOAD_DOCKER_VM="printf '%s\n' $3" bash "$here/load.sh" --top 0)
  if [[ $out == "$4"* && $out == *"$5"* ]]; then echo "ok   $1"; else echo "FAIL $1: $out"; fails=$((fails + 1)); fi
}
check "a VM with room leaves an OK Mac OK" OK "8110568 4000000 9000 none" "OK:" "Docker VM 3.8 of 7.7 GB free"
check "a VM under 1.5 GB free makes an OK Mac FULL" OK "8110568 1400000 9000 none" "FULL:" "Docker VM 1.3 of 7.7 GB free"
check "a VM with 1.5 GB free leaves an OK Mac OK" OK "8110568 1572864 9000 none" "OK:" "1.5 of 7.7 GB free"
check "an out-of-memory kill under 15 minutes ago makes an OK Mac FULL" OK "8110568 4000000 9000 8401" "FULL:" "its last out-of-memory kill 9 min ago"
check "a kill 15 minutes ago leaves an OK Mac OK" OK "8110568 4000000 9000 8100" "OK:" "kill 15 min ago"
check "a VM under 0.5 GB free makes any Mac OVER" FULL "8110568 400000 9000 none" "OVER:" "0.4 of 7.7 GB free"
check "a short VM never lowers an OVER Mac" OVER "8110568 1400000 9000 8900" "OVER:" "1 min ago"
check "a VM it cannot read changes nothing" OK "" "OK:" "Docker VM unread"

# --until-over, on a set list of readings, each verdict made through the VM's free memory. The stand-ins take away the
# minute between readings and the three seconds of each.
stubs=$(mktemp -d); trap 'rm -r "$stubs"' EXIT
echo 'echo "$1" >> "$STUBS/slept"' > "$stubs/sleep"
echo 'true' > "$stubs/iostat"
# shellcheck disable=SC2016
echo 'case "$*" in "-o ppid= -p "*) echo "$STUB_PARENT";; *) exec /bin/ps "$@";; esac' > "$stubs/ps"
# shellcheck disable=SC2016
echo 'echo read >> "$STUBS/reads"; v=$(sed -n "$(wc -l < "$STUBS/reads" | tr -d " ")p" "$STUBS/verdicts")
case "$v" in OVER) free=400000;; FULL) free=1400000;; *) free=4000000;; esac; printf "%s\n" 8110568 $free 9000 none' > "$stubs/vm"
chmod +x "$stubs"/*
watch() { # name, readings, expected count of readings, exit status, line start, [parent pid], [macOS verdict]
  local out status reads
  printf '%s\n' $2 > "$stubs/verdicts"; : > "$stubs/reads"; : > "$stubs/slept"
  out=$(STUBS=$stubs STUB_PARENT=${6:-500} PATH=$stubs:$PATH LOAD_MAC_VERDICT=${7:-OK} LOAD_DOCKER_VM="$stubs/vm" \
    "$here/time-limit.sh" 60 bash "$here/load.sh" --until-over 2>&1); status=$?
  reads=$(wc -l < "$stubs/reads" | tr -d ' ')
  if [[ $reads == "$3" && $status == "$4" && $out == "$5"* ]]; then echo "ok   $1"
  else echo "FAIL $1: $reads readings, exit $status: $out"; fails=$((fails + 1)); fi
}
full9="FULL FULL FULL FULL FULL FULL FULL FULL FULL"
watch "the watch returns at the third OVER in a row" "OVER OVER OVER OVER" 3 0 "OVER:"
if [[ $(sort -u "$stubs/slept") == 60 ]]; then echo "ok   the watch reads once a minute"; else echo "FAIL the watch reads once a minute: $(sort -u "$stubs/slept")"; fails=$((fails + 1)); fi
watch "an OK reading starts the count of OVER again" "OVER OVER OK OVER OVER OVER" 6 0 "OVER:"
watch "a FULL reading starts the count of OVER again" "OVER OVER FULL OVER OVER OVER" 6 0 "OVER:"
watch "the watch returns at the tenth FULL in a row" "$full9 FULL FULL" 10 0 "FULL:"
watch "an OVER reading counts toward the ten" "OVER $full9 FULL" 10 0 "FULL:"
watch "an OK reading starts the count of ten again" "$full9 OK FULL OVER OVER OVER" 14 0 "OVER:"
watch "a reading with no verdict ends the watch as failed" "OK" 1 1 "load.sh gave no verdict: BROKEN:" 500 BROKEN
watch "the watch ends once what started it is gone" "OVER OVER OVER" 0 1 "" 1
exit $((fails > 0))
