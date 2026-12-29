import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { scheduled } from '../worker/src/index.js';
import { clearJsonResponseCache } from '../worker/src/providers.js';
import { SNAPSHOT_HEALTH_KEY } from '../worker/src/snapshot-honesty.js';
import { healthEnvelopeStatus, KEY_PROVIDERS } from '../worker/src/monitor.js';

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

describe('healthEnvelopeStatus', () => {
  it('marks a key provider failure as degraded even when the snapshot run succeeded', () => {
    expect(KEY_PROVIDERS).toContain('TDX');
    expect(healthEnvelopeStatus({
      ok: true,
      providers: {
        TDX: { status: 'failed' },
        THB: { status: 'ok' },
        CWA: { status: 'ok' },
        CCTV: { status: 'ok' }
      }
    })).toBe('degraded');
    expect(healthEnvelopeStatus({
      ok: true,
      providers: {
        TDX: { status: 'ok' },
        THB: { status: 'ok' },
        CWA: { status: 'ok' },
        CCTV: { status: 'ok' }
      }
    })).toBe('ok');
    expect(healthEnvelopeStatus(null)).toBe('partial');
  });
});

describe('GET /v2/health degraded reporting', () => {
  it('returns degraded while TDX is failing even if the snapshot itself wrote', async () => {
    const kv = createKv();
    kv.store.set(SNAPSHOT_HEALTH_KEY, {
      value: JSON.stringify({
        ok: true,
        reason: null,
        providers: {
          TDX: { status: 'failed', fetchedAt: null },
          THB: { status: 'ok', fetchedAt: '2026-12-29T08:40:12.228Z' },
          CWA: { status: 'ok', fetchedAt: '2026-12-29T08:40:12.228Z' },
          CCTV: { status: 'ok', fetchedAt: '2026-12-29T08:40:12.228Z' }
        },
        failures: [{ scope: 'TDX', message: 'TDX provider fetch failed' }],
        alerts: {
          'provider:TDX': { failures: 2, since: '2026-12-03T18:05:09.000Z', notified: false }
        },
        updatedAt: '2026-12-29T08:40:09.000Z',
        lastFailureAt: '2026-12-29T08:40:09.000Z',
        lastSuccessAt: '2026-12-29T08:40:09.000Z'
      })
    });
    const body = await (await worker.fetch(
      new Request('https://worker.test/v2/health'),
      { USE_FIXTURES: 'false', PROVIDER_SNAPSHOT_MODE: 'kv', ROUTE_CACHE: kv }
    )).json();
    expect(body.status).toBe('degraded');
    expect(body.data.ok).toBe(true);
    expect(body.data.providers.TDX.status).toBe('failed');
    expect(body.message).toMatch(/TDX|資料源|降級|部分/);
  });

  it('still reports last failure time after a fully failed scheduled run', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('upstream down'); }));
    const kv = createKv();
    const env = { USE_FIXTURES: 'false', PROVIDER_SNAPSHOT_MODE: 'kv', ROUTE_CACHE: kv };
    await scheduled({ scheduledTime: Date.parse('2026-10-03T00:02:00.000Z') }, env, {});
    const body = await (await worker.fetch(new Request('https://worker.test/v2/health'), env)).json();
    expect(body.status).toBe('degraded');
    expect(body.data.ok).toBe(false);
    expect(body.data.lastFailureAt).toBe('2026-10-03T00:02:00.000Z');
  });
});
