/**
 * 全國道路事件快照：由 cron 把 TDX 國道／省道事件寫成一份精簡清單，
 * 供 GET /v2/events 直接讀取。路況分頁不再為了列事件去規劃固定路線。
 *
 * 誠實規則：TDX 失敗時 available=false，不得把空清單說成「沒有事件」。
 */

import { roadEventIdentity, roadEventState } from './road-events.js';

export const NATIONWIDE_EVENTS_KEY = 'provider-snapshot:v1:events';
export const NATIONWIDE_EVENTS_TTL_SECONDS = 2 * 60 * 60;
export const NATIONWIDE_EVENTS_STALE_AFTER_SECONDS = 15 * 60;
export const NATIONWIDE_EVENTS_HEARTBEAT_MS = 30 * 60 * 1000;

const UNAVAILABLE_MESSAGE = 'TDX 道路事件暫時無法取得。未將缺少資料視為沒有事件。';

export function publicNationwideEvent(event = {}) {
  const lat = finiteCoordinate(event.lat);
  const lng = finiteCoordinate(event.lng);
  return {
    id: event.id || null,
    canonicalId: event.canonicalId || roadEventIdentity(event),
    title: event.title || '',
    description: event.description || '',
    roadRef: event.roadRef || event.roadName || '',
    roadName: event.roadName || event.roadRef || '',
    county: event.county || event.cityCode || '',
    lat,
    lng,
    kind: event.kind || 'other',
    impact: event.impact || 'unknown',
    source: event.source || 'TDX',
    sourceScope: event.sourceScope || '',
    effectiveAt: event.effectiveAt || null,
    expiresAt: event.expiresAt || null,
    updatedAt: event.updatedAt || null,
    locationApproximate: Boolean(event.locationApproximate) || lat === null || lng === null
  };
}

export function nationwideEventsUnavailableMessage(providers = {}, issues = []) {
  const tdxFailed = providers.TDX && providers.TDX.status === 'failed';
  const thbOk = providers.THB && (providers.THB.status === 'ok' || providers.THB.status === 'partial');
  if (tdxFailed && thbOk) {
    return 'TDX 道路事件暫時無法取得；公路局省道路況快照仍可參考，但目前列不出施工或封閉清單。未將缺少資料視為沒有事件。';
  }
  if (tdxFailed || (issues || []).some((issue) => /TDX/.test(String(issue)))) {
    return UNAVAILABLE_MESSAGE;
  }
  return UNAVAILABLE_MESSAGE;
}

export function buildNationwideEventsRecord({
  now = new Date(),
  incidents = [],
  incidentCoverage = null,
  providers = {},
  issues = []
} = {}) {
  const at = now instanceof Date ? now.toISOString() : new Date(now).toISOString();
  const tdxStatus = providers.TDX && providers.TDX.status;
  const coverage = incidentCoverage || null;
  const readyScopes = coverage && Array.isArray(coverage.readyScopes) ? coverage.readyScopes : [];
  const requestedScopes = coverage && Array.isArray(coverage.requestedScopes) ? coverage.requestedScopes : [];
  const tdxReady = tdxStatus === 'ok' || tdxStatus === 'partial' || readyScopes.length > 0;
  const available = tdxReady && tdxStatus !== 'failed';
  const events = available
    ? (incidents || [])
      .filter((incident) => roadEventState(incident, now) !== 'expired')
      .map(publicNationwideEvent)
    : [];
  return {
    schemaVersion: 1,
    fetched_at: at,
    source: 'TDX',
    stale_after: NATIONWIDE_EVENTS_STALE_AFTER_SECONDS,
    available,
    events,
    incidentCoverage: coverage,
    providers: {
      TDX: providers.TDX || { status: available ? 'ok' : 'failed', fetchedAt: available ? at : null },
      THB: providers.THB || null
    },
    issues: Array.isArray(issues) ? issues.map(String) : [],
    message: available
      ? (events.length ? '' : '已查詢目前可回報的國道與省道事件，這次沒有列出進行中的施工或封閉。市區道路尚未納入。')
      : nationwideEventsUnavailableMessage(providers, issues),
    requestedScopes
  };
}

export function nationwideEventsFingerprint(record) {
  if (!record || typeof record !== 'object') return '';
  return JSON.stringify({
    available: record.available === true,
    events: Array.isArray(record.events) ? record.events : [],
    message: record.message || '',
    tdx: record.providers && record.providers.TDX ? record.providers.TDX.status : null
  });
}

export function shouldWriteNationwideEvents(previous, next, now = new Date()) {
  if (!next) return false;
  if (!previous) return true;
  if (nationwideEventsFingerprint(previous) !== nationwideEventsFingerprint(next)) return true;
  const attempted = Date.parse(previous.fetched_at);
  if (!Number.isFinite(attempted)) return true;
  const current = now instanceof Date ? now.getTime() : new Date(now).getTime();
  return current - attempted >= NATIONWIDE_EVENTS_HEARTBEAT_MS;
}

export async function readNationwideEventsRecord(binding) {
  if (!binding || typeof binding.get !== 'function') return null;
  let raw;
  try {
    raw = await binding.get(NATIONWIDE_EVENTS_KEY, { type: 'text' });
  } catch {
    return null;
  }
  if (raw === null || raw === undefined) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function fixtureNationwideEvents(now = new Date()) {
  const at = now instanceof Date ? now.toISOString() : new Date(now).toISOString();
  const later = new Date(Date.parse(at) + 2 * 60 * 60 * 1000).toISOString();
  return buildNationwideEventsRecord({
    now,
    incidents: [
      {
        id: 'demo-n1-construction',
        title: '國道1號施工',
        description: '外側車道施工並採單線管制；此為本機測試資料，不代表現場事件。',
        roadRef: '國道1號',
        county: '桃園市',
        lat: 24.9937,
        lng: 121.3010,
        kind: 'construction',
        impact: 'lane_closure',
        source: 'DEMO',
        effectiveAt: at,
        expiresAt: later,
        updatedAt: at
      },
      {
        id: 'demo-t9-closure',
        title: '台9線封閉',
        description: '蘇花路廊雙向全線封閉；此為本機測試資料，不代表現場事件。',
        roadRef: '台9線',
        county: '花蓮縣',
        lat: 24.1850,
        lng: 121.6650,
        kind: 'control',
        impact: 'full_closure',
        source: 'DEMO',
        effectiveAt: at,
        expiresAt: later,
        updatedAt: at
      },
      {
        id: 'demo-t74-hazard',
        title: '台74線異常',
        description: '位置未提供；此為本機測試資料。',
        roadRef: '台74線',
        county: '台中市',
        kind: 'hazard',
        impact: 'unknown',
        source: 'DEMO',
        effectiveAt: at,
        expiresAt: later,
        updatedAt: at
      }
    ],
    incidentCoverage: {
      requestedScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
      readyScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
      failedScopes: [],
      unsupportedScopes: ['freeway:scheduled'],
      notRequestedScopes: ['city'],
      fetchedAt: at
    },
    providers: {
      TDX: { status: 'ok', fetchedAt: at },
      THB: { status: 'ok', fetchedAt: at }
    }
  });
}

function finiteCoordinate(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}
