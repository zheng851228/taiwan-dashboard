const CITY_NAMES = [
  '台北市', '新北市', '桃園市', '台中市', '台南市', '高雄市',
  '基隆市', '新竹市', '嘉義市',
  '新竹縣', '苗栗縣', '彰化縣', '南投縣', '雲林縣', '嘉義縣',
  '屏東縣', '宜蘭縣', '花蓮縣', '台東縣', '澎湖縣', '金門縣', '連江縣'
];

const CITY_PATTERN = CITY_NAMES.join('|');

function toHalfWidthDigits(value) {
  return String(value || '').replace(/[０-９]/g, (char) => (
    String.fromCharCode(char.charCodeAt(0) - 0xFEE0)
  ));
}

export function normalizeTaiwanAddressText(query) {
  return toHalfWidthDigits(query)
    .replace(/臺/g, '台')
    .replace(/台灣|taiwan/gi, '')
    .replace(/[\s,，、]/g, '')
    .replace(/(\d+)樓.*$/, '')
    .replace(/(\d+)室.*$/, '')
    .trim();
}

function toNominatimAdmin(value) {
  return String(value || '').replace(/台/g, '臺');
}

export function parseTaiwanAddress(query) {
  const text = normalizeTaiwanAddressText(query);
  if (!text || !/號$/.test(text) || !/(?:路|街|道)/.test(text)) return null;

  const match = text.match(new RegExp(
    `^(?:\\d{3,6})?(${CITY_PATTERN})?`
    + `((?:.+?區|.+?[鄉鎮市]))?`
    + `(.*?[村里])?`
    + `(?:(\\d+)鄰)?`
    + `(.+?(?:大道|路|街|道))`
    + `([一二三四五六七八九十\\d]+段)?`
    + `(?:(\\d+)巷)?`
    + `(?:(\\d+)弄)?`
    + `(\\d+(?:之\\d+)?)號$`
  ));
  if (!match) return null;

  const city = match[1] || '';
  const district = match[2] || '';
  const road = match[5] || '';
  const houseNumber = match[9] || '';
  if (!road || !houseNumber) return null;

  return {
    city,
    district,
    village: match[3] || '',
    neighbor: match[4] || '',
    road,
    section: match[6] || '',
    lane: match[7] || '',
    alley: match[8] || '',
    houseNumber,
    hasHouseNumber: true
  };
}

export function buildStructuredStreet(parsed) {
  if (!parsed) return '';
  const road = [
    parsed.road,
    parsed.section,
    parsed.lane ? `${parsed.lane}巷` : '',
    parsed.alley ? `${parsed.alley}弄` : ''
  ].join('');
  return parsed.houseNumber ? `${parsed.houseNumber} ${road}` : road;
}

export function buildRoadSearchQuery(parsed) {
  if (!parsed) return '';
  return [
    `${parsed.road}${parsed.section || ''}`,
    parsed.district,
    toNominatimAdmin(parsed.city)
  ].filter(Boolean).join(' ');
}

export function nominatimCityName(parsed) {
  return parsed && parsed.city ? toNominatimAdmin(parsed.city) : '';
}

export function houseNumberMatches(candidate, expected) {
  const left = String(candidate || '').replace(/號/g, '').replace(/之/g, '-').trim();
  const right = String(expected || '').replace(/號/g, '').replace(/之/g, '-').trim();
  if (!left || !right) return false;
  return left === right || left.startsWith(`${right}-`) || right.startsWith(`${left}-`);
}
