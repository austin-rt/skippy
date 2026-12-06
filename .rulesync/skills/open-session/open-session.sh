#!/bin/bash
# open-session.sh <this | session id> [--to <folder>] [--fork-before <prompt uuid>]
#   Prints the terminal command that opens the session with permissions skipped, and copies it to the
#   clipboard. --to or --fork-before first makes a copy under a new session id: --to files it under that
#   folder, --fork-before cuts it off just before that prompt. The original is never changed.
# open-session.sh --list [count]          the newest sessions: id, last write, folder, title, first prompt
# open-session.sh --prompts <this | id>   the session's prompts in order: uuid, time, text
set -u

resolve() { # this | id -> session id
  if [ "$1" = this ]; then
    # Walk up from the script's shell to the claude process that ran it.
    local p=$PPID s
    while [ -n "$p" ] && [ "$p" -gt 1 ]; do
      s=$(jq -r 'select(.pid == '"$p"') | .sessionId' ~/.claude/sessions/*.json 2>/dev/null | head -1)
      [ -n "$s" ] && { echo "$s"; return; }
      p=$(ps -o ppid= -p "$p" | tr -d ' ')
    done
    echo "no running Claude session above this shell: pass the session id" >&2; exit 1
  fi
  [[ "$1" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { echo "not a session id: $1" >&2; exit 1; }
  echo "$1"
}
transcript_of() {
  local t; t=$(ls -t ~/.claude/projects/*/"$1".jsonl 2>/dev/null | head -1)
  [ -n "$t" ] || { echo "no transcript for session $1" >&2; exit 1; }
  echo "$t"
}
# Typed prompts only: queued mid-turn messages, tool results and command output are left out.
prompts() { jq -r 'select(.type == "user" and .isSidechain != true and (.message.content | type) == "string"
  and (.message.content | test("^<(command|local-command|task-notification|system-reminder)") | not))
  | [.uuid, .timestamp[0:16], (.message.content | gsub("\\s+"; " ") | .[0:120])] | @tsv' "$1" 2>/dev/null; }

case "${1:-}" in
  --list)
    for f in $(ls -t ~/.claude/projects/*/*.jsonl | head -"${2:-20}"); do
      title=$(tail -c 262144 "$f" | grep -o '"customTitle":"[^"]*"' | tail -1 | sed 's/"customTitle":"//; s/"$//')
      cwd=$(grep -m1 -o '"cwd":"[^"]*"' "$f" | sed 's/"cwd":"//; s/"$//; s|^'"$HOME"'|~|')
      first=$(head -c 2000000 "$f" | prompts /dev/stdin | head -1 | cut -f3)
      printf '%s\t%s\t%s\t%s\t%s\n' "$(basename "$f" .jsonl)" "$(stat -f '%Sm' -t '%Y-%m-%d %H:%M' "$f")" "$cwd" "${title:--}" "$first"
    done
    exit 0;;
  --prompts)
    prompts "$(transcript_of "$(resolve "${2:-this}")")"
    exit 0;;
esac

key=this; to=""; before=""
while [ $# -gt 0 ]; do
  case "$1" in
    --to) to=$2; shift 2;;
    --fork-before) before=$2; shift 2;;
    -*) echo "unknown flag $1"; exit 1;;
    *) key=$1; shift;;
  esac
done
id=$(resolve "$key") || exit 1
transcript=$(transcript_of "$id") || exit 1
src=$(dirname "$transcript")
live=$(jq -r 'select(.sessionId == "'"$id"'") | .pid' ~/.claude/sessions/*.json 2>/dev/null | while read -r p; do kill -0 "$p" 2>/dev/null && echo "$p"; done | head -1)

if [ -n "$to" ]; then
  to=${to/#\~/$HOME}
  mkdir -p "$to" || { echo "cannot make folder $to"; exit 1; }
  cwd=$(cd "$to" && pwd -P)
else
  # The folder it started in: the running session's cwd, or else the first cwd its transcript records.
  cwd=$(jq -r 'select(.sessionId == "'"$id"'") | .cwd' ~/.claude/sessions/*.json 2>/dev/null | head -1)
  [ -n "$cwd" ] || cwd=$(grep -m1 -o '"cwd":"[^"]*"' "$transcript" | sed 's/"cwd":"//; s/"$//')
  [ -n "$cwd" ] || { echo "no starting folder recorded for session $id"; exit 1; }
fi

open=$id
if [ -n "$to" ] || [ -n "$before" ]; then
  # Claude Code files a folder's sessions under its path with every other character turned into "-".
  dest=~/.claude/projects/$(printf '%s' "$cwd" | sed 's/[^A-Za-z0-9]/-/g')
  new=$(uuidgen | tr 'A-Z' 'a-z')
  if [ -n "$before" ]; then
    n=$(grep -n -m1 -F "\"uuid\":\"$before\"" "$transcript" | cut -d: -f1)
    [ -n "$n" ] || { echo "no entry $before in $transcript"; exit 1; }
    lines=$((n - 1))
  else
    lines=$(wc -l < "$transcript" | tr -d ' ')
  fi
  mkdir -p "$dest"
  # A new id keeps the copy apart from the original. The Remote Control link stays with the original.
  head -n "$lines" "$transcript" | grep -v '"type":"bridge-session"' | sed "s/\"sessionId\":\"$id\"/\"sessionId\":\"$new\"/g" > "$dest/$new.jsonl"
  # The tool results the copy points to.
  [ -d "$src/$id" ] && cp -R "$src/$id" "$dest/$new"
  open=$new
  echo "copied to $dest/$new.jsonl"
fi

dir=${cwd/#$HOME/\~}
[[ "$dir" =~ ^[A-Za-z0-9_./~-]+$ ]] || dir=$(printf '%q' "$cwd")
cmd="cd $dir && claude --resume $open --dangerously-skip-permissions"
printf '%s' "$cmd" | pbcopy
echo "$cmd"
[ -n "$live" ] && [ "$open" = "$id" ] && echo "still running as pid $live: close it before opening, or two processes write one transcript"
exit 0
