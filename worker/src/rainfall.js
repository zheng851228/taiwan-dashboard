/**
 * 氣象署自動雨量站（O-A0002-001）精簡快照。
 * cron 只抓雨量、壓成測站清單寫進既有 KV；前端用最近測站判斷鏡頭雨況。
 * 缺測、過期、半徑外一律 unknown，不得說成沒雨。
 */

import { haversineKm } from './polyline.js';
import { requestJsonCached } from './providers.js';

export const RAINFALL_KEY = 'provider-snapshot:v1:rain';
export const RAINFALL_TTL_SECONDS = 2 * 60 * 60;
export const RAIN_REUSE_MAX_AGE_MS = 10 * 60 * 1000;
export const RAIN_STALE_MS = 40 * 60 * 1000;
export const MATCH_RADIUS_KM = 10;
export const DEFAULT_CWA_RAIN_URL = 'https://opendata.cwa.gov.tw/api/v1/rest/datastore/O-A0002-001';

const LABELS = {
  raining: '下雨中',
  recent: '剛下過',
  dry: '沒雨',
  unknown: '雨量未知'
};

export function parseRainAmount(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') {
    const trimmed = value.trim().toUpperCase();
    if (!trimmed || trimmed === 'X' || trimmed === '-998' || trimmed === '-999') return null;
    if (trimmed === 'T') return 0.1;
  }
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= -90) return null;
  return amount;
}

function stationCoords(station) {
  const coords = station?.GeoInfo?.Coordinates || [];
  const wgs = coords.find((item) => item.CoordinateName === 'WGS84') || coords[0] || {};
  const lat = Number(wgs.StationLatitude ?? station.StationLatitude ?? station.lat);
  const lng = Number(wgs.StationLongitude ?? station.StationLongitude ?? station.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

export function normalizeRainStations(payload) {
  const stations = payload?.records?.Station || payload?.records?.station || [];
  return stations.map((station) => {
    const point = stationCoords(station);
    if (!point) return null;
    const rain = station.RainfallElement || station.rainfallElement || {};
    return {
      id: String(station.StationId || station.stationId || ''),
      name: station.StationName || station.stationName || '',
      lat: point.lat,
      lng: point.lng,
      past10Min: parseRainAmount(rain.Past10Min?.Precipitation ?? rain.Now?.Precipitation),
      past1hr: parseRainAmount(rain.Past1hr?.Precipitation ?? rain.Past1Hr?.Precipitation),
      past3hr: parseRainAmount(rain.Past3hr?.Precipitation ?? rain.Past3Hr?.Precipitation),
      observedAt: station.ObsTime?.DateTime || station.ObsTime || station.obsTime || null
    };
  }).filter((item) => item && item.id);
}

function isStale(observedAt, now) {
  const ts = Date.parse(observedAt);
  if (!Number.isFinite(ts)) return true;
  const current = now instanceof Date ? now.getTime() : new Date(now).getTime();
  return current - ts > RAIN_STALE_MS || ts - current > 10 * 60 * 1000;
}

export function rainStatusFromStation(station, now = new Date()) {
  if (!station || isStale(station.observedAt, now)) {
    return { status: 'unknown', label: LABELS.unknown };
  }
  const past10 = station.past10Min;
  const past1 = station.past1hr;
  const past3 = station.past3hr;
  if (past10 === null && past1 === null && past3 === null) {
    return { status: 'unknown', label: LABELS.unknown };
  }
  if ((past10 !== null && past10 > 0) || (station.nowRain !== null && station.nowRain > 0)) {
    return { status: 'raining', label: LABELS.raining };
  }
  if ((past1 !== null && past1 > 0) || (past3 !== null && past3 > 0)) {
    return { status: 'recent', label: LABELS.recent };
  }
  if (past10 === 0 || past1 === 0 || past3 === 0) {
    return { status: 'dry', label: LABELS.dry };
  }
  return { status: 'unknown', label: LABELS.unknown };
}

export function matchRainForPoint(lat, lng, stations, now = new Date()) {
  const cameraLat = Number(lat);
  const cameraLng = Number(lng);
  if (!Number.isFinite(cameraLat) || !Number.isFinite(cameraLng) || !Array.isArray(stations) || !stations.length) {
    return unknownMatch('附近沒有可用的雨量站資料');
  }
  let best = null;
  stations.forEach((station) => {
    const distanceKm = haversineKm([cameraLat, cameraLng], [station.lat, station.lng]);
    if (!Number.isFinite(distanceKm) || distanceKm > MATCH_RADIUS_KM) return;
    if (!best || distanceKm < best.distanceKm) best = { station, distanceKm };
  });
  if (!best) return unknownMatch('附近沒有可用的雨量站資料');
  const judged = rainStatusFromStation(best.station, now);
  return {
    status: judged.status,
    label: judged.label,
    stationId: best.station.id,
    stationName: best.station.name,
    distanceKm: Math.round(best.distanceKm * 10) / 10,
    observedAt: best.station.observedAt || null,
    past10Min: best.station.past10Min,
    past1hr: best.station.past1hr,
    past3hr: best.station.past3hr
  };
}

function unknownMatch(message) {
  return {
    status: 'unknown',
    label: LABELS.unknown,
    stationId: null,
    stationName: null,
    distanceKm: null,
    observedAt: null,
    past10Min: null,
    past1hr: null,
    past3hr: null,
    message
  };
}

export function summarizeRouteRain(items) {
  const list = Array.isArray(items) ? items : [];
  const rainy = list.filter((item) => item && item.rain && (item.rain.status === 'raining' || item.rain.status === 'recent'));
  if (!list.length) {
    return { firstRainKm: null, text: '這條路線目前沒有監視器可對雨量。' };
  }
  if (!rainy.length) {
    const known = list.some((item) => item && item.rain && item.rain.status === 'dry');
    return {
      firstRainKm: null,
      text: known ? '沿線目前沒有雨量站顯示下雨。' : '沿線雨量未知，不代表沒下雨。'
    };
  }
  const first = rainy.slice().sort((a, b) => Number(a.kmFromStart) - Number(b.kmFromStart))[0];
  const km = Number(first.kmFromStart);
  const kmText = Number.isFinite(km) ? km.toFixed(1) : '?';
  const verb = first.rain.status === 'raining' ? '開始有雨' : '開始顯示剛下過雨';
  return {
    firstRainKm: Number.isFinite(km) ? km : null,
    text: `${kmText} 公里處${verb}`
  };
}

export function fixtureRainRecord(now = new Date()) {
  const at = now instanceof Date ? now.toISOString() : new Date(now).toISOString();
  const station = (id, name, lat, lng, past10Min, past1hr, past3hr) => ({
    id, name, lat, lng, past10Min, past1hr, past3hr, observedAt: at
  });
  return {
    schemaVersion: 1,
    available: true,
    source: 'CWA',
    dataset: 'O-A0002-001',
    fetched_at: at,
    dataMode: 'fixture',
    isProxy: true,
    message: '示範雨量資料，不是即時觀測。',
    stations: [
      station('demo-taipei', '台北示範站', 25.0478, 121.517, 0, 0, 0),
      station('demo-pinglin', '坪林示範站', 24.935, 121.711, 2.5, 6, 8),
      station('demo-yilan', '宜蘭示範站', 24.757, 121.753, 0, 1.5, 3),
      station('demo-hsinchu', '新竹示範站', 24.83, 120.93, 0, 0, 0),
      station('demo-taichung', '台中示範站', 24.147, 120.674, 0, 0, 0),
      station('demo-chiayi', '嘉義示範站', 23.48, 120.449, 0, 0, 0),
      station('demo-kaohsiung', '高雄示範站', 22.627, 120.301, 0, 0, 0),
      station('demo-hualien', '花蓮示範站', 23.987, 121.602, 0, 0, 0)
    ]
  };
}

export function unavailableRainRecord(now = new Date(), message) {
  const at = now instanceof Date ? now.toISOString() : new Date(now).toISOString();
  return {
    schemaVersion: 1,
    available: false,
    source: 'CWA',
    dataset: 'O-A0002-001',
    fetched_at: at,
    message: message || '雨量資料暫時無法取得。未將缺少資料視為沒下雨。',
    stations: []
  };
}

export async function readRainfallSnapshot(binding) {
  if (!binding) return null;
  try {
    return await binding.get(RAINFALL_KEY, { type: 'json' });
  } catch {
    return null;
  }
}

export function shouldReuseRainSnapshot(record, now = new Date()) {
  if (!record || !record.available || !Array.isArray(record.stations) || !record.stations.length) return false;
  const fetched = Date.parse(record.fetched_at);
  if (!Number.isFinite(fetched)) return false;
  const current = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const age = current - fetched;
  return age >= 0 && age < RAIN_REUSE_MAX_AGE_MS;
}

export async function fetchCompactRainStations(env) {
  if (!env.CWA_API_KEY) throw new Error('API key not configured');
  const url = new URL(env.CWA_RAIN_ENDPOINT || DEFAULT_CWA_RAIN_URL);
  url.searchParams.set('Authorization', env.CWA_API_KEY);
  url.searchParams.set('format', 'JSON');
  const payload = await requestJsonCached(url.toString(), {}, 15000, RAIN_REUSE_MAX_AGE_MS);
  return normalizeRainStations(payload);
}

export async function refreshRainfallSnapshot(env, now = new Date()) {
  const binding = env.PROVIDER_SNAPSHOTS || env.ROUTE_CACHE;
  if (!binding) return { status: 'no-kv' };
  const previous = await readRainfallSnapshot(binding);
  if (shouldReuseRainSnapshot(previous, now)) {
    return { status: 'reused', stations: previous.stations.length };
  }
  try {
    const stations = await fetchCompactRainStations(env);
    if (!stations.length) {
      return { status: 'empty-kept-previous', kept: Boolean(previous) };
    }
    const record = {
      schemaVersion: 1,
      available: true,
      source: 'CWA',
      dataset: 'O-A0002-001',
      fetched_at: (now instanceof Date ? now : new Date(now)).toISOString(),
      message: '',
      stations
    };
    await binding.put(RAINFALL_KEY, JSON.stringify(record), { expirationTtl: RAINFALL_TTL_SECONDS });
    return { status: 'written', stations: stations.length };
  } catch (error) {
    return { status: 'failed-kept-previous', message: error.message, kept: Boolean(previous && previous.available) };
  }
}
