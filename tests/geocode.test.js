import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearJsonResponseCache, geocodePlace } from '../worker/src/providers.js';

afterEach(() => {
  vi.unstubAllGlobals();
  clearJsonResponseCache();
});

const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'Content-Type': 'application/json' }
});

const PHOTON_TAIPEI = {
  type: 'FeatureCollection',
  features: [
    {
      geometry: { type: 'Point', coordinates: [121.5170, 25.0478] },
      properties: { name: '臺北車站', city: '臺北市', district: '中正區', country: '臺灣', countrycode: 'TW', osm_value: 'station' }
    },
    {
      geometry: { type: 'Point', coordinates: [119.3, 26.1] },
      properties: { name: '台北路', city: '福州市', country: '中国', countrycode: 'CN' }
    }
  ]
};

describe('geocoding resilience', () => {
  it('falls back to Photon when Nominatim fails, keeping only Taiwan results', async () => {
    const hosts = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const host = new URL(url).hostname;
      hosts.push(host);
      if (host === 'nominatim.openstreetmap.org') return json({ error: 'busy' }, 503);
      return json(PHOTON_TAIPEI);
    }));
    const places = await geocodePlace('台北車站');
    expect(hosts).toEqual(['nominatim.openstreetmap.org', 'photon.komoot.io']);
    expect(places).toHaveLength(1);
    expect(places[0]).toMatchObject({ name: '臺北車站', lat: 25.0478, lng: 121.517 });
    expect(places[0].displayName).toContain('臺北市');
  });

  it('skips Nominatim entirely while the global limiter says no', async () => {
    const hosts = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      hosts.push(new URL(url).hostname);
      return json(PHOTON_TAIPEI);
    }));
    const limiter = { limit: vi.fn(async () => ({ success: false })) };
    const places = await geocodePlace('台北車站', { NOMINATIM_RATE_LIMITER: limiter });
    expect(limiter.limit).toHaveBeenCalledWith({ key: 'nominatim' });
    expect(hosts).toEqual(['photon.komoot.io']);
    expect(places[0].name).toBe('臺北車站');
  });

  it('asks Photon when Nominatim finds nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => (
      new URL(url).hostname === 'nominatim.openstreetmap.org' ? json([]) : json(PHOTON_TAIPEI)
    )));
    const places = await geocodePlace('台北車站');
    expect(places.map((place) => place.name)).toEqual(['臺北車站']);
  });

  it('identifies itself to Nominatim and Photon', async () => {
    const agents = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      agents.push(init.headers && init.headers['User-Agent']);
      return new URL(url).hostname === 'nominatim.openstreetmap.org' ? json([]) : json({ features: [] });
    }));
    await geocodePlace('不存在的地方');
    expect(agents).toHaveLength(2);
    agents.forEach((agent) => expect(agent).toMatch(/^taiwan-dashboard-worker\/2\.0 \(\+https:\/\/zheng851228\.github\.io/));
  });

  it('fails only when both geocoders fail', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({}, 503)));
    await expect(geocodePlace('台北車站')).rejects.toThrow('HTTP 503');
  });
});

const HOUSE_45 = [{
  name: '台北101',
  display_name: '台北101, 45, 市府路, 西村里, 信義區, 臺北市, 臺灣',
  lat: '25.0339640',
  lon: '121.5644680',
  type: 'mall',
  importance: 0.6,
  address: { house_number: '45', road: '市府路', suburb: '信義區', city: '臺北市' }
}];

const ROAD_ZHONGXIAO = [{
  name: '忠孝西路一段',
  display_name: '忠孝西路一段, 黎明里, 中正區, 臺北市, 臺灣',
  lat: '25.0464559',
  lon: '121.5162433',
  type: 'primary',
  importance: 0.4,
  address: { road: '忠孝西路一段', suburb: '中正區', city: '臺北市' }
}];

describe('Taiwan house-number geocoding', () => {
  it('looks up a full address with Nominatim structured street search', async () => {
    const urls = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      urls.push(String(url));
      const parsed = new URL(url);
      if (parsed.hostname === 'nominatim.openstreetmap.org' && parsed.searchParams.get('street') === '45 市府路') {
        return json(HOUSE_45);
      }
      return json([]);
    }));

    const places = await geocodePlace('台北市信義區市府路45號');
    expect(urls.some((url) => url.includes('street=45'))).toBe(true);
    expect(places.length).toBeGreaterThan(0);
    expect(places[0]).toMatchObject({
      name: '台北101',
      lat: 25.033964,
      lng: 121.564468,
      approximate: false
    });
  });

  it('normalizes 臺 and full-width digits before searching', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get('street') === '49 忠孝西路一段' && parsed.searchParams.get('city') === '臺北市') {
        return json([{
          name: '台北車站',
          display_name: '台北車站, 49, 忠孝西路一段, 中正區, 臺北市, 臺灣',
          lat: '25.0462432',
          lon: '121.5174745',
          type: 'station',
          importance: 0.5,
          address: { house_number: '49', road: '忠孝西路一段', suburb: '中正區', city: '臺北市' }
        }]);
      }
      return json([]);
    }));

    const places = await geocodePlace('臺北市中正區忠孝西路一段４９號');
    expect(places[0].name).toBe('台北車站');
    expect(places[0].approximate).toBe(false);
  });

  it('falls back to the road and labels the result as approximate', async () => {
    const streets = [];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname !== 'nominatim.openstreetmap.org') return json({ features: [] });
      streets.push(parsed.searchParams.get('street') || parsed.searchParams.get('q'));
      if (parsed.searchParams.get('street') === '188 文化路一段') return json([]);
      if ((parsed.searchParams.get('q') || '').includes('文化路一段')) {
        return json([{
          name: '文化路一段',
          display_name: '文化路一段, 介壽里, 板橋區, 新北市, 臺灣',
          lat: '25.0130000',
          lon: '121.4630000',
          type: 'primary',
          importance: 0.4,
          address: { road: '文化路一段', suburb: '板橋區', city: '新北市' }
        }]);
      }
      return json([]);
    }));

    const places = await geocodePlace('新北市板橋區文化路一段188號');
    expect(streets[0]).toBe('188 文化路一段');
    expect(places.length).toBeGreaterThan(0);
    expect(places[0].approximate).toBe(true);
    expect(places[0].sub).toContain('概略位置');
    expect(places[0].lat).toBeCloseTo(25.013, 3);
  });

  it('marks structured road-only hits as approximate without claiming the house number', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get('street') === '188 文化路一段') {
        return json([{
          name: '文化路一段',
          display_name: '文化路一段, 板橋區, 新北市, 臺灣',
          lat: '25.0130000',
          lon: '121.4630000',
          type: 'primary',
          importance: 0.4,
          address: { road: '文化路一段', suburb: '板橋區', city: '新北市' }
        }]);
      }
      return json([]);
    }));

    const places = await geocodePlace('新北市板橋區文化路一段188號');
    expect(places).toHaveLength(1);
    expect(places[0].approximate).toBe(true);
    expect(places[0].sub).toContain('概略位置');
  });
});

