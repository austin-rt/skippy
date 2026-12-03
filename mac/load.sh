#!/bin/bash
# load.sh [--top N]
# Prints the Mac's load and a verdict: OK (room for more work), FULL (start nothing new), or OVER (bring it down).
# Then the N heaviest sessions (default 5) by memory footprint, resident plus compressed, of their whole
# process tree, and the heaviest processes by CPU. Read-only.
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
# shortcut: first thresholds, set from one evening's readings (47-87% busy, about 60 swap-ins a second); revisit
# once a week of verdicts shows whether they pause work too early or too late.
verdict=OK
[ "$busy" -ge 80 ] && verdict=FULL
[ "$swap_rate" -ge 1000 ] && verdict=FULL
[ "${free_pct:-100}" -lt 20 ] && verdict=FULL
[ "$busy" -ge 95 ] && verdict=OVER
[ "$swap_rate" -ge 4000 ] && verdict=OVER
[ "${free_pct:-100}" -lt 10 ] && verdict=OVER
[ "$level" -ge 4 ] && verdict=OVER

echo "$verdict: CPU ${busy}% busy, ${free_pct:-?}% memory free (pressure $pressure), ${swap_rate} swap-ins/s, swap ${swap_gb} GB, load $load1 on $cores cores, ${ram_gb} GB RAM"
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
