import { expect, test } from './helpers/hermetic-map.js';
import { isDesktopViewport, waitForMapReady } from './helpers/map-probe.js';

const workerPort = process.env.E2E_WORKER_PORT || '8787';
const workerOrigin = `http://127.0.0.1:${workerPort}`;
const WORKER = `/?worker=${workerOrigin}`;

async function openRoutePlanner(page) {
  const expanded = page.locator('#route-expanded');
  if (!(await expanded.isVisible())) await page.locator('#route-toggle').click();
  await expect(expanded).toBeVisible();
}

async function openList(page) {
  if (await page.locator('#desktop-map').isVisible()) {
    await page.locator('#desktop-settings-toggle').click();
    await page.locator('#desktop-open-list').click();
  } else {
    await page.locator('#nav-list').click();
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

async function expandConditionsIfCollapsed(page) {
  await expect(page.locator('#condition-coverage')).not.toHaveText('--');
  const toggle = page.locator('#condition-toggle');
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

function expectGoogleNavLink(href, { destination, origin } = {}) {
  const url = new URL(href);
  expect(url.origin + url.pathname).toBe('https://www.google.com/maps/dir/');
  expect(url.searchParams.get('api')).toBe('1');
  expect(url.searchParams.get('travelmode')).toMatch(/driving|two-wheeler/);
  if (destination) expect(url.searchParams.get('destination')).toBe(destination);
  if (origin) expect(url.searchParams.get('origin')).toBe(origin);
}

test.describe('Google 導航', () => {
  test.use({ serviceWorkers: 'block' });

  test('opens planned-route Google navigation from the route result', async ({ page }) => {
    await page.goto(WORKER);
    await waitForMapReady(page);
    await openRoutePlanner(page);
    await page.locator('#js-route-start').fill('25.0478,121.5170');
    await page.locator('#js-route-end').fill('24.9500,121.6200');
    await page.locator('#js-route-btn').click();
    await expect(page.locator('#route-conditions-panel')).toBeVisible();
    await expandConditionsIfCollapsed(page);

    if (isDesktopViewport(page)) {
      await page.locator('#desktop-condition-info-toggle').click();
      await expect(page.locator('#desktop-nav-google')).toBeVisible();
      await expect(page.locator('#desktop-nav-google')).toContainText('Google 導航');
    }

    const googleLink = page.locator('#nav-google');
    await expect(googleLink).toContainText('Google 導航');
    await expect(googleLink).toHaveAttribute('target', '_blank');
    await expect(googleLink).toHaveAttribute('rel', /noopener/);
    const href = await googleLink.getAttribute('href');
    expectGoogleNavLink(href, {
      origin: '25.047800,121.517000',
      destination: '24.950000,121.620000'
    });
    const waypoints = (new URL(href).searchParams.get('waypoints') || '').split('|').filter(Boolean);
    expect(waypoints.length).toBeGreaterThan(0);
    expect(waypoints.length).toBeLessThanOrEqual(3);
  });

  test('adds Google navigation on a camera popup and camera wall tile', async ({ page }) => {
    await page.goto(WORKER);
    await waitForMapReady(page);
    await openList(page);
    const firstCard = page.locator('.cam-card').first();
    await expect(firstCard).toBeVisible();
    const cameraId = await firstCard.getAttribute('data-id');
    await firstCard.locator('.card-favorite-btn').click();
    await firstCard.click();

    await expect(page.locator('#info-panel')).toBeVisible();
    const popupNav = page.locator('#info-google-nav');
    await expect(popupNav).toBeVisible();
    await expect(popupNav).toHaveText('Google 導航');
    const popupHref = await popupNav.getAttribute('href');
    const popupUrl = new URL(popupHref);
    expect(popupUrl.searchParams.get('api')).toBe('1');
    expect(popupUrl.searchParams.get('travelmode')).toBe('driving');
    expect(popupUrl.searchParams.get('destination')).toMatch(/^\d+\.\d{6},\d+\.\d{6}$/);
    expect(popupUrl.searchParams.has('origin')).toBe(false);
    await page.locator('#info-close').click();

    await openTools(page);
    await page.locator('#js-open-camera-wall-tools').click();
    await expect(page.locator('#camera-wall')).toBeVisible();
    const tile = page.locator(`#camera-wall [data-wall-cam="${cameraId}"]`);
    await expect(tile).toBeVisible();
    const tileNav = tile.locator('.google-nav-btn');
    await expect(tileNav).toBeVisible();
    await expect(tileNav).toHaveText('Google 導航');
    const tileBox = await tileNav.boundingBox();
    expect(tileBox?.height).toBeGreaterThanOrEqual(44);
    const tileHref = await tileNav.getAttribute('href');
    expect(new URL(tileHref).searchParams.get('travelmode')).toBe('driving');
    expect(new URL(tileHref).searchParams.get('destination')).toMatch(/^\d+\.\d{6},\d+\.\d{6}$/);
  });

  test('adds Google navigation on road events, mountain cards, and geocode results', async ({ page }) => {
    await page.goto(WORKER);
    await waitForMapReady(page);
    await openRoutePlanner(page);
    await page.locator('#js-route-start').fill('淡水');
    const routeSuggestNav = page.locator('#suggest-start .suggest-row .google-nav-btn').first();
    await expect(routeSuggestNav).toBeVisible();
    expect(new URL(await routeSuggestNav.getAttribute('href')).searchParams.get('api')).toBe('1');
    await page.locator('#js-route-start').fill('');

    await openList(page);

    const eventNav = page.locator('#traffic-events-list .traffic-event-item .google-nav-btn').first();
    await expect(eventNav).toBeVisible();
    await expect(eventNav).toHaveText('Google 導航');
    expectGoogleNavLink(await eventNav.getAttribute('href'));
    expect(new URL(await eventNav.getAttribute('href')).searchParams.get('travelmode')).toBe('driving');

    const mountainNav = page.locator('#traffic-mountain-strip .traffic-mountain-card .google-nav-btn').first();
    await expect(mountainNav).toBeVisible();
    const mountainHref = await mountainNav.getAttribute('href');
    expectGoogleNavLink(mountainHref);
    expect(new URL(mountainHref).searchParams.get('origin')).toBeTruthy();
    const mountainWaypoints = (new URL(mountainHref).searchParams.get('waypoints') || '').split('|').filter(Boolean);
    expect(mountainWaypoints.length).toBeLessThanOrEqual(3);

    await page.locator('#js-search').fill('淡水');
    const suggestNav = page.locator('#suggest-list .suggest-row .google-nav-btn').first();
    await expect(suggestNav).toBeVisible();
    await expect(suggestNav).toHaveText('Google 導航');
    expect(new URL(await suggestNav.getAttribute('href')).searchParams.get('destination')).toMatch(/^\d+\.\d{6},\d+\.\d{6}$/);
  });
});
