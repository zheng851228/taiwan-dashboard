---
name: verify-taiwan-dashboard
description: Verify the Taiwan Dashboard (環島路況指揮中心) web app and Cloudflare Worker locally. Use when checking route planning for white-plate, red-plate, or car; route conditions, weather, and traffic; CCTV cameras; place search/geocoding; or Worker health after code changes, before claiming a fix, or when reproducing a production /v2 API report.
---

# Verify Taiwan Dashboard

This skill is the local verification loop for `taiwan-dashboard`: static frontend on port **4173**, Cloudflare Worker on port **8787** (Playwright may use **8790** via `E2E_WORKER_PORT`). Read this file cold, then run Launch → Doctor → Drive → Evidence → Cleanup.

Feature-specific recipes live in [`features/`](features/README.md). Helper scripts are in [`scripts/`](scripts/).

## Launch

Work from the repository root. Install once if `node_modules` is missing:

```bash
npm ci
```

### What to start

| Surface | Command | Ready when |
| --- | --- | --- |
| Frontend | `npm run dev` | `http://127.0.0.1:4173/` returns HTML whose `<title>` is `環島路況指揮中心` |
| Live Worker | `npm run worker:dev` | `GET http://127.0.0.1:8787/v2/weather` returns JSON with `status` |
| Fixture Worker | `npm run worker:dev:fixture` | same weather URL; responses include `"dataMode":"fixture"` or DEMO copy |

The frontend defaults to the **production** Worker. Point the UI at the local Worker with:

```text
http://127.0.0.1:4173/?worker=http://127.0.0.1:8787
```

CSP in `index.html` allows only `127.0.0.1`/`localhost` ports **8787** and **8790**. Do not bind the Worker to any other port.

Use the **live** Worker (`npm run worker:dev`) when verifying Valhalla routing, the 200 km white-plate limit, or real `/v2/routes` behaviour. Use the **fixture** Worker for UI-only or Playwright runs that must not call upstream APIs. Fixture mode paints a **DEMO 示範** banner; those results are not real traffic or legality.

### One-shot launch

```bash
bash .cursor/skills/verify-taiwan-dashboard/scripts/launch.sh live
# or: bash .cursor/skills/verify-taiwan-dashboard/scripts/launch.sh fixture
```

`launch.sh` starts only the processes that are not already healthy, records **its own** PIDs under `/tmp/taiwan-dashboard-verify-run/`, and waits until Doctor would pass. Logs go to `/tmp/taiwan-dashboard-verify-run/frontend.log` and `worker.log`.

If 4173 or 8787 is already serving this app, launch reuses it and does **not** take ownership. Cleanup will leave those pre-existing processes alone.

### Confirm genuine readiness

Do not trust a listening port alone. All of these must succeed:

```bash
curl -sf http://127.0.0.1:4173/ | grep -q '環島路況指揮中心'
curl -sf http://127.0.0.1:8787/v2/weather | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d.get("status") in ("ok","partial")'
```

For a live Worker, also confirm routing (short car trip, well under chunking limits):

```bash
curl -sS -A 'Mozilla/5.0' -H 'Content-Type: application/json' \
  -X POST http://127.0.0.1:8787/v2/routes \
  --data '{"locations":[{"lat":25.0478,"lng":121.5170,"type":"break"},{"lat":25.0340,"lng":121.5645,"type":"break"}],"vehicle":{"type":"car"},"preferences":{"strategy":"balanced"}}'
```

Expect HTTP 200, `status: "ok"`, a `routeId`, and `dataMode: "live"`.

### Teardown

```bash
bash .cursor/skills/verify-taiwan-dashboard/scripts/cleanup.sh
```

See **Cleanup** below. Never `pkill wrangler` or `pkill python` globally.

## Doctor

Doctor is read-only. Run it after Launch and before Drive:

```bash
bash .cursor/skills/verify-taiwan-dashboard/scripts/doctor.sh
```

It checks, without starting or killing anything:

1. `node`, `python3`, and repo scripts (`scripts/dev-server.py`, `scripts/check.sh`, `scripts/audit-taiwan-routes.mjs`) exist.
2. Frontend `http://127.0.0.1:4173/` serves the app shell.
3. Worker `http://127.0.0.1:8787/v2/weather` returns JSON.
4. Worker `GET /v2/health` returns JSON (`ok` or `partial` is acceptable locally; local `wrangler dev` often has no cron health record).
5. Worker `GET /v2/cams` returns JSON.
6. Optional: `js/dist/app.js` exists (the page loads bundles, not `js/core.js`).

Exit 0 means Drive may proceed. On failure, read `/tmp/taiwan-dashboard-verify-run/*.log` if this run launched the servers; otherwise inspect whoever already owns the ports.

`npm test` and `npm run check` are **not** Doctor. They are the unit/syntax gate (`npm run check` already runs `vitest`). Run them separately when the task asks for a full check.

## Drive

Use the repo harnesses. Prefer curl against the Worker for API bugs; use Playwright for UI; use the live route audit for multi-county motorcycle coverage.

Mapped features: [`features/README.md`](features/README.md).

### Worker curl (API)

Always send a browser-like `User-Agent` when calling the **production** host `https://taiwan-dashboard-api-production.lucky851228.workers.dev`. Cloudflare has returned Error 1010 for Python urllib's default signature. Local Worker does not need that, but using `-A 'Mozilla/5.0'` everywhere is fine.

```bash
WORKER=http://127.0.0.1:8787

# Health / weather / cameras / geocode
curl -sS "$WORKER/v2/health"
curl -sS "$WORKER/v2/weather"
curl -sS "$WORKER/v2/cams"
curl -sS "$WORKER/v2/geocode?q=$(python3 -c 'import urllib.parse; print(urllib.parse.quote("台北車站"))')"

# Create a route, then load conditions
curl -sS -H 'Content-Type: application/json' -X POST "$WORKER/v2/routes" --data '{
  "locations":[{"lat":25.0478,"lng":121.5170,"type":"break"},{"lat":25.0340,"lng":121.5645,"type":"break"}],
  "vehicle":{"type":"motorcycle","plate":"white"},
  "preferences":{"strategy":"balanced"}
}'
# then GET $WORKER/v2/routes/<routeId>/conditions
```

Vehicle payloads:

- White-plate motorcycle: `"vehicle":{"type":"motorcycle","plate":"white"}` → Valhalla `motor_scooter` (200 km single-segment cap).
- Red-plate motorcycle: `"vehicle":{"type":"motorcycle","plate":"red"}` → Valhalla `motorcycle`.
- Car: `"vehicle":{"type":"car"}` → Valhalla `auto`. Cars skip motorcycle legality checks.

Regression drives for the long-route bugs:

```bash
# Car southbound Taipei Main Station → Kaohsiung Station (must be HTTP 200 after the trace-index fix)
curl -sS -D - -H 'Content-Type: application/json' -X POST "$WORKER/v2/routes" --data '{
  "locations":[{"lat":25.0478,"lng":121.5170,"type":"break"},{"lat":22.6394,"lng":120.3023,"type":"break"}],
  "vehicle":{"type":"car"},
  "preferences":{"strategy":"balanced"}
}'

# White-plate same OD (must be HTTP 400 with Traditional Chinese 200 km copy, not raw Valhalla English)
curl -sS -D - -H 'Content-Type: application/json' -X POST "$WORKER/v2/routes" --data '{
  "locations":[{"lat":25.0478,"lng":121.5170,"type":"break"},{"lat":22.6394,"lng":120.3023,"type":"break"}],
  "vehicle":{"type":"motorcycle","plate":"white"},
  "preferences":{"strategy":"balanced"}
}'
```

Also re-check northbound car Kaohsiung → Taipei (this direction already succeeded before the southbound fix) and car Taipei → Taichung (under ~200 km, two trace chunks).

A helper wraps the common drives:

```bash
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh health
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh route-short
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh route-car-south
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh route-white-long
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh geocode
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh cams
```

### Playwright (UI)

Playwright starts fixture Worker + `npm run dev` itself (`playwright.config.js`, `reuseExistingServer: true`). Desktop and Android projects need system Google Chrome (`channel: 'chrome'`).

```bash
npx playwright test tests/e2e/dashboard.spec.js --project=desktop-chromium
npx playwright test tests/e2e/dashboard.spec.js --project=iphone
npx playwright test tests/e2e/desktop-command-center.spec.js --project=desktop-chromium
```

Stable selectors (keep these; `scripts/check.sh` and e2e depend on them):

- Route form: `#route-toggle`, `#route-expanded`, `#js-route-start`, `#js-route-end`, `#js-route-btn` (label `建立安全路線`), `#js-route-status`
- Vehicle: mobile `.route-mode-btn[data-plate="white|red"]`, `.route-mode-btn[data-mode="car"]`; desktop `.desktop-vehicle-tab[data-desktop-plate="white|red"]`, `.desktop-vehicle-tab[data-desktop-mode="car"]`
- Conditions: `#route-conditions-panel`, `#condition-coverage`, `#condition-toggle`, `#condition-timeline`
- CCTV: `#desktop-cctv-card`, `#desktop-cctv-media`, `#route-camera-strip`, `.desktop-cctv-marker`
- Search suggestions: `#suggest-start`, `#suggest-end`
- Nav: `#nav-map`, `#nav-list`, `#nav-tools`

Open the planner with `#route-toggle` when `#route-expanded` is hidden. Desktop width is `Config.DESKTOP_QUERY` (`min-width: 1200px`); the phone map `#map` is not created on desktop (`#desktop-map` is).

If an e2e fails, re-run the same spec on `main` before changing the test. Geometry assertions must wait for the target element's Web Animations `finished` event.

### Live route audit

```bash
# Live Worker must already be on 8787
WORKER_URL=http://127.0.0.1:8787 npm run test:routes:live -- --limit 3
# Filter examples: --filter north   or ROUTE_AUDIT_FILTER=基隆
```

Reports write to `/tmp/taiwan-dashboard-route-audit/` by default. Copy anything you need into the evidence directory; Cleanup of this skill does not delete the audit folder, but it is still scratch space.

### Unit / syntax gate

```bash
npm test
npm run check
```

Worker unit tests must keep using `vi.stubGlobal('fetch', …)`. Do not hit real Valhalla from vitest.

## Evidence

Save proof under:

```text
/opt/cursor/artifacts/taiwan-dashboard-verify/<UTC-stamp>/
```

That directory is outside the git tree and outside the launch scratch dir, so Cleanup must not delete it.

Capture at least:

| Artifact | Source |
| --- | --- |
| `doctor.txt` | Doctor stdout/stderr |
| `health.json`, `weather.json`, `cams-head.json` | Worker GET bodies (truncate cams to the first items if huge) |
| `route-*.headers` + `route-*.json` | Each driven `POST /v2/routes` |
| `conditions-*.json` | Follow-up conditions, when a `routeId` exists |
| `geocode.json` | Place search |
| `worker.log` / `frontend.log` | Copies of launch logs, if this run started them |
| `playwright-*.txt` | Spec command + exit code, when UI was driven |
| `*.png` | Desktop and/or phone screenshot when UI behaviour changed |

`drive.sh` writes curl evidence into the current stamp directory and prints the path.

Do **not** commit evidence. Before commit, delete leftover scratch under `/tmp/taiwan-dashboard-verify-run/` only after confirming the artifacts directory still holds the proof. Leave `/opt/cursor/artifacts/taiwan-dashboard-verify/` intact.

## Cleanup

```bash
bash .cursor/skills/verify-taiwan-dashboard/scripts/cleanup.sh
```

Rules:

- Kill **only** PIDs recorded in `/tmp/taiwan-dashboard-verify-run/pids` by this skill's `launch.sh`.
- If launch reused a pre-existing 4173/8787 server, leave it running.
- Do not delete `/opt/cursor/artifacts/taiwan-dashboard-verify/`.
- Do not delete `/tmp/taiwan-dashboard-route-audit/` unless the operator asked; copy reports into evidence first.
- After killing owned processes, remove `/tmp/taiwan-dashboard-verify-run/` scratch (logs, pid file). Evidence stays.

Confirm survival:

```bash
ls /opt/cursor/artifacts/taiwan-dashboard-verify/
# frontend/worker started by launch should be gone; reused servers may still answer
```

## Helpers

All of these are executable:

| Script | Role |
| --- | --- |
| `scripts/launch.sh [live\|fixture]` | Start frontend + Worker if needed; wait until ready; record owned PIDs |
| `scripts/doctor.sh` | Read-only health of repo, ports, and `/v2` endpoints |
| `scripts/drive.sh <recipe>` | Run one curl recipe and write evidence |
| `scripts/cleanup.sh` | Stop only PIDs this launch started; keep evidence |

`drive.sh` recipes: `health`, `route-short`, `route-car-south`, `route-car-north`, `route-white-long`, `geocode`, `cams`, `conditions-short`.

Environment overrides:

- `WORKER_URL` (default `http://127.0.0.1:8787`)
- `FRONTEND_URL` (default `http://127.0.0.1:4173`)
- `VERIFY_EVIDENCE_DIR` (default a new stamp under `/opt/cursor/artifacts/taiwan-dashboard-verify/`)
- `VERIFY_RUN_DIR` (default `/tmp/taiwan-dashboard-verify-run`)
