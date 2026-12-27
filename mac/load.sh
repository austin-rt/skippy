#!/bin/bash
# load.sh [--top N | --until-over | --docker-vm]
# Prints the Mac's load and a verdict: OK (room for more work), FULL (at its limit and still working efficiently: no
# new work starts, in a new session or a running one, and what runs carries on), or OVER (past the point where work
# slows: no new work starts, and the load is brought back down), judged on macOS alone. The line also gives the free memory of
# Docker's VM and its last out-of-memory kill, and marks a VM under 0.5 GB "OVER its limit". Only what runs in that VM waits
# on it (shims/docker).
# Then the N heaviest sessions (default 5) by memory footprint, resident plus compressed, of their whole
# process tree, and the heaviest processes by CPU. Read-only.
# --docker-vm prints the VM's reading alone (vm_read, below) and exits with the read's status, 124 when the VM did not answer.
# --until-over reads it once a minute and returns, with the last reading, after three in a row that read OVER or mark the VM so. The lead keeps one
# running for each Mac, and its end is what has the lead bring the load down . It exits 1 on a reading with no verdict, and once what started it is gone,
# so a dropped SSH connection leaves none behind.
if [ "${1:-}" = "--until-over" ]; then
  over=0
  while [ "$(ps -o ppid= -p $$ | tr -d ' ')" != 1 ]; do
    reading=$(bash "$0")
    case "$reading" in
      OVER:* | *"OVER its limit"*) over=$((over + 1));;
      FULL:* | OK:*) over=0;;
      *) echo "load.sh gave no verdict: $reading"; exit 1;;
    esac
    if [ "$over" -ge 3 ]; then echo "$reading"; exit 0; fi
    sleep 60
  done
  exit 1
fi
# Docker runs in colima's VM, whose memory macOS's figures do not show: a VM short of it kills processes in every
# session's stack while the Mac reads OK. Its MemTotal, MemAvailable (kB), uptime and last out-of-memory kill (s since
# boot, or none) are read from inside it. LOAD_DOCKER_VM replaces the read in tests.
vm_read() {
  [ -n "${LOAD_DOCKER_VM:-}" ] && { eval "$LOAD_DOCKER_VM"; return; }
  PATH=/opt/homebrew/bin:/usr/local/bin:$PATH "$(dirname "$0")/time-limit.sh" 10 colima ssh -- sh -c \
    "awk '/^(MemTotal|MemAvailable):/{print \$2}' /proc/meminfo; cut -d' ' -f1 /proc/uptime; sudo dmesg | awk '/Killed process/{match(\$0, /[0-9]+[.][0-9]+/); t=substr(\$0, RSTART, RLENGTH)} END{print (t == \"\" ? \"none\" : t)}'" 2>/dev/null </dev/null
}
if [ "${1:-}" = "--docker-vm" ]; then (vm_read) | tr '\n' ' '; exit "${PIPESTATUS[0]}"; fi
n=5; [ "${1:-}" = "--top" ] && n=$2
cores=$(sysctl -n hw.ncpu)
ram_gb=$(( $(sysctl -n hw.memsize) / 1073741824 ))
level=$(sysctl -n kern.memorystatus_vm_pressure_level)   # 1 normal, 2 warn, 4 critical
load1=$(sysctl -n vm.loadavg | awk '{print $2}')
swap_gb=$(sysctl -n vm.swapusage | awk '{gsub("M","",$6); printf "%.1f", $6/1024}')
case "$level" in 1) pressure=normal;; 2) pressure=warn;; 4) pressure=critical;; *) pressure="level $level";; esac

free_pct=$(memory_pressure 2>/dev/null | awk -F': ' '/free percentage/{gsub("%","",$2); print $2+0}')
# CPU is judged by the share busy over three seconds, and paging by pages swapped in per second over the same three.
# The load average also counts threads waiting on paging and disk, so with swap in use it reads high while cores sit
# idle; it is printed, not judged.
swapins() { vm_stat | awk '/Swapins/{gsub("\\.","",$2); print $2}'; }
s0=$(swapins)
busy=$(iostat -c 4 -w 1 -n 0 | awk 'NR > 3 {b += $1 + $2; n++} END {printf "%d", n ? b / n : 0}')
swap_rate=$(( ($(swapins) - s0) / 3 ))
# CPU reads FULL while it still has room for one more check run, which takes four cores (VITEST_MAX_WORKERS in
# settings.json), and five points to grow: on both Macs the same test run took 30 to 60 percent longer once it started
# past that point. The swap and memory figures are first values from one evening's readings.
full_cpu=$((100 - 400 / cores - 5))
verdict=OK
[ "$busy" -ge "$full_cpu" ] && verdict=FULL
[ "$swap_rate" -ge 1000 ] && verdict=FULL
[ "${free_pct:-100}" -lt 20 ] && verdict=FULL
[ "$busy" -ge 95 ] && verdict=OVER
[ "$swap_rate" -ge 4000 ] && verdict=OVER
[ "${free_pct:-100}" -lt 10 ] && verdict=OVER
[ "$level" -ge 4 ] && verdict=OVER
verdict=${LOAD_MAC_VERDICT:-$verdict}  # tests fix the verdict to read the VM's part of the line alone

read -r vm_total vm_avail vm_up vm_kill <<<"$( (vm_read) | tr '\n' ' ')"
docker_vm="Docker VM unread"
if [[ ${vm_avail:-} =~ ^[0-9]+$ && ${vm_total:-} =~ ^[0-9]+$ ]]; then
  kill_min=""
  [[ $vm_kill =~ ^[0-9.]+$ && $vm_up =~ ^[0-9.]+$ ]] && kill_min=$(awk -v u="$vm_up" -v k="$vm_kill" 'BEGIN{printf "%d", (u - k) / 60}')
  docker_vm=$(awk -v a="$vm_avail" -v t="$vm_total" 'BEGIN{printf "Docker VM %.1f of %.1f GB free", a / 1048576, t / 1048576}')
  [ "$vm_avail" -lt 524288 ] && docker_vm+=", OVER its limit"
  docker_vm+=${kill_min:+, its last out-of-memory kill $kill_min min ago}
fi

echo "$verdict: CPU ${busy}% busy, ${free_pct:-?}% memory free (pressure $pressure), ${swap_rate} swap-ins/s, swap ${swap_gb} GB, load $load1 on $cores cores, ${ram_gb} GB RAM, $docker_vm"
[ "$n" = 0 ] && exit 0

# ps, not top: top asks sysmond for every process, and frequent checks kept sysmond busy. Resident memory only.
snap=$(mktemp); trap 'rm -f "$snap"' EXIT
ps -axo pid=,ppid=,rss= > "$snap"
echo "Heaviest sessions:"
for f in ~/.claude/sessions/*.json; do
  p=$(jq -r .pid "$f"); ps -p "$p" >/dev/null 2>&1 || continue
  t=$(awk -v root="$p" '{pp[$1]=$2; r[$1]=$3} END{for (q in r) {x=q; while (x != "" && x != root && x != 1 && x != 0) x=pp[x]; if (x == root) s+=r[q]} printf "%d", s/1024}' "$snap")
  printf "  %6d MB  %-8s %s\n" "$t" "$(jq -r '.status // "-"' "$f")" "$(jq -r '.name // "-"' "$f")"
done | sort -n -r | head -"$n"
# Each CPU line names the session whose process tree holds it, or "outside" for a process no session started.
roots=$(mktemp); trap 'rm -f "$snap" "$roots"' EXIT
for f in ~/.claude/sessions/*.json; do jq -r '"\(.pid) \(.name // "-")"' "$f"; done > "$roots"
echo "Heaviest by CPU:"
ps -axo %cpu=,pid=,comm= | sort -n -r | head -"$n" | awk -v roots="$roots" -v snap="$snap" '
  BEGIN { while ((getline l < snap) > 0) { split(l, a, " "); pp[a[1]] = a[2] }
          while ((getline l < roots) > 0) { j = index(l, " "); if (j) name[substr(l, 1, j - 1)] = substr(l, j + 1) } }
  { x = $2; owner = "outside"; while (x != "" && x != 1 && x != 0) { if (x in name) { owner = name[x]; break } x = pp[x] }
    printf "  %5.1f%%  %-6s %-26s %s\n", $1, $2, substr(owner, 1, 26), $3 }'
