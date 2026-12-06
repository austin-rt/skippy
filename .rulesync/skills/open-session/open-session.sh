#!/bin/bash
# open-session.sh [this | <session id> | <session name>] [--to <folder>]
# Prints the terminal command that opens a Claude session with permissions skipped, and copies it to the
# clipboard. --to copies the session first, so it opens from that folder. "this" (the default) is the
# session that runs the script.
set -u
key=this; to=""
while [ $# -gt 0 ]; do
  case "$1" in
    --to) to=$2; shift 2;;
    -*) echo "unknown flag $1"; exit 1;;
    *) key=$1; shift;;
  esac
done

# The running session files, as "pid<TAB>id<TAB>name<TAB>cwd".
running=$(for f in ~/.claude/sessions/*.json; do
  jq -r '[.pid, .sessionId, .name // "", .cwd // ""] | @tsv' "$f" 2>/dev/null
done)

if [ "$key" = this ]; then
  # Walk up from the script's shell to the claude process that ran it.
  p=$PPID; id=""
  while [ -n "$p" ] && [ "$p" -gt 1 ]; do
    id=$(echo "$running" | awk -F'\t' -v p="$p" '$1 == p {print $2; exit}')
    [ -n "$id" ] && break
    p=$(ps -o ppid= -p "$p" | tr -d ' ')
  done
  [ -n "$id" ] || { echo "no running Claude session above this shell: pass the session id or name"; exit 1; }
elif [[ "$key" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; then
  id=$key
else
  id=$(echo "$running" | awk -F'\t' -v n="$key" '$3 == n {print $2; exit}')
  if [ -z "$id" ]; then
    # Not running: the newest transcript whose last title is this name. Claude Code rewrites the title
    # near the end of a transcript, so reading each file's tail skips gigabytes of history.
    for f in $(ls -t ~/.claude/projects/*/*.jsonl); do
      t=$(tail -c 262144 "$f" | grep -o '"customTitle":"[^"]*"' | tail -1 | sed 's/"customTitle":"//; s/"$//')
      [ "$t" = "$key" ] && { id=$(basename "$f" .jsonl); break; }
    done
  fi
fi
[ -n "$id" ] || { echo "no session named \"$key\" is running or has a transcript"; exit 1; }

transcript=$(ls -t ~/.claude/projects/*/"$id".jsonl 2>/dev/null | head -1)
[ -n "$transcript" ] || { echo "no transcript for session $id"; exit 1; }
row=$(echo "$running" | awk -F'\t' -v i="$id" '$2 == i {print; exit}')
pid=$(echo "$row" | cut -f1)
live=""; [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && live=$pid

if [ -n "$to" ]; then
  to=${to/#\~/$HOME}
  mkdir -p "$to" || { echo "cannot make folder $to"; exit 1; }
  cwd=$(cd "$to" && pwd -P)
  # Claude Code files a folder's sessions under its path with every other character turned into "-".
  dest=~/.claude/projects/$(printf '%s' "$cwd" | sed 's/[^A-Za-z0-9]/-/g')
  src=$(dirname "$transcript")
  if [ "$dest" != "$src" ]; then
    [ -e "$dest/$id.jsonl" ] && { echo "$dest/$id.jsonl already exists: not overwriting it"; exit 1; }
    mkdir -p "$dest"
    cp "$transcript" "$dest/$id.jsonl" || { echo "copy failed"; exit 1; }
    # The session's tool results and subagent transcripts, when it has any.
    [ -d "$src/$id" ] && cp -R "$src/$id" "$dest/$id"
    echo "copied to $dest/$id.jsonl"
  fi
else
  # The folder it started in: the running session's cwd, or else the first cwd its transcript records.
  cwd=$(echo "$row" | cut -f4)
  [ -n "$cwd" ] || cwd=$(grep -m1 -o '"cwd":"[^"]*"' "$transcript" | sed 's/"cwd":"//; s/"$//')
  [ -n "$cwd" ] || { echo "no starting folder recorded for session $id"; exit 1; }
fi

dir=${cwd/#$HOME/\~}
[[ "$dir" =~ ^[A-Za-z0-9_./~-]+$ ]] || dir=$(printf '%q' "$cwd")
cmd="cd $dir && claude --resume $id --dangerously-skip-permissions"
printf '%s' "$cmd" | pbcopy
echo "$cmd"

if [ -n "$live" ]; then
  if [ -n "$to" ]; then
    echo "still running as pid $live: the copy holds the conversation up to now, and nothing after"
  else
    echo "still running as pid $live: close it before opening, or two processes write one transcript"
  fi
fi
exit 0
