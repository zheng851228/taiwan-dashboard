import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');

async function loadModel() {
  const source = await readFile(path.join(root, 'js/route-navigation-model.js'), 'utf8');
  const window = {};
  vm.runInNewContext(source, { window, URLSearchParams });
  return window.RouteNavigationModel;
}

describe('RouteNavigationModel', () => {
  it('normalizes route locations into stable coordinate strings', async () => {
    const model = await loadModel();
    expect(model.routePoints({ locations: [
      { lat: 25.033964, lng: 121.564468 },
      { lat: 24.147736, lng: 120.673648 }
    ] })).toEqual([
      '25.033964,121.564468',
      '24.147736,120.673648'
    ]);
  });

  it('builds Google Maps targets with waypoints and white-plate avoidance', async () => {
    const model = await loadModel();
    const points = ['25.000000,121.000000', '24.500000,121.200000', '24.000000,121.500000'];
    const url = new URL(model.googleUrl(points, 'motorcycle', 'white'));
    expect(url.searchParams.get('origin')).toBe(points[0]);
    expect(url.searchParams.get('destination')).toBe(points[2]);
    expect(url.searchParams.get('waypoints')).toBe(points[1]);
    expect(url.searchParams.get('travelmode')).toBe('two-wheeler');
    expect(url.searchParams.get('avoid')).toBe('highways,tolls');
    expect(url.searchParams.get('dir_action')).toBe('navigate');
  });

  it('keeps car navigation on driving mode without motorcycle avoidance', async () => {
    const model = await loadModel();
    const url = new URL(model.googleUrl([
      '25.000000,121.000000',
      '24.000000,121.500000'
    ], 'car', 'white'));
    expect(url.searchParams.get('travelmode')).toBe('driving');
    expect(url.searchParams.has('avoid')).toBe(false);
  });

  it('splits Apple Maps multi-stop routes into ordered legs and requests a handoff', async () => {
    const model = await loadModel();
    const points = ['A', 'B', 'C'];
    const legs = model.appleLegs(points);
    expect(legs).toHaveLength(2);
    expect(legs[0].index).toBe(1);
    expect(new URL(legs[0].href).searchParams.get('saddr')).toBe('A');
    expect(new URL(legs[0].href).searchParams.get('daddr')).toBe('B');
    expect(model.appleClickIntent(points)).toEqual({
      preventDefault: true,
      revealLegs: true,
      message: 'Apple Maps 請依順序開啟各段路線'
    });
  });

  it('disables external navigation when fewer than two route points exist', async () => {
    const model = await loadModel();
    const state = model.buildNavigation({ locations: [{ lat: 25, lng: 121 }] }, 'motorcycle', 'white');
    expect(state.enabled).toBe(false);
    expect(state.googleHref).toBe('#');
    expect(state.appleHref).toBe('#');
    expect(state.appleLegs).toHaveLength(0);
    expect(model.appleClickIntent(state.points).preventDefault).toBe(true);
  });

  it('formats coordinates to six decimals and rejects invalid values', async () => {
    const model = await loadModel();
    expect(model.formatCoord(25.0478, 121.517)).toBe('25.047800,121.517000');
    expect(model.formatCoord('24.147736', '120.673648')).toBe('24.147736,120.673648');
    expect(model.formatCoord(91, 121)).toBe('');
    expect(model.formatCoord(25, 181)).toBe('');
    expect(model.formatCoord('north', 121)).toBe('');
    expect(model.formatCoord(null, 121)).toBe('');
  });

  it('builds a destination-only Google Maps URL with encoded coordinates', async () => {
    const model = await loadModel();
    const href = model.destinationUrl(25.0478, 121.517);
    const url = new URL(href);
    expect(url.origin + url.pathname).toBe('https://www.google.com/maps/dir/');
    expect(url.searchParams.get('api')).toBe('1');
    expect(url.searchParams.get('destination')).toBe('25.047800,121.517000');
    expect(url.searchParams.get('travelmode')).toBe('driving');
    expect(url.searchParams.has('origin')).toBe(false);
    expect(href).toContain('destination=25.047800%2C121.517000');
    expect(href).toContain('travelmode=driving');
    expect(model.destinationUrl(undefined, 121)).toBe('#');
  });

  it('samples at most three waypoints so Google Maps stays within the mobile limit', async () => {
    const model = await loadModel();
    const path = [];
    for (let i = 0; i <= 12; i += 1) {
      path.push([25 - i * 0.05, 121 + i * 0.04]);
    }
    const sampled = model.sampleWaypoints(path, 3);
    expect(sampled).toHaveLength(3);
    expect(sampled[0]).not.toBe(model.formatCoord(path[0][0], path[0][1]));
    expect(sampled[2]).not.toBe(model.formatCoord(path[path.length - 1][0], path[path.length - 1][1]));
    const lats = sampled.map((point) => Number(point.split(',')[0]));
    expect(lats[0]).toBeGreaterThan(lats[1]);
    expect(lats[1]).toBeGreaterThan(lats[2]);
  });

  it('keeps every intermediate stop when the planned route already fits the waypoint limit', async () => {
    const model = await loadModel();
    const sampled = model.sampleWaypoints([
      [25.0478, 121.517],
      [24.95, 121.62],
      [24.757, 121.753]
    ], 3);
    expect(sampled).toEqual(['24.950000,121.620000']);
  });

  it('adds origin and sampled geometry waypoints so the Google route can follow ours', async () => {
    const model = await loadModel();
    const geometry = [];
    for (let i = 0; i <= 20; i += 1) {
      geometry.push([121.517 + i * 0.02, 25.0478 - i * 0.03]);
    }
    const state = model.buildNavigation({
      locations: [
        { lat: 25.0478, lng: 121.517 },
        { lat: 24.4478, lng: 121.917 }
      ],
      geometry: { coordinates: geometry }
    }, 'car', 'white');
    const url = new URL(state.googleHref);
    expect(url.searchParams.get('origin')).toBe('25.047800,121.517000');
    expect(url.searchParams.get('destination')).toBe('24.447800,121.917000');
    expect(url.searchParams.get('travelmode')).toBe('driving');
    const waypoints = (url.searchParams.get('waypoints') || '').split('|').filter(Boolean);
    expect(waypoints.length).toBeGreaterThan(0);
    expect(waypoints.length).toBeLessThanOrEqual(3);
    expect(state.googleHref).toContain('%7C');
    waypoints.forEach((point) => {
      expect(point).toMatch(/^\d+\.\d{6},\d+\.\d{6}$/);
    });
  });

  it('caps extra user vias at three waypoints and keeps their order', async () => {
    const model = await loadModel();
    const points = [
      '25.000000,121.000000',
      '24.900000,121.100000',
      '24.800000,121.200000',
      '24.700000,121.300000',
      '24.600000,121.400000',
      '24.500000,121.500000'
    ];
    const url = new URL(model.googleUrl(points, 'car', 'white'));
    const waypoints = url.searchParams.get('waypoints').split('|');
    expect(waypoints).toHaveLength(3);
    expect(waypoints[0]).toBe(points[1]);
    expect(waypoints[2]).toBe(points[4]);
    expect(url.searchParams.get('origin')).toBe(points[0]);
    expect(url.searchParams.get('destination')).toBe(points[5]);
  });
});
