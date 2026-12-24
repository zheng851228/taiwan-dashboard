# Route planning (white-plate / red-plate / car)

## Sub-features

- Create a validated route from origin, destination, and optional waypoints.
- White-plate motorcycle (`motor_scooter`): reject freeways and unconfirmed motorcycle restrictions; single Valhalla segment capped at 200 km.
- Red-plate motorcycle (`motorcycle`): freeway generally rejected, with the documented 國道3甲 exception; still checks restricted segments.
- Car (`auto`): Valhalla car routing; motorcycle legality rules are not applied.
- Multi-stop trips keep waypoint order.
- Unsafe motorcycle routes return HTTP 422 with `status: "blocked"` and no usable geometry.
- Long car routes are split into ~150 km `trace_attributes` chunks (`splitTraceGeometry` in `worker/src/providers.js`).

## How to get to it (user POV)

1. Open `http://127.0.0.1:4173/?worker=http://127.0.0.1:8787`.
2. If the compact bar is showing, click `#route-toggle` (`輸入起終點`).
3. Enter origin in `#js-route-start` and destination in `#js-route-end` (place name or `lat,lng`).
4. Choose 白牌 / 紅牌 / 汽車. On a phone the controls are `.route-mode-btn`; on desktop (`min-width: 1200px`) use `#desktop-vehicle-tabs`.
5. Click `#js-route-btn` (`建立安全路線`).
6. Read `#js-route-status`, the ride verdict bar, and the conditions panel.

Coordinate examples: Taipei Main Station `25.0478,121.5170`, Taipei 101 `25.0340,121.5645`, Kaohsiung Station `22.6394,120.3023`.

## Driving it with curl / Playwright / live audit

Short white-plate route (Worker):

```bash
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh route-short
```

Equivalent curl:

```bash
curl -sS -H 'Content-Type: application/json' -X POST http://127.0.0.1:8787/v2/routes --data '{
  "locations":[
    {"lat":25.0478,"lng":121.5170,"type":"break"},
    {"lat":25.0340,"lng":121.5645,"type":"break"}
  ],
  "vehicle":{"type":"motorcycle","plate":"white"},
  "preferences":{"strategy":"balanced"}
}'
```

Expect HTTP 200, `data.validation.status` `"safe"`, a UUID `routeId`, and GeoJSON `geometry.coordinates`.

Car southbound long route (trace-chunk regression):

```bash
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh route-car-south
```

Taipei `25.0478,121.5170` → Kaohsiung `22.6394,120.3023` with `"vehicle":{"type":"car"}` must return HTTP 200. Also try Zuoying (`22.6870,120.3075`) and Pingtung (`22.6690,120.4862`). Northbound Kaohsiung → Taipei should stay HTTP 200.

White-plate long route (200 km cap):

```bash
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh route-white-long
```

Same OD with white plate must return HTTP **400** and the Traditional Chinese message `單段路線超過 200 公里上限。請將行程拆成多段，或加入中途停靠點後再規劃。` The body must not contain `Path distance exceeds the max distance limit`.

Playwright:

```bash
npx playwright test tests/e2e/dashboard.spec.js --project=desktop-chromium -g "plans a validated motorcycle route"
npx playwright test tests/e2e/desktop-vehicle-state-boundary.spec.js --project=desktop-chromium
```

Live motorcycle audit (Worker on 8787, live mode):

```bash
WORKER_URL=http://127.0.0.1:8787 npm run test:routes:live -- --limit 3
```

## Gotchas

- Fixture Worker (`USE_FIXTURES=true`) never calls Valhalla; long-route and 200 km bugs will not reproduce there.
- The page talks to production unless `?worker=http://127.0.0.1:8787` is set. CSP blocks other local ports.
- Production Worker calls from this environment need a browser `User-Agent` or Cloudflare may answer 1010.
- HTTP 500 bodies are rewritten to `上游資料暫時無法使用，請稍後重試。` Read local `worker.log` for the real `invalid shape indices` / Valhalla error.
- White-plate 200 km is a Valhalla `motor_scooter` limit, not an app-side distance check. Red-plate and car Taipei → Kaohsiung are longer than 200 km and still route.
- Motorcycle 422 is a successful safety refusal, not a Worker crash. Do not treat it as HTTP 500.
- `#js-route-btn` stays disabled until both ends resolve. Coordinates skip geocoding; place names do not.
