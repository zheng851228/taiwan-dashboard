#!/bin/sh

set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT_DIR"

echo "Checking frontend files..."

node --check js/core.js
node --check js/services.js
node --check js/data.js
node --check js/main-ui.js
node --check js/enhancements.js
node --check js/route-conditions.js
node --check js/route-condition-view-model.js
node --check js/route-search-model.js
node --check js/route-summary-model.js
node --check js/route-navigation-model.js
node --check js/ride-tools.js
node --check js/camera-wall.js
node --check js/rain-status.js
node --check js/openfreemap-basemap.js
node --check js/maplibre-renderer.js
node --check js/maplibre-camera-layer.js
node --check js/maplibre-route-layer.js
node --check js/maplibre-condition-layer.js
node --check js/maplibre-mountain-layer.js
node --check js/mountain-routes-data.js
node --check js/mountain-routes.js
node --check js/traffic-dashboard.js
node --check js/desktop-dashboard.js
node --check js/desktop-layout.js
node --check js/map-provider-config.js
node --check js/pwa.js
node --check sw.js
node --check js/dist/app.js
node --check js/dist/app2.js
node --check js/dist/desktop.js
node --check worker/src/polyline.js
node --check worker/src/rules.js
node --check worker/src/road-events.js
node --check worker/src/conditions.js
node --check worker/src/provider-snapshot.js
node --check worker/src/taiwan-address.js
node --check worker/src/providers.js
node --check worker/src/index.js
node --check worker/src/monitor.js
node --check worker/src/nationwide-events.js
node --check worker/src/cron-budget.js
node --check worker/src/rainfall.js
node --check scripts/taiwan-route-cases.mjs
node --check scripts/audit-taiwan-routes.mjs
node --check scripts/build-provider-snapshot.mjs
node --check scripts/build-js.mjs

node -e "JSON.parse(require('fs').readFileSync('manifest.json', 'utf8')); console.log('manifest ok')"
node -e "JSON.parse(require('fs').readFileSync('package.json', 'utf8')); console.log('package ok')"

grep -q 'css/style.css' index.html
grep -q 'css/tailwind.generated.css' index.html
! grep -q 'cdn.tailwindcss.com' index.html
# Link previews (LINE/Facebook/Telegram) need an absolute og:image that exists in the repo.
grep -q 'property="og:image" content="https://zheng851228.github.io/taiwan-dashboard/assets/og-image.jpg"' index.html
grep -q 'name="description"' index.html
test -s assets/og-image.jpg
# #76 起前端已打包為 js/dist 產物：index.html 只載入 bundle，不再逐檔引用源碼
! grep -q 'src="js/core.js' index.html
! grep -q 'src="js/services.js' index.html
! grep -q 'src="js/data.js' index.html
! grep -q 'src="js/main-ui.js' index.html
! grep -q 'src="js/pwa.js' index.html
node -e "const s=require('fs').readFileSync('index.html','utf8'); const a=s.indexOf('js/dist/app.js'); const b=s.indexOf('js/dist/app2.js'); if(a<0 || b<0 || a>b) throw new Error('dist app.js must load before app2.js')"
grep -q 'manifest.json' index.html
grep -q 'apple-touch-icon.png' index.html
! grep -Eq '(unpkg|cdnjs|fonts\.googleapis)\.com' index.html
grep -q 'RouteSearchModel.prepareEndpoints' js/main-ui.js
grep -q 'RouteSearchModel.buildAddressPlan' js/main-ui.js
grep -q 'RouteSearchModel.unresolvedPointMessage' js/main-ui.js
grep -q 'RouteSearchModel.buildVehicle' js/main-ui.js
grep -q 'RouteSummaryModel.routeUiCopy' js/main-ui.js
grep -q 'RouteSummaryModel.normalizeRouteInfo' js/main-ui.js
grep -q 'RouteSummaryModel.completionMessage' js/main-ui.js
grep -q 'RouteNavigationModel.buildNavigation' js/route-conditions.js
grep -q 'RouteNavigationModel.appleClickIntent' js/route-conditions.js
grep -q "Bus.on('vehicle:changed'" js/route-conditions.js
! grep -q 'window.ThemeMod = ThemeMod' js/main-ui.js
! grep -q 'window.ListMod = ListMod' js/main-ui.js
! grep -q 'window.ModalMod = ModalMod' js/main-ui.js
! grep -q 'window.DesktopElevationMod = DesktopElevationMod' js/desktop-dashboard.js
! grep -q 'window.NavMod = NavMod' js/main-ui.js
! grep -q 'window.InfoMod = InfoMod' js/main-ui.js
grep -q "Bus.on('navigation:request'" js/main-ui.js
grep -q "Bus.on('camera:open'" js/main-ui.js
grep -q "Bus.on('route:request'" js/main-ui.js
grep -q "action === 'set-vehicle'" js/main-ui.js
grep -q "action === 'analyze'" js/main-ui.js
grep -q "action === 'clear'" js/main-ui.js
grep -q "action === 'restore'" js/main-ui.js
# RouteMod state is owned by js/main-ui.js; every other module talks to it through
# route:request / vehicle:changed / route:updated / AppState (comments may still mention it).
! grep -n 'RouteMod' $(ls js/*.js | grep -v '^js/main-ui.js$') | grep -Ev '^[^:]+:[0-9]+:[[:space:]]*(//|\*|/\*)'
grep -q "Bus.emit('camera:closed'" js/main-ui.js
! grep -q 'NavMod' js/desktop-dashboard.js
! grep -q 'NavMod' js/enhancements.js
! grep -q 'NavMod' js/ride-tools.js
! grep -q 'InfoMod' js/enhancements.js
! grep -q 'InfoMod' js/ride-tools.js
grep -q "Bus.emit('camera:open'" js/enhancements.js
grep -q "Bus.emit('camera:open'" js/ride-tools.js
grep -q "Bus.on('camera:selected'" js/ride-tools.js
grep -q "Bus.on('camera:closed'" js/ride-tools.js
grep -q "Bus.on('map:request'" js/main-ui.js
grep -q "action === 'invalidate-size'" js/main-ui.js
grep -q "action === 'focus-route'" js/main-ui.js
grep -q "action === 'set-view'" js/main-ui.js
grep -q "action === 'nearby-overlay-upsert'" js/main-ui.js
grep -q "action === 'nearby-overlay-radius'" js/main-ui.js
grep -q "action === 'nearby-overlay-clear'" js/main-ui.js
grep -q "action === 'clear-waypoint-overlays'" js/main-ui.js
grep -q "action === 'draw-route'" js/main-ui.js
grep -q "action === 'draw-start-end'" js/main-ui.js
grep -q "action === 'focus-camera'" js/main-ui.js
grep -q "action === 'draw-condition-sections'" js/main-ui.js
grep -q "action === 'focus-section'" js/main-ui.js
! grep -q 'MapMod' js/desktop-dashboard.js
! grep -q 'MapMod' js/ride-tools.js
! grep -q 'MapMod' js/enhancements.js
! grep -q 'MapMod' js/route-conditions.js
! grep -q 'RouteMod' js/route-conditions.js
! grep -q 'RouteMod.setVehicle' js/desktop-dashboard.js
! grep -q 'RouteMod.analyze' js/enhancements.js
! grep -q 'RouteMod.clear' js/enhancements.js
! grep -q 'RouteMod.active' js/desktop-dashboard.js
! grep -q 'RouteMod.active' js/enhancements.js
! grep -q 'RouteMod.active' js/ride-tools.js
! grep -q 'RouteMod.filteredCams' js/desktop-dashboard.js
! grep -q 'RouteMod.mode' js/desktop-dashboard.js
! grep -q 'RouteMod.plate' js/desktop-dashboard.js
! grep -q 'RouteMod' js/desktop-dashboard.js
grep -Fq "vehicle: { mode: 'motorcycle', plate: 'white' }" js/desktop-dashboard.js
grep -Fq "mode: event && event.mode === 'car' ? 'car' : 'motorcycle'" js/desktop-dashboard.js
! grep -q 'RouteMod.filteredCams' js/enhancements.js
! grep -q 'RouteMod.mode' js/enhancements.js
grep -Fq "historyVehicleMode = event && event.mode === 'car' ? 'car' : 'motorcycle';" js/enhancements.js
grep -Fq 'state.routeCameras = (payload && payload.cams || []).slice();' js/desktop-dashboard.js
grep -Fq 'routeCameras = (payload && payload.cams || []).slice();' js/enhancements.js
grep -Fq 'state.routeCameras = [];' js/desktop-dashboard.js
grep -Fq 'routeCameras = [];' js/enhancements.js
! grep -Fq 'RouteStripMod.routeCameras' js/enhancements.js
grep -Fq 'cams: RouteMod.filteredCams.slice()' js/main-ui.js
grep -Fq 'RouteMod.filteredCams = [];' js/main-ui.js
grep -Fq "Bus.emit('route:request', { action: 'restore'" js/pwa.js
grep -q 'AppState.activeRoute' js/desktop-dashboard.js
grep -q 'AppState.activeRoute' js/enhancements.js
grep -q 'AppState.activeRoute' js/ride-tools.js
grep -q 'RouteMod.active = true;' js/main-ui.js
grep -q 'RouteMod.active = false;' js/main-ui.js
! grep -q 'MapMod' js/pwa.js
grep -q "Bus.emit('map:request'" js/desktop-dashboard.js
grep -q "Bus.emit('map:request'" js/enhancements.js
grep -q "Bus.emit('map:request'" js/ride-tools.js
grep -q "action: 'nearby-overlay-upsert'" js/enhancements.js
grep -q "action: 'nearby-overlay-radius'" js/enhancements.js
grep -q "action: 'nearby-overlay-clear'" js/enhancements.js
grep -q "action: 'clear-waypoint-overlays'" js/enhancements.js
grep -q "action: 'draw-start-end'" js/route-conditions.js
grep -q "action: 'focus-camera'" js/route-conditions.js
grep -q "action: 'draw-condition-sections'" js/route-conditions.js
grep -q "action: 'focus-section'" js/route-conditions.js
grep -q "action: 'draw-route'" js/pwa.js
grep -q "action: 'draw-start-end'" js/pwa.js
grep -q "action: 'set-vehicle'" js/desktop-dashboard.js
grep -q "action: 'analyze'" js/enhancements.js
grep -q "action: 'clear'" js/enhancements.js
grep -q "action: 'clear'" js/route-conditions.js
grep -q 'window.MapMod = MapMod' js/main-ui.js
grep -q 'window.RouteMod = RouteMod' js/main-ui.js
grep -q '/v2/routes' js/services.js
grep -q 'motor_scooter' worker/src/index.js
grep -q 'https://taiwan-dashboard-api-production.lucky851228.workers.dev' js/core.js
grep -q 'taiwan-dashboard-api-production.lucky851228.workers.dev' sw.js
# js dist bundle：dist 檔存在、index.html 與 sw.js 引用一致、版號全部相同
test -s js/dist/app.js
test -s js/dist/app2.js
test -s js/dist/desktop.js
grep -q 'js/dist/app.js?v=' index.html
grep -q 'js/dist/app2.js?v=' index.html
grep -q './js/dist/app.js?v=' sw.js
grep -q './js/dist/app2.js?v=' sw.js
grep -q './js/dist/desktop.js?v=' sw.js
! grep -q 'js/core.js?v=' index.html
! grep -q './js/core.js?v=' sw.js
node -e "const fs=require('fs');const html=fs.readFileSync('index.html','utf8');const sw=fs.readFileSync('sw.js','utf8');const vs=new Set();for(const m of html.matchAll(/js\/dist\/app2?\.js\?v=([0-9a-f]+)/g))vs.add(m[1]);for(const m of sw.matchAll(/\"\.\/js\/dist\/(?:app|app2|desktop)\.js\?v=([0-9a-f]+)/g))vs.add(m[1]);const cv=(sw.match(/const CACHE_VERSION = \"([^\"]+)\"/)||[])[1];if(cv)vs.add(cv);if(vs.size!==1)throw new Error('js dist version mismatch: '+[...vs].join(','));console.log('js dist version ok:',[...vs][0])"
test -s css/tailwind.generated.css
test -s assets/icons/icon-192.png
test -s assets/icons/icon-512.png
test -s assets/icons/maskable-512.png
! test -e assets/vendor/leaflet
test -s assets/vendor/maplibre-gl/maplibre-gl.mjs
test -f assets/vendor/maplibre-gl/maplibre-gl-shared.mjs
test -s assets/vendor/maplibre-gl/maplibre-gl-worker.mjs
test -s assets/vendor/maplibre-gl/maplibre-gl.css
node scripts/vendor-maplibre.mjs --check
test -s assets/vendor/fontawesome/css/all.min.css

# Production currently uses the public Valhalla server only (Issue #127).
# Re-enable self-hosting later by putting VALHALLA_PRIMARY_URL back in wrangler.jsonc.
node -e "const fs=require('fs'); const raw=fs.readFileSync('worker/wrangler.jsonc','utf8'); if(/\\\"VALHALLA_PRIMARY_URL\\\"\\s*:/.test(raw)) throw new Error('production wrangler.jsonc should omit VALHALLA_PRIMARY_URL while using the public Valhalla server'); if(!raw.includes('https://valhalla1.openstreetmap.de')) throw new Error('VALHALLA_BASE_URL missing'); console.log('valhalla production routing ok')"
# Weekly Valhalla image rebuild is paused while GCP billing is unused.
! grep -Eq '^[[:space:]]*schedule:' .github/workflows/valhalla-image.yml
grep -q 'workflow_dispatch:' .github/workflows/valhalla-image.yml

npm test

echo "All checks passed."
