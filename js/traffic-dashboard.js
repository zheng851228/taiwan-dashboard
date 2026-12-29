// 路況分頁：道路事件、跑山路線快覽、監視器搜尋入口。
// 純函式掛在 window.TrafficDashboard，方便單元測試。
(function() {
  'use strict';

  var CACHE_MS = 10 * 60 * 1000;
  var EVENT_LIMIT = 24;
  var REGION_COUNTIES = {
    north: ['台北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣', '宜蘭縣'],
    central: ['苗栗縣', '台中市', '彰化縣', '南投縣', '雲林縣'],
    south: ['嘉義市', '嘉義縣', '台南市', '高雄市', '屏東縣'],
    east: ['花蓮縣', '台東縣'],
    island: ['澎湖縣', '金門縣', '連江縣']
  };
  var COUNTY_CENTERS = {
    '台北市': [25.0330, 121.5654], '新北市': [25.0120, 121.4653], '基隆市': [25.1283, 121.7419],
    '桃園市': [24.9937, 121.3010], '新竹市': [24.8138, 120.9675], '新竹縣': [24.6877, 121.1565],
    '苗栗縣': [24.2603, 120.7986], '台中市': [24.1477, 120.6736], '彰化縣': [23.9916, 120.6158],
    '南投縣': [23.9609, 120.9718], '雲林縣': [23.7092, 120.4313], '嘉義市': [23.4801, 120.4491],
    '嘉義縣': [23.4518, 120.2554], '台南市': [22.9999, 120.2270], '高雄市': [22.6273, 120.3014],
    '屏東縣': [22.5519, 120.5487], '宜蘭縣': [24.6941, 121.7378], '花蓮縣': [23.9871, 121.6015],
    '台東縣': [22.7972, 121.0713], '澎湖縣': [23.5711, 119.5793], '金門縣': [24.4493, 118.3765],
    '連江縣': [26.1971, 119.9395]
  };
  var REGION_LABELS = {
    all: '全部',
    north: '北部',
    central: '中部',
    south: '南部',
    east: '東部',
    island: '離島'
  };
  var SEVERITY_LABELS = {
    all: '全部',
    closure: '封閉',
    construction: '施工',
    alert: '異常'
  };

  var state = {
    region: 'all',
    severity: 'all',
    events: [],
    coverage: null,
    health: null,
    issues: [],
    available: null,
    loading: false,
    error: '',
    loadedAt: 0,
    cache: null
  };

  function $(id) {
    return typeof document !== 'undefined' && document.getElementById
      ? document.getElementById(id)
      : null;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function eventIdentity(incident) {
    incident = incident || {};
    return incident.canonicalId || incident.id
      || [incident.title, incident.roadRef, incident.effectiveAt || incident.updatedAt || ''].join(':');
  }

  function eventHasCoordinates(incident) {
    if (!incident) return false;
    if (incident.locationApproximate) return false;
    var lat = Number(incident.lat);
    var lng = Number(incident.lng);
    return Number.isFinite(lat) && Number.isFinite(lng);
  }

  function collectEvents(conditions) {
    var unique = [];
    var seen = {};
    var sections = conditions && Array.isArray(conditions.sections) ? conditions.sections : [];
    sections.forEach(function(section) {
      (section && section.incidents || []).forEach(function(incident) {
        if (!incident) return;
        var id = eventIdentity(incident);
        if (!id || seen[id]) return;
        seen[id] = true;
        unique.push(incident);
      });
    });
    return unique;
  }

  function mergeEvents(lists) {
    var unique = [];
    var seen = {};
    (lists || []).forEach(function(list) {
      (list || []).forEach(function(incident) {
        var id = eventIdentity(incident);
        if (!id || seen[id]) return;
        seen[id] = true;
        unique.push(incident);
      });
    });
    return unique;
  }

  function nearestCounty(lat, lng) {
    var centers = (typeof window !== 'undefined' && window.COUNTY_CENTERS) || COUNTY_CENTERS;
    var best = '';
    var minD = Infinity;
    Object.keys(centers).forEach(function(county) {
      var point = centers[county];
      if (!point) return;
      var dLat = Number(point[0]) - lat;
      var dLng = Number(point[1]) - lng;
      var d = dLat * dLat + dLng * dLng;
      if (d < minD) {
        minD = d;
        best = county;
      }
    });
    return best;
  }

  function regionForCounty(county) {
    var regions = (typeof window !== 'undefined' && window.Config && window.Config.REGIONS) || REGION_COUNTIES;
    var keys = Object.keys(regions);
    for (var i = 0; i < keys.length; i++) {
      if ((regions[keys[i]] || []).indexOf(county) !== -1) return keys[i];
    }
    return '';
  }

  function eventRegion(incident) {
    if (!incident) return '';
    if (incident.county) return regionForCounty(incident.county) || '';
    if (!eventHasCoordinates(incident)) return '';
    return regionForCounty(nearestCounty(Number(incident.lat), Number(incident.lng)));
  }

  function eventPresentation(incident) {
    if (typeof window !== 'undefined' && window.RouteConditionViewModel
      && typeof window.RouteConditionViewModel.roadEventPresentation === 'function') {
      return window.RouteConditionViewModel.roadEventPresentation(incident);
    }
    return { kind: 'other', impact: 'unknown', label: '其他狀況', icon: 'fa-circle-exclamation', priority: 0 };
  }

  function matchesSeverity(incident, severity) {
    if (!severity || severity === 'all') return true;
    var presentation = eventPresentation(incident);
    if (severity === 'closure') {
      return presentation.impact === 'full_closure' || presentation.impact === 'lane_closure';
    }
    if (severity === 'construction') return presentation.kind === 'construction';
    if (severity === 'alert') {
      return presentation.kind !== 'construction'
        && presentation.impact !== 'full_closure'
        && presentation.impact !== 'lane_closure';
    }
    return true;
  }

  function filterEvents(events, filters) {
    filters = filters || {};
    var region = filters.region || 'all';
    var severity = filters.severity || 'all';
    return (events || []).filter(function(incident) {
      if (!matchesSeverity(incident, severity)) return false;
      if (region === 'all') return true;
      return eventRegion(incident) === region;
    }).sort(function(a, b) {
      return eventPresentation(b).priority - eventPresentation(a).priority;
    });
  }

  function issueText(issues) {
    return (issues || []).join(' ');
  }

  function thbLooksLive(health, issues) {
    var providers = (health && health.providers) || {};
    if (providers.THB && (providers.THB.status === 'ok' || providers.THB.status === 'partial')) return true;
    if (providers.THB && providers.THB.status === 'failed') return false;
    var text = issueText(issues);
    if (/THB/.test(text)) return false;
    return /TDX/.test(text);
  }

  function coverageNote(input) {
    input = input || {};
    var coverage = input.coverage;
    var health = input.health || {};
    var issues = input.issues || [];
    var providers = health.providers || {};
    var tdxFailed = (providers.TDX && providers.TDX.status === 'failed') || /TDX/.test(issueText(issues));
    var thbOk = thbLooksLive(health, issues);
    var ready = coverage && Array.isArray(coverage.readyScopes) ? coverage.readyScopes : [];
    var failed = coverage && Array.isArray(coverage.failedScopes) ? coverage.failedScopes : [];
    var highwayReady = ready.indexOf('highway:live') !== -1 || ready.indexOf('highway:scheduled') !== -1;
    var freewayFailed = failed.indexOf('freeway:live') !== -1 || tdxFailed;
    var allFailed = coverage && Array.isArray(coverage.requestedScopes)
      && coverage.requestedScopes.length
      && !ready.length;

    if (input.available === false || tdxFailed && !highwayReady) {
      return 'TDX 道路事件暫時無法取得'
        + (thbOk ? '；公路局省道路況快照仍可用，但施工與封閉清單目前無法確認' : '')
        + '。未將缺少資料視為沒有事件。';
    }
    if (!coverage || !Array.isArray(coverage.requestedScopes)) {
      if (tdxFailed && thbOk) {
        return '高速公路與省道事件來源暫時無法取得。公路局省道路況快照仍可參考，但目前列不出施工或封閉清單；未將缺少資料視為沒有事件。';
      }
      return '道路事件來源尚未回報涵蓋範圍；未將缺少資料視為沒有事件。';
    }
    if (allFailed || (tdxFailed && !highwayReady)) {
      return 'TDX 道路事件暫時無法取得'
        + (thbOk ? '；公路局省道路況快照仍可用，但施工與封閉清單目前無法確認' : '')
        + '。未將缺少資料視為沒有事件。';
    }
    if (freewayFailed && highwayReady) {
      return '高速公路事件暫時無法取得；省道施工、封閉與異常仍可查看。缺少的資料不會當成沒有事件。';
    }
    if (failed.length) {
      return '部分道路事件來源暫時失效，未將缺少資料視為沒有事件。';
    }
    if (!input.eventCount) {
      return '已查詢目前可回報的國道與省道事件，這次沒有列出進行中的施工或封閉。市區道路尚未納入。';
    }
    return '點一下有座標的事件，可跳到地圖查看位置。沒有座標的事件不會畫上地圖。';
  }

  function renderEventListHtml(events) {
    var list = events || [];
    if (!list.length) {
      if (state.available === false) {
        return '<div class="traffic-empty">道路事件資料暫時無法取得。這不代表路上沒有施工或封閉。</div>';
      }
      return '<div class="traffic-empty">目前沒有可列出的道路事件。這不代表路上沒有施工或封閉。</div>';
    }
    return list.slice(0, EVENT_LIMIT).map(function(incident) {
      var presentation = eventPresentation(incident);
      var located = eventHasCoordinates(incident);
      var region = eventRegion(incident);
      var regionLabel = REGION_LABELS[region] || (located ? '位置約略' : '位置未提供');
      var road = incident.roadRef || incident.roadName || '';
      var title = incident.title || presentation.label;
      var navHtml = located && window.RouteNavigationModel && window.RouteNavigationModel.destinationLinkHtml
        ? window.RouteNavigationModel.destinationLinkHtml(incident.lat, incident.lng)
        : '';
      return '<div class="traffic-event-item">'
        + '<button type="button" class="traffic-event-card"'
        + ' data-traffic-event="' + escapeHtml(eventIdentity(incident)) + '"'
        + ' data-has-location="' + String(located) + '"'
        + (located ? ' data-lat="' + Number(incident.lat) + '" data-lng="' + Number(incident.lng) + '"' : '')
        + '>'
        + '<span class="traffic-event-badges">'
        + '<span class="traffic-badge traffic-badge-kind">' + escapeHtml(presentation.label) + '</span>'
        + '<span class="traffic-badge">' + escapeHtml(regionLabel) + '</span>'
        + (road ? '<span class="traffic-badge">' + escapeHtml(road) + '</span>' : '')
        + '</span>'
        + '<strong>' + escapeHtml(title) + '</strong>'
        + '<span class="traffic-event-desc">' + escapeHtml(incident.description || (located ? '點一下在地圖查看位置' : '這則事件沒有座標，無法在地圖上定位')) + '</span>'
        + '</button>'
        + navHtml
        + '</div>';
    }).join('') + (list.length > EVENT_LIMIT
      ? '<p class="traffic-more">還有 ' + (list.length - EVENT_LIMIT) + ' 件，可先用上方地區或狀況篩選。</p>'
      : '');
  }

  function mountainRouteCards(routes, cams, camsReady) {
    var model = typeof window !== 'undefined' ? window.MountainRoutes : null;
    return (routes || []).map(function(route) {
      var count = null;
      if (camsReady && model && typeof model.cameraCountFor === 'function') {
        count = model.cameraCountFor(route, cams || []);
      }
      return {
        id: route.id,
        name: route.name,
        region: route.region,
        roadCode: route.roadCode,
        cameraCount: count
      };
    });
  }

  function renderMountainStripHtml(cards) {
    return (cards || []).map(function(card) {
      var countText = card.cameraCount == null ? '攝影機載入中' : (card.cameraCount + ' 支沿線畫面');
      var route = window.MountainRoutes && window.MountainRoutes.routeById ? window.MountainRoutes.routeById(card.id) : null;
      var navHtml = '';
      if (route && window.RouteNavigationModel && window.RouteNavigationModel.plannedRouteLinkHtml) {
        navHtml = window.RouteNavigationModel.plannedRouteLinkHtml({
          locations: [route.start].concat(route.vias || [], [route.end]),
          geometry: {
            coordinates: (route.polyline || []).map(function(point) {
              return [point[1], point[0]];
            })
          }
        }, 'car', 'white');
      }
      return '<div class="traffic-mountain-card">'
        + '<button type="button" class="traffic-mountain-main" data-mountain-quick="' + escapeHtml(card.id) + '">'
        + '<span class="traffic-mountain-region">' + escapeHtml(card.region) + '</span>'
        + '<strong>' + escapeHtml(card.name) + '</strong>'
        + '<span class="traffic-mountain-count">' + escapeHtml(countText) + '</span>'
        + '</button>'
        + '<button type="button" class="traffic-mountain-wall" data-mountain-wall="' + escapeHtml(card.id) + '">監視器牆</button>'
        + navHtml
        + '</div>';
    }).join('');
  }

  function mountainJumpRequest(routeId) {
    var model = typeof window !== 'undefined' ? window.MountainRoutes : null;
    if (!routeId || !model || typeof model.routeById !== 'function' || !model.routeById(routeId)) return null;
    return { page: 'map', routeId: routeId, preview: true };
  }

  function eventJumpRequest(incident) {
    if (!eventHasCoordinates(incident)) return null;
    return {
      page: 'map',
      center: [Number(incident.lat), Number(incident.lng)],
      zoom: 13
    };
  }

  function currentCams() {
    return (typeof window !== 'undefined' && window.Data && typeof window.Data.allCams === 'function')
      ? window.Data.allCams()
      : [];
  }

  function camsReady() {
    return Boolean(window.Data && (window.Data.camsState === 'ready' || window.Data.camsState === 'empty' || currentCams().length));
  }

  function renderFilters() {
    var regionWrap = $('traffic-event-regions');
    var severityWrap = $('traffic-event-severities');
    if (regionWrap) {
      regionWrap.innerHTML = Object.keys(REGION_LABELS).map(function(key) {
        return '<button type="button" class="traffic-filter-chip' + (state.region === key ? ' active' : '')
          + '" data-event-region="' + key + '">' + REGION_LABELS[key] + '</button>';
      }).join('');
    }
    if (severityWrap) {
      severityWrap.innerHTML = Object.keys(SEVERITY_LABELS).map(function(key) {
        return '<button type="button" class="traffic-filter-chip' + (state.severity === key ? ' active' : '')
          + '" data-event-severity="' + key + '">' + SEVERITY_LABELS[key] + '</button>';
      }).join('');
    }
  }

  function renderEvents() {
    var note = $('traffic-events-note');
    var list = $('traffic-events-list');
    if (note) {
      note.textContent = state.loading
        ? '正在讀取道路事件快照…'
        : (state.error || coverageNote({
          coverage: state.coverage,
          health: state.health,
          issues: state.issues,
          eventCount: state.events.length,
          available: state.available
        }));
    }
    if (!list) return;
    if (state.loading && !state.events.length) {
      list.innerHTML = '<div class="traffic-empty">載入中，請稍候…</div>';
      return;
    }
    list.innerHTML = renderEventListHtml(filterEvents(state.events, {
      region: state.region,
      severity: state.severity
    }));
  }

  function renderMountain() {
    var strip = $('traffic-mountain-strip');
    if (!strip || !window.MountainRoutes) return;
    strip.innerHTML = renderMountainStripHtml(
      mountainRouteCards(window.MountainRoutes.routes(), currentCams(), camsReady())
    );
  }

  function jumpToMap(request) {
    if (!request || !window.Bus) return;
    Bus.emit('navigation:request', { page: 'map' });
    window.setTimeout(function() {
      Bus.emit('map:request', { action: 'invalidate-size' });
      if (request.routeId) {
        Bus.emit('mountain-route:select', { routeId: request.routeId });
      } else if (request.center) {
        Bus.emit('map:request', { action: 'set-view', center: request.center, zoom: request.zoom || 13 });
      }
    }, 80);
  }

  function applySnapshot(snapshot) {
    snapshot = snapshot || {};
    state.events = snapshot.events || [];
    state.coverage = snapshot.coverage || null;
    state.health = snapshot.health || null;
    state.issues = snapshot.issues || [];
    state.available = snapshot.available;
    state.error = snapshot.error || '';
    state.loadedAt = Date.now();
    state.loading = false;
    renderEvents();
  }

  function loadHealth() {
    if (!window.AppServices || typeof window.AppServices.loadHealth !== 'function') {
      return Promise.resolve(null);
    }
    return window.AppServices.loadHealth().then(function(payload) {
      return payload && payload.data ? payload.data : payload;
    }).catch(function() {
      return null;
    });
  }

  function eventsFromNationwidePayload(payload) {
    var data = payload && payload.data ? payload.data : (payload || {});
    var events = Array.isArray(data.events) ? data.events : [];
    var available = data.available;
    if (available !== true && available !== false) {
      available = Boolean(payload) && payload.status !== 'partial' && payload.status !== 'error';
    }
    return {
      events: events,
      coverage: data.incidentCoverage || data.coverage || null,
      providers: data.providers || null,
      issues: Array.isArray(data.issues) ? data.issues.slice() : [],
      available: available,
      message: (payload && payload.message) || data.message || ''
    };
  }

  function refreshUsesRoutePlanning() {
    return false;
  }

  function loadNationwideEvents() {
    if (!window.AppServices || typeof window.AppServices.loadNationwideEvents !== 'function') {
      return Promise.resolve(null);
    }
    return window.AppServices.loadNationwideEvents().catch(function() {
      return null;
    });
  }

  function refreshEvents(force) {
    if (state.loading) return;
    if (!force && state.cache && (Date.now() - state.loadedAt) < CACHE_MS) {
      applySnapshot(state.cache);
      return;
    }
    state.loading = true;
    renderEvents();

    Promise.all([
      loadHealth(),
      loadNationwideEvents()
    ]).then(function(results) {
      var health = results[0];
      var payload = results[1];
      var parsed = eventsFromNationwidePayload(payload);
      var snapshot = {
        events: parsed.available === false ? [] : parsed.events,
        coverage: parsed.coverage,
        health: health || (parsed.providers ? { providers: parsed.providers } : null),
        issues: parsed.issues,
        available: parsed.available,
        error: parsed.available === false
          ? (parsed.message || coverageNote({
            coverage: parsed.coverage,
            health: health || { providers: parsed.providers || {} },
            issues: parsed.issues,
            eventCount: 0,
            available: false
          }))
          : ''
      };
      if (!payload) {
        snapshot.available = false;
        snapshot.error = '道路事件暫時無法更新。未將缺少資料視為沒有事件。';
      }
      state.cache = snapshot;
      applySnapshot(snapshot);
    }).catch(function() {
      applySnapshot({
        events: [],
        coverage: null,
        health: state.health,
        issues: [],
        available: false,
        error: '道路事件暫時無法更新。未將缺少資料視為沒有事件。'
      });
    });
  }

  function bind() {
    if (!$('pg-list')) return;
    renderFilters();
    renderMountain();
    renderEvents();

    var regionWrap = $('traffic-event-regions');
    var severityWrap = $('traffic-event-severities');
    var eventList = $('traffic-events-list');
    var mountainStrip = $('traffic-mountain-strip');

    if (regionWrap) {
      regionWrap.addEventListener('click', function(event) {
        var button = event.target.closest('[data-event-region]');
        if (!button) return;
        state.region = button.getAttribute('data-event-region') || 'all';
        renderFilters();
        renderEvents();
      });
    }
    if (severityWrap) {
      severityWrap.addEventListener('click', function(event) {
        var button = event.target.closest('[data-event-severity]');
        if (!button) return;
        state.severity = button.getAttribute('data-event-severity') || 'all';
        renderFilters();
        renderEvents();
      });
    }
    if (eventList) {
      eventList.addEventListener('click', function(event) {
        var card = event.target.closest('[data-traffic-event]');
        if (!card) return;
        var id = card.getAttribute('data-traffic-event');
        var incident = state.events.filter(function(item) { return eventIdentity(item) === id; })[0];
        var jump = eventJumpRequest(incident);
        if (!jump) {
          if (window.Toast) window.Toast.show('這則事件沒有座標，無法在地圖上定位', 2600);
          return;
        }
        jumpToMap(jump);
      });
    }
    if (mountainStrip) {
      mountainStrip.addEventListener('click', function(event) {
        var card = event.target.closest('[data-mountain-quick]');
        if (!card) return;
        var jump = mountainJumpRequest(card.getAttribute('data-mountain-quick'));
        if (jump) jumpToMap(jump);
      });
    }

    if (window.Bus) {
      Bus.on('navigation:request', function(request) {
        if (request && request.page === 'list') refreshEvents(false);
      });
      Bus.on('cams:updated', renderMountain);
      Bus.on('conditions:updated', function() {
        renderEvents();
      });
    }

    var navList = $('nav-list');
    if (navList) navList.addEventListener('click', function() { refreshEvents(false); });
    var desktopList = $('desktop-open-list');
    if (desktopList) desktopList.addEventListener('click', function() { refreshEvents(false); });
  }

  window.TrafficDashboard = {
    collectEvents: collectEvents,
    mergeEvents: mergeEvents,
    filterEvents: filterEvents,
    coverageNote: coverageNote,
    eventsFromNationwidePayload: eventsFromNationwidePayload,
    refreshUsesRoutePlanning: refreshUsesRoutePlanning,
    eventHasCoordinates: eventHasCoordinates,
    eventRegion: eventRegion,
    renderEventListHtml: renderEventListHtml,
    mountainRouteCards: mountainRouteCards,
    renderMountainStripHtml: renderMountainStripHtml,
    mountainJumpRequest: mountainJumpRequest,
    eventJumpRequest: eventJumpRequest,
    refreshEvents: refreshEvents
  };

  if (typeof document === 'undefined' || !document.getElementById) return;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
