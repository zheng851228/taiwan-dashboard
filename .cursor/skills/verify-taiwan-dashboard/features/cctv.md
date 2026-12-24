# CCTV cameras

## Sub-features

- List cameras: `GET /v2/cams` (full list or snapshot) and `GET /v2/cams?bbox=minLng,minLat,maxLng,maxLat`.
- Along-route cameras after conditions load; desktop card `#desktop-cctv-card` and markers `.desktop-cctv-marker`.
- Phone/filmstrip `#route-camera-strip` / `#route-camera-strip-scroll`.
- Tools page nearby search uses geolocation only after an explicit user action.
- The UI shows official/public frames; it does not AI-classify congestion or rain.
- Production frontend may read static `cam-list.json`; a local Worker override uses `/v2/cams`.

## How to get to it (user POV)

1. Plan a route so along-route cameras can attach.
2. Desktop: `#desktop-cctv-card` appears with `#desktop-cctv-media`, `#desktop-cctv-name`, prev/next, and `查看全部`.
3. Click a `.desktop-cctv-marker` or a filmstrip item to open `#modal` (`#m-ttl`, `#m-med`).
4. Phone list/tools: `#nav-list` or `#nav-tools`. Nearby CCTV copy lives on the tools page (`只在這裡按下時才使用定位`).

## Driving it with curl / Playwright

```bash
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh cams
curl -sS 'http://127.0.0.1:8787/v2/cams?bbox=121.50,25.02,121.58,25.07'
```

Expect JSON `status` `ok` or `partial` and a `data` array. Fixture cameras use `"source":"DEMO"`. A bbox outside the guardrails is rejected by the Worker.

Playwright:

```bash
npx playwright test tests/e2e/desktop-command-center.spec.js --project=desktop-chromium
npx playwright test tests/e2e/route-camera-state-boundary.spec.js --project=desktop-chromium
npx playwright test tests/e2e/dashboard.spec.js --project=desktop-chromium -g "camera"
```

`tests/e2e/dashboard.spec.js` stubs `**/v2/cams` in some cases and blocks the service worker so Playwright routes are not bypassed.

## Gotchas

- Service Worker treats `127.0.0.1` API calls as network-only; hermetic camera tests must `serviceWorkers: 'block'` or the stub never runs.
- Snapshot mode (`PROVIDER_SNAPSHOT_MODE=kv`) serves `/v2/cams` from KV. Local default `wrangler dev` is usually not in that mode.
- Empty camera lists are `partial` with `目前沒有攝影機資料`, not a fake camera.
- Do not invent marker coordinates for events or cameras that lack them.
- Image hosts are third-party; a broken thumbnail is not the same as `/v2/cams` failing.
