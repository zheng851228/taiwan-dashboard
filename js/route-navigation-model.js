// Pure route navigation target and intent decisions.
(function() {
  'use strict';

  var APPLE_MULTI_STOP_MESSAGE = 'Apple Maps 請依順序開啟各段路線';
  var GOOGLE_WAYPOINT_LIMIT = 3;

  function formatCoord(lat, lng) {
    if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') return '';
    var latitude = Number(lat);
    var longitude = Number(lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return '';
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return '';
    return latitude.toFixed(6) + ',' + longitude.toFixed(6);
  }

  function parsePoint(point) {
    if (Array.isArray(point) && point.length >= 2) {
      var formatted = formatCoord(point[0], point[1]);
      return formatted ? [Number(point[0]), Number(point[1])] : null;
    }
    if (point && typeof point === 'object') {
      var lat = point.lat;
      var lng = point.lng != null ? point.lng : point.lon;
      return formatCoord(lat, lng) ? [Number(lat), Number(lng)] : null;
    }
    if (typeof point === 'string' && point.indexOf(',') !== -1) {
      var parts = point.split(',');
      return parsePoint([parts[0], parts[1]]);
    }
    return null;
  }

  function haversineKm(a, b) {
    var toRad = Math.PI / 180;
    var dLat = (b[0] - a[0]) * toRad;
    var dLng = (b[1] - a[1]) * toRad;
    var sinLat = Math.sin(dLat / 2);
    var sinLng = Math.sin(dLng / 2);
    var h = sinLat * sinLat + Math.cos(a[0] * toRad) * Math.cos(b[0] * toRad) * sinLng * sinLng;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  function routePoints(route) {
    return (route && route.locations || []).map(function(location) {
      return Number(location.lat).toFixed(6) + ',' + Number(location.lng).toFixed(6);
    });
  }

  function geometryPath(route) {
    var coordinates = route && route.geometry && route.geometry.coordinates;
    if (!Array.isArray(coordinates) || coordinates.length < 2) return [];
    return coordinates.map(function(point) {
      if (!Array.isArray(point) || point.length < 2) return null;
      // Valhalla GeoJSON is [lng, lat]; mountain polylines are [lat, lng].
      if (Math.abs(Number(point[0])) > 90) return parsePoint([point[1], point[0]]);
      return parsePoint([point[0], point[1]]);
    }).filter(Boolean);
  }

  function sampleWaypoints(path, limit) {
    var cap = Number(limit);
    if (!Number.isFinite(cap) || cap < 1) cap = GOOGLE_WAYPOINT_LIMIT;
    var coords = (path || []).map(parsePoint).filter(Boolean);
    if (coords.length < 3) return [];
    var vias = coords.slice(1, -1);
    if (vias.length <= cap) {
      return vias.map(function(point) { return formatCoord(point[0], point[1]); });
    }

    var cum = [0];
    for (var i = 1; i < coords.length; i += 1) {
      cum[i] = cum[i - 1] + haversineKm(coords[i - 1], coords[i]);
    }
    var total = cum[cum.length - 1];
    var picked = [];
    var used = {};
    for (var slot = 1; slot <= cap; slot += 1) {
      var target = total > 0 ? total * slot / (cap + 1) : 0;
      var bestIndex = 1;
      var bestDelta = Infinity;
      for (var index = 1; index < coords.length - 1; index += 1) {
        if (used[index]) continue;
        var delta = Math.abs(cum[index] - target);
        if (delta < bestDelta) {
          bestDelta = delta;
          bestIndex = index;
        }
      }
      used[bestIndex] = true;
      picked.push(bestIndex);
    }
    picked.sort(function(a, b) { return a - b; });
    return picked.map(function(index) {
      return formatCoord(coords[index][0], coords[index][1]);
    });
  }

  function capWaypointStrings(points) {
    if (!Array.isArray(points) || points.length <= 2) return [];
    return sampleWaypoints(points, GOOGLE_WAYPOINT_LIMIT);
  }

  function orderWaypointsAlongPath(waypoints, path) {
    var coords = (path || []).map(parsePoint).filter(Boolean);
    if (!coords.length) return waypoints;
    return waypoints.slice().sort(function(a, b) {
      return pathIndex(a, coords) - pathIndex(b, coords);
    });
  }

  function pathIndex(coordText, path) {
    var point = parsePoint(coordText);
    if (!point) return 0;
    var best = 0;
    var bestDist = Infinity;
    for (var i = 0; i < path.length; i += 1) {
      var dist = haversineKm(point, path[i]);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    return best;
  }

  function plannedStops(route) {
    var locations = (route && route.locations || []).map(parsePoint).filter(Boolean);
    var path = geometryPath(route);
    if (locations.length < 2 && path.length >= 2) locations = [path[0], path[path.length - 1]];
    if (locations.length < 2) return [];

    var origin = locations[0];
    var destination = locations[locations.length - 1];
    var vias = locations.slice(1, -1);
    var waypoints = [];

    if (vias.length > GOOGLE_WAYPOINT_LIMIT) {
      waypoints = sampleWaypoints([origin].concat(vias, [destination]), GOOGLE_WAYPOINT_LIMIT);
    } else {
      waypoints = vias.map(function(point) { return formatCoord(point[0], point[1]); });
      if (waypoints.length < GOOGLE_WAYPOINT_LIMIT && path.length >= 3) {
        var sampled = sampleWaypoints(path, GOOGLE_WAYPOINT_LIMIT);
        sampled.forEach(function(candidate) {
          if (waypoints.length >= GOOGLE_WAYPOINT_LIMIT) return;
          if (candidate === formatCoord(origin[0], origin[1])) return;
          if (candidate === formatCoord(destination[0], destination[1])) return;
          if (waypoints.indexOf(candidate) !== -1) return;
          waypoints.push(candidate);
        });
        waypoints = orderWaypointsAlongPath(waypoints, path.length >= 2 ? path : locations);
      }
    }

    return [formatCoord(origin[0], origin[1])]
      .concat(waypoints)
      .concat([formatCoord(destination[0], destination[1])]);
  }

  function googleUrl(points, mode, plate) {
    if (!Array.isArray(points) || points.length < 2) return '#';
    var origin = parsePoint(points[0]);
    var destination = parsePoint(points[points.length - 1]);
    if (!origin || !destination) return '#';
    var params = new URLSearchParams({
      api: '1',
      origin: formatCoord(origin[0], origin[1]),
      destination: formatCoord(destination[0], destination[1]),
      travelmode: mode === 'car' ? 'driving' : 'two-wheeler',
      dir_action: 'navigate'
    });
    var waypoints = capWaypointStrings(points);
    if (waypoints.length) params.set('waypoints', waypoints.join('|'));
    if (mode === 'motorcycle' && plate === 'white') params.set('avoid', 'highways,tolls');
    return 'https://www.google.com/maps/dir/?' + params.toString();
  }

  function destinationUrl(lat, lng) {
    var destination = formatCoord(lat, lng);
    if (!destination) return '#';
    var params = new URLSearchParams({
      api: '1',
      destination: destination,
      travelmode: 'driving',
      dir_action: 'navigate'
    });
    return 'https://www.google.com/maps/dir/?' + params.toString();
  }

  function destinationLinkHtml(lat, lng, options) {
    options = options || {};
    var href = destinationUrl(lat, lng);
    if (href === '#') return '';
    var extra = options.className ? ' ' + String(options.className) : '';
    var label = options.label || 'Google 導航';
    return '<a class="google-nav-btn' + extra + '" href="' + href.replace(/&/g, '&amp;') +
      '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
  }

  function plannedRouteLinkHtml(route, mode, plate, options) {
    options = options || {};
    var stops = plannedStops(route);
    if (stops.length < 2) return '';
    var href = googleUrl(stops, mode || 'car', plate);
    if (href === '#') return '';
    var extra = options.className ? ' ' + String(options.className) : '';
    return '<a class="google-nav-btn' + extra + '" href="' + href.replace(/&/g, '&amp;') +
      '" target="_blank" rel="noopener noreferrer">Google 導航</a>';
  }

  function appleUrl(from, to) {
    if (!from || !to) return '#';
    var params = new URLSearchParams({ saddr: from, daddr: to, dirflg: 'd' });
    return 'https://maps.apple.com/?' + params.toString();
  }

  function appleLegs(points) {
    if (!Array.isArray(points) || points.length < 2) return [];
    var legs = [];
    for (var index = 0; index < points.length - 1; index += 1) {
      legs.push({
        index: index + 1,
        from: points[index],
        to: points[index + 1],
        href: appleUrl(points[index], points[index + 1])
      });
    }
    return legs;
  }

  function buildNavigation(route, mode, plate) {
    var points = routePoints(route);
    var stops = plannedStops(route);
    var enabled = points.length >= 2 || stops.length >= 2;
    var googlePoints = stops.length >= 2 ? stops : points;
    return {
      enabled: enabled,
      points: points,
      googleHref: enabled ? googleUrl(googlePoints, mode, plate) : '#',
      appleHref: enabled ? appleUrl(points[0], points[1]) : '#',
      appleLegs: enabled ? appleLegs(points) : [],
      appleRequiresLegHandoff: points.length > 2
    };
  }

  function appleClickIntent(points) {
    var count = Array.isArray(points) ? points.length : 0;
    if (count < 2) {
      return { preventDefault: true, revealLegs: false, message: '' };
    }
    if (count === 2) {
      return { preventDefault: false, revealLegs: false, message: '' };
    }
    return {
      preventDefault: true,
      revealLegs: true,
      message: APPLE_MULTI_STOP_MESSAGE
    };
  }

  window.RouteNavigationModel = {
    GOOGLE_WAYPOINT_LIMIT: GOOGLE_WAYPOINT_LIMIT,
    formatCoord: formatCoord,
    routePoints: routePoints,
    sampleWaypoints: sampleWaypoints,
    googleUrl: googleUrl,
    destinationUrl: destinationUrl,
    destinationLinkHtml: destinationLinkHtml,
    plannedRouteLinkHtml: plannedRouteLinkHtml,
    appleUrl: appleUrl,
    appleLegs: appleLegs,
    buildNavigation: buildNavigation,
    appleClickIntent: appleClickIntent
  };
})();
