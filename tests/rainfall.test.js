import { describe, expect, it } from 'vitest';
import {
  MATCH_RADIUS_KM,
  RAIN_STALE_MS,
  matchRainForPoint,
  normalizeRainStations,
  parseRainAmount,
  rainStatusFromStation,
  summarizeRouteRain
} from '../worker/src/rainfall.js';

const NOW = new Date('2026-12-29T10:00:00.000Z');

function station(overrides = {}) {
  return {
    id: 'C0A980',
    name: '坪林',
    lat: 24.935,
    lng: 121.711,
    past10Min: 0,
    past1hr: 0,
    past3hr: 0,
    observedAt: '2026-12-29T09:50:00.000Z',
    ...overrides
  };
}

describe('CWA rainfall parsing', () => {
  it('treats missing and fault codes as unknown amounts, and T as a trace', () => {
    expect(parseRainAmount(null)).toBeNull();
    expect(parseRainAmount('')).toBeNull();
    expect(parseRainAmount(-998)).toBeNull();
    expect(parseRainAmount('-999')).toBeNull();
    expect(parseRainAmount('X')).toBeNull();
    expect(parseRainAmount('T')).toBe(0.1);
    expect(parseRainAmount('0.0')).toBe(0);
    expect(parseRainAmount(1.5)).toBe(1.5);
  });

  it('normalizes O-A0002-001 stations and drops those without coordinates', () => {
    const stations = normalizeRainStations({
      records: {
        Station: [
          {
            StationId: 'C0A980',
            StationName: '坪林',
            ObsTime: { DateTime: '2026-12-29T17:50:00+08:00' },
            GeoInfo: {
              Coordinates: [{ CoordinateName: 'WGS84', StationLatitude: 24.935, StationLongitude: 121.711 }]
            },
            RainfallElement: {
              Past10Min: { Precipitation: 1.5 },
              Past1hr: { Precipitation: 3 },
              Past3hr: { Precipitation: 4 }
            }
          },
          {
            StationId: 'bad',
            StationName: '沒座標',
            RainfallElement: { Past10Min: { Precipitation: 9 } }
          }
        ]
      }
    });
    expect(stations).toHaveLength(1);
    expect(stations[0]).toMatchObject({
      id: 'C0A980',
      name: '坪林',
      lat: 24.935,
      lng: 121.711,
      past10Min: 1.5,
      past1hr: 3,
      past3hr: 4
    });
  });
});

describe('rain status thresholds', () => {
  it('marks raining now from 10-minute rain, recent rain from 1-3 hour totals, and dry otherwise', () => {
    expect(rainStatusFromStation(station({ past10Min: 0.5 }), NOW).status).toBe('raining');
    expect(rainStatusFromStation(station({ past10Min: 0, past1hr: 1.2 }), NOW).status).toBe('recent');
    expect(rainStatusFromStation(station({ past10Min: 0, past1hr: 0, past3hr: 2 }), NOW).status).toBe('recent');
    expect(rainStatusFromStation(station(), NOW).status).toBe('dry');
  });

  it('returns unknown when the station observation is stale or amounts are missing', () => {
    const staleAt = new Date(NOW.getTime() - RAIN_STALE_MS - 1000).toISOString();
    expect(rainStatusFromStation(station({ observedAt: staleAt, past10Min: 4 }), NOW).status).toBe('unknown');
    expect(rainStatusFromStation(station({ past10Min: null, past1hr: null, past3hr: null }), NOW).status).toBe('unknown');
  });
});

describe('nearest-station matching', () => {
  it('uses the nearest fresh station inside the radius and unknown outside it', () => {
    const stations = [
      station({ id: 'near-dry', lat: 24.936, lng: 121.712, past10Min: 0 }),
      station({ id: 'far-rain', lat: 25.0478, lng: 121.517, past10Min: 8, name: '台北' })
    ];
    const pinglin = matchRainForPoint(24.935, 121.711, stations, NOW);
    expect(pinglin.status).toBe('dry');
    expect(pinglin.stationId).toBe('near-dry');
    expect(pinglin.distanceKm).toBeLessThan(MATCH_RADIUS_KM);

    const ocean = matchRainForPoint(23.5, 119.5, stations, NOW);
    expect(ocean.status).toBe('unknown');
    expect(ocean.stationId).toBeNull();
  });

  it('does not treat a missing nearby station as dry', () => {
    const result = matchRainForPoint(24.935, 121.711, [], NOW);
    expect(result.status).toBe('unknown');
    expect(result.label).toMatch(/無法|未知|沒有/);
  });
});

describe('route rain summary', () => {
  it('reports the first rainy kilometre from start to end', () => {
    const summary = summarizeRouteRain([
      { kmFromStart: 0, rain: { status: 'dry' } },
      { kmFromStart: 12.4, rain: { status: 'raining' } },
      { kmFromStart: 18, rain: { status: 'recent' } }
    ]);
    expect(summary.firstRainKm).toBe(12.4);
    expect(summary.text).toContain('12.4');
    expect(summary.text).toMatch(/雨/);
  });

  it('says rain is unknown when every camera lacks nearby station data', () => {
    const summary = summarizeRouteRain([
      { kmFromStart: 1, rain: { status: 'unknown' } },
      { kmFromStart: 8, rain: { status: 'unknown' } }
    ]);
    expect(summary.firstRainKm).toBeNull();
    expect(summary.text).toMatch(/無法|未知/);
  });
});
