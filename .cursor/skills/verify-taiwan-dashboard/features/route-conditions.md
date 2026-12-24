# Route conditions, weather, and traffic

## Sub-features

- After a route exists, load along-route sections: traffic level, weather, incidents, cameras.
- At most 12 analysis sections; colours are 順暢 / 車多 / 壅塞 / 資料不足. Grey means unknown, not clear.
- County weather overview (`GET /v2/weather`) and per-route fused conditions (`GET /v2/routes/{routeId}/conditions`).
- Official road events keep `kind`, `impact`, `status`, and omit fake coordinates when the source has none.
- Stale or missing sources stay `unknown` / `partial`.

## How to get to it (user POV)

1. Plan a route (see [route-planning.md](route-planning.md)).
2. Open the conditions panel `#route-conditions-panel`. On phones it may start collapsed; wait until `#condition-coverage` is not `--`, then use `#condition-toggle` if `aria-expanded` is `false`.
3. Read `#condition-duration`, `#condition-rain`, `#condition-congestion`, `#condition-coverage`, and `#condition-timeline`.
4. Desktop also shows `#desktop-route-intelligence`. Tools page (`#nav-tools`) has `#wx-grid` county weather and `#wx-refresh`.

## Driving it with curl / Playwright

Create a short live route, then fetch conditions:

```bash
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh conditions-short
```

Manual sequence:

```bash
WORKER=http://127.0.0.1:8787
ROUTE=$(curl -sS -H 'Content-Type: application/json' -X POST "$WORKER/v2/routes" --data '{
  "locations":[{"lat":25.0478,"lng":121.5170,"type":"break"},{"lat":25.0340,"lng":121.5645,"type":"break"}],
  "vehicle":{"type":"motorcycle","plate":"white"},
  "preferences":{"strategy":"balanced"}
}')
ROUTE_ID=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["data"]["routeId"])' <<<"$ROUTE")
curl -sS "$WORKER/v2/routes/$ROUTE_ID/conditions"
curl -sS "$WORKER/v2/weather"
```

Expect conditions JSON with `data.sections` in order, `data.overall.totalSections`, and source timestamps. Local live Worker without CWA/TDX secrets often returns `partial` with issues such as `CWA: API key not configured` — that is honest, not a crash.

Playwright:

```bash
npx playwright test tests/e2e/dashboard.spec.js --project=desktop-chromium -g "plans a validated motorcycle route and renders ordered conditions"
npx playwright test tests/e2e/desktop-route-condition-view-model.spec.js --project=desktop-chromium
```

Fixture UI shows `#condition-demo-warning`. Live UI must keep that warning hidden.

## Gotchas

- Conditions need a real `routeId` from `POST /v2/routes`. Fixture IDs work only against the same fixture Worker process (memory/KV cache).
- `GET /v2/routes/not-a-uuid/conditions` is HTTP 400 `路線識別碼格式錯誤`.
- Grey / `unknown` is the conservative success path when TDX or CWA is missing. Do not "fix" it by painting 順暢.
- Local `npm run worker:dev` does not use production KV snapshots unless you configure them; coverage percentages will differ from production.
- Refresh is `GET /v2/routes/{id}/conditions?refresh=1`.
