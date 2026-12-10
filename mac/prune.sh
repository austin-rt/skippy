#!/bin/bash
# Purge of the Colima Docker disk, run after each Docker job through heavy-run.sh and by guard.py when the Mac runs low
# on space (README.md). Builds, stand-ins and per-commit image tags pile up because nothing removes them.
# It keeps every container, every named volume, and every image a container uses or a local stack's compose file names,
# so a stack that sat stopped for weeks comes back up without a rebuild or a pull.
# --all, from the guard: no volume is touched, and every other image goes at any age, with the whole build cache.
set -u
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
HERE="$(cd "$(dirname "$0")" && pwd)"
LOG="$HOME/Library/Logs/disk-guard/prune.log"
PRUNE_AT=70      # percent used: remove the other images once they are a week old
PRUNE_HARD_AT=85 # percent used after that: remove the other images at any age, and the whole build cache
WARN_AT=90
mkdir -p "$(dirname "$LOG")"

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" >>"$LOG"; }
used() { colima ssh -- df --output=pcent /var/lib/docker 2>/dev/null | tail -1 | tr -dc '0-9'; }
run() { "$@" >/dev/null 2>&1 || log "failed: $*"; }

# Every compose file under ~/code. One that cannot be read here, for a value only its own .env holds, is skipped:
# a container of that stack still protects its image.
stack_images() {
  local f refs=""
  while IFS= read -r f; do
    refs+="$(cd "$(dirname "$f")" && docker compose -f "$f" --profile '*' config --images 2>/dev/null)"$'\n'
  done < <(find "$HOME/code" -maxdepth 4 \( -name compose.yaml -o -name compose.yml -o -name docker-compose.yml -o -name docker-compose.yaml \) \
    -not -path '*/node_modules/*' -not -path '*/.git/*' 2>/dev/null)
  [ -n "${refs//$'\n'/}" ] || return 1
  printf '%s\n' "$refs"
}

# Without the stacks' full image list nothing is safe to remove, so a failed read removes no image.
remove_images_older_than() {
  local refs ids
  refs=$(stack_images 2>/dev/null) || { log "failed: reading the local stacks' images, so no image was removed"; return; }
  ids=$(printf '%s\n' "$refs" | python3 -I "$HERE/unprotected-images.py" "$1") || { log "failed: choosing images"; return; }
  # shellcheck disable=SC2086 # one image id per word
  [ -z "$ids" ] || run docker rmi -f $ids
}

colima status >/dev/null 2>&1 || exit 0
before=$(used)
[ -n "$before" ] || { log "could not read the Colima disk use"; exit 1; }

run docker image prune -f
if [ "${1:-}" = --all ]; then
  remove_images_older_than 0
  run docker builder prune -a -f
else
  run docker builder prune -f --filter until=72h
  run docker volume prune -f
  [ "$(used)" -lt "$PRUNE_AT" ] || remove_images_older_than 168
  if [ "$(used)" -ge "$PRUNE_HARD_AT" ]; then
    remove_images_older_than 0
    run docker builder prune -a -f
  fi
fi
# Space Docker frees stays allocated to Colima's disk file on the Mac until the guest trims it.
run colima ssh -- sudo fstrim /var/lib/docker

after=$(used)
log "disk ${before}% -> ${after}%"
if [ "$after" -ge "$WARN_AT" ]; then
  osascript -e "display notification \"Colima's Docker disk is still ${after}% full after the purge\" with title \"Docker disk\"" >/dev/null 2>&1
fi
tail -n 500 "$LOG" >"$LOG.tmp" && mv "$LOG.tmp" "$LOG"
