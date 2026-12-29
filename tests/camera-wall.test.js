import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');

async function loadCameraWall() {
  const source = await readFile(path.join(root, 'js/camera-wall.js'), 'utf8');
  const window = {};
  const document = {
    readyState: 'complete',
    hidden: false,
    addEventListener() {},
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() {
      return { style: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, appendChild() {} };
    },
    body: { classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } } }
  };
  const sandbox = {
    window,
    document,
    navigator: { onLine: true },
    localStorage: {
      store: {},
      getItem(key) { return this.store[key] == null ? null : this.store[key]; },
      setItem(key, value) { this.store[key] = String(value); }
    },
    setInterval() { return 0; },
    clearInterval() {},
    setTimeout(fn) { fn(); return 0; },
    IntersectionObserver: undefined
  };
  vm.runInNewContext(source, sandbox);
  return sandbox.window.CameraWall;
}

describe('CameraWall route ordering and distance', () => {
  it('orders cameras from start to end and labels distance from start in km', async () => {
    const wall = await loadCameraWall();
    const coords = [
      [25.0478, 121.5170],
      [25.0400, 121.5300],
      [25.0330, 121.5430]
    ];
    const cams = [
      { id: 'end-cam', name: '終點附近', lat: 25.0332, lng: 121.5425, county: '台北市' },
      { id: 'start-cam', name: '起點附近', lat: 25.0476, lng: 121.5174, county: '台北市' },
      { id: 'mid-cam', name: '中段', lat: 25.0401, lng: 121.5298, county: '台北市' },
      { id: 'far-cam', name: '太遠', lat: 24.8000, lng: 121.0000, county: '新竹縣' }
    ];
    const ordered = wall.camerasAlongRoute(coords, cams, { bufferKm: 5 });
    expect(ordered.map((item) => item.cam.id)).toEqual(['start-cam', 'mid-cam', 'end-cam']);
    expect(ordered[0].kmFromStart).toBeGreaterThanOrEqual(0);
    expect(ordered[1].kmFromStart).toBeGreaterThan(ordered[0].kmFromStart);
    expect(ordered[2].kmFromStart).toBeGreaterThan(ordered[1].kmFromStart);
    expect(wall.formatKmFromStart(ordered[0].kmFromStart)).toMatch(/起點|公里/);
    expect(wall.formatKmFromStart(12.44)).toBe('距起點 12.4 公里');
  });

  it('keeps every camera inside the corridor instead of sampling down to 50', async () => {
    const wall = await loadCameraWall();
    const coords = [[25.0, 121.5], [25.0, 121.8]];
    const cams = Array.from({ length: 60 }, (_, index) => ({
      id: 'cam-' + index,
      name: '鏡頭 ' + index,
      lat: 25.0,
      lng: 121.5 + index * 0.005,
      county: '台北市'
    }));
    const ordered = wall.camerasAlongRoute(coords, cams, { bufferKm: 5 });
    expect(ordered).toHaveLength(60);
    expect(ordered[0].cam.id).toBe('cam-0');
    expect(ordered[59].cam.id).toBe('cam-59');
  });

  it('pages long camera lists so the wall can show more on demand', async () => {
    const wall = await loadCameraWall();
    const items = Array.from({ length: 30 }, (_, index) => ({ id: 'c' + index }));
    expect(wall.pageItems(items, 12)).toHaveLength(12);
    expect(wall.pageItems(items, 24)).toHaveLength(24);
    expect(wall.hasMore(items, 12)).toBe(true);
    expect(wall.hasMore(items, 30)).toBe(false);
  });
});

describe('CameraWall favorites helpers', () => {
  it('caps favorites at 24 and keeps insertion order', async () => {
    const wall = await loadCameraWall();
    let list = [];
    for (let i = 0; i < 26; i++) {
      list = wall.addFavorite(list, { id: 'cam-' + i, name: '鏡頭 ' + i, lat: 25, lng: 121, county: '台北市' });
    }
    expect(list).toHaveLength(24);
    expect(list[0].id).toBe('cam-0');
    expect(list[23].id).toBe('cam-23');
    expect(wall.FAVORITE_CAP).toBe(24);
  });

  it('marks cameras missing from the nationwide list as unavailable', async () => {
    const wall = await loadCameraWall();
    const favorites = [
      { id: 'alive', name: '還在', lat: 25.04, lng: 121.51, county: '台北市', url: 'https://example.com/a.jpg' },
      { id: 'gone', name: '已下架', lat: 25.05, lng: 121.52, county: '台北市', url: 'https://example.com/b.jpg' }
    ];
    const live = [{ id: 'alive', name: '還在（更新）', lat: 25.04, lng: 121.51, county: '台北市', url: 'https://example.com/a2.jpg' }];
    const resolved = wall.resolveFavorites(favorites, live, 'ready');
    expect(resolved[0]).toMatchObject({ id: 'alive', available: true, name: '還在（更新）' });
    expect(resolved[1]).toMatchObject({ id: 'gone', available: false, name: '已下架' });
  });

  it('reorders favorites with a simple move', async () => {
    const wall = await loadCameraWall();
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(wall.moveFavorite(list, 'c', -1).map((item) => item.id)).toEqual(['a', 'c', 'b']);
    expect(wall.moveFavorite(list, 'a', -1).map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(wall.moveFavorite(list, 'c', 1).map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('pauses snapshot refresh when the wall is hidden or the page is backgrounded', async () => {
    const wall = await loadCameraWall();
    expect(wall.shouldRefresh({ wallOpen: true, pageVisible: true, documentHidden: false })).toBe(true);
    expect(wall.shouldRefresh({ wallOpen: false, pageVisible: true, documentHidden: false })).toBe(false);
    expect(wall.shouldRefresh({ wallOpen: true, pageVisible: true, documentHidden: true })).toBe(false);
    expect(wall.shouldRefresh({ wallOpen: true, pageVisible: false, documentHidden: false })).toBe(false);
  });
});
