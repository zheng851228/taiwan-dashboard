// Curated mountain-route model, camera corridor matching, and picker UI.
// Pure helpers are exported on window.MountainRoutes for unit tests.
(function() {
  'use strict';

  var LAYER_COLOR = '#2dd4bf';
  var MAX_CAMERAS = 50;
  var LOW_COVERAGE = 3;

  function routes() {
    return (window.MountainRoutesData && window.MountainRoutesData.ROUTES) || [];
  }

  function routeById(id) {
    var list = routes();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  function haversineKm(lat1, lng1, lat2, lng2) {
    var toRad = Math.PI / 180;
    var dLat = (lat2 - lat1) * toRad;
    var dLng = (lng2 - lng1) * toRad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
      + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function distToSegKm(lat, lng, a, b) {
    var dx = b[0] - a[0];
    var dy = b[1] - a[1];
    if (dx === 0 && dy === 0) return haversineKm(lat, lng, a[0], a[1]);
    var t = ((lat - a[0]) * dx + (lng - a[1]) * dy) / (dx * dx + dy * dy);
    t = Math.max(0, Math.min(1, t));
    return haversineKm(lat, lng, a[0] + t * dx, a[1] + t * dy);
  }

  function isHighwayCamera(cam) {
    var id = String((cam && cam.id) || '');
    if (/^n[0-9]/.test(id)) return true;
    return /國道/.test(String((cam && cam.name) || ''));
  }

  function matchCamerasAlongRoute(polyline, cams, options) {
    options = options || {};
    var bufferKm = Number(options.bufferKm);
    if (!Number.isFinite(bufferKm) || bufferKm <= 0) bufferKm = 0.9;
    if (!Array.isArray(polyline) || polyline.length < 2 || !Array.isArray(cams) || !cams.length) return [];

    var minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    polyline.forEach(function(point) {
      if (!point) return;
      minLat = Math.min(minLat, point[0]);
      maxLat = Math.max(maxLat, point[0]);
      minLng = Math.min(minLng, point[1]);
      maxLng = Math.max(maxLng, point[1]);
    });
    var latPad = bufferKm / 110.6;
    var lngPad = bufferKm / (111.3 * Math.max(0.35, Math.cos((minLat + maxLat) / 2 * Math.PI / 180)));

    var matched = [];
    cams.forEach(function(cam) {
      if (!cam || isHighwayCamera(cam)) return;
      var lat = Number(cam.lat);
      var lng = Number(cam.lng != null ? cam.lng : cam.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      if (lat < minLat - latPad || lat > maxLat + latPad || lng < minLng - lngPad || lng > maxLng + lngPad) return;
      var minD = Infinity;
      var bestT = 0;
      for (var i = 0; i < polyline.length - 1; i++) {
        var d = distToSegKm(lat, lng, polyline[i], polyline[i + 1]);
        if (d >= minD) continue;
        minD = d;
        var dx = polyline[i + 1][0] - polyline[i][0];
        var dy = polyline[i + 1][1] - polyline[i][1];
        var len = dx * dx + dy * dy;
        var t = len ? ((lat - polyline[i][0]) * dx + (lng - polyline[i][1]) * dy) / len : 0;
        bestT = i + Math.max(0, Math.min(1, t));
      }
      if (minD <= bufferKm) matched.push({ cam: cam, routePos: bestT, distanceKm: minD });
    });

    matched.sort(function(a, b) { return a.routePos - b.routePos; });
    if (matched.length > MAX_CAMERAS) {
      var step = (matched.length - 1) / (MAX_CAMERAS - 1);
      var sampled = [];
      for (var s = 0; s < MAX_CAMERAS; s++) sampled.push(matched[Math.round(s * step)]);
      matched = sampled;
    }
    return matched.map(function(entry) { return entry.cam; });
  }

  function coverageNote(route, count) {
    var n = Number(count) || 0;
    if (n <= 0) return '這條路線目前沒有對到沿線攝影機，現場畫面可能不足，請搭配天氣與路況一起判斷。';
    if ((route && route.sparseCoverage) || n < LOW_COVERAGE) {
      return '這條路線沿線攝影機較少，覆蓋有限；請把現有現場畫面、天氣與路況一起看。';
    }
    return '';
  }

  function createState() {
    return { layerEnabled: false, selectedRouteId: null, listOpen: false };
  }

  function reduceState(state, action) {
    var next = {
      layerEnabled: Boolean(state && state.layerEnabled),
      selectedRouteId: state && state.selectedRouteId || null,
      listOpen: Boolean(state && state.listOpen)
    };
    var type = action && action.type;
    if (type === 'toggle-layer') {
      if (next.layerEnabled && !next.listOpen) {
        next.listOpen = true;
      } else {
        next.layerEnabled = !next.layerEnabled;
        if (!next.layerEnabled) {
          next.selectedRouteId = null;
          next.listOpen = false;
        } else {
          next.listOpen = true;
        }
      }
    } else if (type === 'enable-layer') {
      next.layerEnabled = true;
    } else if (type === 'open-list') {
      next.listOpen = true;
      next.layerEnabled = true;
    } else if (type === 'close-list') {
      next.listOpen = false;
    } else if (type === 'select-route') {
      if (routeById(action.routeId)) {
        next.selectedRouteId = action.routeId;
        next.layerEnabled = true;
        next.listOpen = true;
      }
    } else if (type === 'clear-selection') {
      next.selectedRouteId = null;
    }
    return next;
  }

  function plannerPayload(route) {
    if (!route) return { start: '', end: '', waypoints: [], startPoint: '', endPoint: '', waypointPoints: [] };
    return {
      start: route.start.label,
      end: route.end.label,
      waypoints: (route.vias || []).map(function(via) { return via.label; }),
      startPoint: route.start.lat + ',' + route.start.lng,
      endPoint: route.end.lat + ',' + route.end.lng,
      waypointPoints: (route.vias || []).map(function(via) { return via.lat + ',' + via.lng; })
    };
  }

  function cameraCountFor(route, cams) {
    if (!route) return 0;
    return matchCamerasAlongRoute(route.polyline, cams || [], { bufferKm: route.cameraBufferKm }).length;
  }

  window.MountainRoutes = {
    LAYER_COLOR: LAYER_COLOR,
    routes: routes,
    routeById: routeById,
    matchCamerasAlongRoute: matchCamerasAlongRoute,
    coverageNote: coverageNote,
    createState: createState,
    reduceState: reduceState,
    plannerPayload: plannerPayload,
    cameraCountFor: cameraCountFor,
    isHighwayCamera: isHighwayCamera
  };

  if (typeof document === 'undefined' || !document.getElementById) return;

  var state = createState();
  var matchedCams = [];

  function $(id) {
    return document.getElementById(id);
  }

  function cams() {
    return (window.Data && typeof Data.allCams === 'function') ? Data.allCams() : [];
  }

  function setBodyPreview(on) {
    if (!document.body) return;
    document.body.classList.toggle('mountain-preview', Boolean(on));
  }

  function syncToggles() {
    ['js-mountain-toggle', 'desktop-mountain-toggle'].forEach(function(id) {
      var button = $(id);
      if (!button) return;
      button.classList.toggle('active', state.layerEnabled);
      button.setAttribute('aria-pressed', String(state.layerEnabled));
      button.setAttribute('aria-expanded', String(state.listOpen));
    });
  }

  function renderList() {
    var panel = $('mountain-routes-panel');
    var list = $('mountain-routes-list');
    var detail = $('mountain-route-detail');
    if (!panel || !list) return;
    var showPanel = state.listOpen || Boolean(state.selectedRouteId);
    panel.classList.toggle('hidden', !showPanel);
    panel.hidden = !showPanel;
    list.hidden = !state.listOpen;
    list.style.display = state.listOpen ? '' : 'none';
    var allCams = cams();
    var camsReady = window.Data && (Data.camsState === 'ready' || Data.camsState === 'empty' || allCams.length);
    list.innerHTML = routes().map(function(route) {
      var count = camsReady ? cameraCountFor(route, allCams) : null;
      var countText = count == null ? '攝影機載入中' : (count + ' 支沿線畫面');
      var selected = route.id === state.selectedRouteId ? ' is-selected' : '';
      return '<button type="button" class="mountain-route-item' + selected + '" data-mountain-route="' + route.id + '">'
        + '<span class="mountain-route-region">' + route.region + '</span>'
        + '<span class="mountain-route-copy"><strong>' + route.name + '</strong>'
        + '<em>' + route.roadCode + ' · ' + route.summary + '</em></span>'
        + '<span class="mountain-route-count">' + countText + '</span>'
        + '</button>';
    }).join('');

    var selected = routeById(state.selectedRouteId);
    if (!detail) return;
    if (!selected) {
      detail.classList.add('hidden');
      detail.innerHTML = '';
      return;
    }
    var note = coverageNote(selected, matchedCams.length);
    detail.classList.remove('hidden');
    detail.innerHTML = '<div class="mountain-route-detail-head">'
      + '<div><strong>' + selected.name + '</strong><span>' + selected.roadCode + ' · ' + selected.summary + '</span></div>'
      + '<button type="button" id="mountain-route-plan" class="mountain-route-plan">載入路線規劃</button>'
      + '<button type="button" class="mountain-route-plan" data-mountain-wall="' + selected.id + '">監視器牆</button>'
      + (window.RouteNavigationModel && window.RouteNavigationModel.plannedRouteLinkHtml
        ? window.RouteNavigationModel.plannedRouteLinkHtml({
          locations: [selected.start].concat(selected.vias || [], [selected.end]),
          geometry: {
            coordinates: (selected.polyline || []).map(function(point) {
              return [point[1], point[0]];
            })
          }
        }, 'car', 'white')
        : '')
      + '</div>'
      + '<p class="mountain-route-detail-meta">沿線對到 ' + matchedCams.length + ' 支攝影機'
      + (selected.distanceKm ? ' · 圖資約 ' + selected.distanceKm + ' 公里' : '') + '</p>'
      + (note ? '<p class="mountain-route-note">' + note + '</p>' : '')
    var planBtn = $('mountain-route-plan');
    if (planBtn) planBtn.addEventListener('click', function() { loadIntoPlanner(selected); });
  }

  function showCameraPreview() {
    if (typeof RouteStripMod !== 'undefined' && RouteStripMod.show) {
      if (matchedCams.length) RouteStripMod.show(matchedCams);
      else if (RouteStripMod.hide) RouteStripMod.hide();
    }
    if (window.Bus) {
      Bus.emit('mountain-preview:updated', {
        route: routeById(state.selectedRouteId),
        cams: matchedCams.slice(),
        note: coverageNote(routeById(state.selectedRouteId), matchedCams.length)
      });
    }
  }

  function applyMap() {
    if (window.MapMountainLayer && typeof MapMountainLayer.sync === 'function') {
      MapMountainLayer.sync({
        enabled: state.layerEnabled,
        selectedRouteId: state.selectedRouteId,
        cameras: matchedCams.slice()
      });
    }
  }

  function selectRoute(routeId, fit) {
    if (window.Data && typeof Data.ensureCams === 'function') Data.ensureCams();
    state = reduceState(state, { type: 'select-route', routeId: routeId });
    state = reduceState(state, { type: 'close-list' });
    state.selectedRouteId = routeId;
    state.layerEnabled = true;
    var route = routeById(state.selectedRouteId);
    matchedCams = route ? matchCamerasAlongRoute(route.polyline, cams(), { bufferKm: route.cameraBufferKm }) : [];
    setBodyPreview(Boolean(route));
    syncToggles();
    renderList();
    applyMap();
    showCameraPreview();
    if (fit && route && window.MapMountainLayer) MapMountainLayer.fitRoute(route);
    if (route && window.Toast) {
      Toast.show(route.name + ' · 沿線 ' + matchedCams.length + ' 支攝影機', 2500);
    }
  }

  function loadIntoPlanner(route) {
    var plan = plannerPayload(route);
    var startEl = $('js-route-start');
    var endEl = $('js-route-end');
    var collapsed = $('route-collapsed');
    var expanded = $('route-expanded');
    if (startEl) {
      startEl.value = plan.start;
      startEl.dataset.routePoint = plan.startPoint;
      startEl.dataset.routePointLabel = plan.start;
    }
    if (endEl) {
      endEl.value = plan.end;
      endEl.dataset.routePoint = plan.endPoint;
      endEl.dataset.routePointLabel = plan.end;
    }
    if (window.AppState) AppState.pendingWaypoints = plan.waypoints.slice();
    if (window.WaypointsMod && typeof WaypointsMod.render === 'function') WaypointsMod.render(plan.waypoints);
    if (collapsed) collapsed.classList.add('hidden');
    if (expanded) expanded.classList.remove('hidden');
    if (window.Toast) Toast.show('已載入「' + route.name + '」起終點，可選車種後建立安全路線', 3200);
    if (startEl && typeof startEl.focus === 'function') startEl.focus();
  }

  function toggleLayer() {
    state = reduceState(state, { type: 'toggle-layer' });
    if (state.layerEnabled && window.Data && typeof Data.ensureCams === 'function') {
      Data.ensureCams();
    }
    if (!state.layerEnabled) {
      matchedCams = [];
      setBodyPreview(false);
      if (typeof RouteStripMod !== 'undefined' && RouteStripMod.hide && !(window.AppState && AppState.activeRoute)) {
        RouteStripMod.hide();
      }
      if (window.Bus) Bus.emit('mountain-preview:updated', { route: null, cams: [], note: '' });
    }
    syncToggles();
    renderList();
    applyMap();
  }

  function bind() {
    var mobileToggle = $('js-mountain-toggle');
    var desktopToggle = $('desktop-mountain-toggle');
    var closeBtn = $('mountain-routes-close');
    if (mobileToggle) mobileToggle.addEventListener('click', toggleLayer);
    if (desktopToggle) desktopToggle.addEventListener('click', toggleLayer);
    if (closeBtn) closeBtn.addEventListener('click', function() {
      state = reduceState(state, { type: 'close-list' });
      state = reduceState(state, { type: 'clear-selection' });
      matchedCams = [];
      setBodyPreview(false);
      if (typeof RouteStripMod !== 'undefined' && RouteStripMod.hide && !(window.AppState && AppState.activeRoute)) {
        RouteStripMod.hide();
      }
      if (window.Bus) Bus.emit('mountain-preview:updated', { route: null, cams: [], note: '' });
      renderList();
      syncToggles();
      applyMap();
    });
    var list = $('mountain-routes-list');
    if (list) {
      list.addEventListener('click', function(event) {
        var button = event.target.closest('[data-mountain-route]');
        if (!button) return;
        selectRoute(button.getAttribute('data-mountain-route'), true);
      });
    }
    if (window.Bus) {
      Bus.on('cams:updated', function() {
        if (state.selectedRouteId) selectRoute(state.selectedRouteId, false);
        else renderList();
      });
      Bus.on('mountain-route:select', function(payload) {
        if (payload && payload.routeId) selectRoute(payload.routeId, true);
      });
    }
    syncToggles();
    renderList();
    applyMap();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
