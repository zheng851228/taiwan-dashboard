// MapLibre overlay for curated mountain routes. Works on both the mobile
// #map renderer and the desktop #desktop-map renderer.
(function() {
  'use strict';

  var SOURCE_ID = 'mountain-routes';
  var CAMERA_SOURCE_ID = 'mountain-route-cameras';
  var LINE_LAYER = 'mountain-routes-line';
  var HIT_LAYER = 'mountain-routes-hit';
  var SELECTED_LAYER = 'mountain-routes-selected';
  var attached = [];
  var lastState = { enabled: false, selectedRouteId: null, cameras: [] };
  var labelMarkers = [];

  function toLngLat(point) {
    return [Number(point[1]), Number(point[0])];
  }

  function routes() {
    return (window.MountainRoutes && MountainRoutes.routes()) || [];
  }

  function featureCollection(selectedRouteId) {
    return {
      type: 'FeatureCollection',
      features: routes().map(function(route) {
        return {
          type: 'Feature',
          properties: {
            id: route.id,
            name: route.name,
            roadCode: route.roadCode,
            selected: route.id === selectedRouteId ? 1 : 0
          },
          geometry: {
            type: 'LineString',
            coordinates: (route.polyline || []).map(toLngLat)
          }
        };
      })
    };
  }

  function cameraCollection(cameras) {
    return {
      type: 'FeatureCollection',
      features: (cameras || []).filter(function(cam) {
        return cam && Number.isFinite(Number(cam.lat)) && Number.isFinite(Number(cam.lng));
      }).map(function(cam) {
        return {
          type: 'Feature',
          properties: { id: cam.id, name: cam.name || '' },
          geometry: { type: 'Point', coordinates: [Number(cam.lng), Number(cam.lat)] }
        };
      })
    };
  }

  function ensureLayers(renderer) {
    var map = renderer && renderer.map;
    if (!map || typeof map.addSource !== 'function') return false;
    if (!map.getSource(SOURCE_ID)) {
      map.addSource(SOURCE_ID, { type: 'geojson', data: featureCollection(null) });
    }
    if (!map.getSource(CAMERA_SOURCE_ID)) {
      map.addSource(CAMERA_SOURCE_ID, { type: 'geojson', data: cameraCollection([]) });
    }
    if (!map.getLayer('mountain-routes-casing')) {
      map.addLayer({
        id: 'mountain-routes-casing',
        type: 'line',
        source: SOURCE_ID,
        layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' },
        paint: { 'line-color': '#042f2e', 'line-width': 7, 'line-opacity': 0.85 }
      });
    }
    if (!map.getLayer(LINE_LAYER)) {
      map.addLayer({
        id: LINE_LAYER,
        type: 'line',
        source: SOURCE_ID,
        layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' },
        paint: { 'line-color': '#2dd4bf', 'line-width': 3.5, 'line-opacity': 0.92 }
      });
    }
    if (!map.getLayer(SELECTED_LAYER)) {
      map.addLayer({
        id: SELECTED_LAYER,
        type: 'line',
        source: SOURCE_ID,
        filter: ['==', ['get', 'selected'], 1],
        layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' },
        paint: { 'line-color': '#f0fdfa', 'line-width': 5.5, 'line-opacity': 0.98 }
      });
    }
    if (!map.getLayer(HIT_LAYER)) {
      map.addLayer({
        id: HIT_LAYER,
        type: 'line',
        source: SOURCE_ID,
        layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' },
        paint: { 'line-color': '#2dd4bf', 'line-width': 16, 'line-opacity': 0.01 }
      });
    }
    if (!map.getLayer('mountain-route-camera-points')) {
      map.addLayer({
        id: 'mountain-route-camera-points',
        type: 'circle',
        source: CAMERA_SOURCE_ID,
        layout: { visibility: 'none' },
        paint: {
          'circle-radius': 6,
          'circle-color': '#2dd4bf',
          'circle-stroke-color': '#042f2e',
          'circle-stroke-width': 2
        }
      });
    }
    if (!renderer._mountainLayerBound) {
      renderer._mountainLayerBound = true;
      map.on('click', HIT_LAYER, function(event) {
        var feature = event.features && event.features[0];
        var id = feature && feature.properties && feature.properties.id;
        if (id && window.Bus) Bus.emit('mountain-route:select', { routeId: id });
      });
      map.on('mouseenter', HIT_LAYER, function(event) {
        map.getCanvas().style.cursor = 'pointer';
        var feature = event.features && event.features[0];
        if (!feature || !window.maplibregl) return;
        var name = feature.properties && feature.properties.name;
        var code = feature.properties && feature.properties.roadCode;
        if (renderer._mountainPopup) renderer._mountainPopup.remove();
        renderer._mountainPopup = new renderer.module.Popup({ closeButton: false, offset: 8, className: 'mountain-route-popup' })
          .setLngLat(event.lngLat)
          .setHTML('<strong>' + (name || '跑山路線') + '</strong><span>' + (code || '') + '</span>')
          .addTo(map);
      });
      map.on('mousemove', HIT_LAYER, function(event) {
        if (renderer._mountainPopup) renderer._mountainPopup.setLngLat(event.lngLat);
      });
      map.on('mouseleave', HIT_LAYER, function() {
        map.getCanvas().style.cursor = '';
        if (renderer._mountainPopup) {
          renderer._mountainPopup.remove();
          renderer._mountainPopup = null;
        }
      });
    }
    return true;
  }

  function setVisibility(map, visible) {
    ['mountain-routes-casing', LINE_LAYER, SELECTED_LAYER, HIT_LAYER, 'mountain-route-camera-points'].forEach(function(id) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
    });
  }

  function clearLabels() {
    labelMarkers.forEach(function(marker) { marker.remove(); });
    labelMarkers = [];
  }

  function drawLabels(renderer, enabled) {
    clearLabels();
    if (!enabled || !renderer || !renderer.module || !renderer.map) return;
    routes().forEach(function(route) {
      var line = route.polyline || [];
      if (line.length < 2) return;
      var mid = line[Math.floor(line.length / 2)];
      var el = document.createElement('div');
      el.className = 'mountain-route-label';
      el.textContent = route.name;
      el.title = route.name + '（' + route.roadCode + '）';
      var marker = new renderer.module.Marker({ element: el, anchor: 'center' })
        .setLngLat(toLngLat(mid))
        .addTo(renderer.map);
      labelMarkers.push(marker);
    });
  }

  function applyTo(renderer, state) {
    if (!ensureLayers(renderer)) return;
    var map = renderer.map;
    var source = map.getSource(SOURCE_ID);
    var camSource = map.getSource(CAMERA_SOURCE_ID);
    if (source) source.setData(featureCollection(state.selectedRouteId));
    if (camSource) camSource.setData(cameraCollection(state.cameras));
    setVisibility(map, Boolean(state.enabled));
    if (renderer === attached[attached.length - 1] || attached.length === 1) {
      drawLabels(renderer, state.enabled);
    }
  }

  function sync(state) {
    lastState = {
      enabled: Boolean(state && state.enabled),
      selectedRouteId: state && state.selectedRouteId || null,
      cameras: (state && state.cameras) || []
    };
    attached.forEach(function(renderer) { applyTo(renderer, lastState); });
    if (attached.length) drawLabels(attached[attached.length - 1], lastState.enabled);
  }

  function fitRoute(route) {
    if (!route || !route.polyline || !route.polyline.length) return;
    var renderer = attached[attached.length - 1];
    if (!renderer || !renderer.map) return;
    var bounds = window.MapGeoUtils ? window.MapGeoUtils.boundsOf(route.polyline) : null;
    if (!bounds) return;
    try {
      renderer.map.fitBounds(bounds, {
        padding: { top: 80, bottom: 160, left: 48, right: 48 },
        maxZoom: 12,
        duration: 700
      });
    } catch (error) {}
  }

  function attach(renderer) {
    if (!renderer || attached.indexOf(renderer) >= 0) return;
    attached.push(renderer);
    applyTo(renderer, lastState);
  }

  function install() {
    var mapRenderer = window.MapRenderer;
    if (!mapRenderer || typeof mapRenderer.create !== 'function') return false;
    if (mapRenderer.__mountainLayerInstalled) return true;
    var originalCreate = mapRenderer.create;
    mapRenderer.create = function(options) {
      options = options || {};
      var userReady = options.onReady;
      options.onReady = function(instance) {
        attach(instance);
        if (typeof userReady === 'function') userReady(instance);
      };
      return originalCreate.call(mapRenderer, options);
    };
    mapRenderer.__mountainLayerInstalled = true;
    return true;
  }

  window.MapMountainLayer = {
    install: install,
    attach: attach,
    sync: sync,
    fitRoute: fitRoute
  };

  install();
})();
