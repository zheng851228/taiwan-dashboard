# Health and monitoring

## Sub-features

- `GET /v2/health`: scheduled snapshot health (`ok`, providers, failures, `lastSuccessAt` / `lastFailureAt`). No record → `partial` and `尚無排程健康紀錄` (never forged success).
- `GET /v2/weather`: county weather; missing CWA key is `partial`, not fake observations.
- Cron every 5 minutes rebuilds provider snapshots in deployed environments (`worker/wrangler.jsonc` `triggers.crons`).
- Hourly Valhalla probe lives in `worker/src/valhalla.js` (`probeEngine`); local verification usually just hits `/v2/health` and a short `/v2/routes`.
- Frontend diagnostics panel `#diag-panel` / `#diag-log` (not required for API health).

## How to get to it (user POV)

Health is an operator/API surface. Users see freshness in the conditions panel (`#condition-updated`, `#condition-source-badge`) and county weather on the tools page (`#wx-grid`). Offline PWA shows `#pwa-network-banner`. There is no dedicated public "status page" in the app chrome.

## Driving it with curl

```bash
bash .cursor/skills/verify-taiwan-dashboard/scripts/doctor.sh
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh health
curl -sS http://127.0.0.1:8787/v2/health
curl -sS http://127.0.0.1:8787/v2/weather
```

Local `wrangler dev` often returns health `partial` with `no-health-record` because cron/KV are not populated. That still proves the route is mounted.

Production (browser User-Agent required):

```bash
curl -sS -A 'Mozilla/5.0' https://taiwan-dashboard-api-production.lucky851228.workers.dev/v2/health
```

Playwright does not assert `/v2/health`. Use curl. PWA/offline behaviour is covered by `tests/e2e/pwa-update.spec.js`.

Unit coverage: `tests/monitor.test.js`, `tests/worker-snapshot-honesty.test.js`.

## Gotchas

- Doctor must stay read-only: do not trigger cron or rewrite KV.
- Local health `partial` is expected; production health `ok` means the last snapshot write succeeded, not that every provider is perfect. Read `providers.TDX` / `THB` / `CWA` / `CCTV`.
- `/v2/weather` HTTP 200 with `status: "partial"` is valid when keys or snapshots are missing.
- Rate limits: route 12/min, lookup 60/min. A 429 includes `Retry-After: 60`.
- Do not deploy or `wrangler secret` from this skill. Verification is local (or read-only production GET/POST).
