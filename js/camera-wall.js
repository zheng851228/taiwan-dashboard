// 我的監視器牆 / 路線監視器牆：共用格子牆、延遲載入快照、可見時才刷新。
// 純函式掛在 window.CameraWall，方便單元測試。
(function() {
  'use strict';

  var FAVORITE_CAP = 24;
  var PAGE_SIZE = 12;
  var REFRESH_MS = 60 * 1000;
  var ROUTE_BUFFER_KM = 5;

  var state = {
    open: false,
    mode: 'favorites',
    title: '我的監視器牆',
    items: [],
    visibleCount: PAGE_SIZE,
    loadedAt: {},
    observer: null,
    timer: null,
    paused: true,
    routeMeta: null,
    rainOnly: false
  };

  function toRad(d) { return d * Math.PI / 180; }

  function haversineKm(lat1, lng1, lat2, lng2) {
    var dLat = toRad(lat2 - lat1);
    var dLng = toRad(lng2 - lng1);
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
      + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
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

  function cumulativeKm(coords) {
    var out = [0];
    for (var i = 1; i < coords.length; i++) {
      out[i] = out[i - 1] + haversineKm(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    }
    return out;
  }

  function camerasAlongRoute(coords, cams, options) {
    options = options || {};
    var bufferKm = Number(options.bufferKm);
    if (!Number.isFinite(bufferKm) || bufferKm <= 0) bufferKm = ROUTE_BUFFER_KM;
    if (!Array.isArray(coords) || coords.length < 2 || !Array.isArray(cams) || !cams.length) return [];

    var cum = cumulativeKm(coords);
    var minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    coords.forEach(function(point) {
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
      if (!cam) return;
      if (options.skipHighway && (/^n[0-9]/.test(String(cam.id || '')) || /國道/.test(String(cam.name || '')))) return;
      var lat = Number(cam.lat);
      var lng = Number(cam.lng != null ? cam.lng : cam.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      if (lat < minLat - latPad || lat > maxLat + latPad || lng < minLng - lngPad || lng > maxLng + lngPad) return;
      var minD = Infinity;
      var bestKm = 0;
      var bestT = 0;
      for (var i = 0; i < coords.length - 1; i++) {
        var d = distToSegKm(lat, lng, coords[i], coords[i + 1]);
        if (d >= minD) continue;
        minD = d;
        var dx = coords[i + 1][0] - coords[i][0];
        var dy = coords[i + 1][1] - coords[i][1];
        var len = dx * dx + dy * dy;
        var t = len ? ((lat - coords[i][0]) * dx + (lng - coords[i][1]) * dy) / len : 0;
        t = Math.max(0, Math.min(1, t));
        bestT = i + t;
        bestKm = cum[i] + t * (cum[i + 1] - cum[i]);
      }
      if (minD <= bufferKm) {
        matched.push({ cam: cam, routePos: bestT, kmFromStart: bestKm, offsetKm: minD });
      }
    });
    matched.sort(function(a, b) { return a.routePos - b.routePos; });
    return matched;
  }

  function formatKmFromStart(km) {
    var n = Number(km);
    if (!Number.isFinite(n) || n < 0) return '距起點距離未知';
    if (n < 0.05) return '距起點 0.0 公里';
    return '距起點 ' + n.toFixed(1) + ' 公里';
  }

  function formatLoadedAt(ts, now) {
    now = typeof now === 'number' ? now : Date.now();
    if (!ts) return '尚未載入';
    var diff = now - ts;
    if (!(diff >= 0) || diff < 60 * 1000) return '剛剛載入';
    if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + ' 分鐘前載入';
    return Math.floor(diff / 3600000) + ' 小時前載入';
  }

  function pageItems(items, visibleCount) {
    var list = Array.isArray(items) ? items : [];
    var n = Math.max(0, Number(visibleCount) || 0);
    return list.slice(0, n);
  }

  function hasMore(items, visibleCount) {
    return (Array.isArray(items) ? items.length : 0) > (Number(visibleCount) || 0);
  }

  function addFavorite(list, cam) {
    var next = Array.isArray(list) ? list.slice() : [];
    if (!cam || !cam.id) return next;
    if (next.some(function(item) { return item.id === cam.id; })) return next;
    if (next.length >= FAVORITE_CAP) return next;
    next.push({
      id: cam.id,
      type: cam.type || 'cctv',
      name: cam.name,
      lat: cam.lat,
      lng: cam.lng,
      county: cam.county,
      url: cam.url || cam.imageUrl || '',
      savedAt: Date.now()
    });
    return next;
  }

  function resolveFavorites(favorites, cams, camsState) {
    var byId = {};
    (cams || []).forEach(function(cam) { if (cam && cam.id) byId[cam.id] = cam; });
    var listReady = camsState === 'ready' || camsState === 'empty';
    return (favorites || []).map(function(fav) {
      var live = byId[fav.id];
      if (live) {
        return {
          id: live.id,
          name: live.name || fav.name,
          county: live.county || fav.county,
          lat: live.lat,
          lng: live.lng,
          url: live.url || fav.url || '',
          type: live.type || fav.type || 'cctv',
          available: true,
          cam: live
        };
      }
      return {
        id: fav.id,
        name: fav.name || '未命名攝影機',
        county: fav.county || '',
        lat: fav.lat,
        lng: fav.lng,
        url: fav.url || '',
        type: fav.type || 'cctv',
        available: !listReady,
        cam: fav
      };
    });
  }

  function moveFavorite(list, id, delta) {
    var next = Array.isArray(list) ? list.slice() : [];
    var index = next.findIndex(function(item) { return item.id === id; });
    if (index < 0) return next;
    var target = index + Number(delta);
    if (target < 0 || target >= next.length) return next;
    var tmp = next[index];
    next[index] = next[target];
    next[target] = tmp;
    return next;
  }

  function shouldRefresh(flags) {
    flags = flags || {};
    return Boolean(flags.wallOpen) && flags.pageVisible !== false && !flags.documentHidden;
  }

  function starSvg(filled) {
    return filled
      ? '<svg class="camera-star-glyph" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 3.6l2.4 4.86 5.36.78-3.88 3.78.92 5.34L12 15.84 7.2 18.36l.92-5.34L4.24 9.24l5.36-.78L12 3.6z"/></svg>'
      : '<svg class="camera-star-glyph" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" d="M12 3.6l2.4 4.86 5.36.78-3.88 3.78.92 5.34L12 15.84 7.2 18.36l.92-5.34L4.24 9.24l5.36-.78L12 3.6z"/></svg>';
  }

  function isFavorite(id) {
    return Boolean(window.FavoritesMod && FavoritesMod.has(id));
  }

  function snapshotUrl(cam) {
    var raw = cam && (cam.url || cam.imageUrl || cam.cam_url) || '';
    var safe = typeof safeHttpUrl === 'function' ? safeHttpUrl(raw) : raw;
    if (!safe) return '';
    return safe + (safe.indexOf('?') !== -1 ? '&' : '?') + 't=' + Math.floor(Date.now() / 60000);
  }

  function roadLabel(item) {
    var cam = item.cam || item;
    return cam.county || item.county || cam.roadRef || '';
  }

  function wallEl() {
    return typeof document !== 'undefined' ? document.getElementById('camera-wall') : null;
  }

  function setPausedFlag() {
    var hidden = typeof document !== 'undefined' ? Boolean(document.hidden) : false;
    state.paused = !shouldRefresh({
      wallOpen: state.open,
      pageVisible: !hidden,
      documentHidden: hidden
    });
    var el = wallEl();
    if (el) el.setAttribute('data-refresh-paused', state.paused ? 'true' : 'false');
  }

  function stopTimer() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
  }

  function startTimer() {
    stopTimer();
    setPausedFlag();
    if (state.paused) return;
    state.timer = setInterval(function() {
      setPausedFlag();
      if (state.paused) return;
      refreshVisibleSnapshots(true);
    }, REFRESH_MS);
  }

  function disconnectObserver() {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
  }

  function loadImage(img, force) {
    if (!img) return;
    var src = img.getAttribute('data-src');
    if (!src) return;
    if (!force && img.getAttribute('src')) return;
    img.referrerPolicy = 'no-referrer';
    img.onload = function() {
      img.style.opacity = '1';
      var tile = img.closest('[data-wall-cam]');
      var id = tile && tile.getAttribute('data-wall-cam');
      if (id) state.loadedAt[id] = Date.now();
      var stamp = tile && tile.querySelector('.camera-wall-updated');
      if (stamp && id) stamp.textContent = formatLoadedAt(state.loadedAt[id]);
      var ph = img.parentElement && img.parentElement.querySelector('.camera-wall-ph');
      if (ph) ph.style.display = 'none';
    };
    img.onerror = function() {
      var ph = img.parentElement && img.parentElement.querySelector('.camera-wall-ph');
      if (ph) {
        ph.style.display = 'grid';
        ph.textContent = '影像暫時無法載入';
      }
    };
    var base = String(src).replace(/[?&]t=\d+$/, '');
    img.src = base + (base.indexOf('?') !== -1 ? '&' : '?') + 't=' + (force ? Date.now() : Math.floor(Date.now() / 60000));
  }

  function observeImages(root) {
    disconnectObserver();
    var images = root ? root.querySelectorAll('img[data-src]') : [];
    if (!images.length) return;
    if (typeof IntersectionObserver === 'function') {
      state.observer = new IntersectionObserver(function(entries) {
        entries.forEach(function(entry) {
          if (!entry.isIntersecting) return;
          loadImage(entry.target, false);
          state.observer.unobserve(entry.target);
        });
      }, { root: root.querySelector('.camera-wall-scroll'), rootMargin: '120px' });
      Array.prototype.forEach.call(images, function(img) { state.observer.observe(img); });
    } else {
      Array.prototype.forEach.call(images, function(img) { loadImage(img, false); });
    }
  }

  function refreshVisibleSnapshots(force) {
    var root = wallEl();
    if (!root || state.paused) return;
    var images = root.querySelectorAll('img[data-src]');
    Array.prototype.forEach.call(images, function(img) {
      var rect = img.getBoundingClientRect();
      var visible = rect.bottom > 0 && rect.top < (window.innerHeight || 800);
      if (visible) loadImage(img, force);
    });
    Array.prototype.forEach.call(root.querySelectorAll('[data-wall-cam]'), function(tile) {
      var id = tile.getAttribute('data-wall-cam');
      var stamp = tile.querySelector('.camera-wall-updated');
      if (stamp) stamp.textContent = formatLoadedAt(state.loadedAt[id]);
    });
  }

  function currentFavorites() {
    return window.FavoritesMod ? FavoritesMod.load() : [];
  }

  function liveCams() {
    return window.Data && typeof Data.allCams === 'function' ? Data.allCams() : [];
  }

  function camsState() {
    return window.Data ? Data.camsState : 'idle';
  }

  function attachRain(item) {
    if (window.RainStatus && window.Data) {
      item.rain = RainStatus.statusForCamera(item, Data.rainStations || []);
    } else {
      item.rain = { status: 'unknown', label: '雨量未知' };
    }
    return item;
  }

  function favoriteItems() {
    return resolveFavorites(currentFavorites(), liveCams(), camsState()).map(function(item) {
      item.kmFromStart = null;
      return attachRain(item);
    });
  }

  function routeItemsFrom(cameras, coords) {
    var along = camerasAlongRoute(coords, cameras, {
      bufferKm: state.routeMeta && state.routeMeta.bufferKm,
      skipHighway: Boolean(state.routeMeta && state.routeMeta.skipHighway)
    });
    return along.map(function(entry) {
      return {
        id: entry.cam.id,
        name: entry.cam.name,
        county: entry.cam.county,
        lat: entry.cam.lat,
        lng: entry.cam.lng,
        url: entry.cam.url || entry.cam.imageUrl || '',
        type: entry.cam.type || 'cctv',
        available: true,
        kmFromStart: entry.kmFromStart,
        cam: entry.cam
      };
    }).map(attachRain);
  }

  function renderEmpty(message) {
    return '<div id="camera-wall-empty" class="camera-wall-empty">' + message + '</div>';
  }

  function rainSourceText() {
    var meta = window.Data && Data.rainMeta;
    if (!meta || Data.rainState === 'loading' || Data.rainState === 'idle') {
      return '雨量資料載入中。來源：中央氣象署自動雨量站。';
    }
    if (Data.rainState === 'error' || !meta.available) {
      return (meta.message || '雨量資料暫時無法取得。未將缺少資料視為沒下雨。') + ' 來源：中央氣象署。';
    }
    var when = meta.fetchedAt ? new Date(meta.fetchedAt) : null;
    var stamp = when && !isNaN(when.getTime())
      ? (when.getHours() + ':' + String(when.getMinutes()).padStart(2, '0'))
      : '時間未知';
    var demo = meta.dataMode === 'fixture' ? '（示範資料）' : '';
    return '雨量來源：中央氣象署自動雨量站' + demo + ' · 更新 ' + stamp;
  }

  function renderRainChrome() {
    var summary = document.getElementById('camera-wall-rain-summary');
    var source = document.getElementById('camera-wall-rain-source');
    var filter = document.getElementById('camera-wall-rain-filter');
    if (source) source.textContent = rainSourceText();
    if (summary) {
      if (state.mode === 'route' && window.RainStatus) {
        summary.textContent = RainStatus.summarizeRoute(state.items).text;
        summary.hidden = false;
      } else {
        summary.textContent = '';
        summary.hidden = true;
      }
    }
    if (filter) {
      filter.hidden = state.mode !== 'route';
      filter.setAttribute('aria-pressed', String(Boolean(state.rainOnly)));
      filter.textContent = state.rainOnly ? '顯示全部鏡頭' : '只看有雨';
    }
  }

  function tileHtml(item, index, total) {
    var fav = isFavorite(item.id);
    var unavailable = item.available === false;
    var rawUrl = unavailable ? '' : (typeof safeHttpUrl === 'function' ? safeHttpUrl(item.url || (item.cam && item.cam.url) || '') : (item.url || ''));
    var km = item.kmFromStart != null ? '<div class="camera-wall-km">' + escapeHtml(formatKmFromStart(item.kmFromStart)) + '</div>' : '';
    var rainBadge = window.RainStatus ? RainStatus.badgeHtml(item.rain) : '';
    var status = unavailable
      ? '<div class="camera-wall-unavailable">目前清單沒有這支攝影機，可從牆上移除。</div>'
      : '<div class="camera-wall-updated">' + escapeHtml(formatLoadedAt(state.loadedAt[item.id])) + '</div>';
    var reorder = state.mode === 'favorites'
      ? '<div class="camera-wall-reorder">'
        + '<button type="button" class="camera-wall-move" data-wall-move="-1" aria-label="往前移 ' + escapeHtml(item.name) + '"' + (index === 0 ? ' disabled' : '') + '>上移</button>'
        + '<button type="button" class="camera-wall-move" data-wall-move="1" aria-label="往後移 ' + escapeHtml(item.name) + '"' + (index === total - 1 ? ' disabled' : '') + '>下移</button>'
        + '</div>'
      : '';
    var remove = state.mode === 'favorites'
      ? '<button type="button" class="camera-wall-remove" data-wall-remove aria-label="移除 ' + escapeHtml(item.name) + '">移除</button>'
      : '';
    return '<article class="camera-wall-tile' + (unavailable ? ' is-unavailable' : '') + '" data-wall-cam="' + escapeHtml(item.id) + '">'
      + '<button type="button" class="camera-wall-media" data-wall-enlarge aria-label="放大 ' + escapeHtml(item.name) + '">'
      + '<span class="camera-wall-ph">' + (unavailable ? '無法使用' : '載入影像中') + '</span>'
      + (rawUrl ? '<img alt="" data-src="' + escapeHtml(rawUrl) + '" />' : '')
      + '</button>'
      + '<div class="camera-wall-body">'
      + '<div class="camera-wall-name">' + escapeHtml(item.name) + '</div>'
      + '<div class="camera-wall-road">' + escapeHtml(roadLabel(item)) + '</div>'
      + rainBadge
      + km
      + status
      + '<div class="camera-wall-actions">'
      + '<button type="button" class="camera-wall-star' + (fav ? ' active' : '') + '" data-wall-star aria-pressed="' + String(fav) + '" aria-label="' + (fav ? '取消收藏 ' : '收藏 ') + escapeHtml(item.name) + '">' + starSvg(fav) + '</button>'
      + '<button type="button" class="camera-wall-map" data-wall-map aria-label="在地圖查看 ' + escapeHtml(item.name) + '">地圖</button>'
      + (window.RouteNavigationModel && window.RouteNavigationModel.destinationLinkHtml
        ? window.RouteNavigationModel.destinationLinkHtml(item.lat, item.lng)
        : '')
      + remove
      + '</div>'
      + reorder
      + '</div>'
      + '</article>';
  }

  function render() {
    var root = wallEl();
    if (!root) return;
    var title = document.getElementById('camera-wall-title');
    var note = document.getElementById('camera-wall-note');
    var grid = document.getElementById('camera-wall-grid');
    if (title) title.textContent = state.title;
    if (note) {
      if (state.mode === 'favorites') {
        note.textContent = '收藏只存在這支裝置。畫面會在牆上停留時更新，離開或切到背景就暫停。';
      } else {
        note.textContent = (state.routeMeta && state.routeMeta.subtitle) || '由起點往終點排列，標示距起點公里數。';
      }
    }
    renderRainChrome();
    if (!grid) return;

    if (state.mode === 'favorites' && (camsState() === 'loading' || camsState() === 'idle') && currentFavorites().length) {
      grid.innerHTML = renderEmpty('正在載入攝影機清單…');
      return;
    }

    if (!state.items.length) {
      grid.innerHTML = state.mode === 'favorites'
        ? renderEmpty('還沒有收藏任何監視器。請在沿途影像、跑山預覽、監視器搜尋或地圖鏡頭資訊卡按下星星，就能加到這面牆上。最多 24 支。')
        : renderEmpty('這條路線目前沒有對到沿線監視器。');
      return;
    }

    var sourceItems = state.rainOnly && window.RainStatus ? RainStatus.filterRainy(state.items) : state.items;
    if (state.rainOnly && !sourceItems.length) {
      grid.innerHTML = renderEmpty('目前沒有顯示下雨或剛下過雨的監視器。雨量未知的鏡頭不會被當成沒雨。');
      return;
    }
    var visible = pageItems(sourceItems, state.visibleCount);
    var html = visible.map(function(item, index) { return tileHtml(item, index, state.items.length); }).join('');
    if (hasMore(sourceItems, state.visibleCount)) {
      html += '<button type="button" id="camera-wall-more" class="camera-wall-more">顯示更多（已顯示 '
        + visible.length + ' / ' + sourceItems.length + ' 支）</button>';
    }
    grid.innerHTML = html;
    observeImages(root);
  }

  function rebuildItems() {
    if (state.mode === 'favorites') {
      state.items = favoriteItems();
    } else if (state.routeMeta) {
      var cams = state.routeMeta.cameras && state.routeMeta.cameras.length
        ? state.routeMeta.cameras
        : liveCams();
      state.items = routeItemsFrom(cams, state.routeMeta.coords || []);
    }
  }

  function openWall(mode, title, routeMeta) {
    var root = wallEl();
    if (!root) return;
    state.open = true;
    state.mode = mode;
    state.title = title;
    state.routeMeta = routeMeta || null;
    state.visibleCount = PAGE_SIZE;
    state.rainOnly = false;
    root.classList.remove('hidden');
    root.setAttribute('aria-hidden', 'false');
    document.body.classList.add('camera-wall-open');
    var ensure = window.Data && typeof Data.ensureCams === 'function' ? Data.ensureCams() : Promise.resolve();
    var rain = window.Data && typeof Data.ensureRain === 'function' ? Data.ensureRain() : Promise.resolve();
    Promise.all([Promise.resolve(ensure), Promise.resolve(rain)]).then(function() {
      rebuildItems();
      render();
      startTimer();
    });
    rebuildItems();
    render();
    startTimer();
  }

  function closeWall() {
    var root = wallEl();
    state.open = false;
    stopTimer();
    disconnectObserver();
    setPausedFlag();
    if (root) {
      root.classList.add('hidden');
      root.setAttribute('aria-hidden', 'true');
    }
    if (document.body) document.body.classList.remove('camera-wall-open');
  }

  function findItem(id) {
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].id === id) return state.items[i];
    }
    return null;
  }

  function cameraFromItem(item) {
    if (!item) return null;
    if (item.cam && item.cam.id) return item.cam;
    return {
      id: item.id,
      name: item.name,
      lat: item.lat,
      lng: item.lng,
      county: item.county,
      url: item.url,
      type: item.type || 'cctv'
    };
  }

  function jumpToMap(item) {
    var cam = cameraFromItem(item);
    if (!cam) return;
    closeWall();
    if (window.Bus) {
      Bus.emit('navigation:request', { page: 'map' });
      if (Number.isFinite(Number(cam.lat)) && Number.isFinite(Number(cam.lng))) {
        Bus.emit('map:request', { action: 'set-view', center: [Number(cam.lat), Number(cam.lng)], zoom: 14 });
      }
      if (item.available !== false) Bus.emit('camera:open', cam);
    }
  }

  function enlarge(item) {
    var cam = cameraFromItem(item);
    if (!cam) return;
    if (item.available !== false && window.Bus) {
      Bus.emit('camera:enlarge', cam);
      return;
    }
    jumpToMap(item);
  }

  function onGridClick(event) {
    var more = event.target.closest('#camera-wall-more');
    if (more) {
      state.visibleCount += PAGE_SIZE;
      render();
      return;
    }
    var tile = event.target.closest('[data-wall-cam]');
    if (!tile) return;
    var item = findItem(tile.getAttribute('data-wall-cam'));
    if (!item) return;
    if (event.target.closest('[data-wall-star]')) {
      if (window.FavoritesMod) FavoritesMod.toggle(cameraFromItem(item));
      rebuildItems();
      render();
      return;
    }
    if (event.target.closest('[data-wall-remove]')) {
      if (window.FavoritesMod) {
        var next = FavoritesMod.load().filter(function(fav) { return fav.id !== item.id; });
        FavoritesMod.save(next);
        FavoritesMod.renderAll();
      }
      rebuildItems();
      render();
      return;
    }
    if (event.target.closest('[data-wall-move]')) {
      var delta = Number(event.target.closest('[data-wall-move]').getAttribute('data-wall-move'));
      if (window.FavoritesMod) {
        FavoritesMod.save(moveFavorite(FavoritesMod.load(), item.id, delta));
        FavoritesMod.renderAll();
      }
      rebuildItems();
      render();
      return;
    }
    if (event.target.closest('[data-wall-map]')) {
      jumpToMap(item);
      return;
    }
    if (event.target.closest('[data-wall-enlarge]')) {
      enlarge(item);
    }
  }

  function plannedRouteCoords() {
    var geometry = window.AppState && AppState.activeRoute && AppState.activeRoute.geometry;
    if (!geometry || !Array.isArray(geometry.coordinates)) return [];
    return geometry.coordinates.map(function(point) {
      return [Number(point[1]), Number(point[0])];
    }).filter(function(point) {
      return Number.isFinite(point[0]) && Number.isFinite(point[1]);
    });
  }

  function plannedRouteCameras() {
    return { coords: plannedRouteCoords(), cameras: liveCams() };
  }

  function openFavorites() {
    openWall('favorites', '我的監視器牆', null);
  }

  function openPlannedRoute() {
    var payload = plannedRouteCameras();
    if (!payload.coords || payload.coords.length < 2) {
      if (window.Toast) Toast.show('請先建立路線，再開啟路線監視器牆');
      return;
    }
    openWall('route', '路線監視器牆', {
      coords: payload.coords,
      cameras: payload.cameras,
      bufferKm: ROUTE_BUFFER_KM,
      subtitle: '沿目前規劃路線，由起點排到終點。'
    });
  }

  function openMountain(routeId) {
    var model = window.MountainRoutes;
    var route = model && typeof model.routeById === 'function' ? model.routeById(routeId) : null;
    if (!route) return;
    openWall('route', route.name + '監視器牆', {
      coords: route.polyline,
      cameras: liveCams(),
      bufferKm: route.cameraBufferKm || 0.9,
      skipHighway: true,
      subtitle: route.name + ' · 由起點排到終點'
    });
  }

  function syncStarButtons() {
    if (typeof document === 'undefined') return;
    var buttons = document.querySelectorAll('[data-camera-star]');
    Array.prototype.forEach.call(buttons, function(btn) {
      var id = btn.getAttribute('data-camera-star');
      var active = isFavorite(id);
      var currentLabel = btn.getAttribute('aria-label') || '';
      var camName = currentLabel.replace(/^(取消)?收藏\s*/, '') || '這支監視器';
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
      btn.setAttribute('aria-label', (active ? '取消收藏 ' : '收藏 ') + camName);
      btn.innerHTML = starSvg(active);
    });
  }

  function bind() {
    var root = wallEl();
    if (!root) return;
    var closeBtn = document.getElementById('camera-wall-close');
    if (closeBtn) closeBtn.addEventListener('click', closeWall);
    var rainFilter = document.getElementById('camera-wall-rain-filter');
    if (rainFilter) rainFilter.addEventListener('click', function() {
      state.rainOnly = !state.rainOnly;
      state.visibleCount = PAGE_SIZE;
      render();
    });
    var grid = document.getElementById('camera-wall-grid');
    if (grid) grid.addEventListener('click', onGridClick);
    var openFav = document.getElementById('js-open-camera-wall');
    if (openFav) openFav.addEventListener('click', openFavorites);
    var openFavTools = document.getElementById('js-open-camera-wall-tools');
    if (openFavTools) openFavTools.addEventListener('click', openFavorites);
    var openRoute = document.getElementById('js-route-camera-wall');
    if (openRoute) openRoute.addEventListener('click', openPlannedRoute);
    var openRouteBanner = document.getElementById('js-route-camera-wall-banner');
    if (openRouteBanner) openRouteBanner.addEventListener('click', openPlannedRoute);
    var openRouteDesk = document.getElementById('desktop-route-camera-wall');
    if (openRouteDesk) openRouteDesk.addEventListener('click', function() {
      if (document.body.classList.contains('mountain-preview') && window.MountainRoutes) {
        var selected = document.querySelector('[data-mountain-wall]');
        // Prefer the currently previewed mountain route when that layer is active.
        var mountainBtn = document.querySelector('#mountain-route-detail [data-mountain-wall]');
        if (mountainBtn) {
          openMountain(mountainBtn.getAttribute('data-mountain-wall'));
          return;
        }
      }
      openPlannedRoute();
    });

    document.addEventListener('click', function(event) {
      var mountainWall = event.target.closest('[data-mountain-wall]');
      if (mountainWall) {
        event.preventDefault();
        event.stopPropagation();
        openMountain(mountainWall.getAttribute('data-mountain-wall'));
        return;
      }
      var star = event.target.closest('[data-camera-star]');
      if (star) {
        event.preventDefault();
        event.stopPropagation();
        var id = star.getAttribute('data-camera-star');
        var cam = (liveCams() || []).filter(function(item) { return item.id === id; })[0];
        if (cam && window.FavoritesMod) FavoritesMod.toggle(cam);
        syncStarButtons();
      }
    });

    document.addEventListener('visibilitychange', function() {
      setPausedFlag();
      if (state.open) startTimer();
    });

    if (window.Bus) {
      Bus.on('cams:updated', function() {
        if (!state.open) return;
        rebuildItems();
        render();
      });
      Bus.on('rain:updated', function() {
        if (!state.open) return;
        rebuildItems();
        render();
      });
      Bus.on('route:updated', function() {
        var btn = document.getElementById('js-route-camera-wall');
        if (btn) btn.classList.remove('hidden');
        var desk = document.getElementById('desktop-route-camera-wall');
        if (desk) desk.classList.remove('hidden');
      });
      Bus.on('route:cleared', function() {
        var btn = document.getElementById('js-route-camera-wall');
        if (btn) btn.classList.add('hidden');
        var desk = document.getElementById('desktop-route-camera-wall');
        if (desk) desk.classList.add('hidden');
        if (state.open && state.mode === 'route' && state.title === '路線監視器牆') closeWall();
      });
      Bus.on('favorite:changed', function() {
        syncStarButtons();
        if (state.open && state.mode === 'favorites') {
          rebuildItems();
          render();
        } else if (state.open) {
          render();
        }
      });
    }
    setPausedFlag();
  }

  window.CameraWall = {
    FAVORITE_CAP: FAVORITE_CAP,
    PAGE_SIZE: PAGE_SIZE,
    camerasAlongRoute: camerasAlongRoute,
    formatKmFromStart: formatKmFromStart,
    formatLoadedAt: formatLoadedAt,
    pageItems: pageItems,
    hasMore: hasMore,
    addFavorite: addFavorite,
    resolveFavorites: resolveFavorites,
    moveFavorite: moveFavorite,
    shouldRefresh: shouldRefresh,
    starSvg: starSvg,
    openFavorites: openFavorites,
    openPlannedRoute: openPlannedRoute,
    openMountain: openMountain,
    close: closeWall,
    syncStarButtons: syncStarButtons,
    isOpen: function() { return state.open; },
    isRefreshPaused: function() { setPausedFlag(); return state.paused; }
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
    else bind();
  }
})();
