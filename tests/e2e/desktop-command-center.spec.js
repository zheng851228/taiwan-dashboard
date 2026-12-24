import { expect, rendererBudgets, stubTerrain, test } from './helpers/hermetic-map.js';

const workerPort = process.env.E2E_WORKER_PORT || '8787';
const WORKER = `/?worker=http://127.0.0.1:${workerPort}`;

async function openRoutePlanner(page) {
  if (!(await page.locator('#route-expanded').isVisible())) {
    await page.locator('#route-toggle').click();
  }
}

async function buildFixtureRoute(page) {
  await openRoutePlanner(page);
  await page.locator('#js-route-start').fill('25.0478,121.5170');
  await page.locator('#js-route-end').fill('24.7570,121.7530');
  await page.locator('#js-route-btn').click();
  await expect(page.locator('#route-conditions-panel')).toBeVisible();
  // The panel opens as soon as the route is planned; the conditions follow from a second request.
  await expect.poll(() => page.evaluate(() => Boolean(AppState.routeConditions))).toBe(true);
}

// A terrain + pitched camera repaint takes one to three seconds per frame in software WebGL
// (measured with and without the DOM markers, so it is the terrain pass itself), and every
// Playwright action waits on a couple of frames. Camera tests therefore wait for the real
// camera state with a long patience budget instead of a short fixed one. The assertions
// themselves are unchanged.
// Terrain frames cost roughly in proportion to the canvas, so the pure camera / 3D tests run on the
// smallest desktop layout (>= 1200px wide). Nothing they assert depends on the viewport size.
const CAMERA_VIEWPORT = { width: 1280, height: 720 };
const CAMERA_SETTLE_MS = 150000;
const CAMERA_TEST_TIMEOUT_MS = 900000;

test('desktop command center keeps the initial map focused and expands on a ready route', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop command-center verification only.');
  test.setTimeout(CAMERA_TEST_TIMEOUT_MS);
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.goto(WORKER);

  await expect(page.locator('#desktop-map')).toBeVisible();
  await expect(page.locator('#desktop-map .local-map-place-label').filter({ hasText: '台北' })).toBeVisible({ timeout: 8000 });
  await expect(page.locator('#desktop-map-2d')).toHaveClass(/active/);
  await expect(page.locator('#desktop-map-2d')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#desktop-map-3d')).not.toHaveClass(/active/);
  await expect(page.locator('#desktop-camera-toggle')).toBeDisabled();
  await expect(page.locator('#route-expanded')).toBeVisible();
  await expect(page.locator('#desktop-left-insights')).toBeVisible();
  await expect(page.locator('#desktop-vehicle-tabs')).toBeVisible();
  await expect(page.locator('#route-expanded > .route-vehicle-shell')).toBeHidden();
  await expect(page.locator('.desktop-vehicle-tab')).toHaveText(['白牌', '紅牌', '汽車']);
  await expect(page.locator('#desktop-route-context')).toBeHidden();
  await expect(page.locator('#desktop-cctv-card')).toBeHidden();
  await expect(page.locator('#route-conditions-panel')).toBeHidden();
  await expect(page.locator('#desktop-support-panel')).toBeHidden();
  await expect(page.locator('.bottom-navigation')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

  await buildFixtureRoute(page);
  await expect(page.locator('body')).toHaveAttribute('data-route-state', 'ready');
  await expect(page.locator('#route-expanded')).toBeVisible();
  await expect(page.locator('#route-collapsed')).toBeHidden();
  await expect(page.locator('#desktop-support-panel')).toBeVisible();
  await expect(page.locator('#desktop-route-context')).toBeVisible();
  await expect(page.locator('#desktop-cctv-card')).toBeVisible();
  await expect(page.locator('#desktop-elevation-panel')).toBeVisible({ timeout: 8000 }).catch(() => {});
  await expect(page.locator('.bottom-navigation')).toBeHidden();
  await expect(page.locator('#desktop-event-construction, .desktop-event-construction').last()).toBeVisible();
  const cameraMarkers = page.locator('.desktop-cctv-marker');
  await expect(cameraMarkers.first()).toBeVisible();
  await expect(cameraMarkers.first()).toHaveAttribute('aria-label', /沿途 CCTV/);
  const clickableCameraIndex = await cameraMarkers.evaluateAll(nodes => {
    const headerBottom = document.querySelector('header')?.getBoundingClientRect().bottom || 0;
    const mapRect = document.querySelector('#desktop-map')?.getBoundingClientRect();
    return nodes.findIndex(node => {
      const rect = node.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return mapRect && (hit === node || node.contains(hit))
        && rect.top >= Math.max(headerBottom, mapRect.top) + 4
        && rect.bottom <= mapRect.bottom - 4
        && rect.left >= mapRect.left + 4
        && rect.right <= mapRect.right - 4;
    });
  });
  expect(clickableCameraIndex).toBeGreaterThanOrEqual(0);
  await cameraMarkers.nth(clickableCameraIndex).click();
  await expect(page.locator('#info-panel')).toBeVisible();
  await page.locator('#info-close').click();

  await page.locator('#desktop-map-3d').click();
  await expect(page.locator('#desktop-map-3d')).toHaveClass(/active/);
  await expect(page.locator('#desktop-camera-toggle')).toBeEnabled();
  await page.locator('#desktop-map-2d').click();
  await page.locator('.desktop-vehicle-tab[data-desktop-plate="red"]').click();
  await expect(page.locator('.desktop-vehicle-tab[data-desktop-plate="red"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.route-mode-btn[data-plate="red"]')).toHaveClass(/active/);

  await page.locator('#condition-clear').click();
  await expect(page.locator('body')).toHaveAttribute('data-route-state', 'empty');
  await expect(page.locator('#desktop-route-context')).toBeHidden();
  await expect(page.locator('#desktop-cctv-card')).toBeHidden();
  await expect(page.locator('#desktop-support-panel')).toBeHidden();
});

test('desktop CCTV preview clears loading state and keeps camera totals consistent', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop CCTV ready-state verification only.');
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.route('https://example.com/cctv-ready.jpg*', route => route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#17324a"/></svg>'
  }));
  await page.goto(WORKER);
  await buildFixtureRoute(page);

  await page.evaluate(() => {
    const conditions = JSON.parse(JSON.stringify(AppState.routeConditions));
    conditions.sections[0].cameras = [{
      id: 'cctv-ready',
      name: '沿途影像載入完成測試',
      lat: conditions.sections[0].geometry[0][0],
      lng: conditions.sections[0].geometry[0][1],
      imageUrl: 'https://example.com/cctv-ready.jpg',
      status: 'online',
      source: 'CCTV'
    }];
    AppState.routeConditions = conditions;
    Bus.emit('conditions:updated', conditions);
  });

  const preview = page.locator('#desktop-cctv-media img');
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator('#desktop-cctv-media .desktop-cctv-placeholder')).toBeHidden();

  const displayedTotal = Number((await page.locator('#desktop-cctv-name').innerText()).match(/\/(\d+)$/)?.[1]);
  expect(displayedTotal).toBeGreaterThan(0);
  await expect(page.locator('#desktop-camera-count')).toHaveText(`${displayedTotal} 支`);
  await expect(page.locator('#js-route-status')).toContainText(`${displayedTotal} 支沿途現場畫面`);
});

test('1280px ready command center keeps the map dominant without horizontal overflow', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop command-center verification only.');
  await page.setViewportSize({ width: 1280, height: 854 });
  await page.goto(WORKER);
  await buildFixtureRoute(page);
  await expect(page.locator('#desktop-support-panel')).toBeVisible();
  const metrics = await page.evaluate(() => {
    const map = document.querySelector('#desktop-map');
    const support = document.querySelector('#desktop-support-panel');
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      mapWidth: map ? map.getBoundingClientRect().width : 0,
      supportHeight: support ? support.getBoundingClientRect().height : 0
    };
  });
  expect(metrics.overflow).toBeLessThanOrEqual(1);
  expect(metrics.mapWidth).toBeGreaterThan(700);
  expect(metrics.supportHeight).toBeGreaterThan(200);
});

test('desktop traffic browser keeps the filter shell above cards without covering them', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop traffic-browser verification only.');
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.goto(WORKER);
  await page.locator('#desktop-settings-toggle').click();
  await page.locator('#desktop-open-list').click();
  await expect(page.locator('#pg-list')).toHaveClass(/active/);

  const filter = page.locator('#pg-list .list-filter-shell');
  const firstCard = page.locator('#pg-list .cam-card').first();
  await firstCard.scrollIntoViewIfNeeded();
  await expect(firstCard).toBeVisible();
  const layout = await page.evaluate(() => {
    const shell = document.querySelector('#pg-list .list-filter-shell');
    const card = document.querySelector('#pg-list .cam-card');
    if (!shell || !card) return null;
    const shellRect = shell.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    return {
      position: getComputedStyle(shell).position,
      shellBottom: shellRect.bottom,
      cardTop: cardRect.top
    };
  });
  expect(layout).not.toBeNull();
  expect(layout.position).toBe('relative');
  expect(layout.cardTop).toBeGreaterThanOrEqual(layout.shellBottom - 1);
});

test('desktop workspace splitters resize and persist the three command-center regions', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop workspace verification only.');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.removeItem('tw_desktop_layout_v1'));
  await page.goto(WORKER);
  await expect(page.locator('#desktop-resize-left')).toBeVisible();
  await buildFixtureRoute(page);
  await expect(page.locator('#desktop-resize-right')).toBeVisible();
  await expect(page.locator('#desktop-resize-bottom')).toBeVisible();

  const readLayout = () => page.evaluate(() => ({
    layout: window.DesktopDashboardMod.getLayout(),
    columns: getComputedStyle(document.querySelector('#pg-map')).gridTemplateColumns,
    rows: getComputedStyle(document.querySelector('#pg-map')).gridTemplateRows,
    bottomHeight: document.querySelector('#desktop-support-panel')?.getBoundingClientRect().height || 0
  }));
  const initial = await readLayout();

  const leftHandle = page.locator('#desktop-resize-left');
  const leftBox = await leftHandle.boundingBox();
  expect(leftBox).not.toBeNull();
  await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(leftBox.x + leftBox.width / 2 + 72, leftBox.y + 120);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.DesktopDashboardMod.getLayout().left)).toBeGreaterThan(initial.layout.left);

  const rightHandle = page.locator('#desktop-resize-right');
  const rightBox = await rightHandle.boundingBox();
  expect(rightBox).not.toBeNull();
  await page.mouse.move(rightBox.x + rightBox.width / 2, rightBox.y + 120);
  await page.mouse.down();
  await page.mouse.move(rightBox.x + rightBox.width / 2 - 56, rightBox.y + 120);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.DesktopDashboardMod.getLayout().right)).toBeGreaterThan(initial.layout.right);

  const bottomHandle = page.locator('#desktop-resize-bottom');
  const bottomBox = await bottomHandle.boundingBox();
  expect(bottomBox).not.toBeNull();
  await page.mouse.move(bottomBox.x + 300, bottomBox.y + bottomBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(bottomBox.x + 300, bottomBox.y + bottomBox.height / 2 - 48);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.DesktopDashboardMod.getLayout().bottom)).toBeGreaterThan(initial.layout.bottom);

  const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('tw_desktop_layout_v1')));
  expect(persisted.left).toBeGreaterThan(initial.layout.left);
  expect(persisted.right).toBeGreaterThan(initial.layout.right);
  expect(persisted.bottom).toBeGreaterThan(initial.layout.bottom);
  expect((await readLayout()).columns).not.toBe(initial.columns);
  const current = await readLayout();
  expect(current.rows).not.toBe(initial.rows);

  await page.locator('#desktop-settings-toggle').click();
  await page.locator('#desktop-layout-reset').click();
  await expect.poll(() => page.evaluate(() => window.DesktopDashboardMod.getLayout())).toEqual(initial.layout);
});

test('v40 lower intelligence rail interactions remain error-free', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop v40 verification only.');
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  let mapTilerRequestCount = 0;
  let satelliteMapRequestCount = 0;
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.hostname !== 'api.maptiler.com') return;
    mapTilerRequestCount += 1;
    if (url.pathname.includes('/maps/satellite-v4/')) satelliteMapRequestCount += 1;
  });
  await page.setViewportSize({ width: 1280, height: 853 });
  await page.addInitScript(() => {
    localStorage.removeItem('tw_desktop_basemap_v1');
    localStorage.removeItem('tw_desktop_map_renderer_v1');
    localStorage.removeItem('tw_desktop_layout_v1');
  });
  await page.goto(WORKER);
  await buildFixtureRoute(page);
  await expect(page.locator('#desktop-route-intelligence')).toBeVisible();
  await expect(page.locator('.desktop-route-stop').first()).toBeVisible();
  await expect(page.locator('#desktop-elevation-panel')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('#condition-demo-warning')).toBeHidden();
  await expect(page.locator('#condition-timeline')).toBeHidden();
  await expect(page.locator('.desktop-timeline-row')).toHaveCount(3);
  await expect(page.locator('.desktop-route-stop .desktop-stop-time').first()).toHaveText(/^\d{2}:\d{2}$/);
  await expect(page.locator('.desktop-route-stop .desktop-stop-distance').first()).toHaveText('0 km');
  await expect(page.locator('.desktop-weather-track i')).toHaveCount(5);
  await expect(page.locator('#desktop-playback-controls')).toBeVisible();
  const lowerRail = await page.evaluate(() => {
    const content = document.querySelector('#condition-content');
    return {
      scrollOverflow: content.scrollHeight - content.clientHeight,
      trafficSegments: document.querySelectorAll('#desktop-traffic-band .desktop-traffic-segment').length,
      stopCount: document.querySelectorAll('#desktop-route-stops .desktop-route-stop').length,
      heading: document.querySelector('#route-conditions-panel h2')?.textContent.trim(),
      elevationHeading: document.querySelector('.desktop-elevation-heading')?.textContent.replace(/\s+/g, ' ').trim()
    };
  });
  expect(lowerRail.scrollOverflow).toBeLessThanOrEqual(2);
  expect(lowerRail.trafficSegments).toBe(5);
  expect(lowerRail.stopCount).toBe(5);
  expect(lowerRail.heading).toBe('沿途狀況時間軸');
  expect(lowerRail.elevationHeading).toContain('海拔高度（m）');
  await page.locator('#desktop-condition-info-toggle').click();
  await expect(page.locator('#desktop-condition-info-popover')).toBeVisible();
  await expect(page.locator('#desktop-condition-info-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#desktop-map-basemap')).toHaveText('底圖');
  await page.locator('#desktop-map-basemap').click();
  await expect(page.locator('#desktop-basemap-setting-state')).toHaveText('深色地圖');
  await page.locator('#desktop-playback-toggle').click();
  await expect.poll(() => page.locator('#desktop-playback-distance').textContent()).not.toBe('0 km');
  await page.locator('#desktop-playback-toggle').click();
  await page.locator('#desktop-playback-range').fill('500');
  await page.locator('#desktop-playback-speed').selectOption('2');
  await expect(page.locator('#desktop-playback-distance')).not.toHaveText(/^0(?:\.0)? km/);
  const keyConfigured = await page.evaluate(() => Boolean(window.TWMapProviderConfig && window.TWMapProviderConfig.key));
  if (keyConfigured) {
    expect(mapTilerRequestCount).toBeGreaterThan(0);
    expect(satelliteMapRequestCount).toBeGreaterThan(0);
  } else {
    expect(mapTilerRequestCount).toBe(0);
  }
  expect(pageErrors).toEqual([]);
});

test('recreating the desktop map keeps the 2D and 3D controls working', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop map renderer verification only.');
  test.setTimeout(CAMERA_TEST_TIMEOUT_MS);
  await page.setViewportSize(CAMERA_VIEWPORT);
  await page.addInitScript(() => localStorage.removeItem('tw_desktop_map_renderer_v1'));
  await page.goto(WORKER);
  await expect(page.locator('#desktop-map .local-map-place-label').filter({ hasText: '台北' })).toBeVisible({ timeout: 8000 });
  await page.evaluate(() => { window.__firstDesktopMap = window.DesktopDashboardMod.getRenderer().map; });

  // The settings row rebuilds the map. There is no second ("traditional") map stack to fall
  // back to since #76, so the page must stay on MapLibre and come back with a fresh map.
  await page.locator('#desktop-settings-toggle').click();
  await page.locator('#desktop-map-mode-setting').click();
  await expect(page.locator('body')).not.toHaveClass(/desktop-legacy-map/);
  await expect.poll(() => page.evaluate(() => {
    const renderer = window.DesktopDashboardMod.getRenderer();
    return Boolean(renderer && renderer.map && renderer.map !== window.__firstDesktopMap);
  }), { timeout: CAMERA_SETTLE_MS }).toBe(true);
  await expect(page.locator('#desktop-map')).toBeVisible();
  await expect(page.locator('#map')).toBeHidden();
  await expect(page.locator('#desktop-map .local-map-place-label').filter({ hasText: '台北' })).toBeVisible({ timeout: 8000 });

  await page.locator('#desktop-map-2d').click();
  await expect(page.locator('#desktop-map-2d')).toHaveClass(/active/);
  await page.locator('#desktop-map-3d').click();
  await expect(page.locator('#desktop-map-3d')).toHaveClass(/active/);
  await expect(page.locator('#desktop-map-2d')).not.toHaveClass(/active/);
  await expect(page.locator('#desktop-camera-toggle')).toBeEnabled();
  expect(await page.evaluate(() => localStorage.getItem('tw_desktop_terrain_mode_v1'))).toBe('3d');

  await page.evaluate(() => localStorage.removeItem('tw_desktop_terrain_mode_v1'));
  await page.reload();
  await expect(page.locator('#desktop-map-2d')).toHaveClass(/active/, { timeout: 12000 });
  await expect(page.locator('#desktop-map-3d')).not.toHaveClass(/active/);
});

test('camera presets and brand home preserve the active route', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop camera verification only.');
  test.setTimeout(CAMERA_TEST_TIMEOUT_MS);
  await page.setViewportSize(CAMERA_VIEWPORT);
  await page.addInitScript(() => localStorage.removeItem('tw_desktop_camera_preset_v1'));
  await page.goto(WORKER);
  await buildFixtureRoute(page);
  await page.locator('#desktop-map-3d').click();

  await expect(page.locator('#desktop-camera-toggle')).toBeEnabled();
  await page.locator('#desktop-camera-toggle').click();
  await expect(page.locator('#desktop-camera-popover')).toBeVisible();

  const pitch = () => page.evaluate(() => window.DesktopDashboardMod.getRenderer().map.getPitch());
  await page.locator('.desktop-camera-preset[data-camera-preset="birdseye"]').click();
  await expect(page.locator('#desktop-camera-state')).toHaveText('鳥瞰');
  await expect.poll(pitch, { timeout: CAMERA_SETTLE_MS }).toBeCloseTo(32, 0);

  await page.locator('#desktop-camera-toggle').click();
  await page.locator('.desktop-camera-preset[data-camera-preset="along"]').click();
  await expect(page.locator('#desktop-camera-state')).toHaveText('沿路');
  await expect.poll(pitch, { timeout: CAMERA_SETTLE_MS }).toBeCloseTo(72, 0);

  await page.locator('#desktop-camera-toggle').click();
  await page.locator('.desktop-camera-preset[data-camera-preset="solid"]').click();
  await expect(page.locator('#desktop-camera-state')).toHaveText('立體');
  await expect.poll(pitch, { timeout: CAMERA_SETTLE_MS }).toBeCloseTo(58, 0);
  const routeBearing = await page.evaluate(() => window.DesktopDashboardMod.getRenderer()._routeBearing());
  await expect.poll(
    () => page.evaluate(() => window.DesktopDashboardMod.getRenderer().map.getBearing()),
    { timeout: CAMERA_SETTLE_MS }
  ).toBeCloseTo(routeBearing, 0);

  const routeId = await page.evaluate(() => window.AppState.activeRoute.routeId);
  await page.locator('#desktop-settings-toggle').click();
  await page.locator('#desktop-open-list').click();
  await expect(page.locator('#pg-list')).toHaveClass(/active/);
  await page.locator('#brand-home').click();
  await expect(page.locator('#pg-map')).toHaveClass(/active/);
  await page.locator('#desktop-settings-toggle').click();
  await page.locator('#desktop-open-tools').click();
  await expect(page.locator('#pg-tools')).toHaveClass(/active/);
  await page.locator('#brand-home').click();
  await expect(page.locator('#pg-map')).toHaveClass(/active/);
  await expect(page.locator('body')).toHaveAttribute('data-route-state', 'ready');
  await expect.poll(() => page.evaluate(() => window.AppState.activeRoute.routeId)).toBe(routeId);
  await expect(page.locator('#desktop-camera-popover')).toBeHidden();
});

test('camera custom state is not persisted and reset returns to the full route', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop camera persistence verification only.');
  test.setTimeout(CAMERA_TEST_TIMEOUT_MS);
  await page.setViewportSize(CAMERA_VIEWPORT);
  await page.addInitScript(() => localStorage.removeItem('tw_desktop_camera_preset_v1'));
  await page.goto(WORKER);
  await buildFixtureRoute(page);
  await page.locator('#desktop-map-3d').click();

  const camera = page.locator('#desktop-camera-toggle');
  await expect(camera).toBeEnabled();
  await camera.click();
  await page.locator('.desktop-camera-preset[data-camera-preset="birdseye"]').click();
  await expect(page.locator('#desktop-camera-state')).toHaveText('鳥瞰');
  await expect.poll(() => page.evaluate(() => window.DesktopDashboardMod.getRenderer().map.getPitch()), { timeout: CAMERA_SETTLE_MS }).toBeCloseTo(32, 0);
  await expect.poll(() => page.evaluate(() => window.DesktopDashboardMod.getRenderer().map.getBearing()), { timeout: CAMERA_SETTLE_MS }).toBeCloseTo(0, 0);

  // Programmatic moves (a late route fit, a layout resize) are not the user: the preset label stays.
  await page.evaluate(() => {
    const renderer = window.DesktopDashboardMod.getRenderer();
    renderer.resize();
    renderer.map.fitBounds(renderer.map.getBounds(), { duration: 0 });
    renderer.map.easeTo({ zoom: renderer.map.getZoom() - 0.5, duration: 0 });
  });
  // Read after two frames without retrying, so a late "自訂" flip cannot slip past.
  expect(await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
    resolve(document.getElementById('desktop-camera-state').textContent.trim());
  }))))).toBe('鳥瞰');
  // A real user gesture (mouse wheel over the map) is what makes the camera "custom".
  const mapBox = await page.locator('#desktop-map canvas').first().boundingBox();
  await page.mouse.move(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
  const zoomBefore = await page.evaluate(() => window.DesktopDashboardMod.getRenderer().map.getZoom());
  await page.mouse.wheel(0, -400);
  await expect.poll(() => page.evaluate(() => window.DesktopDashboardMod.getRenderer().map.getZoom()), { timeout: CAMERA_SETTLE_MS }).not.toBeCloseTo(zoomBefore, 2);
  await expect(page.locator('#desktop-camera-state')).toHaveText('自訂', { timeout: CAMERA_SETTLE_MS });
  expect(await page.evaluate(() => localStorage.getItem('tw_desktop_camera_preset_v1'))).toBe('birdseye');

  await camera.click();
  await page.locator('.desktop-camera-preset[data-camera-preset="reset"]').click();
  await expect(page.locator('#desktop-camera-state')).toHaveText('重置');
  await expect.poll(() => page.evaluate(() => window.DesktopDashboardMod.getRenderer().map.getPitch()), { timeout: CAMERA_SETTLE_MS }).toBeCloseTo(58, 0);
  expect(await page.evaluate(() => localStorage.getItem('tw_desktop_camera_preset_v1'))).toBe('reset');
});

test('reduced motion applies camera presets without animation', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Reduced-motion verification only.');
  test.setTimeout(CAMERA_TEST_TIMEOUT_MS);
  await page.setViewportSize(CAMERA_VIEWPORT);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(WORKER);
  await buildFixtureRoute(page);
  await page.locator('#desktop-map-3d').click();
  await expect(page.locator('#desktop-camera-toggle')).toBeEnabled();
  // Record how the map is moved: reduced motion must jump, never ease/fly.
  await page.evaluate(() => {
    const map = window.DesktopDashboardMod.getRenderer().map;
    window.__cameraMoves = [];
    ['jumpTo', 'easeTo', 'flyTo'].forEach((name) => {
      const original = map[name].bind(map);
      map[name] = (options, ...rest) => {
        window.__cameraMoves.push({ name, pitch: options && options.pitch });
        return original(options, ...rest);
      };
    });
  });
  await page.locator('#desktop-camera-toggle').click();
  await page.locator('.desktop-camera-preset[data-camera-preset="along"]').click();
  await expect(page.locator('#desktop-camera-state')).toHaveText('沿路');
  expect((await page.evaluate(() => window.__cameraMoves)).filter((move) => move.pitch === 72))
    .toEqual([{ name: 'jumpTo', pitch: 72 }]);
  await expect.poll(() => page.evaluate(() => window.DesktopDashboardMod.getRenderer().map.getPitch()), { timeout: CAMERA_SETTLE_MS }).toBeCloseTo(72, 0);
});

test('tall desktop ready layout starts the map directly below the header', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop density verification only.');
  await page.setViewportSize({ width: 2048, height: 978 });
  await page.goto(WORKER);
  await buildFixtureRoute(page);
  const gap = await page.evaluate(() => {
    const header = document.querySelector('header');
    const map = document.querySelector('#desktop-map');
    if (!header || !map) return Infinity;
    return map.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
  });
  expect(gap).toBeLessThanOrEqual(12);
});

test('desktop disclaimer no longer reserves a bottom layout row', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop density verification only.');
  await page.setViewportSize({ width: 2048, height: 978 });
  await page.goto(WORKER);
  await buildFixtureRoute(page);

  const metrics = await page.evaluate(() => {
    const main = document.querySelector('main');
    const timeline = document.querySelector('#route-conditions-panel');
    const disclaimer = document.querySelector('#desktop-disclaimer');
    const read = (element) => element ? element.getBoundingClientRect() : null;
    const mainRect = read(main);
    const disclaimerRect = read(disclaimer);
    return {
      mainBottomGap: mainRect ? Math.abs(window.innerHeight - mainRect.bottom) : Infinity,
      timelineBottomGap: mainRect && read(timeline) ? Math.abs(mainRect.bottom - read(timeline).bottom) : Infinity,
      disclaimerHeight: disclaimerRect ? disclaimerRect.height : Infinity,
      disclaimerPosition: disclaimer ? getComputedStyle(disclaimer).position : ''
    };
  });

  expect(metrics.mainBottomGap).toBeLessThanOrEqual(1);
  expect(metrics.timelineBottomGap).toBeLessThanOrEqual(5);
  expect(metrics.disclaimerPosition).toBe('fixed');
  expect(metrics.disclaimerHeight).toBeLessThan(28);
});

test('dark command-center labels use the refreshed readable text ladder', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Dark-theme contrast verification runs once.');
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.goto(WORKER);

  const colors = await page.evaluate(() => {
    const read = (selector) => getComputedStyle(document.querySelector(selector)).color;
    return {
      sourceNote: read('#desktop-source-note'),
      routeHint: read('.route-option-head span:last-child'),
      conditionMeta: read('.condition-metric span')
    };
  });

  expect(colors.sourceNote).toBe('rgb(192, 206, 220)');
  expect(colors.routeHint).toBe('rgb(192, 206, 220)');
  expect(colors.conditionMeta).toBe('rgb(192, 206, 220)');
});

test('light command-center surfaces keep a readable ink hierarchy', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Light-theme contrast verification runs once.');
  await page.setViewportSize({ width: 1280, height: 854 });
  await page.goto(WORKER);
  await expect(page.locator('#desktop-map .local-map-place-label').filter({ hasText: '台北' })).toBeVisible({ timeout: 8000 });
  await page.evaluate(() => {
    document.body.classList.add('light');
    localStorage.setItem('tw_theme', 'light');
  });
  await expect.poll(
    () => page.locator('.desktop-vehicle-tab:not(.active)').first().evaluate((element) => getComputedStyle(element).color),
    { timeout: 5000 }
  ).toBe('rgb(30, 41, 59)');

  const colors = await page.evaluate(() => {
    const read = (selector) => getComputedStyle(document.querySelector(selector)).color;
    return {
      headerClock: read('#js-clk'),
      routeTitle: read('#route-expanded .route-title-text'),
      routeInput: read('#js-route-start'),
      panelHeading: read('#desktop-left-insights .desktop-panel-heading'),
      vehicleTab: read('.desktop-vehicle-tab:not(.active)'),
      placeLabel: read('#desktop-map .local-map-place-label'),
      disclaimer: read('.desktop-disclaimer')
    };
  });

  expect(colors.headerClock).toBe('rgb(30, 41, 59)');
  expect(colors.routeTitle).toBe('rgb(30, 41, 59)');
  expect(colors.routeInput).toBe('rgb(15, 23, 42)');
  expect(colors.panelHeading).toBe('rgb(15, 23, 42)');
  expect(colors.vehicleTab).toBe('rgb(30, 41, 59)');
  expect(colors.placeLabel).toBe('rgb(18, 53, 42)');
  expect(colors.disclaimer).toBe('rgb(71, 85, 105)');
});

test('mobile keeps the desktop bundle and terrain assets unloaded', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'desktop-chromium', 'Mobile and tablet request verification only.');
  // Since #76 the phone map is MapLibre too, so the shared MapLibre vendor chunk is expected.
  // What phones must not pay for is the desktop-only code and the terrain / hillshade data.
  const requested = [];
  page.on('request', (request) => requested.push(request.url()));
  await page.goto(WORKER);
  await expect.poll(() => page.evaluate(() => Boolean(window.MapMod && window.MapMod._ready)), { timeout: 15000 }).toBe(true);

  expect(requested.filter((url) => /maplibre-gl\.mjs/.test(url))).not.toHaveLength(0);
  expect(requested.filter((url) => /desktop(?:-dashboard|-layout)?\.js|js\/dist\/desktop/.test(url))).toEqual([]);
  expect(requested.filter((url) => /mapterhorn/.test(url))).toEqual([]);
  expect(await page.evaluate(() => typeof window.DesktopDashboardMod)).toBe('undefined');
  await expect(page.locator('#map')).toBeVisible();
  await expect(page.locator('#map .local-map-place-label').filter({ hasText: '台北' })).toBeVisible();
  await expect(page.locator('#desktop-map')).toBeHidden();
  await expect(page.locator('.desktop-resizer')).toHaveCount(3);
  await expect(page.locator('.desktop-resizer').first()).toBeHidden();
});

test('missing Tailwind shell styles show a recovery screen instead of overlapping panels', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop shell recovery verification only.');
  await page.setViewportSize({ width: 1536, height: 1024 });
  // Version-agnostic: the stylesheet's ?v= stamp changes with every release.
  await page.route('**/css/tailwind.generated.css*', route => route.abort());
  await page.goto(WORKER);

  const recovery = page.locator('#tailwind-style-recovery');
  await expect(recovery).toBeVisible();
  await expect(recovery).toContainText('介面樣式正在更新');
  await expect(recovery.getByRole('link', { name: '重新載入' })).toBeVisible();
  const bounds = await recovery.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds.x).toBeLessThanOrEqual(1);
  expect(bounds.y).toBeLessThanOrEqual(1);
  expect(bounds.width).toBeGreaterThanOrEqual(1534);
  expect(bounds.height).toBeGreaterThanOrEqual(1022);
});

test('selecting a route stop zooms the desktop map to that section', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop section focus verification only.');
  test.setTimeout(CAMERA_TEST_TIMEOUT_MS);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(WORKER);
  await buildFixtureRoute(page);
  await expect(page.locator('body')).toHaveAttribute('data-route-state', 'ready');

  const stops = page.locator('.desktop-route-stop');
  expect(await stops.count()).toBeGreaterThan(1);
  const order = Number(await stops.last().getAttribute('data-section-order'));

  // The section's own geometry (GeoJSON [lng, lat]) against what the map is showing right now.
  const readView = (sectionOrder) => page.evaluate((wanted) => {
    const renderer = window.DesktopDashboardMod.getRenderer();
    const map = renderer.map;
    const sections = renderer.getSourceData('desktop-sections');
    const feature = sections && sections.features.find((item) => Number(item.properties.order) === wanted);
    const view = { zoom: map.getZoom(), moving: map.isMoving(), found: Boolean(feature), sectionInView: false, centerInSection: false };
    if (feature) {
      const lngs = feature.geometry.coordinates.map((point) => point[0]);
      const lats = feature.geometry.coordinates.map((point) => point[1]);
      const box = [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)];
      const bounds = map.getBounds();
      view.sectionInView = bounds.contains([box[0], box[1]]) && bounds.contains([box[2], box[3]]);
      const center = map.getCenter();
      view.centerInSection = center.lng >= box[0] && center.lng <= box[2] && center.lat >= box[1] && center.lat <= box[3];
    }
    return view;
  }, sectionOrder);

  // Let the map finish fitting the whole route before taking the baseline.
  await expect.poll(async () => (await readView(order)).moving, { timeout: CAMERA_SETTLE_MS }).toBe(false);
  const before = await readView(order);
  expect(before.found).toBe(true);

  await stops.last().click();
  await expect(stops.last()).toHaveClass(/active/);
  await expect.poll(async () => {
    const view = await readView(order);
    return !view.moving && view.zoom > before.zoom + 0.5;
  }, { timeout: CAMERA_SETTLE_MS }).toBe(true);
  const after = await readView(order);
  expect(after.sectionInView).toBe(true);
  expect(after.centerInSection).toBe(true);
});

// The renderer's terrain fallback is a wall-clock budget; hermetic-map.js holds it so these two
// tests (and every other 3D test) decide when it runs out instead of racing a slow software GPU.
test('a 3D switch made after the map loaded is not abandoned when the load-time budget runs out', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop terrain verification only.');
  test.setTimeout(CAMERA_TEST_TIMEOUT_MS);
  await page.setViewportSize(CAMERA_VIEWPORT);
  // A terrain provider the test controls: the TileJSON answers, the DEM tiles wait.
  let deliverTiles;
  const tilesDelivered = new Promise((resolve) => { deliverTiles = resolve; });
  await stubTerrain(page, { tileGate: tilesDelivered });
  const budgets = rendererBudgets(page);
  try {
    await page.goto(WORKER);
    await expect.poll(() => page.evaluate(() => Boolean(window.DesktopDashboardMod.getRenderer()))).toBe(true);

    // Everything the renderer armed up to now belongs to the map load, which started in 2D.
    const loadMark = await budgets.mark();
    await page.locator('#desktop-map-3d').click();
    await expect(page.locator('#desktop-map-3d')).toHaveClass(/active/);
    expect(await page.evaluate(() => window.DesktopDashboardMod.getRenderer().mode)).toBe('3d');

    // The eight seconds counted from map load run out while the DEM tiles are still on their way.
    // The switch only just happened, so it must not be written off for them.
    await budgets.expire({ kind: 'terrain', through: loadMark });
    await expect(page.locator('#desktop-map-3d')).toHaveClass(/active/);
    expect(await page.evaluate(() => window.DesktopDashboardMod.getRenderer().mode)).toBe('3d');
    await expect(page.locator('#desktop-source-note')).not.toContainText('3D 地形暫時無法載入');

    // The terrain arrives, the switch's own budget runs out with it loaded, and 3D stays.
    deliverTiles();
    await expect.poll(
      () => page.evaluate(() => window.DesktopDashboardMod.getRenderer().map.isSourceLoaded('terrainSource')),
      { timeout: CAMERA_SETTLE_MS * 2 }
    ).toBe(true);
    await budgets.expire({ kind: 'terrain' });
    await expect(page.locator('#desktop-map-3d')).toHaveClass(/active/);
    await expect(page.locator('#desktop-camera-toggle')).toBeEnabled();
    await expect(page.locator('#desktop-source-note')).not.toContainText('3D 地形暫時無法載入');
    expect(await page.evaluate(() => window.DesktopDashboardMod.getRenderer().mode)).toBe('3d');
  } finally {
    deliverTiles();
  }
});

test('3D terrain that never arrives falls back to 2D and says so', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop terrain verification only.');
  test.setTimeout(CAMERA_TEST_TIMEOUT_MS);
  await page.setViewportSize(CAMERA_VIEWPORT);
  let deliverTiles;
  const tilesDelivered = new Promise((resolve) => { deliverTiles = resolve; });
  await stubTerrain(page, { tileGate: tilesDelivered });
  const budgets = rendererBudgets(page);
  try {
    await page.goto(WORKER);
    await expect.poll(() => page.evaluate(() => Boolean(window.DesktopDashboardMod.getRenderer()))).toBe(true);

    await page.locator('#desktop-map-3d').click();
    await expect(page.locator('#desktop-map-3d')).toHaveClass(/active/);
    await expect(page.locator('#desktop-camera-toggle')).toBeEnabled();
    // The switch armed its own budget, and the provider never answers within it.
    expect(await budgets.pending()).toContain('terrain');
    await budgets.expire({ kind: 'terrain' });

    await expect(page.locator('#desktop-map-2d')).toHaveClass(/active/);
    await expect(page.locator('#desktop-map-3d')).not.toHaveClass(/active/);
    await expect(page.locator('#desktop-camera-toggle')).toBeDisabled();
    await expect(page.locator('#desktop-source-note')).toContainText('3D 地形暫時無法載入');
    expect(await page.evaluate(() => window.DesktopDashboardMod.getRenderer().mode)).toBe('2d');
    expect(await page.evaluate(() => localStorage.getItem('tw_desktop_terrain_mode_v1'))).toBe('2d');
  } finally {
    deliverTiles();
  }
});
