/**
 * 非 ODPT 事業者の公表距離制普通運賃表（概算フォールバック用）および
 * 事業者別区間グルーピング・乗継割引計算ヘルパー。
 *
 * 依存方向: data/fare-tables → data/railway-lines / data/station-coords-extra / data/misc / lib/geo
 */
import { STATION_COORDS } from './railway-lines.mjs';
import { STATION_COORDS_EXTRA } from './station-coords-extra.mjs';
import { lineToOperatorId } from './misc.mjs';
import { haversineM } from '../lib/geo.mjs';

// 距離帯運賃テーブル: [maxKm, adultTicket, adultIc]
// 小児運賃は原則半額（きっぷは10円単位切り上げ、ICは1円単位切り捨て）。
const DISTANCE_FARE_TABLES = {
  // JR東日本（東京電車特定区間ベース）
  'JR-East': [
    [3, 150, 146], [6, 170, 167], [10, 180, 178], [15, 230, 230],
    [20, 320, 318], [25, 410, 406], [30, 490, 483], [35, 580, 571],
    [40, 660, 659], [45, 740, 736], [50, 820, 813], [60, 950, 945],
    [70, 1110, 1100], [80, 1280, 1275], [90, 1450, 1450], [100, 1620, 1615],
  ],
  Tokyu: [
    [3, 140, 140], [7, 180, 178], [11, 220, 220], [15, 250, 251],
    [20, 280, 283], [25, 320, 314], [30, 350, 346], [35, 380, 377],
  ],
  Odakyu: [
    [3, 140, 136], [6, 170, 167], [9, 200, 199], [13, 230, 230],
    [17, 260, 261], [21, 290, 293], [26, 330, 324], [31, 360, 356],
    [36, 390, 387], [41, 430, 429], [46, 470, 471], [51, 520, 513],
    [57, 570, 565], [63, 610, 607], [69, 660, 659], [76, 720, 712],
    [83, 780, 775],
  ],
  Keio: [
    [4, 140, 140], [6, 160, 157], [9, 180, 178], [12, 220, 220],
    [15, 250, 249], [19, 280, 279], [23, 310, 309], [28, 340, 339],
    [33, 370, 369], [38, 400, 399], [44, 430, 429], [50, 460, 459],
  ],
  Seibu: [
    [4, 150, 147], [8, 180, 178], [12, 210, 210], [16, 250, 242],
    [20, 280, 272], [24, 310, 304], [28, 350, 346], [32, 380, 377],
    [36, 420, 419], [40, 450, 450], [44, 480, 481], [48, 510, 513],
    [52, 550, 544], [56, 580, 576], [60, 620, 618],
  ],
  Tobu: [
    [4, 150, 147], [7, 170, 168], [10, 200, 199], [15, 260, 252],
    [20, 320, 315], [25, 370, 367], [30, 420, 419], [35, 480, 472],
    [40, 530, 524], [45, 600, 597], [50, 660, 660], [60, 730, 723],
    [70, 820, 817], [80, 900, 891], [90, 980, 975],
  ],
  Keikyu: [
    [3, 150, 150], [6, 180, 176], [10, 220, 212], [15, 280, 273],
    [20, 340, 332], [25, 400, 393], [30, 470, 464], [35, 540, 534],
    [40, 610, 606], [45, 680, 677], [50, 750, 748], [60, 850, 849],
  ],
  Keisei: [
    [3, 150, 147], [5, 160, 157], [10, 200, 199], [15, 270, 262],
    [20, 330, 325], [25, 390, 387], [30, 460, 451], [35, 520, 513],
    [40, 580, 576], [45, 650, 649], [50, 720, 713], [60, 820, 817],
    [70, 950, 943],
  ],
  Sotetsu: [
    [3, 160, 157], [6, 190, 189], [10, 220, 219], [15, 260, 261],
    [20, 300, 293], [25, 340, 335],
  ],
  TokyoMonorail: [
    [3, 170, 167], [6, 210, 209], [9, 280, 272], [12, 350, 345],
    [15, 420, 418], [18, 520, 519],
  ],
  Minatomirai: [
    [2, 190, 190], [4, 220, 220], [5, 230, 230],
  ],
  DisneyResortLine: [
    [999, 300, 300],
  ],
};

// 駅座標ルックアップ（STATION_COORDS 優先、不足分は STATION_COORDS_EXTRA）
const FARE_COORD_LOOKUP = {};
for (const [k, v] of Object.entries(STATION_COORDS)) {
  if (v && typeof v.lat === 'number' && typeof v.lon === 'number') {
    FARE_COORD_LOOKUP[k] = { lat: v.lat, lon: v.lon };
  }
}
for (const [k, v] of Object.entries(STATION_COORDS_EXTRA)) {
  if (!FARE_COORD_LOOKUP[k] && Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'number') {
    FARE_COORD_LOOKUP[k] = { lat: v[0], lon: v[1] };
  }
}

function getCoord(stationName) {
  if (!stationName) return null;
  if (FARE_COORD_LOOKUP[stationName]) return FARE_COORD_LOOKUP[stationName];
  const base = String(stationName).replace(/[（(][^）)]+[）)]$/, '').trim();
  return FARE_COORD_LOOKUP[base] || null;
}

const TOEI_SUBWAY_LINES = new Set(['都営浅草線', '都営三田線', '都営新宿線', '都営大江戸線']);

function childTicketFare(adultTicket) {
  return Math.ceil((adultTicket / 2) / 10) * 10;
}

function childIcFare(adultIc) {
  return Math.floor(adultIc / 2);
}

/**
 * 経路セグメント列から徒歩連絡を除き、連続する同一事業者の区間を 1 leg にまとめる。
 */
export function groupRouteByOperator(segments) {
  const legs = [];
  for (const seg of (Array.isArray(segments) ? segments : [])) {
    if (!seg || seg.walk || !seg.line) continue;
    const operator = lineToOperatorId(seg.line);
    const segStations = Array.isArray(seg.stations) && seg.stations.length >= 2
      ? seg.stations
      : [seg.from, seg.to].filter(Boolean);
    const prev = legs[legs.length - 1];
    if (prev && operator && prev.operator === operator) {
      if (!prev.lines.includes(seg.line)) prev.lines.push(seg.line);
      prev.to = seg.to;
      const tail = segStations[0] === prev.stations[prev.stations.length - 1]
        ? segStations.slice(1)
        : segStations;
      prev.stations.push(...tail);
    } else {
      legs.push({
        operator: operator || 'Unknown',
        lines: [seg.line],
        from: seg.from,
        to: seg.to,
        stations: [...segStations],
      });
    }
  }
  return legs;
}

/**
 * 駅列の隣接直線距離和 × 1.15（軌道係数）で区間距離（km）を概算する。
 * 座標欠損区間は 1.2 km/駅 を仮定する。
 */
export function estimateLegDistanceKm(stations) {
  if (!Array.isArray(stations) || stations.length < 2) return 0;
  let km = 0;
  for (let i = 0; i < stations.length - 1; i++) {
    const a = getCoord(stations[i]);
    const b = getCoord(stations[i + 1]);
    if (a && b) {
      km += (haversineM(a.lat, a.lon, b.lat, b.lon) / 1000) * 1.15;
    } else {
      km += 1.2;
    }
  }
  return Math.round(km * 10) / 10;
}

/**
 * 公表距離制普通運賃表から指定事業者区間の概算運賃を算出する。
 * 収録外の事業者や表の距離上限を超える場合は null を返す。
 */
export function estimateOperatorLegFare(operatorId, lineName, stations) {
  if (!operatorId) return null;
  if (operatorId === 'Tokyu' && lineName === '東急世田谷線') {
    return {
      ticket: 160,
      ic: 157,
      child_ticket: childTicketFare(160),
      child_ic: childIcFare(157),
      estimated_km: estimateLegDistanceKm(stations),
      flat_fare: true,
    };
  }
  const table = DISTANCE_FARE_TABLES[operatorId];
  if (!table) return null;
  const distKm = Math.max(0.5, estimateLegDistanceKm(stations));
  if (operatorId === 'DisneyResortLine') {
    return {
      ticket: 300,
      ic: 300,
      child_ticket: 150,
      child_ic: 150,
      estimated_km: distKm,
      flat_fare: true,
    };
  }
  const row = table.find(([maxKm]) => distKm <= maxKm);
  if (!row) return null;
  const [, ticket, ic] = row;
  return {
    ticket,
    ic,
    child_ticket: childTicketFare(ticket),
    child_ic: childIcFare(ic),
    estimated_km: distKm,
  };
}

/**
 * 隣接 leg 間の公式乗継割引を計算する（東京メトロ ⇔ 都営地下鉄4線: 大人 -70円 / 小児 -40円）。
 * 都電荒川線・日暮里舎人ライナーは割引対象外。
 */
export function computeTransferDiscounts(legs) {
  let adult = 0;
  let child = 0;
  const details = [];
  if (!Array.isArray(legs) || legs.length < 2) {
    return { adult: 0, child: 0, details };
  }
  const isToeiSubway = (leg) => leg?.operator === 'Toei' && (leg.lines || []).some((l) => TOEI_SUBWAY_LINES.has(l));
  for (let i = 0; i < legs.length - 1; i++) {
    const a = legs[i];
    const b = legs[i + 1];
    const metroToToei = a.operator === 'TokyoMetro' && isToeiSubway(b);
    const toeiToMetro = isToeiSubway(a) && b.operator === 'TokyoMetro';
    if (metroToToei || toeiToMetro) {
      adult += 70;
      child += 40;
      details.push({
        type: 'metro_toei_transfer_discount',
        adult: 70,
        child: 40,
        between: [a.operator, b.operator],
      });
    }
  }
  return { adult, child, details };
}
