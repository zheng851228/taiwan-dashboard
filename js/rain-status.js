// 鏡頭雨況：用氣象署雨量站判斷下雨中／剛下過／沒雨／未知。
(function() {
  'use strict';

  var MATCH_RADIUS_KM = 10;
  var RAIN_STALE_MS = 40 * 60 * 1000;
  var LABELS = {
    raining: '下雨中',
    recent: '剛下過',
    dry: '沒雨',
    unknown: '雨量未知'
  };

  function toRad(d) { return d * Math.PI / 180; }

  function haversineKm(lat1, lng1, lat2, lng2) {
    var dLat = toRad(lat2 - lat1);
    var dLng = toRad(lng2 - lng1);
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
      + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function labelFor(status) {
    return LABELS[status] || LABELS.unknown;
  }

  function isStale(observedAt, now) {
    var ts = Date.parse(observedAt);
    if (!isFinite(ts)) return true;
    var current = now instanceof Date ? now.getTime() : Date.now();
    return current - ts > RAIN_STALE_MS || ts - current > 10 * 60 * 1000;
  }

  function statusFromStation(station, now) {
    if (!station || isStale(station.observedAt, now)) return { status: 'unknown', label: LABELS.unknown };
    var past10 = station.past10Min;
    var past1 = station.past1hr;
    var past3 = station.past3hr;
    if (past10 == null && past1 == null && past3 == null) return { status: 'unknown', label: LABELS.unknown };
    if (past10 != null && past10 > 0) return { status: 'raining', label: LABELS.raining };
    if ((past1 != null && past1 > 0) || (past3 != null && past3 > 0)) return { status: 'recent', label: LABELS.recent };
    if (past10 === 0 || past1 === 0 || past3 === 0) return { status: 'dry', label: LABELS.dry };
    return { status: 'unknown', label: LABELS.unknown };
  }

  function statusForCamera(cam, stations, now) {
    now = now || new Date();
    var lat = Number(cam && cam.lat);
    var lng = Number(cam && (cam.lng != null ? cam.lng : cam.lon));
    if (!isFinite(lat) || !isFinite(lng) || !stations || !stations.length) {
      return { status: 'unknown', label: LABELS.unknown, stationName: null, observedAt: null };
    }
    var best = null;
    for (var i = 0; i < stations.length; i++) {
      var station = stations[i];
      var distanceKm = haversineKm(lat, lng, Number(station.lat), Number(station.lng));
      if (!isFinite(distanceKm) || distanceKm > MATCH_RADIUS_KM) continue;
      if (!best || distanceKm < best.distanceKm) best = { station: station, distanceKm: distanceKm };
    }
    if (!best) return { status: 'unknown', label: LABELS.unknown, stationName: null, observedAt: null };
    var judged = statusFromStation(best.station, now);
    judged.stationName = best.station.name || null;
    judged.observedAt = best.station.observedAt || null;
    judged.distanceKm = Math.round(best.distanceKm * 10) / 10;
    return judged;
  }

  function summarizeRoute(items) {
    var list = Array.isArray(items) ? items : [];
    var rainy = list.filter(function(item) {
      return item && item.rain && (item.rain.status === 'raining' || item.rain.status === 'recent');
    });
    if (!list.length) return { firstRainKm: null, text: '這條路線目前沒有監視器可對雨量。' };
    if (!rainy.length) {
      var known = list.some(function(item) { return item && item.rain && item.rain.status === 'dry'; });
      return { firstRainKm: null, text: known ? '沿線目前沒有雨量站顯示下雨。' : '沿線雨量未知，不代表沒下雨。' };
    }
    rainy.sort(function(a, b) { return Number(a.kmFromStart) - Number(b.kmFromStart); });
    var first = rainy[0];
    var km = Number(first.kmFromStart);
    var kmText = isFinite(km) ? km.toFixed(1) : '?';
    var verb = first.rain.status === 'raining' ? '開始有雨' : '開始顯示剛下過雨';
    return { firstRainKm: isFinite(km) ? km : null, text: kmText + ' 公里處' + verb };
  }

  function filterRainy(items) {
    return (items || []).filter(function(item) {
      return item && item.rain && (item.rain.status === 'raining' || item.rain.status === 'recent');
    });
  }

  function badgeHtml(rain) {
    var status = rain && rain.status ? rain.status : 'unknown';
    var label = (rain && rain.label) || labelFor(status);
    return '<span class="rain-badge is-' + status + '" data-rain-status="' + status + '">' + label + '</span>';
  }

  window.RainStatus = {
    MATCH_RADIUS_KM: MATCH_RADIUS_KM,
    labelFor: labelFor,
    statusForCamera: statusForCamera,
    summarizeRoute: summarizeRoute,
    filterRainy: filterRainy,
    badgeHtml: badgeHtml
  };
})();
