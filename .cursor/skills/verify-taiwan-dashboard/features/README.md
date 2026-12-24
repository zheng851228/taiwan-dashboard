# Taiwan Dashboard verification features

Read [`../SKILL.md`](../SKILL.md) first for Launch, Doctor, Evidence, and Cleanup. Each file below is a drive recipe for one user-facing surface.

| File | Surface |
| --- | --- |
| [route-planning.md](route-planning.md) | White-plate, red-plate, and car routes via UI and `POST /v2/routes` |
| [route-conditions.md](route-conditions.md) | Along-route traffic, weather, incidents, `GET /v2/routes/{id}/conditions` |
| [cctv.md](cctv.md) | Nearby and along-route CCTV (`GET /v2/cams`, map markers, filmstrip) |
| [place-search.md](place-search.md) | Place search / geocoding (`GET /v2/geocode`, `#js-route-start` suggestions) |
| [health-monitoring.md](health-monitoring.md) | Worker health, weather snapshot, local readiness |

Drive at least one mapped feature after Doctor. For routing changes, include the recipes in `route-planning.md`.
