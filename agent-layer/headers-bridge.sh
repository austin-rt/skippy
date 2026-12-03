#!/bin/sh
# Serves a remote MCP server over stdio with the headers a Claude headersHelper prints, for agents that have no
# headersHelper of their own. sync.py points those agents here.
#     headers-bridge.sh <server url> <headersHelper command>
url=$1
headers=$(sh -c "$2") || exit 1
eval "set -- $(printf '%s' "$headers" | python3 -c '
import json, shlex, sys
print(" ".join("--header " + shlex.quote("%s:%s" % (k, v)) for k, v in json.load(sys.stdin).items()))')"
exec npx -y mcp-remote@0.14.3 "$url" "$@"
