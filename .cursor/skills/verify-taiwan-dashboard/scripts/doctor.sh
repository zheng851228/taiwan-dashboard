#!/usr/bin/env bash
# Read-only sanity check for a local Taiwan Dashboard verification instance.
set -euo pipefail

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
FRONTEND_URL=${FRONTEND_URL:-http://127.0.0.1:4173}
WORKER_URL=${WORKER_URL:-http://127.0.0.1:8787}
fail=0

ok() { echo "OK  $*"; }
bad() { echo "FAIL $*" >&2; fail=1; }

need_cmd() {
  if command -v "$1" >/dev/null 2>&1; then
    ok "command $1"
  else
    bad "missing command $1"
  fi
}

need_file() {
  if [[ -e "$ROOT_DIR/$1" ]]; then
    ok "file $1"
  else
    bad "missing $1"
  fi
}

need_cmd node
need_cmd python3
need_cmd curl
need_file scripts/dev-server.py
need_file scripts/check.sh
need_file scripts/audit-taiwan-routes.mjs
need_file worker/wrangler.jsonc
need_file js/dist/app.js
need_file index.html

if curl -sf "$FRONTEND_URL/" | grep -q '環島路況指揮中心'; then
  ok "frontend $FRONTEND_URL"
else
  bad "frontend $FRONTEND_URL is not serving the app shell"
fi

check_json() {
  local path=$1
  local body
  if ! body=$(curl -sf "$WORKER_URL$path"); then
    bad "worker GET $path"
    return
  fi
  if python3 -c 'import json,sys; json.load(sys.stdin)' <<<"$body"; then
    ok "worker GET $path"
  else
    bad "worker GET $path did not return JSON"
  fi
}

check_json /v2/weather
check_json /v2/health
# Full camera lists can be large; still require a JSON envelope.
check_json /v2/cams

if [[ "$fail" -ne 0 ]]; then
  echo "doctor found problems" >&2
  exit 1
fi
echo "doctor passed"
