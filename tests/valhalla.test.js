import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetValhallaBreakers, valhallaEngines, valhallaPost } from '../worker/src/valhalla.js';
import { clearIdTokenCache, signServiceAccountJwt } from '../worker/src/gcp-auth.js';

function stripJsoncComments(text) {
  let out = '';
  let i = 0;
  let inString = false;
  let quote = '';
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (inString) {
      out += c;
      if (c === '\\') {
        out += next || '';
        i += 2;
        continue;
      }
      if (c === quote) inString = false;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'") {
      inString = true;
      quote = c;
      out += c;
      i += 1;
      continue;
    }
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetValhallaBreakers();
  clearIdTokenCache();
});

const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'Content-Type': 'application/json' }
});

function toPem(buffer) {
  const base64 = Buffer.from(buffer).toString('base64');
  return `-----BEGIN PRIVATE KEY-----\n${base64.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
}

async function serviceAccount() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify']
  );
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  return {
    publicKey: pair.publicKey,
    key: { client_email: 'invoker@demo.iam.gserviceaccount.com', private_key: toPem(pkcs8), private_key_id: 'kid-1' }
  };
}

describe('Valhalla engine chain', () => {
  it('orders the private Cloud Run engine first, then the public server, without duplicates', () => {
    const engines = valhallaEngines({
      VALHALLA_PRIMARY_URL: 'https://valhalla-tw-abc.a.run.app/',
      VALHALLA_BASE_URL: 'https://valhalla1.openstreetmap.de',
      VALHALLA_FALLBACK_URLS: 'https://valhalla1.openstreetmap.de, https://extra.example'
    });
    expect(engines.map((engine) => [engine.id, engine.auth])).toEqual([
      ['valhalla-tw-abc.a.run.app', 'gcp'],
      ['valhalla1.openstreetmap.de', null],
      ['extra.example', null]
    ]);
    expect(valhallaEngines({}).map((engine) => engine.id)).toEqual(['valhalla1.openstreetmap.de']);
  });

  it('production currently routes through the public Valhalla server only', () => {
    const config = JSON.parse(stripJsoncComments(readFileSync(new URL('../worker/wrangler.jsonc', import.meta.url), 'utf8')));
    const production = config.env.production.vars;
    expect(production.VALHALLA_PRIMARY_URL).toBeUndefined();
    expect(production.VALHALLA_BASE_URL).toBe('https://valhalla1.openstreetmap.de');
    expect(valhallaEngines(production).map((engine) => engine.id)).toEqual(['valhalla1.openstreetmap.de']);
  });

  it('without VALHALLA_PRIMARY_URL, routing never calls the retired self-hosted host', async () => {
    const calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      calls.push(new URL(url).hostname);
      return json({ trip: { legs: [{}] } });
    }));
    const result = await valhallaPost('/route', {}, { VALHALLA_BASE_URL: 'https://valhalla1.openstreetmap.de' });
    expect(result.engine).toBe('valhalla1.openstreetmap.de');
    expect(calls).toEqual(['valhalla1.openstreetmap.de']);
    expect(calls).not.toContain('valhalla.caotaapps.com');
  });

  it('falls back on 5xx and skips the failed engine while its breaker is open', async () => {
    const calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      calls.push(new URL(url).hostname);
      if (String(url).startsWith('https://primary.test')) return json({ error: 'overloaded' }, 503);
      return json({ trip: { legs: [] } });
    }));
    const env = { VALHALLA_BASE_URL: 'https://primary.test', VALHALLA_FALLBACK_URLS: 'https://backup.test' };

    const first = await valhallaPost('/route', {}, env);
    expect(first.engine).toBe('backup.test');
    expect(calls).toEqual(['primary.test', 'backup.test']);

    calls.length = 0;
    const second = await valhallaPost('/route', {}, env);
    expect(second.engine).toBe('backup.test');
    expect(calls).toEqual(['backup.test']); // primary skipped for a minute
  });

  it('falls back on network errors and timeouts', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (String(url).startsWith('https://down.test')) throw new TypeError('fetch failed');
      return json({ ok: true });
    }));
    const result = await valhallaPost('/route', {}, { VALHALLA_BASE_URL: 'https://down.test', VALHALLA_FALLBACK_URLS: 'https://up.test' });
    expect(result).toEqual({ result: { ok: true }, engine: 'up.test' });
  });

  it('does not fall back on a 400 (a real "no route" answer)', async () => {
    const fetchMock = vi.fn(async () => json({ error: 'No path could be found for input' }, 400));
    vi.stubGlobal('fetch', fetchMock);
    await expect(valhallaPost('/route', {}, { VALHALLA_BASE_URL: 'https://a.test', VALHALLA_FALLBACK_URLS: 'https://b.test' }))
      .rejects.toThrow('HTTP 400 from a.test: No path could be found for input');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps a max-distance 400 into a Traditional Chinese client error', async () => {
    const fetchMock = vi.fn(async () => json({
      error_code: 154,
      error: 'Path distance exceeds the max distance limit: 200000 meters',
      status_code: 400,
      status: 'Bad Request'
    }, 400));
    vi.stubGlobal('fetch', fetchMock);

    await expect(valhallaPost('/route', {}, { VALHALLA_BASE_URL: 'https://valhalla1.openstreetmap.de' }))
      .rejects.toMatchObject({
        status: 400,
        message: '單段路線超過 200 公里上限。請將行程拆成多段，或加入中途停靠點後再規劃。'
      });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports every engine when all of them fail', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({}, 502)));
    await expect(valhallaPost('/route', {}, { VALHALLA_BASE_URL: 'https://a.test', VALHALLA_FALLBACK_URLS: 'https://b.test' }))
      .rejects.toThrow('All Valhalla engines failed');
  });

  it('tries the preferred engine first (trace on the engine that made the route)', async () => {
    const calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      calls.push(new URL(url).hostname);
      return json({ edges: [] });
    }));
    await valhallaPost('/trace_attributes', {}, { VALHALLA_BASE_URL: 'https://a.test', VALHALLA_FALLBACK_URLS: 'https://b.test' }, { prefer: 'b.test' });
    expect(calls).toEqual(['b.test']);
  });

  it('calls the private engine with a Google ID token and falls back when no key is configured', async () => {
    const { key, publicKey } = await serviceAccount();
    const seen = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const target = String(url);
      if (target === 'https://oauth2.googleapis.com/token') {
        const assertion = decodeURIComponent(String(init.body).split('assertion=')[1]);
        seen.push(['token', assertion]);
        return json({ id_token: 'id-token-123' });
      }
      seen.push(['engine', new URL(target).hostname, init.headers && init.headers.Authorization]);
      return json({ trip: { legs: [{}] } });
    }));
    const env = {
      VALHALLA_PRIMARY_URL: 'https://valhalla-tw.a.run.app',
      VALHALLA_BASE_URL: 'https://public.test',
      GCP_SERVICE_ACCOUNT_KEY: JSON.stringify(key)
    };
    const result = await valhallaPost('/route', {}, env);
    expect(result.engine).toBe('valhalla-tw.a.run.app');
    expect(seen[1]).toEqual(['engine', 'valhalla-tw.a.run.app', 'Bearer id-token-123']);

    // the JWT is RS256-signed by the service account for the Cloud Run audience
    const [header, claims, signature] = seen[0][1].split('.');
    const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    expect(decode(header)).toEqual({ alg: 'RS256', typ: 'JWT', kid: 'kid-1' });
    expect(decode(claims)).toMatchObject({
      iss: key.client_email,
      sub: key.client_email,
      aud: 'https://oauth2.googleapis.com/token',
      target_audience: 'https://valhalla-tw.a.run.app'
    });
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      Buffer.from(signature, 'base64url'),
      new TextEncoder().encode(`${header}.${claims}`)
    );
    expect(valid).toBe(true);

    // the token is cached: a second call does not exchange again
    await valhallaPost('/route', {}, env);
    expect(seen.filter((entry) => entry[0] === 'token')).toHaveLength(1);

    // without a key the private engine is skipped (401) and the public one answers
    resetValhallaBreakers();
    clearIdTokenCache();
    const fallback = await valhallaPost('/route', {}, { VALHALLA_PRIMARY_URL: 'https://valhalla-tw.a.run.app', VALHALLA_BASE_URL: 'https://public.test' });
    expect(fallback.engine).toBe('public.test');
  });

  it('calls a key-protected engine (VM behind a Cloudflare Tunnel) with the shared secret', async () => {
    const seen = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      seen.push([new URL(url).hostname, init.headers['X-Valhalla-Key'], init.headers.Authorization]);
      return json({ trip: { legs: [{}] } });
    }));
    const env = { VALHALLA_PRIMARY_URL: 'https://valhalla.caotaapps.com', VALHALLA_PRIMARY_KEY: 's3cret', VALHALLA_BASE_URL: 'https://public.test' };
    expect(valhallaEngines(env)[0]).toMatchObject({ id: 'valhalla.caotaapps.com', auth: 'key', primary: true });
    const result = await valhallaPost('/route', {}, env);
    expect(result.engine).toBe('valhalla.caotaapps.com');
    expect(seen).toEqual([['valhalla.caotaapps.com', 's3cret', undefined]]);
  });

  it('a wrong key (403) falls back to the public engine', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => (
      new URL(url).hostname === 'valhalla.caotaapps.com' ? json({ error: 'forbidden' }, 403) : json({ trip: { legs: [{}] } })
    )));
    const result = await valhallaPost('/route', {}, { VALHALLA_PRIMARY_URL: 'https://valhalla.caotaapps.com', VALHALLA_PRIMARY_KEY: 'wrong', VALHALLA_BASE_URL: 'https://public.test' });
    expect(result.engine).toBe('public.test');
  });

  it('keeps the optional primary engine when VALHALLA_PRIMARY_URL is set again', () => {
    const engines = valhallaEngines({
      VALHALLA_PRIMARY_URL: 'https://valhalla.caotaapps.com',
      VALHALLA_PRIMARY_KEY: 's3cret',
      VALHALLA_BASE_URL: 'https://valhalla1.openstreetmap.de'
    });
    expect(engines.map((engine) => [engine.id, engine.primary || false])).toEqual([
      ['valhalla.caotaapps.com', true],
      ['valhalla1.openstreetmap.de', false]
    ]);
  });

  it('signs a JWT whose expiry is one hour after issue', async () => {
    const { key } = await serviceAccount();
    const jwt = await signServiceAccountJwt(key, 'https://x.a.run.app', 1000);
    const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
    expect([claims.iat, claims.exp]).toEqual([1000, 4600]);
  });
});
