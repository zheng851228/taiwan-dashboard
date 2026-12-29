import { afterEach, describe, expect, it, vi } from 'vitest';
import { scheduled } from '../worker/src/index.js';
import { providerCameraSnapshotSlotKey } from '../worker/src/provider-snapshot.js';
import { clearJsonResponseCache } from '../worker/src/providers.js';
import { SNAPSHOT_HEALTH_KEY } from '../worker/src/snapshot-honesty.js';
import { TDX_RETRY_INTERVAL_MS, shouldSkipTdxFetch } from '../worker/src/cron-budget.js';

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

function cameraPayload(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `cam-x${i + 1}`,
    name: `測試攝影機${i + 1}`,
    lat: 25.05,
    lng: 121.52,
    roadRef: '台1線',
    cam_url: `https://example.com/x${i + 1}.jpg`,
    status: 'online'
  }));
}

describe('cron CPU budget', () => {
  it('retries TDX only after the backoff window while credentials stay failed', () => {
    const previous = {
      providers: { TDX: { status: 'failed' } },
      tdxAttemptAt: '2026-12-29T08:00:00.000Z'
    };
    expect(shouldSkipTdxFetch(previous, new Date('2026-12-29T08:10:00.000Z'))).toBe(true);
    expect(shouldSkipTdxFetch(previous, new Date(Date.parse('2026-12-29T08:00:00.000Z') + TDX_RETRY_INTERVAL_MS))).toBe(false);
    expect(shouldSkipTdxFetch({ providers: { TDX: { status: 'ok' } } }, new Date())).toBe(false);
  });

  it('does not refetch cameras or TDX on the next tick while snapshots stay fresh and TDX is known down', async () => {
    const fetchMock = vi.fn(async (url) => {
      const target = String(url);
      if (target.includes('twipcam')) {
        return new Response(JSON.stringify(cameraPayload(2)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (target.includes('tdx.transportdata.tw')) {
        throw new Error('unauthorized_client');
      }
      throw new Error('upstream down');
    });
    vi.stubGlobal('fetch', fetchMock);
    const kv = createKv();
    const env = {
      USE_FIXTURES: 'false',
      PROVIDER_SNAPSHOT_MODE: 'kv',
      ROUTE_CACHE: kv,
      TDX_CLIENT_ID: 'id',
      TDX_CLIENT_SECRET: 'secret'
    };

    await scheduled({ scheduledTime: Date.parse('2026-10-03T00:02:00.000Z') }, env, {});
    const firstTdx = fetchMock.mock.calls.filter((call) => String(call[0]).includes('tdx.transportdata.tw')).length;
    const firstCams = fetchMock.mock.calls.filter((call) => String(call[0]).includes('twipcam')).length;
    expect(firstTdx).toBeGreaterThan(0);
    expect(firstCams).toBeGreaterThan(0);
    expect(kv.store.has(providerCameraSnapshotSlotKey(new Date('2026-10-03T00:02:00.000Z')))).toBe(true);

    fetchMock.mockClear();
    clearJsonResponseCache();
    await scheduled({ scheduledTime: Date.parse('2026-10-03T00:07:00.000Z') }, env, {});
    const secondTdx = fetchMock.mock.calls.filter((call) => String(call[0]).includes('tdx.transportdata.tw')).length;
    const secondCams = fetchMock.mock.calls.filter((call) => String(call[0]).includes('twipcam')).length;
    expect(secondTdx).toBe(0);
    expect(secondCams).toBe(0);

    const health = JSON.parse(kv.store.get(SNAPSHOT_HEALTH_KEY).value);
    expect(health.providers.TDX.status).toBe('failed');
    expect(health.providers.CCTV.status).toBe('ok');
  });
});
