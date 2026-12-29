#!/bin/bash
# agents.sh [--check]: writes the plugin's skills/, agents/ and commands/ from .rulesync/, or with --check fails naming what
# is out of date. rulesync writes to a folder of its own first, since it refuses a tree that holds a link (node_modules).
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "${out:?}"' EXIT
npx --yes rulesync@43.9.2 generate --silent -t claudecode-plugin -f commands,subagents,skills -o "$out"
for part in skills agents commands; do
  if [ "${1:-}" = --check ]; then diff -r "$out/$part" "$part"
  else mkdir -p "$part" && rsync -a --delete "$out/$part/" "$part/"; fi
done
