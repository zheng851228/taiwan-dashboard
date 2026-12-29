// Remote data loading and normalization.

(function() {
  'use strict';

  // 依攝影機名稱推斷縣市
  function guessCountyByName(name) {
    var map = [
      ['基隆','基隆市'],['台北','台北市'],['臺北','台北市'],['新北','新北市'],
      ['桃園','桃園市'],['新竹','新竹市'],['苗栗','苗栗縣'],
      ['台中','台中市'],['臺中','台中市'],['彰化','彰化縣'],['南投','南投縣'],
      ['雲林','雲林縣'],['嘉義','嘉義市'],['台南','台南市'],['臺南','台南市'],
      ['高雄','高雄市'],['屏東','屏東縣'],['宜蘭','宜蘭縣'],
      ['花蓮','花蓮縣'],['台東','台東縣'],['臺東','台東縣'],
      ['澎湖','澎湖縣'],['金門','金門縣'],['馬祖','連江縣'],
      ['汐止','新北市'],['板橋','新北市'],['三重','新北市'],['中和','新北市'],
      ['永和','新北市'],['新莊','新北市'],['五股','新北市'],['林口','新北市'],
      ['楊梅','桃園市'],['中壢','桃園市'],['龍潭','桃園市'],
      ['頭份','苗栗縣'],['三義','苗栗縣'],['竹南','苗栗縣'],
      ['豐原','台中市'],['大雅','台中市'],['南屯','台中市'],['大甲','台中市'],
      ['王田','彰化縣'],['員林','彰化縣'],['北斗','彰化縣'],['埔鹽','彰化縣'],
      ['西螺','雲林縣'],['虎尾','雲林縣'],['斗南','雲林縣'],['斗六','雲林縣'],
      ['民雄','嘉義縣'],['水上','嘉義縣'],['竹崎','嘉義縣'],['梅山','嘉義縣'],
      ['新營','台南市'],['麻豆','台南市'],['永康','台南市'],['仁德','台南市'],
      ['岡山','高雄市'],['楠梓','高雄市'],['鼎金','高雄市'],['燕巢','高雄市'],
      ['旗山','高雄市'],['林邊','屏東縣'],['萬丹','屏東縣'],['竹田','屏東縣'],
      ['頭城','宜蘭縣'],['蘇澳','宜蘭縣'],['坪林','新北市'],['石碇','新北市'],
      ['太魯閣','花蓮縣'],['秀林','花蓮縣'],['關原','花蓮縣']
    ];
    for (var i = 0; i < map.length; i++) {
      if (name.indexOf(map[i][0]) !== -1) return map[i][1];
    }
    return null;
  }

  // 依座標反推縣市（用最近縣市中心）
  function guessCountyByCoord(lat, lng) {
    var best = null, minD = 1e9;
    for (var c in window.COUNTY_CENTERS) {
      var cc = window.COUNTY_CENTERS[c];
      var dLat = (cc[0] - lat);
      var dLng = (cc[1] - lng);
      var d = dLat*dLat + dLng*dLng;
      if (d < minD) { minD = d; best = c; }
    }
    return best || '台灣';
  }

  // 優先名稱，失敗再用座標
  function guessCounty(name, lat, lng) {
    var byName = guessCountyByName(name);
    if (byName) return byName;
    if (lat && lng) return guessCountyByCoord(lat, lng);
    return '台灣';
  }

  window.COUNTY_CENTERS = {
    '台北市':[25.0330,121.5654],'新北市':[25.0120,121.4653],'基隆市':[25.1283,121.7419],
    '桃園市':[24.9937,121.3010],'新竹市':[24.8138,120.9675],'新竹縣':[24.6877,121.1565],
    '苗栗縣':[24.2603,120.7986],'台中市':[24.1477,120.6736],'彰化縣':[23.9916,120.6158],
    '南投縣':[23.9609,120.9718],'雲林縣':[23.7092,120.4313],'嘉義市':[23.4801,120.4491],
    '嘉義縣':[23.4518,120.2554],'台南市':[22.9999,120.2270],'高雄市':[22.6273,120.3014],
    '屏東縣':[22.5519,120.5487],'宜蘭縣':[24.6941,121.7378],'花蓮縣':[23.9871,121.6015],
    '台東縣':[22.7972,121.0713],'澎湖縣':[23.5711,119.5793],'金門縣':[24.4493,118.3765],
    '連江縣':[26.1971,119.9395]
  };

  // 攝影機分類規則
  function classifyCam(id) {
    if (/^n[0-9]/.test(id))        return 'highway';   // 國道
    if (/^t[0-9]/.test(id) && /[ew]-/.test(id)) return 'expressway'; // 快速道路（有東西向）
    if (/^t[0-9]/.test(id))        return 'provincial'; // 省道
    if (/^wra-|^forest-|^taroko/.test(id)) return 'scenic'; // 熱門景點
    if (/^city-|^tpe-|^tpn-|^kh-/.test(id)) return 'city';  // 市區
    return 'other';
  }

  function buildCamKeywords(cam) {
    var parts = [
      cam.name,
      cam.county,
      cam.id,
      getRoadCategoryLabel(cam.cat)
    ];
    if (cam.cat === 'highway') parts.push('國道', '中山高', '高速公路');
    if (cam.cat === 'expressway') parts.push('快速道路', '快道');
    if (cam.cat === 'provincial') parts.push('省道');
    if (cam.cat === 'scenic') parts.push('景點', '觀景');
    if (cam.county) parts.push(cam.county.replace(/市|縣/g, ''));
    var routeAliases = [
      { match: /坪林|頭城|礁溪|石碇|北宜|九彎十八拐|台9/i, keywords: ['北宜', '北宜公路', '台9線'] },
      { match: /蘇澳|東澳|南澳|和平|崇德|新城|蘇花/i, keywords: ['蘇花', '蘇花公路', '蘇花改', '台9線'] },
      { match: /太麻里|多良|大武|達仁|楓港|南迴/i, keywords: ['南迴', '南迴公路', '台9線'] },
      { match: /三芝|石門|金山|新豐|白沙屯|芳苑|布袋|西濱|台61/i, keywords: ['西濱', '台61線', '濱海'] },
      { match: /埔里|霧社|清境|武嶺|合歡|小風口|台14甲/i, keywords: ['台14甲', '武嶺', '合歡山', '清境'] },
      { match: /大溪|巴陵|明池|棲蘭|羅浮|台7/i, keywords: ['北橫', '台7線', '山線'] },
      { match: /關西|復興|羅馬|台7乙/i, keywords: ['羅馬公路', '台7乙'] },
      { match: /龍崎|關廟|182/i, keywords: ['182縣道', '台南山線'] },
      { match: /彰化|八卦山|139/i, keywords: ['139縣道', '八卦山'] },
      { match: /赤崁頂|136/i, keywords: ['136縣道', '台中山線'] }
    ];
    routeAliases.forEach(function(rule) {
      if (rule.match.test(cam.name)) parts = parts.concat(rule.keywords);
    });
    return normalizeSearchText(parts.join(' '));
  }

  var _cams = [];

  // Normalize raw camera payloads (full list or /v2/cams?bbox= window) into the
  // shape the list and map expect. Shared so viewport fetches reuse the exact
  // same county/cat/searchText derivation as the idle full-list load.
  function normalizeCamList(apiData) {
    if (!Array.isArray(apiData)) return [];
    return apiData
      .filter(function(c) {
        var longitude = c.lon !== undefined ? c.lon : c.lng;
        return c.lat > 21 && c.lat < 27 && longitude > 118 && longitude < 123;
      })
      .map(function(c) {
        var longitude = c.lon !== undefined ? c.lon : c.lng;
        var cat = classifyCam(String(c.id || ''));
        var county = guessCounty(String(c.name || ''), c.lat, longitude);
        var mapped = {
          id:     String(c.id || ''),
          name:   String(c.name || '未命名攝影機'),
          county: county,
          lat:    c.lat,
          lng:    longitude,
          url:    c.cam_url || c.imageUrl || c.url || '',
          type:   'cctv',
          cat:    cat,
          status: c.status || 'unknown',
          source: c.source || 'CCTV'
        };
        mapped.searchText = buildCamKeywords(mapped);
        return mapped;
      });
  }

  var _camsLoad = null;

  window.Data = {
    weather: {},
    weatherState: 'idle',
    camsState: 'idle',
    rainState: 'idle',
    rainStations: [],
    rainMeta: null,
    allCams: function() { return _cams; },
    normalizeCams: normalizeCamList,
    ensureCams: function() {
      return Data.loadDynamic();
    },
    loadDynamic: function() {
      if (Data.camsState === 'ready' || Data.camsState === 'empty') {
        return Promise.resolve(_cams);
      }
      if (_camsLoad) return _camsLoad;
      Diag.info('開始載入資料...');
      Data.camsState = 'loading';
      _camsLoad = AppServices.loadCams().then(function(payload) {
        Diag.add('cam-list HTTP 200', 'ok');
        return payload.data;
      }).catch(function(e){
        Diag.err('cam-list 失敗: ' + e.message);
        Data.camsState = 'error';
        return [];
      }).then(function(apiData) {
        Diag.info('cam-list 筆數: ' + (Array.isArray(apiData) ? apiData.length : 'NOT ARRAY'));
        if (Array.isArray(apiData)) {
          _cams = normalizeCamList(apiData);
          Diag.ok('CCTV: ' + _cams.length + ' 支');
          // 資料時間由 AppServices.loadCams 的 setDataStatus 寫入（真實 fetched_at）；
          // 這裡不再用「現在」偽造，時間未知就顯示未知。
          Data.camsState = _cams.length > 0 ? 'ready' : (Data.camsState === 'error' ? 'error' : 'empty');
        }
        var statEl = Dom.byId('js-stat-cams');
        if (statEl) statEl.textContent = _cams.length;
        if (_cams.length === 0) {
          Diag.warn('CCTV 為 0，已標記為資料未知');
          setTimeout(function() { Toast.show('\u26a0\ufe0f CCTV \u8cc7\u6599\u672a\u8f09\u5165', 4000); }, 1500);
        }
        Bus.emit('cams:updated');
        if (Data.camsState === 'error') _camsLoad = null;
        return _cams;
      });
      return _camsLoad;
    },
    ensureRain: function() {
      if (Data.rainState === 'ready' || Data.rainState === 'empty') {
        return Promise.resolve(Data.rainStations);
      }
      if (Data._rainLoad) return Data._rainLoad;
      Data.rainState = 'loading';
      Data._rainLoad = AppServices.loadRain().then(function(payload) {
        var data = payload.data || {};
        Data.rainStations = Array.isArray(data.stations) ? data.stations : [];
        Data.rainMeta = {
          available: data.available !== false && Data.rainStations.length > 0,
          fetchedAt: data.fetched_at || payload.updatedAt || null,
          source: data.source || 'CWA',
          dataset: data.dataset || 'O-A0002-001',
          message: data.message || payload.message || '',
          dataMode: data.dataMode || null
        };
        Data.rainState = Data.rainMeta.available ? 'ready' : 'empty';
        Bus.emit('rain:updated');
        return Data.rainStations;
      }).catch(function() {
        Data.rainState = 'error';
        Data.rainStations = [];
        Data.rainMeta = {
          available: false,
          fetchedAt: null,
          source: 'CWA',
          message: '雨量資料暫時無法取得。未將缺少資料視為沒下雨。'
        };
        Bus.emit('rain:updated');
        Data._rainLoad = null;
        return [];
      });
      return Data._rainLoad;
    },
    fetchWeather: function() {
      Data.weatherState = 'loading';
      AppServices.loadWeather()
        .then(function(payload) {
          var result = payload.data || {};
          // Worker 已整理好：{ 台北市: { temp, weather, name, town }, ... }
          Data.weather = {};
          Object.keys(result).forEach(function(county) {
            Data.weather[county] = result[county];
          });
          // 資料時間只用真實 fetched_at；未知就不寫，UI 顯示「時間未知」。
          if (payload.updatedAt) AppState.updatedAt.weather = payload.updatedAt;
          Data.weatherState = Object.keys(Data.weather).length > 0 ? 'ready' : 'empty';
          Bus.emit('weather:updated');
        })
        .catch(function() {
          Data.weatherState = 'error';
          Bus.emit('weather:updated');
        });
    }
  };

  // 全國攝影機清單約 2MB，不在手機首屏下載。路線規劃、路況分頁、
  // 跑山圖層與附近鏡頭會在真正需要時呼叫 Data.ensureCams()。
  window.Data.fetchWeather();
})();
