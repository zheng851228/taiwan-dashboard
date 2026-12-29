// Unified service layer for remote data and adapters.

(function() {
  'use strict';

  var GEOCODE_CACHE_MS = 10 * 60 * 1000;
  var geocodeCache = {};
  var geocodeRequests = {};

  function geocodeCacheKey(value) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/臺/g, '台')
      .replace(/\s+/g, ' ');
  }

  function normalizeEnvelope(raw, fallbackKey) {
    if (raw && typeof raw === 'object' && raw.status && raw.data !== undefined) {
      return raw;
    }
    // 沒有時間戳就不偽造：updatedAt 保持 null，UI 顯示「時間未知」。
    return {
      status: 'ok',
      updatedAt: null,
      data: raw && raw[fallbackKey] !== undefined ? raw[fallbackKey] : raw,
      message: ''
    };
  }

  function requestJson(url, options, fallbackKey) {
    return fetchJson(url, options).then(function(raw) {
      return normalizeEnvelope(raw, fallbackKey);
    });
  }

  function isTransientNetworkError(error) {
    if (!error || error.status || error.name === 'AbortError') return false;
    return error.name === 'TypeError'
      || /failed to fetch|networkerror|network request failed|load failed/i.test(String(error.message || ''));
  }

  function requestJsonWithNetworkRetry(url, options, fallbackKey, errorMessage) {
    function send() {
      return requestJson(url, options, fallbackKey);
    }
    return send().catch(function(error) {
      if (!isTransientNetworkError(error)) throw error;
      return new Promise(function(resolve) {
        setTimeout(resolve, 250);
      }).then(send).catch(function(retryError) {
        if (!isTransientNetworkError(retryError)) throw retryError;
        var friendlyError = new Error(errorMessage || '\u7db2\u8def\u9023\u7dda\u4e0d\u7a69\u5b9a\uff0c\u8acb\u78ba\u8a8d\u7db2\u8def\u5f8c\u518d\u8a66\u4e00\u6b21\u3002');
        friendlyError.code = 'NETWORK_UNAVAILABLE';
        throw friendlyError;
      });
    });
  }

  function requestJsonWithTimeout(url, options, fallbackKey, timeoutMs, timeoutMessage, timeoutCode) {
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var requestOptions = options ? Object.assign({}, options) : {};
    if (controller) requestOptions.signal = controller.signal;
    var timeout = Math.max(1000, Number(timeoutMs) || 20000);
    var timedOut = false;
    var timeoutError = new Error(timeoutMessage || '\u6cbf\u9014\u72c0\u6cc1\u56de\u61c9\u903e\u6642\uff0c\u8acb\u7a0d\u5f8c\u91cd\u8a66\u3002');
    timeoutError.code = timeoutCode || 'CONDITIONS_TIMEOUT';
    var timer;
    var request = requestJson(url, requestOptions, fallbackKey).then(function(payload) {
      clearTimeout(timer);
      return payload;
    }, function(error) {
      clearTimeout(timer);
      if (timedOut) throw timeoutError;
      throw error;
    });
    var deadline = new Promise(function(resolve, reject) {
      timer = setTimeout(function() {
        timedOut = true;
        if (controller) controller.abort();
        reject(timeoutError);
      }, timeout);
    });
    return Promise.race([request, deadline]);
  }

  window.AppServices = {
    loadCams: function() {
      setDataStatus('cams', 'loading');
      var slot = Math.floor(Date.now() / (6 * 60 * 60 * 1000));
      var snapshotUrl = new URL('./cam-list.json?slot=' + slot, window.location.href).toString();
      function loadWorkerCameras() {
        return requestJsonWithTimeout(
          Config.WORKER_BASE + '/v2/cams',
          null,
          'cams',
          6000,
          '\u5feb\u7167 CCTV \u6e05\u55ae\u56de\u61c9\u903e\u6642',
          'CAMS_TIMEOUT'
        );
      }
      var localWorker = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::|\/|$)/.test(Config.WORKER_BASE);
      var cameraRequest = localWorker
        ? loadWorkerCameras()
        : requestJson(snapshotUrl, null, 'cams').then(function(payload) {
          // 本地靜態快照沒有逐包時間戳：誠實的資料時間是 6 小時 slot 起點，不是「現在」。
          if (!payload.updatedAt) {
            payload.updatedAt = new Date(slot * 6 * 60 * 60 * 1000).toISOString();
          }
          return payload;
        }).catch(loadWorkerCameras);
      return cameraRequest
        .catch(function(err) {
          if (err.status === 404) return requestJson(Config.WORKER_BASE + '/cam-list', null, 'cams');
          throw err;
        })
        .then(function(payload) {
          var list = Array.isArray(payload.data) ? payload.data : [];
          setDataStatus('cams', list.length ? 'ready' : 'empty', payload.updatedAt);
          return payload;
        })
        .catch(function(err) {
          setDataStatus('cams', 'error');
          throw err;
        });
    },

    // Viewport-scoped camera fetch (D2): GET /v2/cams?bbox=minLng,minLat,maxLng,maxLat.
    // bbox must already be snapped/clamped by the caller. Returns the raw `cameras`
    // array (projected fields); callers normalize via Data.normalizeCams().
    // signal is optional; an AbortError propagates untouched so callers can tell
    // cancellation apart from real failures.
    loadCamsByBbox: function(bbox, signal) {
      var query = bbox.map(function(v) { return Number(v).toFixed(3); }).join(',');
      var options = signal ? { signal: signal } : null;
      return requestJson(
        Config.WORKER_BASE + '/v2/cams?bbox=' + encodeURIComponent(query),
        options,
        'cams'
      ).then(function(payload) {
        var data = payload && payload.data;
        if (Array.isArray(data)) return data;
        if (data && Array.isArray(data.cameras)) return data.cameras;
        return [];
      });
    },

    loadHealth: function() {
      return requestJson(Config.WORKER_BASE + '/v2/health', null, 'health');
    },

    loadNationwideEvents: function() {
      return requestJson(Config.WORKER_BASE + '/v2/events', null, 'events');
    },

    loadRain: function() {
      return requestJson(Config.WORKER_BASE + '/v2/rain', null, 'rain');
    },

    loadWeather: function() {
      setDataStatus('weather', 'loading');
      return requestJson(Config.WORKER_BASE + '/v2/weather', null, 'weather')
        .catch(function(err) {
          if (err.status === 404) return requestJson(Config.WORKER_BASE + '/weather', null, 'weather');
          throw err;
        })
        .then(function(payload) {
          var keys = payload.data && typeof payload.data === 'object' ? Object.keys(payload.data) : [];
          setDataStatus('weather', keys.length ? 'ready' : 'empty', payload.updatedAt);
          return payload;
        })
        .catch(function(err) {
          setDataStatus('weather', 'error');
          throw err;
        });
    },

    searchPlaces: function(name, options) {
      var trackStatus = !(options && options.silent);
      var key = geocodeCacheKey(name);
      var cached = geocodeCache[key];
      if (trackStatus) setDataStatus('geocode', 'loading');
      if (cached && cached.expiresAt > Date.now()) {
        if (trackStatus) {
          var cachedPlaces = Array.isArray(cached.payload.data) ? cached.payload.data : [];
          setDataStatus('geocode', cachedPlaces.length ? 'ready' : 'empty', cached.payload.updatedAt);
        }
        return Promise.resolve(cached.payload);
      }

      if (!geocodeRequests[key]) {
        geocodeRequests[key] = requestJsonWithNetworkRetry(
          Config.WORKER_BASE + '/v2/geocode?q=' + encodeURIComponent(String(name || '').trim()),
          null,
          'places',
          '\u5730\u9ede\u641c\u5c0b\u9023\u7dda\u4e0d\u7a69\u5b9a\uff0c\u8acb\u78ba\u8a8d\u7db2\u8def\u5f8c\u518d\u8a66\u4e00\u6b21\u3002'
        ).then(function(payload) {
          geocodeCache[key] = {
            payload: payload,
            expiresAt: Date.now() + GEOCODE_CACHE_MS
          };
          delete geocodeRequests[key];
          return payload;
        }).catch(function(err) {
          delete geocodeRequests[key];
          throw err;
        });
      }

      return geocodeRequests[key]
        .then(function(payload) {
          var places = Array.isArray(payload.data) ? payload.data : [];
          if (trackStatus) setDataStatus('geocode', places.length ? 'ready' : 'empty', payload.updatedAt);
          return payload;
        })
        .catch(function(err) {
          if (trackStatus) setDataStatus('geocode', 'error');
          throw err;
        });
    },

    geocodePlace: function(name) {
      return AppServices.searchPlaces(name).then(function(payload) {
        var first = payload.data && payload.data[0];
        return first ? [Number(first.lat), Number(first.lng)] : null;
      });
    },

    createRoute: function(locations, vehicle, preferences, options) {
      var silent = Boolean(options && options.silent);
      if (!silent) setDataStatus('route', 'loading');
      return requestJsonWithNetworkRetry(Config.WORKER_BASE + '/v2/routes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          locations: locations.map(function(point) {
            return { lat: point[0], lng: point[1], type: 'break' };
          }),
          vehicle: vehicle,
          preferences: preferences || { strategy: 'balanced' }
        })
      }, 'route', '\u8def\u7dda\u670d\u52d9\u9023\u7dda\u4e0d\u7a69\u5b9a\uff0c\u8acb\u78ba\u8a8d\u7db2\u8def\u5f8c\u518d\u8a66\u4e00\u6b21\u3002').then(function(payload) {
        if (!silent) setDataStatus('route', 'ready', payload.updatedAt);
        return payload;
      }).catch(function(err) {
        if (!silent) setDataStatus('route', 'error');
        throw err;
      });
    },

    loadRouteConditions: function(routeId, forceRefresh, options) {
      var silent = Boolean(options && options.silent);
      if (!silent) setDataStatus('conditions', 'loading');
      var suffix = forceRefresh ? '?refresh=1' : '';
      return requestJsonWithTimeout(
        Config.WORKER_BASE + '/v2/routes/' + encodeURIComponent(routeId) + '/conditions' + suffix,
        null,
        'conditions',
        Config.CONDITIONS_TIMEOUT_MS
      )
        .then(function(payload) {
          var sections = payload.data && Array.isArray(payload.data.sections) ? payload.data.sections : [];
          if (!silent) setDataStatus('conditions', sections.length ? 'ready' : 'empty', payload.updatedAt);
          return payload;
        }).catch(function(err) {
          if (!silent) setDataStatus('conditions', 'error');
          throw err;
        });
    },

    parseRoute: function(startLatLng, endLatLng, mode) {
      setDataStatus('route', 'loading');
      return requestJson(Config.WORKER_BASE + '/route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startLat: startLatLng[0],
          startLng: startLatLng[1],
          endLat: endLatLng[0],
          endLng: endLatLng[1],
          mode: mode
        })
      }, 'route').then(function(payload) {
        setDataStatus('route', 'ready', payload.updatedAt);
        return payload;
      }).catch(function(err) {
        setDataStatus('route', 'error');
        throw err;
      });
    },

    expandShortUrl: function(url) {
      if (url.indexOf('maps.app.goo.gl') === -1 && url.indexOf('goo.gl') === -1) {
        return Promise.resolve({
          status: 'ok',
          updatedAt: new Date().toISOString(),
          data: { finalUrl: url },
          message: ''
        });
      }
      return requestJson(Config.WORKER_BASE + '/v2/expand?url=' + encodeURIComponent(url), null, 'data')
        .catch(function(err) {
          if (err.status === 404) return requestJson(Config.WORKER_BASE + '/?url=' + encodeURIComponent(url), null, 'data');
          throw err;
        });
    }
  };
})();
