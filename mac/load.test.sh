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
exit $((fails > 0))
