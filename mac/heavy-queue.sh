#!/bin/bash
# heavy-queue.sh
# The record of the Mac's heavy slots and who waits for them.
#   heavy-queue.sh show                                  prints {slots: [{slot, session, what, since}], queue: [...],
#                                                        running: {what, pid} | null} with running read from heavy-run's lock.
#                                                        After the entries put in by hand, queue lists each run waiting in
#                                                        heavy-run.sh, or at a docker call for memory in Docker's VM
#                                                        (shims/docker), earliest first: {session, what, waited_minutes,
#                                                        holds, at}, where holds is the verdict that run last acted on
#                                                        and what is its kind and session, never its command
#   heavy-queue.sh go SLOT SESSION WHAT                  gives SLOT to SESSION and takes SESSION out of the queue; exit 5
#                                                        when another session holds SLOT, 3 when the load rules refuse
#   heavy-queue.sh done SLOT                             frees SLOT
#   heavy-queue.sh add SESSION WHAT [MINUTES] [NOTE]     puts SESSION in the queue, or replaces its entry
#   heavy-queue.sh move SESSION POSITION                 moves SESSION to POSITION in the queue, 1 first
#   heavy-queue.sh remove SESSION                        takes SESSION out of the queue
# A slot is named for what it holds: "heavy 1", "heavy 2", "browser", "ios", "android".
# The settings' heavyQueue names the record's file, ~/.cache/heavy-queue.json when it names none.
# HEAVY_QUEUE, HEAVY_LOCK and HEAVY_SESSIONS are for tests.
q=${HEAVY_QUEUE:-$(jq -r '.heavyQueue // empty' "${SKIPPY_CONFIG:-$HOME/.claude/skippy.json}" 2>/dev/null)}
q=${q:-~/.cache/heavy-queue.json} q=${q/#\~/$HOME}
lock=${HEAVY_LOCK:-~/.cache/heavy-run.lock}
sessions=${HEAVY_SESSIONS:-~/.claude/sessions}
[ -s "$q" ] || { mkdir -p "$(dirname "$q")"; echo '{"slots":[],"queue":[]}' >"$q"; }
now=$(($(date +%s) * 1000))
write() { jq "$@" "$q" >"$q.tmp" && mv "$q.tmp" "$q"; }
cmd=$1; shift
case "$cmd" in
  show)
    running=null
    if [ -d "$lock" ]; then
      pid=$(cat "$lock/pid" 2>/dev/null)
      running=$(jq -n --arg w "$(cat "$lock/what" 2>/dev/null)" --arg p "$pid" '{what: $w, pid: $p}')
    fi
    # A ticket is <arrival time>.<waiter pid> (heavy-run.sh, enqueue). One whose waiter died is left for heavy-run.sh to clear.
    waiters=$(for f in "$lock.waiting"/* "$lock.check.waiting"/* "$lock.docker/waiting"/*; do
      ticket=$(cat "$f" 2>/dev/null); [ -n "$ticket" ] || continue
      { read -r s _; read -r what; IFS= read -r start; read -r holds; } <<<"$ticket"
      p=${f##*.}; [ "$(LC_ALL=C TZ=UTC ps -o lstart= -p "$p" 2>/dev/null)" = "$start" ] || continue
      at=${f##*/}; at=${at%%.*}
      name=$(jq -r '.name // empty' "$sessions/$s.json" 2>/dev/null)
      # A run started over SSH from the other Mac has no session here. heavy-run.sh (label) gives the id it works for, and
      # shims/docker its folder, ~/.cache/claude-sessions/<session id>/.
      [ -z "$name" ] && [[ $what =~ (claude-sessions/|"of session ")([0-9a-f-]{36}) ]] && name="session ${BASH_REMATCH[2]}"
      jq -n --arg n "${name:-pid $s}" --arg w "$what" --arg h "$holds" --argjson at "$at" --argjson now "$now" \
        '{session: $n, what: $w, waited_minutes: (($now / 1000 - $at) / 60 | floor), holds: $h, at: ($at * 1000)}'
    done | jq -s 'sort_by(.at)')
    jq --argjson r "$running" --argjson w "$waiters" '. + {queue: (.queue + $w), running: $r}' "$q" ;;
  go)
    [ $# -ge 3 ] || { echo "usage: heavy-queue.sh go SLOT SESSION WHAT" >&2; exit 2; }
    holder=$(jq -r --arg s "$1" '[.slots[] | select(.slot == $s) | .session][0] // empty' "$q")
    if [ -n "$holder" ] && [ "$holder" != "$2" ]; then
      echo "not given: $1 is held by $holder; free it with done first" >&2; exit 5
    fi
    # A second slot is given only while load.sh reads OK, which judges CPU busy and paging as well as memory, so a
    # device that fills the CPU keeps further slots shut by its own load.
    held=$(jq -r --arg s "$1" '[.slots[] | select(.slot != $s)] | map("\(.slot) \(.what)") | join("\n")' "$q")
    if [ -n "$held" ]; then
      verdict=$(bash "$(dirname "$(realpath "$0")")/load.sh" --top 0 | head -1)
      [[ "$verdict" == OK:* ]] || { echo "not given: a second slot needs the load check at OK: $verdict" >&2; exit 3; }
    fi
    write --arg s "$1" --arg n "$2" --arg w "$3" --argjson at "$now" '
      .slots = ([.slots[] | select(.slot != $s)] + [{slot: $s, session: $n, what: $w, since: $at}])
      | .queue = [.queue[] | select(.session != $n)]' ;;
  done)
    [ $# -ge 1 ] || { echo "usage: heavy-queue.sh done SLOT" >&2; exit 2; }
    write --arg s "$1" '.slots = [.slots[] | select(.slot != $s)]' ;;
  add)
    [ $# -ge 2 ] || { echo "usage: heavy-queue.sh add SESSION WHAT [MINUTES] [NOTE]" >&2; exit 2; }
    write --arg n "$1" --arg w "$2" --arg m "${3:-}" --arg note "${4:-}" --argjson at "$now" '
      ([.queue[] | .session] | index($n)) as $i
      | {session: $n, what: $w, minutes: ($m | tonumber? // null), note: $note, at: $at} as $e
      | if $i == null then .queue += [$e] else .queue[$i] = $e end' ;;
  move)
    [ $# -ge 2 ] || { echo "usage: heavy-queue.sh move SESSION POSITION" >&2; exit 2; }
    write --arg n "$1" --argjson p "$2" '
      ([.queue[] | select(.session == $n)]) as $e
      | [.queue[] | select(.session != $n)] as $rest
      | .queue = ($rest[0:($p - 1)] + $e + $rest[($p - 1):])' ;;
  remove)
    [ $# -ge 1 ] || { echo "usage: heavy-queue.sh remove SESSION" >&2; exit 2; }
    write --arg n "$1" '.queue = [.queue[] | select(.session != $n)]' ;;
  *) echo "usage: heavy-queue.sh show | go SLOT SESSION WHAT | done SLOT | add SESSION WHAT [MINUTES] [NOTE] | move SESSION POSITION | remove SESSION" >&2; exit 2 ;;
esac
