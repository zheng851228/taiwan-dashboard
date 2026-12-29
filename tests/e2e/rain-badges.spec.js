import { expect, test } from './helpers/hermetic-map.js';
import { waitForMapReady } from './helpers/map-probe.js';

const workerPort = process.env.E2E_WORKER_PORT || '8787';
const workerOrigin = `http://127.0.0.1:${workerPort}`;
const WORKER = `/?worker=${workerOrigin}`;

async function openList(page) {
  if (await page.locator('#desktop-map').isVisible()) {
    await page.locator('#desktop-settings-toggle').click();
    await page.locator('#desktop-open-list').click();
  } else {
    await page.locator('#nav-list').click();
  }
}

test.describe('cctv rain badges', () => {
  test.use({ serviceWorkers: 'block' });

  test('does not download rainfall on first paint', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'iphone', 'First-load rain deferral is checked on iPhone.');
    const rainRequests = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('/v2/rain')) rainRequests.push(request.url());
    });
    await page.goto(WORKER);
    await waitForMapReady(page);
    await page.waitForTimeout(1200);
    expect(rainRequests).toEqual([]);
  });

  test('shows a rain badge on the camera preview', async ({ page }) => {
    await page.goto(WORKER);
    await openList(page);
    const card = page.locator('.cam-card').first();
    await expect(card).toBeVisible();
    await card.click();
    await expect(page.locator('#info-panel')).toBeVisible();
    await expect(page.locator('#info-rain')).toBeVisible();
    await expect(page.locator('#info-rain')).toContainText(/下雨中|剛下過|沒雨|雨量未知/);
    await expect(page.locator('#info-rain-source')).toContainText('氣象署');
  });

  test('shows rain badges and a rainy summary on the 北宜 route wall', async ({ page }) => {
    await page.goto(WORKER);
    await openList(page);
    await page.locator('[data-mountain-wall="beiyi"]').click();
    await expect(page.locator('#camera-wall')).toBeVisible();
    await expect(page.locator('#camera-wall .rain-badge').first()).toBeVisible();
    await expect(page.locator('#camera-wall-rain-summary')).toContainText(/雨|沒雨|未知/);
    await expect(page.locator('#camera-wall-rain-source')).toContainText('氣象署');
  });

  test('can filter the route wall to rainy cameras only', async ({ page }) => {
    await page.goto(WORKER);
    await openList(page);
    await page.locator('[data-mountain-wall="beiyi"]').click();
    await expect(page.locator('#camera-wall .rain-badge').first()).toBeVisible();
    const filter = page.locator('#camera-wall-rain-filter');
    await expect(filter).toBeVisible();
    await filter.click();
    const badges = page.locator('#camera-wall .rain-badge');
    const count = await badges.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      await expect(badges.nth(i)).toHaveAttribute('data-rain-status', /raining|recent/);
    }
  });
});
