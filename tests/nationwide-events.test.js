import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { scheduled } from '../worker/src/index.js';
import { clearJsonResponseCache } from '../worker/src/providers.js';
import { SNAPSHOT_HEALTH_KEY } from '../worker/src/snapshot-honesty.js';
import {
  NATIONWIDE_EVENTS_KEY,
  buildNationwideEventsRecord,
  publicNationwideEvent,
  shouldWriteNationwideEvents
} from '../worker/src/nationwide-events.js';

afterEach(() => {
  vi.unstubAllGlobals();
  clearJsonResponseCache();
});

function createKv() {
  const store = new Map();
  return {
    store,
    get: vi.fn(async (key) => (store.has(key) ? store.get(key).value : null)),
    getWithMetadata: vi.fn(async (key) => {
      const entry = store.get(key);
      return entry ? { value: entry.value, metadata: entry.metadata } : null;
    }),
    put: vi.fn(async (key, value, options) => {
      store.set(key, {
        value,
        metadata: options && options.metadata,
        expirationTtl: options && options.expirationTtl
      });
    })
  };
}

describe('nationwide events record', () => {
  it('keeps located and unlocated official events and marks TDX failure as unavailable', () => {
    const live = buildNationwideEventsRecord({
      now: new Date('2026-12-29T08:00:00.000Z'),
      incidents: [
        {
          id: 'n3-1',
          title: '國道3號施工',
          roadRef: '國道3號',
          lat: 24.2,
          lng: 120.7,
          kind: 'construction',
          impact: 'lane_closure',
          source: 'TDX'
        },
        {
          id: 'nopath',
          title: '省道異常',
          roadRef: '台7線',
          kind: 'hazard',
          source: 'TDX'
        }
      ],
      incidentCoverage: {
        requestedScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
        readyScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
        failedScopes: []
      },
      providers: { TDX: { status: 'ok' }, THB: { status: 'ok' } }
    });
    expect(live.available).toBe(true);
    expect(live.events).toHaveLength(2);
    expect(publicNationwideEvent(live.events[1]).lat).toBeNull();

    const down = buildNationwideEventsRecord({
      now: new Date('2026-12-29T08:00:00.000Z'),
      incidents: [],
      incidentCoverage: {
        requestedScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
        readyScopes: [],
        failedScopes: ['highway:live', 'highway:scheduled', 'freeway:live']
      },
      providers: { TDX: { status: 'failed' }, THB: { status: 'ok' } },
      issues: ['TDX: unauthorized_client']
    });
    expect(down.available).toBe(false);
    expect(down.events).toEqual([]);
    expect(down.message).toMatch(/無法取得|暫時無法/);
    expect(down.message).not.toMatch(/全台無施工|目前沒有道路事件/);
  });
});

describe('GET /v2/events', () => {
  it('returns fixture nationwide events without requiring a planned route', async () => {
    const body = await (await worker.fetch(
      new Request('https://worker.test/v2/events'),
      { USE_FIXTURES: 'true' }
    )).json();
    expect(body.status).toBe('ok');
    expect(body.data.dataMode).toBe('fixture');
    expect(body.data.events.length).toBeGreaterThan(1);
    expect(body.data.events.some((event) => event.roadRef && event.lat && event.lng)).toBe(true);
    expect(body.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('reports TDX outage as unavailable instead of an empty clear list', async () => {
    const kv = createKv();
    kv.store.set(NATIONWIDE_EVENTS_KEY, {
      value: JSON.stringify(buildNationwideEventsRecord({
        now: new Date('2026-12-29T08:00:00.000Z'),
        incidents: [],
        incidentCoverage: {
          requestedScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
          readyScopes: [],
          failedScopes: ['highway:live', 'highway:scheduled', 'freeway:live']
        },
        providers: { TDX: { status: 'failed' }, THB: { status: 'ok' } }
      }))
    });
    kv.store.set(SNAPSHOT_HEALTH_KEY, {
      value: JSON.stringify({
        ok: true,
        providers: { TDX: { status: 'failed' }, THB: { status: 'ok' } },
        failures: [{ scope: 'TDX', message: 'TDX provider fetch failed' }],
        updatedAt: '2026-12-29T08:00:00.000Z'
      })
    });
    const body = await (await worker.fetch(
      new Request('https://worker.test/v2/events'),
      { USE_FIXTURES: 'false', PROVIDER_SNAPSHOT_MODE: 'kv', ROUTE_CACHE: kv }
    )).json();
    expect(body.status).toBe('partial');
    expect(body.data.available).toBe(false);
    expect(body.data.events).toEqual([]);
    expect(body.message).toMatch(/無法取得|暫時無法/);
    expect(body.message).not.toMatch(/目前沒有道路事件|全台無施工/);
  });
});

describe('nationwide events KV write budget', () => {
  it('skips rewriting an unchanged events snapshot until the heartbeat window', async () => {
    const previous = buildNationwideEventsRecord({
      now: new Date('2026-12-29T08:00:00.000Z'),
      incidents: [],
      providers: { TDX: { status: 'failed' }, THB: { status: 'ok' } }
    });
    const same = buildNationwideEventsRecord({
      now: new Date('2026-12-29T08:05:00.000Z'),
      incidents: [],
      providers: { TDX: { status: 'failed' }, THB: { status: 'ok' } }
    });
    expect(shouldWriteNationwideEvents(null, same, new Date('2026-12-29T08:05:00.000Z'))).toBe(true);
    expect(shouldWriteNationwideEvents(previous, same, new Date('2026-12-29T08:05:00.000Z'))).toBe(false);
    expect(shouldWriteNationwideEvents(previous, same, new Date('2026-12-29T08:30:00.000Z'))).toBe(true);
  });
});

describe('scheduled nationwide events collection', () => {
  it('writes a nationwide events snapshot from collected incidents', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const target = String(url);
      if (target.includes('twipcam')) {
        return new Response(JSON.stringify([{
          id: 'cam-1', name: '測試攝影機', lat: 25.05, lng: 121.52, cam_url: 'https://example.com/x.jpg'
        }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error('upstream down');
    }));
    const kv = createKv();
    await scheduled(
      { scheduledTime: Date.parse('2026-10-03T00:02:00.000Z') },
      { USE_FIXTURES: 'false', PROVIDER_SNAPSHOT_MODE: 'kv', ROUTE_CACHE: kv },
      {}
    );
    expect(kv.store.has(NATIONWIDE_EVENTS_KEY)).toBe(true);
    const record = JSON.parse(kv.store.get(NATIONWIDE_EVENTS_KEY).value);
    expect(record.available).toBe(false);
    expect(record.providers.TDX.status).toBe('failed');
  });
});
