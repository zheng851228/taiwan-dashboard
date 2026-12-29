import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');

async function loadRainStatus() {
  const source = await readFile(path.join(root, 'js/rain-status.js'), 'utf8');
  const window = {};
  vm.runInNewContext(source, { window, Date, Math, Number, String, Array, Boolean, isFinite });
  return window.RainStatus;
}

describe('RainStatus frontend helpers', () => {
  it('labels raining, recent, dry, and unknown in Traditional Chinese', async () => {
    const rain = await loadRainStatus();
    expect(rain.labelFor('raining')).toBe('下雨中');
    expect(rain.labelFor('recent')).toBe('剛下過');
    expect(rain.labelFor('dry')).toBe('沒雨');
    expect(rain.labelFor('unknown')).toBe('雨量未知');
  });

  it('matches a camera to the nearest station and keeps missing data unknown', async () => {
    const rain = await loadRainStatus();
    const stations = [{
      id: 'C0A980',
      name: '坪林',
      lat: 24.935,
      lng: 121.711,
      past10Min: 2,
      past1hr: 4,
      past3hr: 4,
      observedAt: '2026-12-29T09:50:00.000Z'
    }];
    const now = new Date('2026-12-29T10:00:00.000Z');
    expect(rain.statusForCamera({ lat: 24.936, lng: 121.712 }, stations, now).status).toBe('raining');
    expect(rain.statusForCamera({ lat: 22.627, lng: 120.301 }, stations, now).status).toBe('unknown');
  });

  it('builds a route summary and rainy-only filter', async () => {
    const rain = await loadRainStatus();
    const items = [
      { id: 'a', kmFromStart: 0, rain: { status: 'dry' } },
      { id: 'b', kmFromStart: 9.5, rain: { status: 'raining' } },
      { id: 'c', kmFromStart: 11, rain: { status: 'recent' } }
    ];
    expect(rain.summarizeRoute(items).text).toContain('9.5');
    expect(rain.filterRainy(items).map((item) => item.id)).toEqual(['b', 'c']);
  });
});
