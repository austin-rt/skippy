#!/bin/bash
# budget.sh [--except <session id>]
# Whether this Mac's session memory budget has room for one more engineer, as one line: "ROOM: ..." or "NO ROOM: ...".
# --except leaves out a session that the new one replaces, as a reopen of a running session does.
# A session starts light and grows as it works, so each engineer on this Mac's roster counts at its footprint or
# ENGINEER_MB, whichever is larger, and every other Claude session counts at its footprint. A footprint is the resident
# memory of the session's process tree, leaving out what runs under heavy-run.sh or phone-run.sh, which heavy-run.sh
# budgets on its own. Another engineer fits while the total plus ENGINEER_MB stays within the Mac's budget.
# BUDGET_MAC, BUDGET_MB (the Mac's budget), BUDGET_ROSTER, BUDGET_SESSIONS and BUDGET_PS (a `ps -axo pid=,ppid=,rss=,command=`
# listing) are for the tests.
set -u
except=""; [ "${1:-}" = --except ] && except=${2:-}
roster=${BUDGET_ROSTER:-~/.claude/team-roster/roster.json}
sessions=${BUDGET_SESSIONS:-~/.claude/sessions}
mac=pro; hostname | grep -qi air && mac=air
mac=${BUDGET_MAC:-$mac}
# First values, from the readings of 2026-12-22: an engineer's session tree used 0.2 to 1.8 GB.
# The small Mac's budget is the smaller, leaving room for the developer's own apps and calls.
engineer_mb=2048
case "$mac" in air) budget_mb=12288;; *) budget_mb=18432;; esac
budget_mb=${BUDGET_MB:-$budget_mb}

snap=$(mktemp); trap 'rm -f "$snap"' EXIT
if [ -n "${BUDGET_PS:-}" ]; then cat "$BUDGET_PS" > "$snap"; else ps -axo pid=,ppid=,rss=,command= > "$snap"; fi
engineers=$(jq -r '.engineers[]?.sessionId // empty' "$roster" 2>/dev/null)
total=0; n=0
for f in "$sessions"/*.json; do
  [ -f "$f" ] || continue
  p=$(jq -r '.pid // empty' "$f"); sid=$(jq -r '.sessionId // empty' "$f")
  [ -n "$except" ] && [ "$sid" = "$except" ] && continue
  [ -n "$p" ] && awk -v p="$p" '$1 == p {found = 1} END {exit !found}' "$snap" || continue
  mb=$(awk -v root="$p" '
    {pp[$1] = $2; r[$1] = $3; if ($0 ~ /heavy-run\.sh|phone-run\.sh|phone_run\.py/) cut[$1] = 1}
    END {for (q in r) {x = q; while (x != "" && x != root && x != 1 && x != 0 && !(x in cut)) x = pp[x]
                       if (x == root) s += r[q]}
         printf "%d", s / 1024}' "$snap")
  if [ -n "$sid" ] && grep -qxF "$sid" <<<"$engineers"; then
    n=$((n + 1)); [ "$mb" -lt "$engineer_mb" ] && mb=$engineer_mb
  fi
  total=$((total + mb))
done
gb() { awk -v m="$1" 'BEGIN {printf "%.1f", m / 1024}'; }
line="sessions hold $(gb "$total") of the $mac's $(gb "$budget_mb") GB, with $n engineers counted at $(gb "$engineer_mb") GB or more each, and another engineer takes $(gb "$engineer_mb") GB"
if [ $((total + engineer_mb)) -le "$budget_mb" ]; then echo "ROOM: $line"; else echo "NO ROOM: $line"; fi
