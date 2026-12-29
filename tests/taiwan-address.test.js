import { describe, expect, it } from 'vitest';
import {
  buildRoadSearchQuery,
  buildStructuredStreet,
  parseTaiwanAddress
} from '../worker/src/taiwan-address.js';

describe('Taiwan street address parsing', () => {
  it('parses a full Taipei house-number address', () => {
    expect(parseTaiwanAddress('台北市信義區市府路45號')).toMatchObject({
      city: '台北市',
      district: '信義區',
      road: '市府路',
      houseNumber: '45',
      hasHouseNumber: true
    });
  });

  it('parses a road section and keeps 台/臺 equivalent', () => {
    expect(parseTaiwanAddress('臺北市中正區忠孝西路一段49號')).toMatchObject({
      city: '台北市',
      district: '中正區',
      road: '忠孝西路',
      section: '一段',
      houseNumber: '49'
    });
  });

  it('normalizes full-width digits, lanes, alleys, and 之號', () => {
    expect(parseTaiwanAddress('新北市板橋區文化路一段１８８巷７弄３之１號２樓')).toMatchObject({
      city: '新北市',
      district: '板橋區',
      road: '文化路',
      section: '一段',
      lane: '188',
      alley: '7',
      houseNumber: '3之1'
    });
  });

  it('keeps districts whose names contain 鎮 or 鄉', () => {
    expect(parseTaiwanAddress('高雄市前鎮區成功二路25號')).toMatchObject({
      city: '高雄市',
      district: '前鎮區',
      road: '成功二路',
      houseNumber: '25'
    });
  });

  it('does not treat landmarks as street addresses', () => {
    expect(parseTaiwanAddress('台北車站')).toBeNull();
    expect(parseTaiwanAddress('台中市政府')).toBeNull();
    expect(parseTaiwanAddress('市府路')).toBeNull();
  });

  it('builds a Nominatim street value without the 號 suffix', () => {
    const parsed = parseTaiwanAddress('台北市信義區市府路45號');
    expect(buildStructuredStreet(parsed)).toBe('45 市府路');
    expect(buildStructuredStreet(parseTaiwanAddress('台北市中正區忠孝西路一段49號'))).toBe('49 忠孝西路一段');
  });

  it('builds a road-level fallback query without the house number', () => {
    const parsed = parseTaiwanAddress('台北市中正區忠孝西路一段49號');
    expect(buildRoadSearchQuery(parsed)).toBe('忠孝西路一段 中正區 臺北市');
  });
});
