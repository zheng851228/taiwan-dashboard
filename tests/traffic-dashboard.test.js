import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');

async function loadTrafficDashboard(extraWindow = {}) {
  const sources = await Promise.all([
    readFile(path.join(root, 'js/map-geo-utils.js'), 'utf8').catch(() => ''),
    readFile(path.join(root, 'js/route-condition-view-model.js'), 'utf8'),
    readFile(path.join(root, 'js/mountain-routes-data.js'), 'utf8'),
    readFile(path.join(root, 'js/mountain-routes.js'), 'utf8'),
    readFile(path.join(root, 'js/traffic-dashboard.js'), 'utf8')
  ]);
  const window = { ...extraWindow };
  const sandbox = {
    window,
    document: {
      readyState: 'complete',
      addEventListener() {},
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      body: { classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } }, dataset: {} }
    }
  };
  sources.forEach((source) => {
    if (source) vm.runInNewContext(source, sandbox);
  });
  return {
    dashboard: sandbox.window.TrafficDashboard,
    mountain: sandbox.window.MountainRoutes,
    viewModel: sandbox.window.RouteConditionViewModel
  };
}

const SAMPLE_CONDITIONS = {
  dataMode: 'live',
  incidentCoverage: {
    requestedScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
    readyScopes: ['highway:live', 'highway:scheduled'],
    failedScopes: ['freeway:live'],
    unsupportedScopes: ['freeway:scheduled']
  },
  sections: [
    {
      order: 1,
      incidents: [
        {
          id: 'thb-1',
          title: '台9線施工',
          description: '頭城路段占用外側車道',
          roadRef: '台9線',
          lat: 24.85,
          lng: 121.82,
          kind: 'construction',
          impact: 'lane_closure',
          source: 'TDX'
        },
        {
          id: 'nopath',
          title: '省道異常',
          description: '位置未提供',
          roadRef: '台7線',
          kind: 'hazard'
        }
      ]
    },
    {
      order: 2,
      incidents: [
        {
          id: 'thb-1',
          title: '台9線施工',
          description: '頭城路段占用外側車道',
          roadRef: '台9線',
          lat: 24.85,
          lng: 121.82,
          kind: 'construction',
          impact: 'lane_closure'
        },
        {
          id: 'fw-1',
          title: '國道3號封閉',
          description: '雙向全線封閉',
          roadRef: '國道3號',
          lat: 24.2,
          lng: 120.7,
          kind: 'control',
          impact: 'full_closure'
        }
      ]
    }
  ]
};

describe('路況 tab markup', () => {
  it('keeps camera search ids and adds event, mountain-route, and camera section headings', async () => {
    const html = await readFile(path.join(root, 'index.html'), 'utf8');
    expect(html).toContain('id="pg-list"');
    expect(html).toContain('id="js-tabs"');
    expect(html).toContain('id="js-search"');
    expect(html).toContain('id="js-list-inner"');
    expect(html).toContain('id="traffic-events-section"');
    expect(html).toContain('即時道路事件');
    expect(html).toContain('id="traffic-events-note"');
    expect(html).toContain('id="traffic-events-list"');
    expect(html).toContain('全國國道與省道');
    expect(html).toContain('id="traffic-mountain-section"');
    expect(html).toContain('熱門跑山路線');
    expect(html).toContain('id="traffic-mountain-strip"');
    expect(html).toContain('監視器快速搜尋');
    expect(html).not.toContain('路況列表分類');
  });
});

describe('TrafficDashboard event list and honest fallbacks', () => {
  it('collects unique located and unlocated events from conditions sections', async () => {
    const { dashboard } = await loadTrafficDashboard();
    const events = dashboard.collectEvents(SAMPLE_CONDITIONS);
    expect(events.map((event) => event.id).sort()).toEqual(['fw-1', 'nopath', 'thb-1']);
    expect(dashboard.eventHasCoordinates(events.find((event) => event.id === 'thb-1'))).toBe(true);
    expect(dashboard.eventHasCoordinates(events.find((event) => event.id === 'nopath'))).toBe(false);
  });

  it('filters events by region and severity without inventing missing locations', async () => {
    const { dashboard } = await loadTrafficDashboard();
    const events = dashboard.collectEvents(SAMPLE_CONDITIONS);
    const north = dashboard.filterEvents(events, { region: 'north', severity: 'all' });
    expect(north.map((event) => event.id)).toEqual(['thb-1']);
    const closures = dashboard.filterEvents(events, { region: 'all', severity: 'closure' });
    expect(closures.map((event) => event.id).sort()).toEqual(['fw-1', 'thb-1']);
    const unknownRegion = dashboard.filterEvents(events, { region: 'east', severity: 'all' });
    expect(unknownRegion.map((event) => event.id)).not.toContain('nopath');
  });

  it('explains when TDX freeway events are down while provincial events remain live', async () => {
    const { dashboard } = await loadTrafficDashboard();
    const note = dashboard.coverageNote({
      coverage: SAMPLE_CONDITIONS.incidentCoverage,
      health: {
        providers: {
          TDX: { status: 'failed' },
          THB: { status: 'ok' }
        }
      },
      eventCount: 1
    });
    expect(note).toMatch(/高速公路/);
    expect(note).toMatch(/省道/);
    expect(note).toMatch(/不會當成沒有事件|未將缺少資料視為/);
    expect(note).not.toMatch(/目前沒有施工/);
  });

  it('does not claim a clear road when every TDX event scope failed', async () => {
    const { dashboard } = await loadTrafficDashboard();
    const note = dashboard.coverageNote({
      coverage: {
        requestedScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
        readyScopes: [],
        failedScopes: ['highway:live', 'highway:scheduled', 'freeway:live']
      },
      health: {
        providers: {
          TDX: { status: 'failed' },
          THB: { status: 'ok' }
        }
      },
      issues: ['TDX: credentials not configured'],
      eventCount: 0
    });
    expect(note).toMatch(/無法取得|暫時無法/);
    expect(note).toMatch(/公路局|省道/);
    expect(note).toMatch(/未將缺少資料視為沒有事件|不會當成沒有事件/);
    expect(note).not.toMatch(/全台無施工|目前沒有道路事件/);
  });

  it('reads nationwide events from the snapshot payload instead of corridor conditions', async () => {
    const { dashboard } = await loadTrafficDashboard();
    const snapshot = dashboard.eventsFromNationwidePayload({
      status: 'ok',
      data: {
        available: true,
        events: SAMPLE_CONDITIONS.sections[0].incidents.concat(SAMPLE_CONDITIONS.sections[1].incidents),
        incidentCoverage: SAMPLE_CONDITIONS.incidentCoverage,
        issues: []
      }
    });
    expect(dashboard.mergeEvents([snapshot.events]).map((event) => event.id).sort()).toEqual(['fw-1', 'nopath', 'thb-1']);
    expect(dashboard.refreshUsesRoutePlanning()).toBe(false);
  });

  it('keeps TDX-down nationwide payloads from looking like a clear road', async () => {
    const { dashboard } = await loadTrafficDashboard();
    const snapshot = dashboard.eventsFromNationwidePayload({
      status: 'partial',
      message: 'TDX 道路事件暫時無法取得。未將缺少資料視為沒有事件。',
      data: {
        available: false,
        events: [],
        incidentCoverage: {
          requestedScopes: ['highway:live', 'highway:scheduled', 'freeway:live'],
          readyScopes: [],
          failedScopes: ['highway:live', 'highway:scheduled', 'freeway:live']
        },
        providers: { TDX: { status: 'failed' }, THB: { status: 'ok' } }
      }
    });
    expect(snapshot.events).toEqual([]);
    const note = dashboard.coverageNote({
      coverage: snapshot.coverage,
      health: { providers: snapshot.providers },
      issues: snapshot.issues,
      eventCount: 0,
      available: snapshot.available
    });
    expect(note).toMatch(/無法取得|暫時無法/);
    expect(note).toMatch(/未將缺少資料視為沒有事件|不會當成沒有事件/);
    expect(note).not.toMatch(/目前沒有施工|全台無施工/);
  });

  it('renders Traditional Chinese event cards and omits map jump when coordinates are missing', async () => {
    const { dashboard } = await loadTrafficDashboard();
    const events = dashboard.collectEvents(SAMPLE_CONDITIONS);
    const html = dashboard.renderEventListHtml(events);
    expect(html).toContain('台9線施工');
    expect(html).toContain('data-traffic-event="thb-1"');
    expect(html).toContain('data-has-location="true"');
    expect(html).toContain('data-traffic-event="nopath"');
    expect(html).toContain('data-has-location="false"');
    expect(html).toMatch(/施工|車道封閉|全線封閉/);
  });
});

describe('TrafficDashboard mountain-route quick jump', () => {
  it('builds compact cards for the 10 curated mountain routes with region and camera count', async () => {
    const { dashboard, mountain } = await loadTrafficDashboard();
    const cams = [
      { id: 't9-1', name: '台9線 坪林', lat: 24.9367, lng: 121.7018 },
      { id: 'n1-s-1', name: '國道一號', lat: 24.9367, lng: 121.7018 }
    ];
    const cards = dashboard.mountainRouteCards(mountain.routes(), cams, true);
    expect(cards).toHaveLength(10);
    expect(cards[0]).toMatchObject({
      id: 'beiyi',
      name: '北宜公路',
      region: '北部'
    });
    expect(cards[0].cameraCount).toBeGreaterThanOrEqual(1);
    const html = dashboard.renderMountainStripHtml(cards);
    expect(html).toContain('data-mountain-quick="beiyi"');
    expect(html).toContain('北宜公路');
    expect(html).toContain('北部');
    expect(html).toMatch(/支沿線|攝影機載入中/);
  });

  it('wires a mountain-route card tap to the map and along-route CCTV preview', async () => {
    const { dashboard } = await loadTrafficDashboard();
    const jump = dashboard.mountainJumpRequest('hehuanshan');
    expect(jump).toEqual({
      page: 'map',
      routeId: 'hehuanshan',
      preview: true
    });
    const missing = dashboard.mountainJumpRequest('not-a-route');
    expect(missing).toBe(null);
  });

  it('only focuses the map for events that already have coordinates', async () => {
    const { dashboard } = await loadTrafficDashboard();
    const located = dashboard.eventJumpRequest({
      id: 'thb-1',
      lat: 24.85,
      lng: 121.82
    });
    expect(located).toEqual({
      page: 'map',
      center: [24.85, 121.82],
      zoom: 13
    });
    expect(dashboard.eventJumpRequest({ id: 'nopath', title: '無座標' })).toBe(null);
  });
});
