import { expect, test } from './helpers/hermetic-map.js';
import { isDesktopViewport, waitForMapReady } from './helpers/map-probe.js';

const workerPort = process.env.E2E_WORKER_PORT || '8787';
const workerOrigin = `http://127.0.0.1:${workerPort}`;
const WORKER = `/?worker=${workerOrigin}`;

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

async function openRoutePlanner(page) {
  const expanded = page.locator('#route-expanded');
  if (!(await expanded.isVisible())) await page.locator('#route-toggle').click();
  await expect(expanded).toBeVisible();
}

test.describe('camera wall', () => {
  test.use({ serviceWorkers: 'block' });

  test('does not download the nationwide camera list until the wall is opened', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'iphone', 'First-load camera deferral is checked on iPhone.');
    const nationwide = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith('/cam-list.json') || (url.pathname.endsWith('/v2/cams') && !url.searchParams.has('bbox'))) {
        nationwide.push(request.url());
      }
    });
    await page.goto(WORKER);
    await waitForMapReady(page);
    await page.waitForTimeout(1200);
    expect(nationwide).toEqual([]);
    await openTools(page);
    await page.locator('#js-open-camera-wall-tools').click();
    await expect(page.locator('#camera-wall')).toBeVisible();
    await expect.poll(() => page.evaluate(() => Data.camsState)).not.toBe('idle');
  });

  test('shows an empty favorites wall that explains how to add cameras', async ({ page }) => {
    await page.goto(WORKER);
    await openTools(page);
    await expect(page.locator('#js-open-camera-wall-tools')).toBeVisible();
    await page.locator('#js-open-camera-wall-tools').click();
    await expect(page.locator('#camera-wall')).toBeVisible();
    await expect(page.locator('#camera-wall-title')).toHaveText('我的監視器牆');
    await expect(page.locator('#camera-wall-empty')).toContainText('還沒有收藏');
    await expect(page.locator('#camera-wall-empty')).toContainText('星星');
  });

  test('stars a searched camera, persists it, and shows it on the favorites wall', async ({ page }) => {
    await page.goto(WORKER);
    await openList(page);
    const firstCard = page.locator('.cam-card').first();
    await expect(firstCard).toBeVisible();
    const cameraId = await firstCard.getAttribute('data-id');
    await firstCard.locator('.card-favorite-btn').click();
    await expect.poll(async () => page.evaluate(() => {
      return JSON.parse(localStorage.getItem('tw_favorites_v2') || '[]').map((item) => item.id);
    })).toEqual([cameraId]);

    await page.reload();
    await openTools(page);
    await page.locator('#js-open-camera-wall-tools').click();
    await expect(page.locator('#camera-wall')).toBeVisible();
    const tile = page.locator(`#camera-wall [data-wall-cam="${cameraId}"]`);
    await expect(tile).toBeVisible();
    await expect(tile.locator('.camera-wall-name')).not.toHaveText('');
    await tile.locator('[data-wall-remove]').click();
    await expect(tile).toHaveCount(0);
    await expect.poll(async () => page.evaluate(() => {
      return JSON.parse(localStorage.getItem('tw_favorites_v2') || '[]').length;
    })).toBe(0);
  });

  test('stars a camera from the map preview and keeps the star state', async ({ page }) => {
    await page.goto(WORKER);
    await openList(page);
    const firstCard = page.locator('.cam-card').first();
    await expect(firstCard).toBeVisible();
    await firstCard.click();
    await expect(page.locator('#info-panel')).toBeVisible();
    const star = page.locator('#info-favorite');
    await expect(star).toBeVisible();
    await star.click();
    await expect(star).toHaveClass(/active/);
    await expect.poll(async () => page.evaluate(() => {
      return JSON.parse(localStorage.getItem('tw_favorites_v2') || '[]').length;
    })).toBe(1);
  });

  test('opens the route camera wall after planning, ordered with distance labels', async ({ page }) => {
    await page.goto(WORKER);
    await waitForMapReady(page);
    await openRoutePlanner(page);
    await page.locator('#js-route-start').fill('25.0478,121.5170');
    await page.locator('#js-route-end').fill('24.1477,120.6736');
    const desktopCar = page.locator('.desktop-vehicle-tab[data-desktop-mode="car"]');
    if (await desktopCar.isVisible()) await desktopCar.click();
    else await page.locator('.route-mode-btn[data-mode="car"]').click();
    await page.locator('#js-route-btn').click();
    await expect(page.locator('#route-conditions-panel')).toBeVisible();
    const wallBtn = page.locator('#js-route-camera-wall');
    await expect(wallBtn).toBeVisible();
    await wallBtn.click();
    await expect(page.locator('#camera-wall')).toBeVisible();
    await expect(page.locator('#camera-wall-title')).toHaveText('路線監視器牆');
    const tiles = page.locator('#camera-wall [data-wall-cam]');
    await expect(tiles.first()).toBeVisible();
    await expect(tiles.first().locator('.camera-wall-km')).toContainText('距起點');
    const count = await tiles.count();
    expect(count).toBeGreaterThan(0);
    await tiles.first().locator('.camera-wall-star').click();
    await expect.poll(async () => page.evaluate(() => {
      return JSON.parse(localStorage.getItem('tw_favorites_v2') || '[]').length;
    })).toBe(1);
  });

  test('opens the mountain-route camera wall from a 跑山 card', async ({ page }) => {
    await page.goto(WORKER);
    await openList(page);
    const wallBtn = page.locator('[data-mountain-wall="beiyi"]');
    await expect(wallBtn).toBeVisible();
    await wallBtn.click();
    await expect(page.locator('#camera-wall')).toBeVisible();
    await expect(page.locator('#camera-wall-title')).toContainText('北宜');
    await expect(page.locator('#camera-wall [data-wall-cam]').first()).toBeVisible();
    await expect(page.locator('#camera-wall .camera-wall-km').first()).toContainText('距起點');
  });

  test('enlarges a wall camera above the wall overlay', async ({ page }) => {
    await page.goto(WORKER);
    await openList(page);
    await page.locator('[data-mountain-wall="beiyi"]').click();
    await expect(page.locator('#camera-wall [data-wall-cam]').first()).toBeVisible();
    await page.locator('#camera-wall [data-wall-enlarge]').first().click();
    await expect(page.locator('#modal')).toBeVisible();
    await expect(page.locator('#modal-camera-star')).toBeVisible();
    await page.locator('#modal-camera-star').click();
    await expect(page.locator('#modal-camera-star')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#modal-camera-star')).toHaveAttribute('aria-label', /取消收藏/);
    const modalOnTop = await page.evaluate(() => {
      const modal = document.getElementById('modal');
      const wall = document.getElementById('camera-wall');
      const star = document.getElementById('modal-camera-star');
      if (!modal || !wall || !star) return false;
      const box = star.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return Boolean(top && (top === star || star.contains(top) || modal.contains(top)));
    });
    expect(modalOnTop).toBe(true);
    await page.locator('#modal-close-btn').click();
    await expect(page.locator('#modal')).toBeHidden();
    await expect(page.locator('#camera-wall')).toBeVisible();
  });

  test('pauses wall refresh while the page is hidden', async ({ page }) => {
    await page.goto(WORKER);
    await openTools(page);
    await page.locator('#js-open-camera-wall-tools').click();
    await expect(page.locator('#camera-wall')).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => page.evaluate(() => window.CameraWall && CameraWall.isRefreshPaused())).toBe(true);
  });
});

test('camera wall layout stays usable on a phone viewport', async ({ page }) => {
  test.skip(isDesktopViewport(page), 'Phone layout check.');
  await page.goto(WORKER);
  await openTools(page);
  await page.locator('#js-open-camera-wall-tools').click();
  const wall = page.locator('#camera-wall');
  await expect(wall).toBeVisible();
  const box = await wall.boundingBox();
  expect(box.width).toBeGreaterThan(300);
});
