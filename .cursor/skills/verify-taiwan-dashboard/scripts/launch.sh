#!/usr/bin/env bash
# Start the Taiwan Dashboard frontend and Worker for local verification.
# Usage: launch.sh [live|fixture]
set -euo pipefail

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
MODE=${1:-live}
RUN_DIR=${VERIFY_RUN_DIR:-/tmp/taiwan-dashboard-verify-run}
FRONTEND_URL=${FRONTEND_URL:-http://127.0.0.1:4173}
WORKER_URL=${WORKER_URL:-http://127.0.0.1:8787}
FRONTEND_PORT=4173
WORKER_PORT=8787

if [[ "$MODE" != "live" && "$MODE" != "fixture" ]]; then
  echo "usage: $0 [live|fixture]" >&2
  exit 2
fi

mkdir -p "$RUN_DIR"
PID_FILE="$RUN_DIR/pids"
touch "$PID_FILE"

frontend_ready() {
  curl -sf "$FRONTEND_URL/" | grep -q '環島路況指揮中心'
}

worker_ready() {
  local body
  body=$(curl -sf "$WORKER_URL/v2/weather") || return 1
  python3 -c 'import json,sys; d=json.load(sys.stdin); assert d.get("status") in ("ok","partial")' <<<"$body" 2>/dev/null
}

wait_for() {
  local name=$1
  local attempts=$2
  shift 2
  local i
  for ((i = 1; i <= attempts; i += 1)); do
    if "$@"; then
      echo "$name ready"
      return 0
    fi
    sleep 1
  done
  echo "$name did not become ready" >&2
  return 1
}

record_pid() {
  local pid=$1
  if ! grep -qx "$pid" "$PID_FILE" 2>/dev/null; then
    echo "$pid" >> "$PID_FILE"
  fi
}

cd "$ROOT_DIR"

if frontend_ready; then
  echo "frontend already serving $FRONTEND_URL (reusing, not owned)"
else
  echo "starting frontend on $FRONTEND_PORT"
  nohup npm run dev >"$RUN_DIR/frontend.log" 2>&1 &
  record_pid $!
  wait_for frontend 30 frontend_ready
fi

if worker_ready; then
  echo "worker already serving $WORKER_URL (reusing, not owned)"
else
  echo "starting $MODE worker on $WORKER_PORT"
  if [[ "$MODE" == "fixture" ]]; then
    nohup npm run worker:dev:fixture -- --port "$WORKER_PORT" >"$RUN_DIR/worker.log" 2>&1 &
  else
    nohup npm run worker:dev -- --port "$WORKER_PORT" >"$RUN_DIR/worker.log" 2>&1 &
  fi
  record_pid $!
  wait_for worker 90 worker_ready
fi

echo "launch complete mode=$MODE frontend=$FRONTEND_URL worker=$WORKER_URL"
echo "owned pids: $(tr '\n' ' ' < "$PID_FILE")"
