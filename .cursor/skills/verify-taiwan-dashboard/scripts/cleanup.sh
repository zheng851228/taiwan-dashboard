#!/usr/bin/env bash
# Stop only processes started by launch.sh. Never delete saved evidence.
set -euo pipefail

RUN_DIR=${VERIFY_RUN_DIR:-/tmp/taiwan-dashboard-verify-run}
PID_FILE="$RUN_DIR/pids"
EVIDENCE_ROOT=/opt/cursor/artifacts/taiwan-dashboard-verify

kill_tree() {
  local pid=$1
  local child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do
    kill_tree "$child"
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
  fi
}

if [[ -f "$PID_FILE" ]]; then
  while read -r pid; do
    [[ -z "$pid" ]] && continue
    if kill -0 "$pid" 2>/dev/null; then
      echo "stopping owned pid $pid and its children"
      kill_tree "$pid"
    else
      echo "owned pid $pid already exited"
    fi
  done < "$PID_FILE"
  sleep 1
  while read -r pid; do
    [[ -z "$pid" ]] && continue
    if kill -0 "$pid" 2>/dev/null; then
      echo "owned pid $pid still running; sending SIGKILL"
      kill -9 "$pid" 2>/dev/null || true
    fi
  done < "$PID_FILE"
else
  echo "no pid file at $PID_FILE; nothing owned by this run"
fi

if [[ -d "$RUN_DIR" ]]; then
  rm -rf "$RUN_DIR"
  echo "removed scratch $RUN_DIR"
fi

if [[ -d "$EVIDENCE_ROOT" ]]; then
  echo "evidence retained:"
  ls -la "$EVIDENCE_ROOT"
else
  echo "no evidence directory at $EVIDENCE_ROOT"
fi
