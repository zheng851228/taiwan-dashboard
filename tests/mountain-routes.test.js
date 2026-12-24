import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');

async function loadMountainModules() {
  const [dataSource, modelSource] = await Promise.all([
    readFile(path.join(root, 'js/mountain-routes-data.js'), 'utf8'),
    readFile(path.join(root, 'js/mountain-routes.js'), 'utf8')
  ]);
  const window = {};
  const sandbox = {
    window,
    document: {
      readyState: 'complete',
      addEventListener() {},
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      body: { classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } }, dataset: {} }
    }
  };
  vm.runInNewContext(dataSource, sandbox);
  vm.runInNewContext(modelSource, sandbox);
  return {
    data: sandbox.window.MountainRoutesData,
    model: sandbox.window.MountainRoutes
  };
}

function haversineKm(a, b) {
  const toRad = (d) => d * Math.PI / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const s = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

function pathLengthKm(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversineKm(points[i - 1], points[i]);
  return total;
}

describe('MountainRoutesData curated dataset', () => {
  it('ships exactly the 10 named Taiwan mountain routes with Traditional Chinese copy', async () => {
    const { data } = await loadMountainModules();
    expect(data.ROUTES).toHaveLength(10);
    expect(data.ROUTES.map((route) => route.id)).toEqual([
      'beiyi',
      'tai7yi',
      'yangjin',
      'northern-cross',
      'romantic-tai3',
      'county-136',
      'hehuanshan',
      'alishan',
      'county-182',
      'wutai'
    ]);
    expect(data.ROUTES.map((route) => route.name)).toEqual([
      '北宜公路',
      '台7乙線',
      '陽金公路',
      '北橫公路',
      '浪漫台3線',
      '136縣道',
      '合歡山／武嶺',
      '阿里山公路',
      '182縣道',
      '霧台公路'
    ]);
    data.ROUTES.forEach((route) => {
      expect(route.roadCode).toMatch(/台|縣道/);
      expect(['北部', '北中部', '中部', '中南部', '南部']).toContain(route.region);
      expect(route.summary).toMatch(/[\u4e00-\u9fff]/);
      expect(route.start.label).toMatch(/[\u4e00-\u9fff]/);
      expect(route.end.label).toMatch(/[\u4e00-\u9fff]/);
      expect(Number.isFinite(route.start.lat)).toBe(true);
      expect(Number.isFinite(route.end.lng)).toBe(true);
    });
  });

  it('stores road-following polylines instead of crude two-point straight lines', async () => {
    const { data } = await loadMountainModules();
    data.ROUTES.forEach((route) => {
      expect(route.polyline.length).toBeGreaterThanOrEqual(24);
      const lengthKm = pathLengthKm(route.polyline);
      const chordKm = haversineKm(route.polyline[0], route.polyline[route.polyline.length - 1]);
      expect(lengthKm).toBeGreaterThan(chordKm * 1.08);
      expect(lengthKm).toBeGreaterThan(8);
      expect(lengthKm).toBeLessThan(180);
      route.polyline.forEach((point) => {
        expect(point[0]).toBeGreaterThan(21.8);
        expect(point[0]).toBeLessThan(25.4);
        expect(point[1]).toBeGreaterThan(120.0);
        expect(point[1]).toBeLessThan(122.1);
      });
      for (let i = 1; i < route.polyline.length; i++) {
        expect(haversineKm(route.polyline[i - 1], route.polyline[i])).toBeLessThan(4.5);
      }
    });
  });

  it('keeps 北宜公路 and 台7乙線 corridors on their mountain roads', async () => {
    const { data } = await loadMountainModules();
    const beiyi = data.ROUTES.find((route) => route.id === 'beiyi');
    const tai7yi = data.ROUTES.find((route) => route.id === 'tai7yi');
    const near = (route, lat, lng, maxKm) => route.polyline.some((point) => haversineKm(point, [lat, lng]) <= maxKm);
    expect(near(beiyi, 24.937, 121.711, 2.5)).toBe(true); // 坪林
    expect(near(beiyi, 24.859, 121.823, 3.5)).toBe(true); // 頭城
    expect(near(tai7yi, 24.826, 121.353, 3.5)).toBe(true); // 復興三民一帶
  });
});

describe('MountainRoutes spatial camera matching', () => {
  const corridor = [
    [24.9600, 121.5400],
    [24.9500, 121.6000],
    [24.9400, 121.6600],
    [24.9300, 121.7200]
  ];

  it('includes cameras inside the corridor buffer and sorts them along the route', async () => {
    const { model } = await loadMountainModules();
    const cams = [
      { id: 'far', lat: 24.9800, lng: 121.6600, name: '遠距國道' },
      { id: 'mid', lat: 24.9410, lng: 121.6610, name: '坪林附近' },
      { id: 'start', lat: 24.9595, lng: 121.5410, name: '新店端' },
      { id: 'end', lat: 24.9305, lng: 121.7190, name: '頭城方向' }
    ];
    const matched = model.matchCamerasAlongRoute(corridor, cams, { bufferKm: 1.2 });
    expect(matched.map((cam) => cam.id)).toEqual(['start', 'mid', 'end']);
  });

  it('does not pull unrelated cameras from a parallel distant road', async () => {
    const { model } = await loadMountainModules();
    const cams = [
      { id: 'on-road', lat: 24.9402, lng: 121.6604, name: '台9線' },
      { id: 'freeway', lat: 24.9100, lng: 121.6600, name: '國道五號' }
    ];
    const matched = model.matchCamerasAlongRoute(corridor, cams, { bufferKm: 1.2 });
    expect(matched.map((cam) => cam.id)).toEqual(['on-road']);
  });

  it('returns an empty list for missing cameras or a too-short polyline', async () => {
    const { model } = await loadMountainModules();
    expect(model.matchCamerasAlongRoute(corridor, [], { bufferKm: 1.2 })).toEqual([]);
    expect(model.matchCamerasAlongRoute([[24.9, 121.5]], [{ id: 'a', lat: 24.9, lng: 121.5 }], { bufferKm: 1.2 })).toEqual([]);
    expect(model.matchCamerasAlongRoute(null, [{ id: 'a', lat: 24.9, lng: 121.5 }])).toEqual([]);
  });

  it('matches real 北宜公路 and 台7乙線 cameras from cam-list.json', async () => {
    const { data, model } = await loadMountainModules();
    const raw = JSON.parse(await readFile(path.join(root, 'cam-list.json'), 'utf8'));
    const cams = raw.map((cam) => ({
      id: String(cam.id),
      name: String(cam.name || ''),
      lat: cam.lat,
      lng: cam.lon !== undefined ? cam.lon : cam.lng
    }));
    const beiyi = data.ROUTES.find((route) => route.id === 'beiyi');
    const tai7yi = data.ROUTES.find((route) => route.id === 'tai7yi');
    const beiyiCams = model.matchCamerasAlongRoute(beiyi.polyline, cams, { bufferKm: beiyi.cameraBufferKm });
    const tai7yiCams = model.matchCamerasAlongRoute(tai7yi.polyline, cams, { bufferKm: tai7yi.cameraBufferKm });
    expect(beiyiCams.length).toBeGreaterThanOrEqual(3);
    expect(tai7yiCams.length).toBeGreaterThanOrEqual(1);
    expect(beiyiCams.some((cam) => /坪林|北宜|台9|石碇|頭城/.test(cam.name))).toBe(true);
  });

  it('explains sparse county-road coverage in Traditional Chinese', async () => {
    const { data, model } = await loadMountainModules();
    const county136 = data.ROUTES.find((route) => route.id === 'county-136');
    const county182 = data.ROUTES.find((route) => route.id === 'county-182');
    expect(model.coverageNote(county136, 1)).toMatch(/攝影機較少|覆蓋有限|現場畫面/);
    expect(model.coverageNote(county182, 0)).toMatch(/沒有|較少|無法/);
    expect(model.coverageNote(data.ROUTES[0], 8)).toBe('');
  });
});

describe('MountainRoutes layer and UI state', () => {
  it('starts with the layer off and no selected route', async () => {
    const { model } = await loadMountainModules();
    const state = model.createState();
    expect(state.layerEnabled).toBe(false);
    expect(state.selectedRouteId).toBe(null);
    expect(state.listOpen).toBe(false);
  });

  it('enables the layer when a route is selected and can toggle the layer off', async () => {
    const { model } = await loadMountainModules();
    let state = model.createState();
    state = model.reduceState(state, { type: 'select-route', routeId: 'beiyi' });
    expect(state.layerEnabled).toBe(true);
    expect(state.selectedRouteId).toBe('beiyi');
    expect(state.listOpen).toBe(true);
    state = model.reduceState(state, { type: 'close-list' });
    expect(state.listOpen).toBe(false);
    expect(state.selectedRouteId).toBe('beiyi');
    state = model.reduceState(state, { type: 'toggle-layer' });
    expect(state.layerEnabled).toBe(true);
    expect(state.listOpen).toBe(true);
    state = model.reduceState(state, { type: 'toggle-layer' });
    expect(state.layerEnabled).toBe(false);
    expect(state.selectedRouteId).toBe(null);
  });

  it('ignores unknown route ids and can close the picker without disabling the layer', async () => {
    const { model } = await loadMountainModules();
    let state = model.createState();
    state = model.reduceState(state, { type: 'toggle-layer' });
    expect(state.layerEnabled).toBe(true);
    state = model.reduceState(state, { type: 'select-route', routeId: 'not-a-route' });
    expect(state.selectedRouteId).toBe(null);
    state = model.reduceState(state, { type: 'open-list' });
    expect(state.listOpen).toBe(true);
    state = model.reduceState(state, { type: 'close-list' });
    expect(state.listOpen).toBe(false);
    expect(state.layerEnabled).toBe(true);
  });

  it('builds planner endpoints including a via-point when the curated route has one', async () => {
    const { data, model } = await loadMountainModules();
    const beiyi = data.ROUTES.find((route) => route.id === 'beiyi');
    const plan = model.plannerPayload(beiyi);
    expect(plan.start).toMatch(/新店/);
    expect(plan.end).toMatch(/頭城/);
    expect(plan.waypoints.length).toBeGreaterThanOrEqual(1);
    expect(plan.waypoints[0]).toMatch(/坪林/);
  });
});
