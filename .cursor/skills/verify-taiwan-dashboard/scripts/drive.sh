#!/usr/bin/env bash
# Drive one mapped Worker recipe and save evidence outside the git tree.
# Usage: drive.sh <health|route-short|route-car-south|route-car-north|route-white-long|geocode|cams|conditions-short>
set -euo pipefail

WORKER_URL=${WORKER_URL:-http://127.0.0.1:8787}
STAMP=${VERIFY_STAMP:-$(date -u +%Y%m%dT%H%M%SZ)}
EVIDENCE_DIR=${VERIFY_EVIDENCE_DIR:-/opt/cursor/artifacts/taiwan-dashboard-verify/$STAMP}
RECIPE=${1:-}
UA=${VERIFY_USER_AGENT:-Mozilla/5.0}

if [[ -z "$RECIPE" ]]; then
  echo "usage: $0 <health|route-short|route-car-south|route-car-north|route-white-long|geocode|cams|conditions-short>" >&2
  exit 2
fi

mkdir -p "$EVIDENCE_DIR"
echo "$EVIDENCE_DIR" > /tmp/taiwan-dashboard-verify-evidence-dir

save_get() {
  local name=$1
  local path=$2
  local code
  code=$(curl -sS -A "$UA" -D "$EVIDENCE_DIR/${name}.headers" -o "$EVIDENCE_DIR/${name}.json" -w '%{http_code}' "$WORKER_URL$path")
  echo "GET $path -> HTTP $code ($EVIDENCE_DIR/${name}.json)"
}

save_route() {
  local name=$1
  local payload=$2
  local code
  code=$(curl -sS -A "$UA" -H 'Content-Type: application/json' \
    -D "$EVIDENCE_DIR/${name}.headers" -o "$EVIDENCE_DIR/${name}.json" -w '%{http_code}' \
    -X POST "$WORKER_URL/v2/routes" --data "$payload")
  echo "POST /v2/routes [$name] -> HTTP $code ($EVIDENCE_DIR/${name}.json)"
  python3 - "$EVIDENCE_DIR/${name}.json" "$code" <<'PY'
import json, sys
path, code = sys.argv[1], sys.argv[2]
body = json.load(open(path))
print(" status:", body.get("status"), "message:", body.get("message"))
data = body.get("data") or {}
if isinstance(data, dict) and data.get("routeId"):
    print(" routeId:", data.get("routeId"), "distanceKm:", data.get("distanceKm"), "dataMode:", data.get("dataMode"))
print(" http:", code)
PY
}

SHORT_WHITE='{"locations":[{"lat":25.0478,"lng":121.5170,"type":"break"},{"lat":25.0340,"lng":121.5645,"type":"break"}],"vehicle":{"type":"motorcycle","plate":"white"},"preferences":{"strategy":"balanced"}}'
CAR_SOUTH='{"locations":[{"lat":25.0478,"lng":121.5170,"type":"break"},{"lat":22.6394,"lng":120.3023,"type":"break"}],"vehicle":{"type":"car"},"preferences":{"strategy":"balanced"}}'
CAR_NORTH='{"locations":[{"lat":22.6394,"lng":120.3023,"type":"break"},{"lat":25.0478,"lng":121.5170,"type":"break"}],"vehicle":{"type":"car"},"preferences":{"strategy":"balanced"}}'
WHITE_LONG='{"locations":[{"lat":25.0478,"lng":121.5170,"type":"break"},{"lat":22.6394,"lng":120.3023,"type":"break"}],"vehicle":{"type":"motorcycle","plate":"white"},"preferences":{"strategy":"balanced"}}'

case "$RECIPE" in
  health)
    save_get health /v2/health
    save_get weather /v2/weather
    ;;
  geocode)
    save_get geocode '/v2/geocode?q=%E5%8F%B0%E5%8C%97%E8%BB%8A%E7%AB%99'
    ;;
  cams)
    save_get cams /v2/cams
    python3 - "$EVIDENCE_DIR/cams.json" "$EVIDENCE_DIR/cams-head.json" <<'PY'
import json, sys
src, dest = sys.argv[1], sys.argv[2]
body = json.load(open(src))
data = body.get("data")
head = data[:5] if isinstance(data, list) else data
json.dump({"status": body.get("status"), "count": len(data) if isinstance(data, list) else None, "head": head}, open(dest, "w"), ensure_ascii=False, indent=2)
print("cams count:", None if not isinstance(data, list) else len(data))
PY
    ;;
  route-short)
    save_route route-short "$SHORT_WHITE"
    ;;
  route-car-south)
    save_route route-car-south "$CAR_SOUTH"
    ;;
  route-car-north)
    save_route route-car-north "$CAR_NORTH"
    ;;
  route-white-long)
    save_route route-white-long "$WHITE_LONG"
    ;;
  conditions-short)
    save_route route-short "$SHORT_WHITE"
    route_id=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["data"]["routeId"])' "$EVIDENCE_DIR/route-short.json")
    save_get conditions-short "/v2/routes/${route_id}/conditions"
    ;;
  *)
    echo "unknown recipe: $RECIPE" >&2
    exit 2
    ;;
esac

echo "evidence: $EVIDENCE_DIR"
