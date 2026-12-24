# Place search and geocoding

## Sub-features

- Resolve origin/destination text through Worker `GET /v2/geocode?q=`.
- Suggestion lists `#suggest-start` / `#suggest-end` with `.suggest-item`.
- Coordinate input (`25.0478,121.5170`) skips geocoding.
- Empty query → HTTP 400 `請提供搜尋關鍵字`. Query longer than 120 characters → HTTP 400 `搜尋關鍵字過長`.
- No match → `status: "partial"` and `找不到相符地點`.
- Google/Apple Maps URL import uses `#js-gmaps-url` and `#js-gmaps-parse`, plus `GET /v2/expand?url=`.

## How to get to it (user POV)

1. Open the planner (`#route-toggle` if needed).
2. Type a place name into `#js-route-start` or `#js-route-end` (for example `台北車站`).
3. Pick a row in `#suggest-start` / `#suggest-end`.
4. Or paste a maps URL into `#js-gmaps-url` and click `解析路線`.

## Driving it with curl / Playwright

```bash
bash .cursor/skills/verify-taiwan-dashboard/scripts/drive.sh geocode
curl -sS --get http://127.0.0.1:8787/v2/geocode --data-urlencode 'q=台北車站'
curl -sS --get http://127.0.0.1:8787/v2/geocode --data-urlencode 'q='
```

Successful geocode: HTTP 200, `data` array of places with coordinates. Live Worker calls Nominatim (rate-limited). Fixture Worker returns deterministic DEMO places.

Playwright:

```bash
npx playwright test tests/e2e/dashboard.spec.js --project=desktop-chromium -g "geocode"
npx playwright test tests/e2e/desktop-route-search-model.spec.js --project=desktop-chromium
```

`dashboard.spec.js` includes suggestion selection (`#suggest-start .suggest-item`) and a retry test for one transient geocode failure.

## Gotchas

- Nominatim is ~1 request/second for the whole app (`NOMINATIM_RATE_LIMITER`). Do not hammer live geocode in a loop.
- The frontend caches geocode results in memory (`js/services.js`); Playwright tests that count requests must account for that.
- Coordinate strings must stay inside Taiwan; `POST /v2/routes` rejects out-of-range points with HTTP 400 and `data: null`.
- Share-text import may include a sentence plus a URL; do not tighten host checks beyond the Worker expand boundary.
- `accept-language` for Nominatim is `zh-TW` (`worker/src/providers.js`).
