import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildLiveProviderSnapshot,
  clearJsonResponseCache,
  requestJsonCached
} from '../worker/src/providers.js';

const ENDED_REQUEST_ERROR = 'This promise was created by a request that has since ended, so it can never settle.';
const OTHER_REQUEST_IO_ERROR = 'Cannot perform I/O on behalf of a different request';

afterEach(() => {
  vi.unstubAllGlobals();
  clearJsonResponseCache();
});

function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

function xmlResponse(xml) {
  return new Response(xml, {
    status: 200,
    headers: { 'Content-Type': 'application/xml' }
  });
}

async function waitForFetchCount(fetchMock, count) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (fetchMock.mock.calls.length >= count) return;
    await Promise.resolve();
  }
  throw new Error(`expected at least ${count} fetch calls, got ${fetchMock.mock.calls.length}`);
}

const THB_SECTIONS_XML = `
  <SectionList><UpdateTime>2026-12-30T03:00:00.000Z</UpdateTime><Sections><Section>
    <SectionID>section-1</SectionID><SectionName>route</SectionName><RoadID>300090</RoadID>
    <RoadName>台9線</RoadName><RoadClass>3</RoadClass><RoadDirection>E</RoadDirection>
  </Section></Sections></SectionList>
`;
const THB_SHAPES_XML = `
  <SectionShapeList><SectionShapes><SectionShape><SectionID>section-1</SectionID>
    <Geometry>LINESTRING(121.5 25,121.51 25)</Geometry>
  </SectionShape></SectionShapes></SectionShapeList>
`;
const THB_LIVE_XML = `
  <LiveTrafficList><UpdateTime>2026-12-30 11:00:00+08:00</UpdateTime><LiveTraffics><LiveTraffic>
    <SectionID>section-1</SectionID><TravelTime>80</TravelTime><TravelSpeed>45</TravelSpeed>
    <CongestionLevelID>D</CongestionLevelID><CongestionLevel>2</CongestionLevel>
    <DataCollectTime>2026-12-30 11:00:00+08:00</DataCollectTime>
  </LiveTraffic></LiveTraffics></LiveTrafficList>
`;
const THB_CONGESTION_XML = `
  <CongestionLevelList><CongestionLevels><CongestionLevel>
    <CongestionLevelID>D</CongestionLevelID><CongestionLevelName>group</CongestionLevelName>
    <MeasureIndex>Speed</MeasureIndex><Levels><Level><Level>1</Level>
    <LevelName>clear</LevelName><LowValue>60</LowValue></Level></Levels>
  </CongestionLevel></CongestionLevels></CongestionLevelList>
`;
const CWA_STATIONS = {
  records: {
    Station: [{
      GeoInfo: {
        Coordinates: [{
          CoordinateName: 'WGS84',
          StationLatitude: '25.037',
          StationLongitude: '121.514'
        }]
      },
      WeatherElement: { Weather: '多雲', AirTemperature: '22' },
      ObsTime: { DateTime: '2026-12-30T11:00:00+08:00' }
    }]
  }
};
const CWA_FORECASTS = {
  records: {
    Locations: [{
      LocationsName: '臺北市',
      Location: [{
        LocationName: '中正區',
        Latitude: '25.0324',
        Longitude: '121.5199',
        WeatherElement: [
          {
            ElementName: '溫度',
            Time: [{ DataTime: '2026-12-30T03:00:00.000Z', ElementValue: [{ Temperature: '22' }] }]
          },
          {
            ElementName: '3小時降雨機率',
            Time: [{
              StartTime: '2026-12-30T03:00:00.000Z',
              EndTime: '2026-12-30T06:00:00.000Z',
              ElementValue: [{ ProbabilityOfPrecipitation: '20' }]
            }]
          },
          {
            ElementName: '天氣現象',
            Time: [{
              StartTime: '2026-12-30T03:00:00.000Z',
              EndTime: '2026-12-30T06:00:00.000Z',
              ElementValue: [{ Weather: '多雲' }]
            }]
          }
        ]
      }]
    }]
  }
};

function snapshotEnv() {
  return {
    CWA_API_KEY: 'cwa-test-key',
    THB_SECTION_ENDPOINT: 'https://thb.test/cross-request/sections.xml',
    THB_SECTION_SHAPE_ENDPOINT: 'https://thb.test/cross-request/shapes.xml',
    THB_CONGESTION_ENDPOINT: 'https://thb.test/cross-request/congestion.xml',
    THB_LIVE_TRAFFIC_ENDPOINT: 'https://thb.test/cross-request/live.xml',
    CWA_OBSERVATION_ENDPOINT: 'https://cwa.test/cross-request/observation',
    CWA_FORECAST_ENDPOINT: 'https://cwa.test/cross-request/forecast'
  };
}

function snapshotPayload(url) {
  const target = String(url);
  if (target.includes('/sections.xml')) return xmlResponse(THB_SECTIONS_XML);
  if (target.includes('/shapes.xml')) return xmlResponse(THB_SHAPES_XML);
  if (target.includes('/congestion.xml')) return xmlResponse(THB_CONGESTION_XML);
  if (target.includes('/live.xml')) return xmlResponse(THB_LIVE_XML);
  if (target.includes('/observation')) return jsonResponse(CWA_STATIONS);
  if (target.includes('/forecast')) return jsonResponse(CWA_FORECASTS);
  throw new Error(`unexpected snapshot url: ${target}`);
}

describe('cross-request shared provider promises', () => {
  it('refetches after a shared in-flight request fails with an ended-request error', async () => {
    let releaseFirst;
    const firstGate = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const fetchMock = vi.fn(async () => {
      if (fetchMock.mock.calls.length === 1) {
        await firstGate;
        throw new Error(ENDED_REQUEST_ERROR);
      }
      return jsonResponse({ value: 7 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const url = 'https://snapshot.test/cross-request-ended';

    const first = requestJsonCached(url, {}, 1000, 60000);
    await waitForFetchCount(fetchMock, 1);
    const second = requestJsonCached(url, {}, 1000, 60000);
    releaseFirst();

    await expect(first).rejects.toThrow(/since ended/);
    await expect(second).resolves.toEqual({ value: 7 });
    await expect(requestJsonCached(url, {}, 1000, 60000)).resolves.toEqual({ value: 7 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shares an ordinary upstream failure without retrying the in-flight fetch', async () => {
    let releaseFirst;
    const firstGate = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const fetchMock = vi.fn(async () => {
      await firstGate;
      return new Response('{}', { status: 503 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const url = 'https://snapshot.test/cross-request-upstream-503';

    const first = requestJsonCached(url, {}, 1000, 60000);
    await waitForFetchCount(fetchMock, 1);
    const second = requestJsonCached(url, {}, 1000, 60000);
    releaseFirst();

    await expect(first).rejects.toThrow('HTTP 503');
    await expect(second).rejects.toThrow('HTTP 503');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('lets a concurrent snapshot rebuild recover THB and CWA after ended-request failures', async () => {
    let releaseFirstRound;
    const firstRoundGate = new Promise((resolve) => {
      releaseFirstRound = resolve;
    });
    const attempts = new Map();
    const fetchMock = vi.fn(async (url) => {
      const target = String(url);
      const next = (attempts.get(target) || 0) + 1;
      attempts.set(target, next);
      if (next === 1) {
        await firstRoundGate;
        throw new Error(target.includes('cwa.test')
          ? OTHER_REQUEST_IO_ERROR
          : ENDED_REQUEST_ERROR);
      }
      return snapshotPayload(target);
    });
    vi.stubGlobal('fetch', fetchMock);

    const env = snapshotEnv();
    const now = new Date('2026-12-30T03:05:00.000Z');
    const first = buildLiveProviderSnapshot(env, now, { skipTdx: true, skipCameras: true });
    await waitForFetchCount(fetchMock, 6);
    const second = buildLiveProviderSnapshot(env, now, { skipTdx: true, skipCameras: true });
    releaseFirstRound();

    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult.providers.THB.status).toBe('failed');
    expect(firstResult.providers.CWA.status).toBe('failed');
    expect(secondResult.providers.THB.status).toBe('ok');
    expect(secondResult.providers.CWA.status).toBe('ok');
    expect(secondResult.providerData.publishedTraffic.length).toBeGreaterThan(0);
    expect(secondResult.providerData.weather.length).toBeGreaterThan(0);
  });
});
