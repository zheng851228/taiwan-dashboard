import { expect, test } from './helpers/hermetic-map.js';
import { startStaticOrigin } from './helpers/static-origin.js';
import { isDesktopViewport, mapRoot, readEventMarkerPositions, readMapFeatures, waitForMapReady } from './helpers/map-probe.js';

const workerPort = process.env.E2E_WORKER_PORT || '8787';
const workerOrigin = `http://127.0.0.1:${workerPort}`;
const WORKER = `/?worker=${workerOrigin}`;

async function expandConditionsIfCollapsed(page) {
  // The panel only collapses (phones) once the conditions have rendered; expanding before
  // that point is undone a moment later, so wait for real data first.
  await expect(page.locator('#condition-coverage')).not.toHaveText('--');
  const toggle = page.locator('#condition-toggle');
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

async function openRoutePlanner(page) {
  const expanded = page.locator('#route-expanded');
  if (!(await expanded.isVisible())) await page.locator('#route-toggle').click();
  await expect(expanded).toBeVisible();
}

async function expectMapReady(page) {
  const desktopMap = page.locator('#desktop-map');
  if (await desktopMap.isVisible()) return;
  await expect(page.locator('#map')).toBeVisible();
}

async function expectEventMarker(page, kind) {
  // The same MapRenderer draws event markers on phones (#map) and desktop (#desktop-map).
  await expect(mapRoot(page).locator('.desktop-event-marker.desktop-event-' + kind)).toBeVisible();
}

// The app shell is served (here: from the service-worker cache while offline). The header, and
// the title in it, only exists on phones' map page as a scrim since the redesign (#83), so a
// phone proves the shell by its page title and bottom navigation instead of the header heading.
async function expectAppShell(page) {
  await expect(page).toHaveTitle('環島路況指揮中心');
  if (isDesktopViewport(page)) {
    await expect(page.getByRole('heading', { name: '環島路況指揮中心' })).toBeVisible();
  } else {
    await expect(page.locator('.bottom-navigation')).toBeVisible();
    await expect(page.locator('#route-collapsed, #route-expanded').first()).toBeVisible();
  }
}

async function openTools(page) {
  if (await page.locator('#desktop-map').isVisible()) {
    await page.locator('#desktop-settings-toggle').click();
    await page.locator('#desktop-open-tools').click();
  } else {
    await page.locator('#nav-tools').click();
  }
}

async function openList(page) {
  if (await page.locator('#desktop-map').isVisible()) {
    await page.locator('#desktop-settings-toggle').click();
    await page.locator('#desktop-open-list').click();
  } else {
    await page.locator('#nav-list').click();
  }
}

async function openMap(page) {
  await page.locator('#nav-map').click();
}

test('ignores an arbitrary Worker override and keeps the production origin', async ({ page }) => {
  await page.goto('/?worker=https://evil.example/collect');
  await expect.poll(() => page.evaluate(() => Config.WORKER_BASE)).toBe(
    'https://taiwan-dashboard-api-production.lucky851228.workers.dev'
  );
  await expect(page.locator('#route-collapsed:visible, #route-expanded:visible')).toBeVisible();
});

function isNationwideCameraRequest(urlString) {
  const url = new URL(urlString);
  if (url.pathname.endsWith('/cam-list.json')) return true;
  return url.pathname.endsWith('/v2/cams') && !url.searchParams.has('bbox');
}

// The app's service worker forwards fetches Playwright cannot intercept; once it controls the page
// the camera list load would bypass the stub below and read the real 2MB snapshot.
test.describe('pages camera snapshot', () => {
  test.use({ serviceWorkers: 'block' });

test('does not download the nationwide camera list on first paint', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'Mobile first-load camera deferral runs on iPhone.');
  const nationwide = [];
  page.on('request', (request) => {
    if (isNationwideCameraRequest(request.url())) nationwide.push(request.url());
  });

  await page.goto(WORKER);
  await expect(page.locator('#route-collapsed, #route-expanded').first()).toBeVisible();
  await waitForMapReady(page);
  await page.waitForTimeout(1500);
  expect(nationwide).toEqual([]);
  expect(await page.evaluate(() => Data.camsState)).toBe('idle');
});

test('loads the nationwide camera list when the traffic tab opens', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'Traffic-tab camera load runs on iPhone.');
  await page.goto(WORKER);
  await waitForMapReady(page);
  expect(await page.evaluate(() => Data.camsState)).toBe('idle');
  await openList(page);
  await expect.poll(() => page.evaluate(() => Data.camsState)).toBe('ready');
  await expect(page.locator('#traffic-camera-title')).toHaveText('監視器快速搜尋');
  await expect(page.locator('.cam-card').first()).toBeVisible();
});

test('loads the validated Pages camera snapshot without waiting for the production Worker', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Camera snapshot behavior runs once.');
  let workerCameraRequests = 0;
  await page.route('**/v2/cams', route => {
    workerCameraRequests += 1;
    return route.abort('failed');
  });
  await page.route('**/cam-list.json?slot=*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([{
      id: 'pages-cam-1',
      name: '台中車站附近測試攝影機',
      lat: 24.137,
      lon: 120.686,
      cam_url: 'https://example.com/camera.jpg'
    }])
  }));

  await page.goto('/');
  await openList(page);
  await expect.poll(() => page.evaluate(() => ({
    state: Data.camsState,
    ids: Data.allCams().map(camera => camera.id)
  }))).toEqual({ state: 'ready', ids: ['pages-cam-1'] });
  expect(workerCameraRequests).toBe(0);
});
});

// Playwright cannot see requests that the page's service worker forwards, and the app's
// worker takes control a moment after first load; block it so the stubbed /v2/cams answer
// is what the page gets no matter when the camera load starts.
test.describe('late camera projection', () => {
  test.use({ serviceWorkers: 'block' });

  test('projects cameras that arrive after the route without rebuilding the route', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chromium', 'Late camera projection behavior runs once.');
    let routeRequests = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/v2/routes') routeRequests += 1;
    });
    let releaseCams;
    const camsHeld = new Promise((resolve) => { releaseCams = resolve; });
    await page.route('**/v2/cams', async (route) => {
      await camsHeld;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'ok',
          updatedAt: new Date().toISOString(),
          data: [{
            id: 'late-route-cam',
            name: '台北車站沿途測試攝影機',
            lat: 25.0478,
            lng: 121.517,
            imageUrl: 'https://example.com/late-camera.jpg'
          }]
        })
      });
    });
    // Route planning starts the camera list immediately, but the response is held
    // until the route is ready so this still covers "cameras arrive after the route".
    await page.addInitScript(() => { window.requestIdleCallback = () => 0; });

    await page.goto(WORKER);
    await waitForMapReady(page);
    await openRoutePlanner(page);
    await page.locator('#js-route-start').fill('25.0478,121.5170');
    await page.locator('#js-route-end').fill('24.7570,121.7530');
    await page.locator('#js-route-btn').click();
    await expect.poll(() => page.evaluate(() => Boolean(AppState.activeRoute && RouteMod.active))).toBe(true);
    expect(await page.evaluate(() => ({ state: Data.camsState, projected: RouteMod.filteredCams.length })))
      .toEqual({ state: 'loading', projected: 0 });
    const routeId = await page.evaluate(() => AppState.activeRoute.routeId);
    await expect.poll(async () => (await readMapFeatures(page, 'desktop-route'))?.length).toBe(1);
    const routeFeatures = await readMapFeatures(page, 'desktop-route');

    releaseCams();
    await expect.poll(() => page.evaluate(() => RouteMod.filteredCams.map(camera => camera.id))).toContain('late-route-cam');
    await expect(page.locator('.desktop-cctv-marker[title="台北車站沿途測試攝影機"]')).toBeVisible();
    // Projection only: same route, no second route request, route geometry untouched.
    expect(await page.evaluate(() => AppState.activeRoute.routeId)).toBe(routeId);
    expect(routeRequests).toBe(1);
    expect(await readMapFeatures(page, 'desktop-route')).toEqual(routeFeatures);
  });
});

test('plans a validated motorcycle route and renders ordered conditions', async ({ page }) => {
  const browserErrors = [];
  const mapProviderFailures = [];
  page.on('console', (message) => {
    if (message.type() === 'error') browserErrors.push(message.text());
  });
  page.on('pageerror', (error) => browserErrors.push(error.message));
  page.on('response', (response) => {
    if (response.status() === 403 && /(?:cartocdn\.com|mapterhorn\.com|api\.maptiler\.com)/.test(response.url())) {
      mapProviderFailures.push(response.url());
    }
  });
  await page.goto(WORKER);
  await expectMapReady(page);

  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  // Desktop keeps the single plate selector in the command header; mobile
  // keeps it inside the expanded route form.
  const desktopRed = page.locator('.desktop-vehicle-tab[data-desktop-plate="red"]');
  if (await desktopRed.isVisible()) {
    await desktopRed.click();
  } else {
    await page.locator('.route-mode-btn[data-plate="red"]').click();
  }
  await page.locator('#js-route-btn').click();

  await expect(page.locator('#route-conditions-panel')).toBeVisible();
  await expandConditionsIfCollapsed(page);
  const desktopMode = await page.locator('#desktop-map').isVisible();
  if (desktopMode) {
    await expect(page.locator('#condition-demo-warning')).toBeHidden();
    await expect(page.locator('.condition-section').first()).toBeHidden();
    await expect(page.locator('#desktop-route-intelligence')).toBeVisible();
  } else {
    await expect(page.locator('#condition-demo-warning')).toBeVisible();
    await expect(page.locator('.condition-section').first()).toBeVisible();
  }
  await expect(page.locator('#condition-validation')).toContainText('安全路線');
  await expect(page.locator('#condition-coverage')).not.toHaveText('--');
  await expect(page.locator('#condition-loading')).toBeHidden();
  await expect(page.locator('#route-camera-strip')).not.toBeVisible();
  const constructionEvent = page.locator(
    '.condition-road-event[data-event-kind="construction"][data-event-impact="controlled"]'
  );
  if (desktopMode) await expect(constructionEvent).toBeHidden();
  else await expect(constructionEvent).toBeVisible();
  await expect(constructionEvent).toContainText('施工');
  await expect(constructionEvent).toContainText('交通管制');
  if (desktopMode) await expect(page.locator('.condition-section.has-road-event[data-event-kind="construction"]')).toBeHidden();
  else await expect(page.locator('.condition-section.has-road-event[data-event-kind="construction"]')).toBeVisible();
  await expectEventMarker(page, 'construction');
  await expect(page.locator('#condition-incidents')).toContainText('1處·1件');
  if (await page.locator('#desktop-map').isVisible()) {
    await expect(mapRoot(page).locator('.desktop-event-construction')).toBeVisible();
  } else {
    await expect(page.locator('#map-legend-event-count')).toContainText('狀況 1');
  }
  await expect(page.locator('#condition-event-coverage')).toContainText('事件來源未回報涵蓋範圍');
  // What MapLibre was told to draw: one traffic feature per route section, and a single
  // location cue (>= 2 points, colored by event kind) for the single official event.
  const sectionOrders = await page.evaluate(() => AppState.routeConditions.sections.map((section) => section.order));
  const sectionFeatures = await readMapFeatures(page, 'desktop-sections');
  expect(sectionFeatures.map((feature) => feature.properties.order)).toEqual(sectionOrders);
  expect(sectionFeatures.every((feature) => feature.geometry.coordinates.length >= 2)).toBe(true);
  const cues = await readMapFeatures(page, 'desktop-events');
  expect(cues).toHaveLength(1);
  expect(cues[0].properties).toMatchObject({ kind: 'construction', color: '#f59e0b' });
  expect(cues[0].geometry.coordinates.length).toBeGreaterThanOrEqual(2);
  expect(await readMapFeatures(page, 'desktop-route')).toHaveLength(1);
  expect(await page.evaluate(() => ({
    partial: window.getRoadEventPresentation({
      kind: 'accident',
      severity: 1
    }).impact,
    semanticEmpty: window.getRoadEventPresentation({
      kind: 'construction',
      blockedLanes: '無占用車道'
    }).impact
  }))).toEqual({
    partial: 'lane_closure',
    semanticEmpty: 'unknown'
  });
  await page.locator('#condition-clear').click();
  await expect(page.locator('#map-legend-event-item')).not.toHaveClass(/has-events/);
  await expect(page.locator('#route-conditions-panel')).toBeHidden();
  // Clearing the route removes every overlay from the map, not just the panel.
  await expect(mapRoot(page).locator('.desktop-event-marker')).toHaveCount(0);
  expect(await readMapFeatures(page, 'desktop-events')).toEqual([]);
  expect(await readMapFeatures(page, 'desktop-sections')).toEqual([]);
  expect(await readMapFeatures(page, 'desktop-route')).toEqual([]);
  let remainingMapFailures = mapProviderFailures.length;
  const unexpectedErrors = browserErrors.filter((message) => {
    if (/Failed to load resource.*404/.test(message)) return false;
    if (remainingMapFailures > 0 && /Failed to load resource.*403/.test(message)) {
      remainingMapFailures -= 1;
      return false;
    }
    return true;
  });
  expect(unexpectedErrors).toEqual([]);
});

test('keeps coordinate-free road events visible without inventing a precise map segment', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Synthetic event-location verification runs once.');
  await page.goto(WORKER);
  await page.evaluate(() => {
    const originalLoad = AppServices.loadRouteConditions;
    AppServices.loadRouteConditions = async (...args) => {
      const payload = await originalLoad(...args);
      const section = payload.data.sections.find((item) => item.incidents?.length);
      const incident = section.incidents[0];
      incident.lat = null;
      incident.lng = null;
      incident.locationApproximate = true;
      return payload;
    };
  });
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();

  const event = page.locator('.condition-road-event[data-event-location="approximate"]');
  await expect(event).toBeHidden();
  await expect(event).toContainText('位置未提供');
  await expect(page.locator('.condition-alert[data-event-location="approximate"]')).toContainText('位置未提供');
  const eventSectionOrder = await event.locator('xpath=ancestor::article[contains(@class,"condition-section")]').getAttribute('data-order');
  await page.locator(`.desktop-route-stop[data-section-order="${eventSectionOrder}"]`).click();
  await expect(page.locator('#desktop-context-alerts')).toContainText('位置未提供');
  await expect(page.locator('#condition-incidents')).toContainText('未定位·1件');
  await expect(page.locator('.condition-section.has-road-event')).toHaveCount(0);
  // No coordinates means nothing is drawn on the map: no marker and no location cue.
  await expect(mapRoot(page).locator('.desktop-event-marker')).toHaveCount(0);
  expect(await readMapFeatures(page, 'desktop-events')).toEqual([]);
  expect(await readMapFeatures(page, 'desktop-sections')).not.toHaveLength(0);
});

test('keeps separate official event locations as separate map markers', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Synthetic multi-location verification runs once.');
  await page.goto(WORKER);
  await page.evaluate(() => {
    const originalLoad = AppServices.loadRouteConditions;
    AppServices.loadRouteConditions = async (...args) => {
      const payload = await originalLoad(...args);
      const section = payload.data.sections.find((item) => item.incidents?.length);
      const original = section.incidents[0];
      section.incidents.push({
        ...original,
        id: 'second-location',
        canonicalId: 'tdx:highway:second-location',
        title: '另一處事故',
        kind: 'accident',
        status: 'scheduled',
        lat: Number(original.lat) + 0.002,
        lng: Number(original.lng) + 0.002
      });
      return payload;
    };
  });
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();

  const markers = mapRoot(page).locator('.desktop-event-marker');
  await expect(markers).toHaveCount(2);
  await expect(mapRoot(page).locator('.desktop-event-construction')).toHaveCount(1);
  await expect(mapRoot(page).locator('.desktop-event-accident')).toHaveCount(1);
  await expect(mapRoot(page).locator('.desktop-event-accident')).toHaveAttribute('aria-label', /另一處事故/);
  await expect(page.locator('#condition-incidents')).toContainText('1處·2件');
  await expect(page.locator('.condition-road-event')).toHaveCount(2);
  const cues = await readMapFeatures(page, 'desktop-events');
  expect(cues.map((cue) => cue.properties.kind).sort()).toEqual(['accident', 'construction']);
  expect(cues.map((cue) => [cue.properties.kind, cue.properties.color]).sort()).toEqual([
    ['accident', '#f43f5e'],
    ['construction', '#f59e0b']
  ]);
  // Two official locations stay two map positions (the markers are not merged into one).
  const positions = await readEventMarkerPositions(page);
  expect(positions).toHaveLength(2);
  expect(new Set(positions.map((position) => position.join(','))).size).toBe(2);
});

test('removes old event colors before drawing a replacement route', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Map layer lifecycle verification runs once.');
  let routeRequests = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/v2/routes') routeRequests += 1;
  });
  await page.goto(WORKER);
  await waitForMapReady(page);
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();
  await expectEventMarker(page, 'construction');
  expect(await readMapFeatures(page, 'desktop-events')).toHaveLength(1);
  expect(await readMapFeatures(page, 'desktop-route')).toHaveLength(1);

  // Replace the route with one whose official conditions report no events at all.
  await page.evaluate(() => {
    const originalLoad = AppServices.loadRouteConditions;
    AppServices.loadRouteConditions = async (...args) => {
      const payload = await originalLoad(...args);
      payload.data.sections.forEach((section) => { section.incidents = []; });
      payload.data.overall.incidentSections = 0;
      return payload;
    };
  });
  // The ready-state desktop layout hides the planner form, so re-run the same request
  // through the route command seam that the form button also ends up calling.
  await page.evaluate(() => Bus.emit('route:request', { action: 'analyze' }));
  await expect.poll(() => routeRequests).toBe(2);
  await expect.poll(() => page.evaluate(() => RouteMod.analyzing)).toBe(false);
  await expect(page.locator('#condition-incidents')).not.toContainText('1處·1件');
  await expect(mapRoot(page).locator('.desktop-event-marker')).toHaveCount(0);
  expect(await readMapFeatures(page, 'desktop-events')).toEqual([]);
  expect(await readMapFeatures(page, 'desktop-sections')).not.toHaveLength(0);
});

test('keeps traffic unknown semantics and safety guidance visible', async ({ page }) => {
  await page.goto(WORKER);
  if (await page.locator('#desktop-map').isVisible()) {
    await expect(page.locator('#desktop-source-note')).toContainText('資料不足');
  } else {
    // Phones: an empty map has nothing grey to explain; the 資料不足 guidance appears in the
    // route sheet, next to the ribbon, once a route exists.
    await openRoutePlanner(page);
    await page.locator('#js-route-start').fill('25.0478,121.5170');
    await page.locator('#js-route-end').fill('24.7570,121.7530');
    await page.locator('#js-route-btn').click();
    await expect(page.locator('#route-conditions-panel')).toBeVisible();
    await page.locator('#condition-toggle').click();
    await expect(page.locator('#condition-ribbon-note')).toBeVisible();
    await expect(page.locator('#condition-ribbon-note')).toContainText('資料不足');
  }
  if (await page.locator('#desktop-map').isVisible()) {
    await page.locator('#desktop-settings-toggle').click();
    await page.locator('#desktop-open-tools').click();
  } else {
    await page.locator('#nav-tools').click();
  }
  await expect(page.getByText(/灰色路段代表資料不足/)).toBeVisible();
});

test('distinguishes a checked route with no incidents from unavailable event sources', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Synthetic coverage semantics run once.');
  await page.goto(WORKER);
  await page.evaluate(() => {
    const originalLoad = AppServices.loadRouteConditions;
    AppServices.loadRouteConditions = async (...args) => {
      const payload = await originalLoad(...args);
      payload.data.sections.forEach((section) => {
        section.incidents = [];
      });
      payload.data.overall.incidentSections = 0;
      payload.data.incidentCoverage = {
        requestedScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
        readyScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
        failedScopes: [],
        unsupportedScopes: ['freeway:scheduled'],
        notRequestedScopes: ['city']
      };
      return payload;
    };
  });
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();
  await page.locator('#condition-toggle').click();

  await expect(page.locator('#condition-collapsed-summary')).toHaveText('沿途未發現狀況');
  await expect(page.locator('#condition-collapsed-summary')).not.toContainText('未回報');
  await expect(page.locator('#condition-incidents')).toHaveText('0 處');
  await expect(page.locator('#condition-event-coverage')).toContainText('高速公路快照');
  await expect(page.locator('#condition-event-status')).toContainText('在已回報來源中');
});

test('keeps legacy Worker event failures partial and unknown', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Legacy Worker compatibility semantics run once.');
  await page.goto(WORKER);
  await page.evaluate(() => {
    const originalLoad = AppServices.loadRouteConditions;
    AppServices.loadRouteConditions = async (...args) => {
      const payload = await originalLoad(...args);
      payload.status = 'ok';
      payload.data.dataMode = 'live';
      payload.data.issues = ['TDX: road events unavailable'];
      delete payload.data.incidentCoverage;
      payload.data.sections.forEach((section) => {
        section.incidents = [];
      });
      payload.data.overall.incidentSections = 0;
      return payload;
    };
  });
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();

  await expect(page.locator('#condition-source-badge')).toHaveText('部分快照');
  await expect(page.locator('#condition-event-coverage')).toContainText('事件來源未回報涵蓋範圍');
  await expect(page.locator('#condition-event-status')).toContainText('未將缺少資料視為「沿途無事件」');
  await expect(page.locator('#condition-event-status')).not.toContainText('沿途未配對到道路事件');
  await expect(page.locator('#condition-incidents')).toHaveText('未回報');
  await expect(page.locator('#condition-collapsed-summary')).toHaveText('事件來源未回報');
});

test('keeps missing legacy coverage partial even without explicit issues', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Missing legacy coverage semantics run once.');
  await page.goto(WORKER);
  await page.evaluate(() => {
    const originalLoad = AppServices.loadRouteConditions;
    AppServices.loadRouteConditions = async (...args) => {
      const payload = await originalLoad(...args);
      payload.status = 'ok';
      payload.data.dataMode = 'live';
      payload.data.issues = [];
      delete payload.data.incidentCoverage;
      payload.data.sections.forEach((section) => {
        section.incidents = [];
      });
      payload.data.overall.incidentSections = 0;
      return payload;
    };
  });
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();

  await expect(page.locator('#condition-source-badge')).toHaveText('部分快照');
  await expect(page.locator('#condition-event-coverage')).toContainText('事件來源未回報涵蓋範圍');
  await expect(page.locator('#condition-event-status')).not.toContainText('沿途未配對到道路事件');
  await expect(page.locator('#condition-incidents')).toHaveText('未回報');
  await expect(page.locator('#condition-collapsed-summary')).toHaveText('事件來源未回報');
});

test('does not claim no incidents when every reported event scope failed', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Failed event-scope semantics run once.');
  await page.goto(WORKER);
  await page.evaluate(() => {
    const originalLoad = AppServices.loadRouteConditions;
    AppServices.loadRouteConditions = async (...args) => {
      const payload = await originalLoad(...args);
      payload.status = 'ok';
      payload.data.dataMode = 'live';
      payload.data.issues = [];
      payload.data.incidentCoverage = {
        requestedScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
        readyScopes: [],
        failedScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
        unsupportedScopes: ['freeway:scheduled'],
        notRequestedScopes: ['city']
      };
      payload.data.sections.forEach((section) => {
        section.incidents = [];
      });
      payload.data.overall.incidentSections = 0;
      return payload;
    };
  });
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();

  await expect(page.locator('#condition-source-badge')).toHaveText('部分快照');
  await expect(page.locator('#condition-event-coverage')).toContainText('道路事件來源目前無法取得');
  await expect(page.locator('#condition-event-status')).not.toContainText('沿途未配對到道路事件');
  await expect(page.locator('#condition-incidents')).toHaveText('未回報');
  await expect(page.locator('#condition-collapsed-summary')).toHaveText('事件來源未回報');
});

test('marks a zero incident count as partially unknown when some event scopes failed', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Partial event-scope semantics run once.');
  await page.goto(WORKER);
  await page.evaluate(() => {
    const originalLoad = AppServices.loadRouteConditions;
    AppServices.loadRouteConditions = async (...args) => {
      const payload = await originalLoad(...args);
      payload.status = 'ok';
      payload.data.dataMode = 'live';
      payload.data.issues = [];
      payload.data.incidentCoverage = {
        requestedScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
        readyScopes: ['highway:live'],
        failedScopes: ['highway:scheduled', 'freeway:live'],
        unsupportedScopes: ['freeway:scheduled'],
        notRequestedScopes: ['city']
      };
      payload.data.sections.forEach((section) => {
        section.incidents = [];
      });
      payload.data.overall.incidentSections = 0;
      return payload;
    };
  });
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();

  await expect(page.locator('#condition-source-badge')).toHaveText('部分快照');
  await expect(page.locator('#condition-incidents')).toHaveText('部分未知');
  await expect(page.locator('#condition-event-coverage')).toContainText('暫時失效');
  await expect(page.locator('#condition-collapsed-summary')).toHaveText('部分事件來源未回報');
  await expect(page.locator('#condition-event-status')).toContainText('在已回報來源中');
});

test('keeps the mobile route planner focused on the active task', async ({ page }) => {
  const viewport = page.viewportSize();
  test.skip(!viewport || viewport.width > 640, 'Mobile density verification only.');

  await page.goto(WORKER);
  await openRoutePlanner(page);

  await expect(page.locator('#route-expanded')).toBeVisible();
  await expect(page.locator('#ride-status-card')).toBeHidden();
  // No route yet, so nothing grey to explain: the 資料不足 key stays hidden while planning.
  await expect(page.locator('.map-legend-item').filter({ hasText: '資料不足' })).toBeHidden();
  await expect(page.locator('.route-title-kicker')).toBeHidden();

  const plannerBox = await page.locator('#route-expanded').boundingBox();
  const navBox = await page.locator('.bottom-navigation').boundingBox();
  expect(plannerBox?.height).toBeLessThanOrEqual(390);
  expect(navBox?.height).toBeLessThanOrEqual(70);
});

test('keeps the fresh mobile screen focused on route planning', async ({ page }) => {
  const viewport = page.viewportSize();
  test.skip(!viewport || viewport.width > 640, 'Mobile first-screen verification only.');

  await page.goto(WORKER);
  await expect(page.locator('body')).toHaveAttribute('data-route-state', 'empty');
  await expect(page.locator('#route-collapsed')).toBeVisible();
  await expect(page.locator('#ride-status-card')).toBeHidden();
  await expect(page.locator('#route-conditions-panel')).toBeHidden();
  await expect(page.locator('#route-camera-strip')).toBeHidden();
  await expect(page.locator('#route-toggle')).toHaveText('輸入起終點');
  await expect(page.locator('#js-gmaps-parse')).toHaveText('解析路線');
  await expect(page.locator('#js-route-btn')).toContainText('建立安全路線');
  await expect(page.locator('.bottom-navigation .nav-it').nth(0)).toContainText('規劃');
  await expect(page.locator('.bottom-navigation .nav-it').nth(1)).toContainText('路況');
  await expect(page.locator('.bottom-navigation .nav-it').nth(2)).toContainText('工具');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
});

test('lets users optionally hide and restore the top clock and route banner', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.removeItem('tw_ui_clock_hidden_v1');
    localStorage.removeItem('tw_ui_route_banner_hidden_v1');
  });
  await page.goto(WORKER);

  if ((page.viewportSize()?.width || 0) <= 640) {
    // Phone redesign (#83): the map page has no header bar, so there is no clock to hide or
    // restore and the Tools page does not offer a switch for it.
    await expect(page.locator('#js-clock-wrap')).toBeHidden();
    await openTools(page);
    await expect(page.locator('#js-clock-setting')).toBeHidden();
  } else {
    await expect(page.locator('#js-clock-wrap')).toBeVisible();
    await page.locator('#js-clock-hide').click();
    await expect(page.locator('#js-clock-wrap')).toBeHidden();

    await openTools(page);
    await expect(page.locator('#js-clock-setting')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#js-clock-setting-state')).toHaveText('已隱藏');
    await page.locator('#js-clock-setting').click();
    await expect(page.locator('#js-clock-wrap')).toBeVisible();
  }

  if ((page.viewportSize()?.width || 0) >= 1200) {
    await page.locator('#desktop-settings-toggle').click();
    await expect(page.locator('#desktop-banner-setting')).toHaveAttribute('aria-pressed', 'false');
    await page.locator('#desktop-banner-setting').click();
    await expect(page.locator('#desktop-banner-setting')).toHaveAttribute('aria-pressed', 'true');
    return;
  }

  await openMap(page);
  await page.evaluate(() => {
    const banner = document.querySelector('#js-route-banner');
    banner?.classList.remove('hidden');
    banner?.classList.add('flex');
  });
  await expect(page.locator('#js-route-banner')).toBeVisible();
  await page.locator('#js-rb-hide').click();
  await expect(page.locator('#js-route-banner')).toBeHidden();

  await openTools(page);
  await expect(page.locator('#js-route-banner-setting')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#js-route-banner-setting').click();
  await openMap(page);
  await page.evaluate(() => {
    const banner = document.querySelector('#js-route-banner');
    banner?.classList.remove('hidden');
    banner?.classList.add('flex');
  });
  await expect(page.locator('#js-route-banner')).toBeVisible();
});

test('makes tool empty states actionable without changing the three-page navigation', async ({ page }) => {
  await page.goto(WORKER);
  await openTools(page);

  const startRoute = page.locator('#ride-checklist [data-route-action="start-route"]');
  await expect(startRoute).toBeVisible();
  await startRoute.click();
  await expect(page.locator('#pg-map')).toHaveClass(/active/);
  await expect(page.locator('#route-expanded')).toBeVisible();
  await expect(page.locator('#js-route-start')).toBeFocused();

  await openTools(page);
  await page.locator('#favorites-tools-list [data-route-action="browse-cameras"]').click();
  await expect(page.locator('#pg-list')).toHaveClass(/active/);
  await expect(page.locator('#js-search')).toBeFocused();
});

test('mobile logo returns from tools without clearing the active route', async ({ page }) => {
  const viewport = page.viewportSize();
  test.skip(!viewport || viewport.width > 640, 'Mobile logo verification only.');
  await page.goto(WORKER);
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();
  await expect(page.locator('#route-conditions-panel')).toBeVisible();
  const routeId = await page.evaluate(() => AppState.activeRoute.routeId);
  await openTools(page);
  await page.locator('#brand-home').click();
  await expect(page.locator('#pg-map')).toHaveClass(/active/);
  await expect(page.locator('body')).toHaveAttribute('data-route-state', 'ready');
  await expect.poll(() => page.evaluate(() => AppState.activeRoute.routeId)).toBe(routeId);
});

test('keeps the completed mobile route map-first with compact controls', async ({ page }) => {
  const viewport = page.viewportSize();
  test.skip(!viewport || viewport.width > 640, 'Mobile density verification only.');

  await page.addInitScript(() => localStorage.setItem('tw_pwa_install_dismissed_v1', '1'));
  await page.goto(WORKER);
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();
  await expect(page.locator('#route-conditions-panel')).toBeVisible();
  await expect(page.locator('#condition-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#route-toggle')).toHaveText('調整');
  await page.evaluate(() => {
    document.querySelector('#pwa-update-banner')?.classList.remove('hidden');
  });
  await expect(page.locator('#condition-collapsed-summary')).toContainText('狀況 1處');
  await expect(page.locator('.condition-road-event')).toBeHidden();

  const status = page.locator('#ride-status-card');
  await expect(status).toBeHidden();
  await expect(page.locator('#js-route-status')).toBeHidden();
  await expect(page.locator('#js-route-banner')).toBeHidden();
  // Visibility and collapsed state precede the sheetRise animation's final position.
  // Wait for the panel's own animation, without waiting for looping child indicators.
  await page.locator('#route-conditions-panel').evaluate(panel =>
    // A cancelled animation rejects `finished` with AbortError; it has stopped either way.
    Promise.all(panel.getAnimations().map(animation => animation.finished.catch(() => {})))
  );
  const [routeBox, conditionsBox, navBox] = await Promise.all([
    page.locator('#route-collapsed').boundingBox(),
    page.locator('#route-conditions-panel').boundingBox(),
    page.locator('.bottom-navigation').boundingBox()
  ]);
  // Redesign (#83) budget at 390x664: top card 60px, collapsed conditions peek sheet 112px.
  expect(routeBox?.height).toBeLessThanOrEqual(64);
  expect(conditionsBox?.height).toBeLessThanOrEqual(116);
  expect(
    routeBox && conditionsBox && conditionsBox.y - (routeBox.y + routeBox.height)
  ).toBeGreaterThanOrEqual(350);
  expect(navBox && conditionsBox && conditionsBox.y + conditionsBox.height <= navBox.y).toBe(true);

  await page.locator('#condition-toggle').click();
  await expect(page.locator('#condition-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.condition-road-event[data-event-kind="construction"]')).toBeVisible();
  await expect(status).toBeHidden();
  await page.locator('#condition-clear').click();
  await expect(page.locator('body')).toHaveAttribute('data-route-state', 'empty');
  await expect(status).toBeHidden();
});

test('keeps collapsed route actions and summary inside a short 320px screen', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Small-viewport geometry runs once.');
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => localStorage.setItem('tw_pwa_install_dismissed_v1', '1'));
  await page.goto(WORKER);
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();

  await expect(page.locator('#condition-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#condition-collapsed-summary')).toBeVisible();
  await expect(page.locator('#condition-refresh')).toBeHidden();
  const [panelBox, headBox, clearBox, toggleBox] = await Promise.all([
    page.locator('#route-conditions-panel').boundingBox(),
    page.locator('.condition-panel-head').boundingBox(),
    page.locator('#condition-clear').boundingBox(),
    page.locator('#condition-toggle').boundingBox()
  ]);
  expect(panelBox && headBox && headBox.y + headBox.height <= panelBox.y + panelBox.height + 1).toBe(true);
  expect(panelBox && clearBox && clearBox.y + clearBox.height <= panelBox.y + panelBox.height + 1).toBe(true);
  expect(panelBox && toggleBox && toggleBox.y + toggleBox.height <= panelBox.y + panelBox.height + 1).toBe(true);
});

test('surfaces a conditions refresh failure even when the mobile panel was collapsed', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'Collapsed failure visibility verification runs on iPhone.');
  await page.addInitScript(() => localStorage.setItem('tw_pwa_install_dismissed_v1', '1'));
  await page.goto(WORKER);
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();
  await expect(page.locator('#route-conditions-panel')).toBeVisible();
  await expect(page.locator('#condition-toggle')).toHaveAttribute('aria-expanded', 'false');
  await page.evaluate(() => {
    AppServices.loadRouteConditions = () => Promise.reject(new Error('測試更新失敗'));
    RouteConditionsMod.refresh();
  });

  await expect(page.locator('#route-conditions-panel')).not.toHaveClass(/is-collapsed/);
  await expect(page.locator('#condition-error')).toBeVisible();
  // Snapshot-honesty copy (#78): what happened and what to do, never the raw engineering error.
  await expect(page.locator('#condition-error')).toContainText('沿途路況快照暫時無法取得');
  await expect(page.locator('#condition-error')).toContainText('稍後再試');
  await expect(page.locator('#condition-error')).not.toContainText('測試更新失敗');
  await expect(page.locator('#condition-retry')).toBeVisible();
  await expect(page.locator('#condition-source-badge')).toHaveText('更新失敗');
  await expect(page.locator('#condition-toggle')).toHaveAttribute('aria-expanded', 'true');
});

test('turns a hanging conditions request into an actionable timeout', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'Conditions timeout UX runs on iPhone.');
  await page.addInitScript(() => localStorage.setItem('tw_pwa_install_dismissed_v1', '1'));
  await page.goto(WORKER);
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();
  await expect(page.locator('#route-conditions-panel')).toBeVisible();
  await page.evaluate(() => {
    // 1000 ms is the shortest timeout the request layer honours (services.js clamps anything lower).
    Config.CONDITIONS_TIMEOUT_MS = 1000;
    window.__realFetch = window.fetch;
    window.fetch = (input, options) => String(input).includes('/conditions')
      ? new Promise(() => {})
      : window.__realFetch(input, options);
    RouteConditionsMod.refresh();
  });

  // A request that never answers must still end in a visible, actionable failure. The app gives
  // up after the timeout above; the wait here is only patience for a busy CPU, not a speed claim.
  await expect(page.locator('#condition-error')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#condition-error')).toContainText('沿途路況快照暫時無法取得');
  await expect(page.locator('#condition-error')).toContainText('稍後再試');
  await expect(page.locator('#condition-source-badge')).toHaveText('更新失敗');
  await expect(page.locator('#condition-event-status')).toContainText('目前沒有可用的快照資料');

  // ...and the retry it offers works once the network answers again.
  await page.evaluate(() => {
    Config.CONDITIONS_TIMEOUT_MS = 8000;
    window.fetch = window.__realFetch;
  });
  await page.locator('#condition-retry').click();
  await expect(page.locator('#condition-error')).toBeHidden();
  await expect(page.locator('#condition-source-badge')).not.toHaveText('更新失敗');
});

// This case asserts the healthy provider path. A controlling Service Worker can
// bypass Playwright's MapTiler fixture after reload and produce real 403s, which
// now correctly select the OpenFreeMap fallback instead of showing MapTiler.
test.describe('healthy basemap theme persistence', () => {
  test.use({ serviceWorkers: 'block' });
  test('keeps the light theme and map tiles consistent after reload', async ({ page }) => {
    test.skip((page.viewportSize()?.width || 0) >= 1200, 'Desktop MapLibre uses its own raster style.');
    // Phone map: a dark basemap layer ('base') and a light one ('mobile-base-light', MapTiler
    // dataviz-light); the theme decides which of the two is shown.
    const basemap = () => page.evaluate(() => {
      const map = window.MapMod && window.MapMod.map;
      if (!map || !map.getLayer('mobile-base-light')) return null;
      const tiles = map.getStyle().sources['mobile-base-light'].tiles || [];
      return {
        dark: map.getLayoutProperty('base', 'visibility'),
        light: map.getLayoutProperty('mobile-base-light', 'visibility'),
        lightTiles: tiles[0] && decodeURIComponent(new URL(tiles[0]).pathname)
      };
    });
    await page.goto(WORKER);
    await expect.poll(basemap).toMatchObject({ dark: 'visible', light: 'none' });
    await page.locator('#js-theme').click();
    await expect(page.locator('body')).toHaveClass(/light/);
    await expect.poll(basemap).toEqual({
      dark: 'none',
      light: 'visible',
      lightTiles: '/maps/dataviz-light/{z}/{x}/{y}.png'
    });
    await page.reload();
    await expect(page.locator('body')).toHaveClass(/light/);
    await expect.poll(basemap).toMatchObject({ dark: 'none', light: 'visible' });
  });
});

test('shows useful route suggestions from the first character without remote autocomplete', async ({ page }) => {
  let geocodeRequests = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/v2/geocode') geocodeRequests += 1;
  });
  await page.goto(WORKER);
  await openRoutePlanner(page);

  const start = page.locator('#js-route-start');
  await start.fill('台');
  const box = page.locator('#suggest-start');
  await expect(box).toBeVisible();
  await expect(start).toHaveAttribute('aria-expanded', 'true');
  await expect(box.locator('.suggest-item')).toHaveCount(6);
  await expect(box.locator('.suggest-item').first()).toContainText('台北');
  expect((await box.boundingBox())?.height).toBeGreaterThan(0);

  await start.press('ArrowDown');
  await start.press('Enter');
  await expect(start).toHaveValue('台北');
  await expect(start).toHaveAttribute('aria-expanded', 'false');

  await start.fill('信義');
  await expect(box.locator('.suggest-item').first()).toContainText('信義區');
  await box.locator('.suggest-item').first().click();
  await expect(start).toHaveValue('信義區');
  expect(await start.evaluate((input) => input.dataset.routePoint || '')).toBe('');

  await start.fill('淡水');
  await box.locator('.suggest-item').first().click();
  await expect(start).toHaveValue('淡水');
  expect(await start.evaluate((input) => input.dataset.routePoint)).toBe('25.1676,121.445');

  await start.fill('台北101');
  await expect(box).toBeHidden();
  expect(await start.evaluate((input) => input.dataset.routePoint || '')).toBe('');
  expect(geocodeRequests).toBe(0);
});

test('preserves an unsupported pasted route and always clears its loading state', async ({ page }) => {
  await page.goto(WORKER);
  await openRoutePlanner(page);

  const importInput = page.locator('#js-gmaps-url');
  await importInput.fill('這不是路線連結');
  await page.locator('#js-gmaps-parse').click();
  await expect(importInput).toHaveValue('這不是路線連結');
  await expect(page.locator('#js-gmaps-status')).toBeHidden();

  const collapsedInput = page.locator('#route-paste-input');
  await collapsedInput.evaluate((input) => {
    const clipboard = new DataTransfer();
    clipboard.setData('text', '仍然不是路線連結');
    input.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: clipboard
    }));
  });
  await expect(collapsedInput).toHaveValue('仍然不是路線連結');
  await expect(page.locator('#js-route-status')).toHaveText('');
});

test('keeps selected place labels while routing with their local coordinates', async ({ page }) => {
  let geocodeRequests = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/v2/geocode') geocodeRequests += 1;
  });
  await page.goto(WORKER);
  await openRoutePlanner(page);

  const start = page.locator('#js-route-start');
  await start.fill('台中市政');
  await page.locator('#suggest-start .suggest-item').filter({ hasText: '台中市政府' }).click();
  await expect(start).toHaveValue('台中市政府');

  const end = page.locator('#js-route-end');
  await end.fill('奇');
  await page.locator('#suggest-end .suggest-item').filter({ hasText: '奇美博物館' }).click();
  await expect(end).toHaveValue('奇美博物館');

  const routeRequestPromise = page.waitForRequest((request) =>
    request.method() === 'POST' && new URL(request.url()).pathname === '/v2/routes'
  );
  await page.locator('#js-route-btn').click();
  const routeRequest = await routeRequestPromise;
  const body = routeRequest.postDataJSON();
  expect(body.locations).toMatchObject([
    { lat: 24.1618, lng: 120.6466 },
    { lat: 22.9346, lng: 120.226 }
  ]);
  await expect(page.locator('#route-conditions-panel')).toBeVisible();
  expect(geocodeRequests).toBe(0);
});

test('retries one transient geocode and route network failure', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop network retry verification only.');
  await page.goto(WORKER);
  await page.evaluate(() => {
    const originalFetch = window.fetch.bind(window);
    window.__networkRetryCounts = { geocode: 0, route: 0 };
    window.fetch = (input, options) => {
      const url = new URL(String(input), window.location.href);
      if (url.pathname === '/v2/geocode') {
        window.__networkRetryCounts.geocode += 1;
        if (window.__networkRetryCounts.geocode === 1) return Promise.reject(new TypeError('Failed to fetch'));
        // The Worker geocodes through Nominatim, which a hermetic run cannot reach (and the
        // page's service worker hides from Playwright routes): answer successful geocodes
        // here so the only transient failure is the injected first one.
        const stations = { 台中車站: [24.1371092, 120.6868719], 桃園車站: [24.9893416, 121.3135656] };
        const name = url.searchParams.get('q');
        const [lat, lng] = stations[name];
        return Promise.resolve(new Response(JSON.stringify({
          status: 'ok',
          updatedAt: new Date().toISOString(),
          data: [{ name, displayName: name, sub: '', lat, lng, type: 'station' }]
        }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (url.pathname === '/v2/routes' && String(options?.method || 'GET').toUpperCase() === 'POST') {
        window.__networkRetryCounts.route += 1;
        if (window.__networkRetryCounts.route === 1) return Promise.reject(new TypeError('Failed to fetch'));
      }
      return originalFetch(input, options);
    };
  });
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('台中車站');
  await page.locator('#js-route-end').fill('桃園車站');
  // The place-suggestion list drops over the plan button while the field is focused. Dismiss
  // it (Escape) instead of picking a suggestion: picking one would supply coordinates and
  // skip the geocode requests this test exists to exercise.
  await page.locator('#js-route-end').press('Escape');
  await expect(page.locator('#suggest-end')).toBeHidden();
  await page.locator('#js-route-btn').click();

  await expect(page.locator('#route-conditions-panel')).toBeVisible();
  await expect(page.locator('#js-route-status')).not.toContainText('Failed to fetch');
  await expect.poll(() => page.evaluate(() => window.__networkRetryCounts)).toEqual({ geocode: 3, route: 2 });
});

test('labels a house-number road fallback as an approximate location', async ({ page }) => {
  await page.goto(WORKER);
  await page.evaluate(() => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, options) => {
      const url = new URL(String(input), window.location.href);
      if (url.pathname === '/v2/geocode') {
        const query = url.searchParams.get('q') || '';
        if (query.includes('文化路一段188號')) {
          return Promise.resolve(new Response(JSON.stringify({
            status: 'ok',
            updatedAt: new Date().toISOString(),
            data: [{
              name: '文化路一段',
              displayName: '文化路一段, 板橋區, 新北市, 臺灣',
              sub: '概略位置 · 板橋區、新北市',
              lat: 25.013,
              lng: 121.463,
              type: 'primary',
              approximate: true,
              precision: 'road'
            }]
          }), { status: 200, headers: { 'content-type': 'application/json' } }));
        }
      }
      return originalFetch(input, options);
    };
  });
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('新北市板橋區文化路一段188號');
  await page.locator('#js-route-end').fill('台北車站');
  const endSuggest = page.locator('#suggest-end .suggest-item').filter({ hasText: '台北車站' });
  if (await endSuggest.count()) await endSuggest.first().click();
  await page.locator('#js-route-btn').click();
  await expect(page.locator('#js-route-geocode-note')).toBeVisible();
  await expect(page.locator('#js-route-geocode-note')).toContainText('概略位置');
  await expect(page.locator('#js-route-geocode-note')).toContainText('文化路一段');
});

test('replaces a repeated route network failure with a Chinese recovery message', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop network failure UX verification only.');
  await page.goto(WORKER);
  await page.evaluate(() => {
    const originalFetch = window.fetch.bind(window);
    window.__routeFailureAttempts = 0;
    window.fetch = (input, options) => {
      const url = new URL(String(input), window.location.href);
      if (url.pathname === '/v2/routes' && String(options?.method || 'GET').toUpperCase() === 'POST') {
        window.__routeFailureAttempts += 1;
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      return originalFetch(input, options);
    };
  });
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('24.1371092,120.6868719');
  await page.locator('#js-route-end').fill('24.9893416,121.3135656');
  await page.locator('#js-route-btn').click();

  await expect(page.locator('#js-route-status')).toContainText('路線服務連線不穩定');
  await expect(page.locator('#js-route-status')).not.toContainText('Failed to fetch');
  await expect.poll(() => page.evaluate(() => window.__routeFailureAttempts)).toBe(2);
  await expect(page.locator('body')).toHaveAttribute('data-route-state', 'empty');
});

test('keeps a cleared route empty when an older conditions request finishes', async ({ page }) => {
  await page.goto(WORKER);
  await waitForMapReady(page);
  await page.evaluate(() => {
    window.__releaseConditions = null;
    AppServices.loadRouteConditions = function() {
      return new Promise((resolve) => {
        window.__releaseConditions = function() {
          resolve({
            status: 'ok',
            data: { overall: {}, sections: [] },
            updatedAt: new Date().toISOString()
          });
        };
      });
    };
  });
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();
  await expect.poll(() => page.evaluate(() => typeof window.__releaseConditions)).toBe('function');

  await page.evaluate(() => RouteMod.clear());
  // Resolve the late answer, then let every handler it triggers run before looking.
  await page.evaluate(async () => {
    window.__releaseConditions();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  const clearedState = await page.evaluate(() => ({
    routeAllPoints: AppState.routeAllPoints,
    routeConditions: AppState.routeConditions
  }));
  expect(clearedState).toEqual({
    routeAllPoints: [],
    routeConditions: null
  });
  await expect(page.locator('#route-conditions-panel')).toBeHidden();
  // The late conditions must not repaint anything on the map either.
  await expect(mapRoot(page).locator('.desktop-start-marker, .desktop-end-marker')).toHaveCount(0);
  await expect(mapRoot(page).locator('.desktop-event-marker')).toHaveCount(0);
  expect(await readMapFeatures(page, 'desktop-sections')).toEqual([]);
  expect(await readMapFeatures(page, 'desktop-route')).toEqual([]);
});

test('does not restore a route whose analysis finishes after it was cleared', async ({ page }) => {
  await page.goto(WORKER);
  await waitForMapReady(page);
  await page.evaluate(() => {
    window.__releaseRouteAnalysis = null;
    const createRoute = AppServices.createRoute;
    // Hold the analysis back, then let the Worker's real (valid, safe) answer through late:
    // an invalid payload would be rejected on its own and prove nothing about staleness.
    AppServices.createRoute = function(...args) {
      return new Promise((resolve, reject) => {
        window.__releaseRouteAnalysis = function() {
          return createRoute.apply(AppServices, args).then(resolve, reject);
        };
      });
    };
  });
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();
  await expect.poll(() => page.evaluate(() => typeof window.__releaseRouteAnalysis)).toBe('function');

  await page.evaluate(() => RouteMod.clear());
  // Resolve the late answer, then let every handler it triggers run before looking.
  await page.evaluate(async () => {
    await window.__releaseRouteAnalysis();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  const clearedState = await page.evaluate(() => ({
    activeRoute: AppState.activeRoute,
    routeAllPoints: AppState.routeAllPoints,
    routeActive: RouteMod.active,
    analyzing: RouteMod.analyzing
  }));
  expect(clearedState).toEqual({
    activeRoute: null,
    routeAllPoints: [],
    routeActive: false,
    analyzing: false
  });
  // ...and no route line or start/end marker was drawn for the discarded analysis.
  expect((await readMapFeatures(page, 'desktop-route')) || []).toEqual([]);
  await expect(mapRoot(page).locator('.desktop-start-marker, .desktop-end-marker')).toHaveCount(0);
});

test('preserves ordered Google Maps waypoints when importing a route', async ({ page }) => {
  let routeRequests = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/v2/routes') routeRequests += 1;
  });
  await page.goto(WORKER);
  await expect.poll(() => page.evaluate(() => Config.WORKER_BASE)).toBe(workerOrigin);
  await openRoutePlanner(page);
  await page.locator('#js-gmaps-url').fill(
    'https://www.google.com/maps/dir/25.0478,121.5170/24.9500,121.6200/24.7570,121.7530'
  );
  await page.locator('#js-gmaps-parse').click();
  await expect(page.locator('#js-route-start')).toHaveValue('25.0478,121.5170');
  await expect(page.locator('#js-route-end')).toHaveValue('24.7570,121.7530');
  await expect(page.locator('.wp-input')).toHaveCount(1);
  await expect(page.locator('.wp-input')).toHaveValue('24.9500,121.6200');
  await expandConditionsIfCollapsed(page);
  if (await page.locator('#desktop-map').isVisible()) {
    await expect(page.locator('.condition-section').first()).toBeHidden();
    await expect(page.locator('#desktop-route-intelligence')).toBeVisible();
  } else {
    await expect(page.locator('.condition-section').first()).toBeVisible();
  }
  expect(routeRequests).toBe(1);
  const route = await page.evaluate(() => AppState.activeRoute);
  expect(route.locations).toHaveLength(3);
  expect(route.distanceKm).toBeGreaterThan(40);

  const googleLink = page.locator('#nav-google');
  await expect(googleLink).toHaveAttribute('target', '_blank');
  await expect(googleLink).toHaveAttribute('rel', /noopener/);
  await expect(googleLink).toHaveAttribute('aria-disabled', 'false');
  const googleUrl = await googleLink.getAttribute('href');
  const googleParams = new URL(googleUrl).searchParams;
  expect(googleParams.get('api')).toBe('1');
  expect(googleParams.get('dir_action')).toBe('navigate');
  expect(googleParams.get('travelmode')).toBe('two-wheeler');
  const googleWaypoints = (googleParams.get('waypoints') || '').split('|').filter(Boolean);
  expect(googleWaypoints.length).toBeGreaterThan(0);
  expect(googleWaypoints.length).toBeLessThanOrEqual(3);
  expect(googleWaypoints).toContain('24.950000,121.620000');

  const appleLink = page.locator('#nav-apple');
  await expect(appleLink).toHaveAttribute('target', '_blank');
  await expect(appleLink).toHaveAttribute('rel', /noopener/);
  await expect(appleLink).toHaveAttribute(
    'href',
    /saddr=25\.047800%2C121\.517000&daddr=24\.950000%2C121\.620000/
  );
  if (await page.locator('#desktop-map').isVisible()) {
    await page.locator('#desktop-condition-info-toggle').click();
    await page.locator('#desktop-nav-apple').click();
  } else {
    await appleLink.click();
  }
  await expect(page.locator('.apple-leg-button')).toHaveCount(2);
  await expect(page.locator('.apple-leg-button').first()).toHaveAttribute(
    'href',
    /saddr=25\.047800%2C121\.517000&daddr=24\.950000%2C121\.620000/
  );
});

test('lists nationwide road events on the 路況 tab without planning corridor routes', async ({ page }) => {
  const routePosts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/v2/routes')) routePosts.push(request.url());
  });
  await page.goto(WORKER);
  await openList(page);
  await expect(page.locator('#traffic-events-section')).toBeVisible();
  await expect(page.locator('#traffic-mountain-strip .traffic-mountain-card').first()).toBeVisible();
  await expect(page.locator('#js-search')).toBeVisible();
  await expect(page.locator('#traffic-events-list .traffic-event-card').first()).toBeVisible();
  await expect(page.locator('#traffic-events-list')).toContainText('國道1號施工');
  await expect(page.locator('#traffic-events-note')).not.toContainText('目前沒有可列出的道路事件');
  expect(routePosts).toEqual([]);
});

test('keeps a saved camera after reload', async ({ page }) => {
  await page.goto(WORKER);
  await openList(page);
  const firstCard = page.locator('.cam-card').first();
  await expect(firstCard).toBeVisible();
  const cameraId = await firstCard.getAttribute('data-id');
  await firstCard.locator('.card-favorite-btn').click();
  await expect.poll(async () => page.evaluate(() => {
    return JSON.parse(localStorage.getItem('tw_favorites_v2') || '[]').length;
  })).toBe(1);

  await page.reload();
  await openTools(page);
  await expect(page.locator(`#favorites-tools-list [data-open-favorite="${cameraId}"]`)).toBeVisible();
});

test('keeps all large camera result sets reachable through progressive loading', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Synthetic large-list verification runs once.');
  await page.goto(WORKER);
  await page.evaluate(() => Data.ensureCams());
  await expect.poll(() => page.evaluate(() => Data.allCams().length)).toBeGreaterThan(0);
  await page.evaluate(() => {
    const source = Data.allCams()[0];
    const cameras = Array.from({ length: 205 }, (_, index) => ({
      ...source,
      id: `synthetic-${index}`,
      name: `測試攝影機 ${index}`,
      searchText: `測試攝影機 ${index}`
    }));
    Data.allCams = () => cameras;
    // ListMod is private to the bundle (#61); a camera-data update is the public way to
    // make the list re-render from Data.allCams().
    Bus.emit('cams:updated');
  });
  await openList(page);

  await expect(page.locator('.cam-card')).toHaveCount(200);
  await expect(page.locator('.list-load-more')).toContainText('200 / 205');
  await page.locator('.list-load-more').click();
  await expect(page.locator('.cam-card')).toHaveCount(205);
  await expect(page.locator('.list-load-more')).toHaveCount(0);
});

test('does not interrupt first load and keeps a fixed iPhone install entry', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'iPhone Safari install guidance verification only.');
  await page.addInitScript(() => {
    if (sessionStorage.getItem('pwa-test-initialized')) return;
    localStorage.removeItem('tw_pwa_install_dismissed_v1');
    localStorage.removeItem('tw_pwa_install_prompted_v2');
    sessionStorage.setItem('pwa-test-initialized', '1');
  });
  await page.goto(WORKER);

  const sheet = page.locator('#pwa-install-sheet');
  await expect(page.locator('#pwa-install-nudge')).toBeHidden();
  await expect(sheet).toBeHidden();

  await page.locator('#nav-tools').click();
  await expect(page.locator('#pwa-install-open')).toBeVisible();
  await page.locator('#pwa-install-open').click();
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('加入主畫面');
  await page.locator('#pwa-install-done').click();
  await expect(sheet).toBeHidden();
});


test('shows one non-blocking install nudge after the first live safe route', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'iPhone Safari install guidance verification only.');
  await page.addInitScript(() => {
    if (sessionStorage.getItem('pwa-live-test-initialized')) return;
    localStorage.removeItem('tw_pwa_install_dismissed_v1');
    localStorage.removeItem('tw_pwa_install_prompted_v2');
    sessionStorage.setItem('pwa-live-test-initialized', '1');
  });
  await page.goto(WORKER);
  await page.evaluate(() => {
    const originalLoad = AppServices.loadRouteConditions;
    AppServices.loadRouteConditions = async (...args) => {
      const payload = await originalLoad(...args);
      payload.data = { ...payload.data, dataMode: 'live' };
      return payload;
    };
  });
  await expect(page.locator('#pwa-install-nudge')).toBeHidden();
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();

  const nudge = page.locator('#pwa-install-nudge');
  const sheet = page.locator('#pwa-install-sheet');
  await expect(page.locator('#condition-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(nudge).toBeVisible();
  await expect(sheet).toBeHidden();
  await expect(page.locator('#pwa-install-nudge-open')).toBeVisible();
  await page.locator('#pwa-install-nudge-open').click();
  await expect(nudge).toBeHidden();
  await expect(sheet).toBeVisible();
  await page.locator('#pwa-install-done').click();
  await page.reload();
  await expect(nudge).toBeHidden();
  await expect(sheet).toBeHidden();
  await expect.poll(() => page.evaluate(() => Boolean(localStorage.getItem('tw_pwa_install_prompted_v2')))).toBe(true);
});

test('does not prompt for fixture conditions', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'iPhone Safari install guidance verification only.');
  await page.addInitScript(() => {
    localStorage.removeItem('tw_pwa_install_dismissed_v1');
    localStorage.removeItem('tw_pwa_install_prompted_v2');
  });
  await page.goto(WORKER);
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();
  await expandConditionsIfCollapsed(page);
  await expect(page.locator('#condition-demo-warning')).toBeVisible();
  await expect(page.locator('#pwa-install-nudge')).toBeHidden();
  await expect(page.locator('#pwa-install-sheet')).toBeHidden();
});

test('does not auto prompt outside iPhone Safari or standalone mode', async ({ page }, testInfo) => {
  await page.addInitScript((standalone) => {
    localStorage.removeItem('tw_pwa_install_dismissed_v1');
    localStorage.removeItem('tw_pwa_install_prompted_v2');
    if (standalone) {
      Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    }
  }, testInfo.project.name === 'iphone');
  await page.goto(WORKER);
  await expect(page.locator('#pwa-install-nudge')).toBeHidden();
  await expect(page.locator('#pwa-install-sheet')).toBeHidden();
});

test('keeps install guidance absent on tablet use', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'tablet', 'Automatic install guidance is intentionally iPhone-only.');
  await page.addInitScript(() => {
    localStorage.removeItem('tw_pwa_install_dismissed_v1');
    localStorage.removeItem('tw_pwa_install_prompted_v2');
  });
  await page.goto(WORKER);
  await expect(page.locator('#pwa-install-nudge')).toBeHidden();
  await expect(page.locator('#pwa-install-sheet')).toBeHidden();
});

test('uses foreground location only after the location button is pressed', async ({ page, context }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Deterministic permission verification runs in Chromium.');
  await context.grantPermissions(['geolocation'], { origin: 'http://127.0.0.1:4173' });
  await context.setGeolocation({ latitude: 24.1618, longitude: 120.6466, accuracy: 18 });
  await page.goto(WORKER);
  await expect(page.locator('#js-route-start')).toHaveValue('');
  await page.locator('#js-loc').click();
  await expect(page.locator('#js-route-start')).toHaveValue('24.161800,120.646600');
});

test('keeps manual route entry available when location is denied', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Deterministic denial verification runs in Chromium.');
  await page.addInitScript(() => {
    localStorage.setItem('tw_desktop_basemap_v1', 'dark');
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition(_success, error) {
          error({ code: 1 });
        }
      }
    });
  });
  await page.goto(WORKER);
  await page.locator('#js-loc').click();
  await expect(page.locator('#toast')).toContainText('請允許位置權限');
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('台中市政府');
  await expect(page.locator('#js-route-start')).toHaveValue('台中市政府');
});

test('keeps the PWA shell offline without serving stale API data', async ({ page, context, browserName }, testInfo) => {
  test.skip(browserName !== 'chromium', 'Offline service-worker verification runs in Chromium.');
  // 1. Online, on the shared server: build a safe route; the app saves its snapshot.
  await page.goto(WORKER);
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();
  await expect(page.locator('#route-conditions-panel')).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const snapshot = JSON.parse(localStorage.getItem('tw_last_route_snapshot_v1') || 'null');
    return snapshot?.route?.validation?.status;
  })).toBe('safe');
  const saved = await page.evaluate(() => Object.fromEntries(
    Object.keys(localStorage).filter((key) => key.startsWith('tw_')).map((key) => [key, localStorage.getItem(key)])
  ));

  // 2. The offline part runs on a throwaway `localhost` origin carrying the same saved state: the
  // service worker treats every 127.0.0.1 request as API traffic (network only), so on the shared
  // server its styles and scripts only "worked offline" in browsers whose offline emulation missed
  // the worker's own fetches (older Chromium; Chrome 149 does not - CSS and JS failed to load).
  // (The Worker's CORS list does not include a random port, hence the route is built in step 1.)
  const site = await startStaticOrigin({ overrides: {
    '/v2/weather': JSON.stringify({
      status: 'ok', updatedAt: new Date().toISOString(), data: { 台北市: { temp: 27 } }
    })
  } });
  page.on('close', () => site.stop());
  await page.goto(`${site.origin}/?worker=${workerOrigin}`);
  await page.evaluate((entries) => {
    Object.entries(entries).forEach(([key, value]) => localStorage.setItem(key, value));
  }, saved);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { timeout: 15000 }).toBe(true);
  await page.reload();
  await expectAppShell(page);

  // Reuse the throwaway origin for the API probe: CSP allows 'self', and /v2/ is
  // network-only in the service worker. No extra listener competes with either Worker port.
  const readWeather = () => page.evaluate(async () => {
    const response = await fetch('/v2/weather');
    return { status: response.status, body: await response.json() };
  });
  const live = await readWeather();
  expect(live.status).toBe(200);
  expect(live.body.data['台北市'].temp).toBe(27);

  // Offline for real: the app's origin is gone too, so the shell can only come from the cache.
  await site.stop();
  await context.setOffline(true);
  await page.reload();
  await expectAppShell(page);
  await expect(page.locator('#pwa-network-banner')).toBeVisible();
  await expect(page.locator('#pwa-install-nudge')).toBeHidden();
  await expect(page.locator('#route-summary')).toContainText('離線快照');
  await expect(page.locator('#js-route-status')).toContainText('快照資料暫停更新');
  // The restored snapshot route is drawn on the (tile-less) map: one route line, and the three
  // route layers (casing, glow, core) that render it.
  await waitForMapReady(page);
  await expect.poll(async () => (await readMapFeatures(page, 'desktop-route'))?.[0]?.geometry.coordinates.length).toBeGreaterThan(1);
  expect(await page.evaluate((isDesktop) => {
    const map = (isDesktop ? DesktopDashboardMod.getRenderer() : MapMod.renderer).map;
    return ['desktop-route-casing', 'desktop-route-glow', 'desktop-route-core'].map((id) => Boolean(map.getLayer(id)));
  }, isDesktopViewport(page))).toEqual([true, true, true]);
  // API contract while offline: the same URL that answered above must now return
  // the service worker's 503, never cached data. Keep browser networking enabled here:
  // the stopped origin proves real network failure even for the worker's own fetches.
  await context.setOffline(false);
  const offline = await readWeather();
  expect(offline.status).toBe(503);
  expect(offline.body.status).toBe('error');
  expect(offline.body.data).toBeNull();
  expect(offline.body.message).toContain('離線');
});

test('serves the cached app shell when its own origin stops answering', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Service-worker shell fallback runs once.');
  // Playwright's offline emulation does not reach the service worker's own fetches, so the shell
  // fallback cannot be exercised by setOffline. Instead the app is served from a throwaway origin
  // and that origin is shut down. It is opened as `localhost`: the worker treats every
  // 127.0.0.1 request as API traffic (network only), so on the shared 127.0.0.1 server it has
  // no cached shell to fall back to by design.
  const site = await startStaticOrigin();
  try {
    await page.goto(`${site.origin}/?worker=${workerOrigin}`);
    await expectAppShell(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

    await site.stop();
    await page.reload();
    await expectAppShell(page);
    expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    // The cached scripts and styles booted the app, not just the static HTML.
    await expect(page.locator('#route-collapsed:visible, #route-expanded:visible')).toBeVisible();
    await expect.poll(() => page.evaluate(() => Boolean(window.AppState && window.Config))).toBe(true);
  } finally {
    await site.stop();
  }
});
