/**
 * 最寄り検索の定数・距離/徒歩/半径フォーマット・ランキング（nearby.mjs から分割）
 * 依存方向: nearby-format → route-graph / data / lib
 */
import { BUS_OPERATORS } from '../data/bus-routes.mjs';
import { STATION_COORDS } from '../data/railway-lines.mjs';
import { STATION_COORDS_EXTRA } from '../data/station-coords-extra.mjs';
import { buildErrorResponse } from '../lib/common.mjs';
import { kanaToRomaji, simplify, titleCase } from '../lib/kana-romaji.mjs';
import { haversineM, roundCoord, directionsUrl, evaluateLocationQuality } from '../lib/geo.mjs';
import { STATION_TO_LINES } from './route-graph.mjs';

export { roundCoord, directionsUrl, evaluateLocationQuality };

export const WALK_M_PER_MIN = 80;
export const DEFAULT_RADIUS_M = 1000;
export const DEFAULT_LIMIT = 5;
// 半径拡大のラダー（#121: 0件のとき無言で空を返さず 1km→2km→5km）
export const RADIUS_LADDER_STEPS_M = [2000, 5000];
// ODPT の長音記号（Ō など）は NFD 分解して結合文字を落とし ASCII へ戻す（§5 の既知手順）
export const asciiFold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// データソースの表示（payload.data_source。GBFS の HELLOCYCLING は CC BY 4.0）
export const NEARBY_DATA_SOURCE = 'odpt:BusstopPole（都営・西武・横浜市営バス）+ odpt:Station + 内蔵駅座標辞書'
  + ' + GBFS（docomo-cycle-tokyo / HELLOCYCLING, CC BY 4.0）+ フェリーGTFS（東海汽船・東京クルーズ）stop座標';

export const clampInt = (v, dflt, min, max) => {
  if (v === null || v === undefined || v === '') return dflt;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
};

// 半径ラダー: [基準半径, 2000, 5000]（基準半径を超える段のみ。基準が 5km 超なら拡大しない）
export function radiusLadder(baseM) {
  const steps = [baseM];
  for (const r of RADIUS_LADDER_STEPS_M) {
    if (r > baseM) steps.push(r);
  }
  return steps;
}

// 内蔵駅座標マップ（本辞書優先・EXTRA は欠落のみ）。ODPT の生値があれば上書き・補完する。
// STATION_TO_LINES に実在する鉄道駅のみを取り込み、フェリー港（大島（伊豆大島）・日の出桟橋等）や旧表記キーの混入を防ぐ。
let _builtInStationGeoBase = null;
const _stationGeoMapCache = new WeakMap();

export function buildStationGeoMap(odptGeo) {
  if (!_builtInStationGeoBase) {
    const base = {};
    for (const [k, c] of Object.entries(STATION_COORDS)) {
      if (STATION_TO_LINES[k] && c && typeof c.lat === 'number' && typeof c.lon === 'number') base[k] = { lat: c.lat, lon: c.lon };
    }
    for (const [k, c] of Object.entries(STATION_COORDS_EXTRA)) {
      if (!base[k] && STATION_TO_LINES[k] && Array.isArray(c) && typeof c[0] === 'number' && typeof c[1] === 'number') {
        base[k] = { lat: c[0], lon: c[1] };
      }
    }
    _builtInStationGeoBase = base;
  }
  if (!odptGeo || typeof odptGeo !== 'object') return _builtInStationGeoBase;
  if (_stationGeoMapCache.has(odptGeo)) return _stationGeoMapCache.get(odptGeo);
  const keys = Object.keys(odptGeo);
  if (keys.length === 0) return _builtInStationGeoBase;
  const map = { ..._builtInStationGeoBase };
  for (const k of keys) {
    const c = odptGeo[k];
    if (c && typeof c.lat === 'number' && typeof c.lon === 'number') map[k] = { lat: c.lat, lon: c.lon };
  }
  _stationGeoMapCache.set(odptGeo, map);
  return map;
}

// 駅名 → 乗り入れ路線名（ja）。識別子付きキー（赤坂（富士急行線）など）は
// 括弧内の路線名をそのまま使う（STATION_TO_LINES は基本名キーのため衝突しない）。
export function linesForStation(name) {
  const exact = STATION_TO_LINES[name];
  if (exact && exact.length) return exact.map((e) => e.line);
  const m = String(name).match(/[（(]([^）)]+)[）)]$/);
  if (m) return [m[1]];
  return [];
}

// 半径内を距離昇順で最大 limit 件（geo エントリの付加フィールドもそのまま持たせる）
export function rankNearby(lat, lon, geoMap, radiusM, limit) {
  const out = [];
  const dLat = radiusM / 111_320;
  const dLon = radiusM / (111_320 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  const minLat = lat - dLat, maxLat = lat + dLat;
  const minLon = lon - dLon, maxLon = lon + dLon;
  for (const [name, c] of Object.entries(geoMap)) {
    if (c.lat < minLat || c.lat > maxLat || c.lon < minLon || c.lon > maxLon) continue;
    const d = haversineM(lat, lon, c.lat, c.lon);
    if (d <= radiusM) out.push({ name, ...c, distance_m: Math.round(d) });
  }
  out.sort((a, b) => a.distance_m - b.distance_m);
  return out.slice(0, limit);
}

export const walkMinutes = (distanceM) => Math.max(1, Math.round(distanceM / WALK_M_PER_MIN));

// 距離のローカライズ表記（1km 以上は km 併記）
export function fmtDistance(m, lang) {
  if (m >= 1000) {
    const km = m / 1000;
    const s = km >= 10 ? km.toFixed(0) : (Number.isInteger(km) ? km.toFixed(0) : km.toFixed(1));
    return lang === 'en' ? `approx. ${s} km` : lang === 'zh' ? `约${s}公里` : `約${s}km`;
  }
  return lang === 'en' ? `approx. ${m} m` : lang === 'zh' ? `约${m}米` : `約${m}m`;
}

export function fmtWalk(m, lang) {
  const min = walkMinutes(m);
  return lang === 'en' ? `about ${min} min walk` : lang === 'zh' ? `步行约${min}分钟` : `徒歩約${min}分`;
}

// 半径の表記用（要約行・拡大注記）
export function fmtRadius(m, lang) {
  if (m >= 1000) {
    const km = Number.isInteger(m / 1000) ? `${m / 1000}` : `${(m / 1000).toFixed(1)}`;
    return lang === 'en' ? `${km} km` : lang === 'zh' ? `${km}公里` : `${km}km`;
  }
  return lang === 'en' ? `${m} m` : lang === 'zh' ? `${m}米` : `${m}m`;
}

// Google Maps リンク（既存ツールと同じ api=1 search 形式。名称＋実座標で確実にピン留め）
export function mapsUrl(jaName, kind, lat, lon) {
  let label;
  if (kind === 'station') {
    label = /[（(]/.test(jaName) || jaName.endsWith('駅') ? jaName : `${jaName}駅`;
  } else if (kind === 'busstop') {
    label = `${jaName} バス停`;
  } else if (kind === 'bike') {
    label = `${jaName} シェアサイクル`;
  } else if (kind === 'water_bus') {
    label = `${jaName} 水上バス乗り場`;
  } else {
    label = `${jaName} フェリー乗り場`;
  }
  const rLat = roundCoord(lat, 5);
  const rLon = roundCoord(lon, 5);
  const query = `${label} @${rLat},${rLon}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

// 東京クルーズ（水上バス）の乗り場名。ferry.mjs の wbPorts（6港）と同一セット。
// GTFS の stop には事業者ラベルが無いため、港名で水上バス/フェリーを分類する。
export const WATER_BUS_PORT_NAMES = new Set(['浅草', '浜離宮', '日の出桟橋', 'お台場海浜公園', '豊洲', '竹芝']);

// シェアサイクル事業者の表示ラベル（GBFS network ID → 3言語）
export const BIKE_NETWORK_LABELS = {
  'docomo-cycle-tokyo': { ja: 'docomoバイクシェア', en: 'docomo bike share', zh: 'docomo共享单车' },
  'hellocycling': { ja: 'HELLO CYCLING', en: 'HELLO CYCLING', zh: 'HELLO CYCLING' }
};

// 貸出可能なシェアサイクルポートを半径内で距離昇順に（findNearestBikeStations と同じ判定:
// is_renting かつ num_bikes_available > 0 のポートだけを表示する）
export function rankBikePorts(lat, lon, bikeData, radiusM, limit) {
  const out = [];
  const statuses = (bikeData && bikeData.statuses) || {};
  const dLat = radiusM / 111_320;
  const dLon = radiusM / (111_320 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  const minLat = lat - dLat, maxLat = lat + dLat;
  const minLon = lon - dLon, maxLon = lon + dLon;
  for (const s of (bikeData && bikeData.stations) || []) {
    if (typeof s.lat !== 'number' || typeof s.lon !== 'number') continue;
    if (s.lat < minLat || s.lat > maxLat || s.lon < minLon || s.lon > maxLon) continue;
    // ネットワーク名前空間キーを優先し、注入テスト等の従来フラットキーにも対応
    const st = statuses[`${s.network}:${s.station_id}`] || statuses[s.station_id];
    if (!st || !st.is_renting || !(st.num_bikes_available > 0)) continue;
    const d = haversineM(lat, lon, s.lat, s.lon);
    if (d <= radiusM) {
      const name = typeof s.name === 'string' ? s.name : (s.name?.ja || s.name?.[0]?.text || '?');
      out.push({
        name, network: s.network, lat: s.lat, lon: s.lon, distance_m: Math.round(d),
        bikes_available: st.num_bikes_available, docks_available: st.num_docks_available
      });
    }
  }
  out.sort((a, b) => a.distance_m - b.distance_m);
  return out.slice(0, limit);
}

// 座標を持つ港を水上バス（東京クルーズ）とフェリー（東海汽船ほか）に分けて半径内で距離昇順に。
// ハードコード代替港（stop_lat/lon = '0'）は座標が無いため除外する。
export function rankFerryPorts(lat, lon, stops, radiusM, limit) {
  const out = [];
  for (const s of stops || []) {
    const plat = parseFloat(s.stop_lat), plon = parseFloat(s.stop_lon);
    if (!Number.isFinite(plat) || !Number.isFinite(plon) || (plat === 0 && plon === 0)) continue;
    const d = haversineM(lat, lon, plat, plon);
    if (d <= radiusM) {
      out.push({
        name: s.stop_name,
        kind: WATER_BUS_PORT_NAMES.has(s.stop_name) ? 'water_bus' : 'ferry',
        lat: plat, lon: plon, distance_m: Math.round(d)
      });
    }
  }
  out.sort((a, b) => a.distance_m - b.distance_m);
  return out.slice(0, limit);
}

// 港の座標を持つか（rankFerryPorts と同一の判定）
export function portHasCoords(s) {
  const plat = parseFloat(s.stop_lat), plon = parseFloat(s.stop_lon);
  return Number.isFinite(plat) && Number.isFinite(plon) && !(plat === 0 && plon === 0);
}

// バス停の表示名（en は ODPT 公式英語名 → 読みの自前ローマ字化 → 日本語のまま、の順）
export function busStopDisplayName(entry, lang) {
  if (lang === 'en') {
    if (entry.titleEn) return asciiFold(entry.titleEn);
    if (entry.kana) {
      const romaji = titleCase(simplify(kanaToRomaji(entry.kana), { ouAtEndOnly: true }));
      if (romaji && /^[A-Za-z]/.test(romaji)) return romaji;
    }
  }
  return entry.name;
}

// 事業者ラベル（BUS_OPERATORS の3言語ラベル）
export function operatorLabel(opId, lang) {
  const o = BUS_OPERATORS.find((x) => x.id === opId);
  if (!o) return opId || '';
  return lang === 'en' ? o.labelEn : lang === 'zh' ? o.labelZh : o.label;
}

/**
 * 最寄り駅・バス停検索（#121）。
 * 入力: lat / lon（必須）・type（station|busstop|bike|ferry|all・既定 all）・radius_m（既定 1000）
 *       limit（種別ごとの最大件数・既定 5）・language（ja/en/zh・既定は自動＝座標のみなら ja）。
 * 出力: 構造化 JSON（status SUCCESS / NO_DATA / ERROR）＋携帯向け整形テキスト（displayText）。
 * ctx._busStopGeo / ctx._stationGeo / ctx._bikeShareData / ctx._ferryStops は
 * テスト用のデータ注入フック（本番は各ハンドラのキャッシュ付き fetcher を使う）。
 */

const DATA_UNAVAILABLE_KINDS = {
  busstop: {
    ja: 'バス停情報は現在取得できません（データ提供元の通信障害）。しばらく待ってから再試行してください。',
    en: 'Bus stop data is currently unavailable (upstream outage). Please retry later.',
    zh: '公交站数据当前无法获取（上游故障）。请稍后重试。'
  },
  bike: {
    ja: 'シェアサイクル情報は現在取得できません（GBFS通信障害）。しばらく待ってから再試行してください。',
    en: 'Bike share data is currently unavailable (GBFS outage). Please retry later.',
    zh: '共享单车数据当前无法获取（GBFS 故障）。请稍后重试。'
  },
  ferry: {
    ja: '水上バス・フェリー港の座標は現在取得できません（GTFS取得不可）。しばらく待ってから再試行してください。',
    en: 'Water bus / ferry port coordinates are currently unavailable (GTFS outage). Please retry later.',
    zh: '水上巴士/轮渡港口坐标当前无法获取（GTFS 故障）。请稍后重试。'
  }
};
export function dataSourceUnavailableError(kind, lang) {
  const k = DATA_UNAVAILABLE_KINDS[kind] || DATA_UNAVAILABLE_KINDS.busstop;
  return buildErrorResponse('DATA_UNAVAILABLE', k[lang] || k.ja, {
    userLang: lang,
    msgLocale: { ja: k.ja, en: k.en, zh: k.zh }
  });
}
