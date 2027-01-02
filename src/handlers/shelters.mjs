/**
 * 指定緊急避難場所・指定避難所 横断検索ハンドラ（find_nearby_shelters）
 *
 * - 国土地理院「指定緊急避難場所・指定避難所データ」（2026-11-14 取得・9 都県オフライン収録）を
 *   遅延ロード＋空間グリッド索引で即時検索する（外部通信なし・完全オフライン動作）。
 * - 災害対策基本法第49条の4（指定緊急避難場所）と同第49条の7（指定避難所）を明確に分離して返す。
 * - プライバシー保護: 入力緯度経度（lat/lon）はレスポンス JSON・Markdown 本文・地図リンクへ生露出しない。
 *
 * 依存方向: handlers/shelters → advice / data / lib / route-graph（一方向）
 */
import { STATION_COORDS } from '../data/railway-lines.mjs';
import { STATION_COORDS_EXTRA } from '../data/station-coords-extra.mjs';
import {
  EVACUATION_DATASET_META,
  HAZARD_LABELS,
  findNearestMunicipalityFromSnapshot,
  getMunicipalityEmergencyCoverage,
  getMunicipalityLabelFromSnapshot,
  isWithinEvacuationCoverage,
  searchOfflineEmergencySites,
  searchOfflineDesignatedShelters,
} from '../data/evacuation-shelters.mjs';
import { GSI_MUNICIPALITY_LABELS } from '../data/misc.mjs';
import { buildOfficialLinks } from '../data/official-links.mjs';
import { buildDisasterPresentation, getGsiMunicipalityCode } from '../advice/earthquake.mjs';
import {
  SHELTER_WALK_M_PER_MIN,
  estimateWalkMinutes,
  calculateBearingDeg,
  bearingToCompass8,
  googleMapsPinUrl,
  osmPinUrl,
  buildShelterMapFeatures,
} from '../lib/geo.mjs';
import { jsonResponse, buildErrorResponse, isAbortError, cancelledResponse } from '../lib/common.mjs';
import { resolveLang, toJapaneseStationName } from '../lib/lang.mjs';
import { resolveStation, resolveLandmark } from './route-graph.mjs';

// 統合座標辞書（STATION_COORDS 優先、不足分を STATION_COORDS_EXTRA で補完）
const COORD_LOOKUP = {};
for (const [k, v] of Object.entries(STATION_COORDS)) {
  COORD_LOOKUP[k] = Array.isArray(v) ? { lat: v[0], lon: v[1] } : v;
}
for (const [k, v] of Object.entries(STATION_COORDS_EXTRA)) {
  if (COORD_LOOKUP[k]) continue;
  COORD_LOOKUP[k] = Array.isArray(v) ? { lat: v[0], lon: v[1] } : v;
}
if (!COORD_LOOKUP['羽田空港'] && COORD_LOOKUP['羽田空港第1・第2ターミナル']) {
  COORD_LOOKUP['羽田空港'] = COORD_LOOKUP['羽田空港第1・第2ターミナル'];
}
if (!COORD_LOOKUP['東京・竹芝'] && COORD_LOOKUP['竹芝']) {
  COORD_LOOKUP['東京・竹芝'] = COORD_LOOKUP['竹芝'];
}
if (!COORD_LOOKUP['横浜・大さん橋'] && COORD_LOOKUP['横浜']) {
  COORD_LOOKUP['横浜・大さん橋'] = COORD_LOOKUP['横浜'];
}

export const VALID_HAZARD_TYPES = [
  'earthquake',
  'tsunami',
  'flood',
  'storm_surge',
  'fire',
  'inland_flood',
  'landslide',
  'volcanic',
  'all',
];

export const VALID_SHELTER_TYPES = ['emergency', 'designated', 'both'];

const DEFAULT_RADIUS_M = 3000;
const MIN_RADIUS_M = 100;
const MAX_RADIUS_M = 20000;
const DEFAULT_LIMIT = 5;
const MIN_LIMIT = 1;
const MAX_LIMIT = 20;
const FAR_EMERGENCY_NOTICE_THRESHOLD_M = 1000;

const DESIGNATION_LABELS = {
  general: { ja: '一般避難所', en: 'General shelter', zh: '一般避难所' },
  welfare: { ja: '福祉避難所', en: 'Welfare shelter', zh: '福利避难所' },
  general_and_welfare: { ja: '一般・福祉避難所', en: 'General & welfare shelter', zh: '一般及福利避难所' },
};

function normalizeLang(lang) {
  return (lang === 'en' || lang === 'zh') ? lang : 'ja';
}

function clampInt(val, fallback, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function parseCoord(v) {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return NaN;
  return Number(v);
}

function buildRadiusSteps(baseRadius) {
  const base = clampInt(baseRadius, DEFAULT_RADIUS_M, MIN_RADIUS_M, MAX_RADIUS_M);
  const steps = [base];
  for (const r of [5000, 10000, 20000]) {
    if (r > base) steps.push(r);
  }
  return steps;
}

function resolveLocationInput(rawLocation) {
  const raw = String(rawLocation || '').trim();
  if (!raw) return null;

  // 1. 直接座標辞書ヒット
  if (COORD_LOOKUP[raw]) {
    return { name: raw, lat: COORD_LOOKUP[raw].lat, lon: COORD_LOOKUP[raw].lon, matched_by: 'direct' };
  }

  // 2. ランドマーク解決（最寄り駅座標へ変換）
  const lm = resolveLandmark(raw);
  if (lm?.station && COORD_LOOKUP[lm.station]) {
    return {
      name: lm.station,
      input_label: raw,
      lat: COORD_LOOKUP[lm.station].lat,
      lon: COORD_LOOKUP[lm.station].lon,
      matched_by: 'landmark',
    };
  }

  // 3. 日本語変換・末尾「駅/站/station」除去で直接試行
  const ja = toJapaneseStationName(raw);
  const candidates = [
    ja,
    ja.replace(/(?:駅|站|\s*station)$/iu, '').trim(),
    raw.replace(/(?:駅|站|\s*station)$/iu, '').trim(),
  ];
  for (const c of candidates) {
    if (c && COORD_LOOKUP[c]) {
      return { name: c, lat: COORD_LOOKUP[c].lat, lon: COORD_LOOKUP[c].lon, matched_by: 'normalized' };
    }
  }

  // 4. 駅名解決関数（多言語・かな・表記揺れ対応）
  const sr = resolveStation(raw);
  if (sr?.station && !sr.ambiguous && COORD_LOOKUP[sr.station]) {
    return {
      name: sr.station,
      lat: COORD_LOOKUP[sr.station].lat,
      lon: COORD_LOOKUP[sr.station].lon,
      matched_by: 'station',
    };
  }

  return null;
}

function buildOpeningStatusNote(lang) {
  const L = normalizeLang(lang);
  if (L === 'en') return 'opening_status: "unknown" means real-time opening and capacity status cannot be confirmed here. Always verify opening status on official municipal pages.';
  if (L === 'zh') return 'opening_status: "unknown" 表示当前无法确认实时开放与拥挤状态。请务必通过地方政府官方页面确认开放情况。';
  return 'opening_status: "unknown" はリアルタイムの開設・満空状況を確認できていないことを示します。開設状況は自治体の公式情報で必ず確認してください。';
}

function buildWalkEstimateNote(lang) {
  const L = normalizeLang(lang);
  if (L === 'en') return `Estimated at ${SHELTER_WALK_M_PER_MIN} m/min using straight-line distance. Actual walking time may be longer due to signals, detours, crowds, debris, weather, or personal pace.`;
  if (L === 'zh') return `步行时间按直线距离每分钟 ${SHELTER_WALK_M_PER_MIN} 米估算。受红绿灯、绕行、拥挤、杂物、天气及个人体力影响，实际用时可能更长。`;
  return `徒歩分数は直線距離を分速${SHELTER_WALK_M_PER_MIN}mで換算した概算です。信号・迂回・混雑・落下物・天候・体力などにより実際はさらに時間がかかります。`;
}

function enrichCandidate(raw, index, { refLat, refLon, accuracyM, lang }) {
  const distM = Number.isFinite(Number(raw.distance_m)) ? Number(raw.distance_m) : null;
  const lat = Number(raw.latitude);
  const lon = Number(raw.longitude);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lon);

  const enriched = {
    ...raw,
    opening_status: 'unknown',
    walk_minutes: distM !== null ? estimateWalkMinutes(distM) : null,
    display_order: index + 1,
  };

  // 測位誤差内・極近接（10m 未満）時は誤誘導防止のため方位ラベルを省略
  const acc = (accuracyM !== null && accuracyM !== undefined && accuracyM !== '') ? Number(accuracyM) : null;
  const withinAccuracy = acc !== null && Number.isFinite(acc) && distM !== null && distM <= acc;
  if (hasCoords && distM !== null && distM >= 10 && !withinAccuracy) {
    const deg = calculateBearingDeg(refLat, refLon, lat, lon);
    const compass = bearingToCompass8(deg, lang);
    if (compass) {
      enriched.bearing = compass.label;
      enriched.bearing_code = compass.code;
    }
  }

  // 単点ピンリンク（現在地座標 origin= は絶対に含めない）
  if (hasCoords) {
    const gUrl = googleMapsPinUrl(lat, lon);
    const oUrl = osmPinUrl(lat, lon);
    if (gUrl) enriched.map_url = gUrl;
    if (oUrl) enriched.osm_map_url = oUrl;
  }

  return enriched;
}

function buildLowConfidenceMuniNote(distanceM, lang) {
  const L = normalizeLang(lang);
  if (L === 'en') {
    return `Municipality was estimated from the nearest registered facility (approx. ${distanceM} m away), so confidence is low. Official links are kept at the prefectural and national level; confirm your actual municipality directly.`;
  }
  if (L === 'zh') {
    return `自治体信息系根据最近的登记设施（直线约 ${distanceM} 米）推测，确信度较低。官方链接仅提供都道府县与国家层级，请直接确认所在自治体。`;
  }
  return `自治体は最寄りの登録施設（直線約${distanceM}m）からの推定であり確度が低いため、公式リンクは都道府県・国レベルに留めています。実際の所在自治体をご確認ください。`;
}

function buildEmergencyCoverageNotice({ nearestMuni, muniCov, hazardType, nearestEmgDist, nearestDesDist, topCandidateMuniCode, lang }) {
  const L = normalizeLang(lang);
  let reason = null;
  if (muniCov && !muniCov.has_any_emergency_sites) {
    reason = 'municipality_no_emergency_sites';
  } else if (muniCov && hazardType !== 'all' && !muniCov.has_hazard_sites) {
    reason = 'municipality_no_hazard_registration';
  } else if (nearestEmgDist === null || nearestEmgDist > FAR_EMERGENCY_NOTICE_THRESHOLD_M) {
    reason = 'nearest_candidate_far';
  }
  if (!reason) return undefined;

  const muniCode = nearestMuni?.municipality_code || '';
  const muniLabel = nearestMuni?.municipality || muniCode;
  const hLabelJa = HAZARD_LABELS[hazardType]?.ja || hazardType;
  const hLabelEn = HAZARD_LABELS[hazardType]?.en || hazardType;
  const hLabelZh = HAZARD_LABELS[hazardType]?.zh || hazardType;
  const emgWalkMin = nearestEmgDist !== null ? estimateWalkMinutes(nearestEmgDist) : null;

  let message = '';
  if (reason === 'municipality_no_emergency_sites') {
    if (L === 'en') {
      message = `No designated emergency evacuation sites are registered in the offline dataset for this municipality (JIS code ${muniCode}); nearby candidates from neighboring municipalities are shown instead. Check official municipal information (such as wide-area evacuation sites) for actual evacuation destinations.`;
    } else if (L === 'zh') {
      message = `${muniLabel}在离线收录数据中未登记指定紧急避难场所，因此显示邻近自治体的候选地点。实际避难去处（广域避难场所等）请确认当地政府官方信息。`;
    } else {
      message = `${muniLabel}には収録データ上に指定緊急避難場所の登録がないため、近隣自治体の候補を表示しています。実際の避難先（広域避難場所等）は自治体公式情報をご確認ください。`;
    }
  } else if (reason === 'municipality_no_hazard_registration') {
    if (L === 'en') {
      message = `No designated emergency evacuation sites flagged for ${hLabelEn} are registered in the offline dataset for this municipality (JIS code ${muniCode}); nearby candidates from neighboring municipalities are shown instead. Check official municipal information (such as wide-area evacuation sites) for actual evacuation destinations.`;
    } else if (L === 'zh') {
      message = `${muniLabel}在离线收录数据中未登记适用于${hLabelZh}的指定紧急避难场所，因此显示邻近自治体的候选地点。实际避难去处（广域避难场所等）请确认当地政府官方信息。`;
    } else {
      message = `${muniLabel}には収録データ上に${hLabelJa}対応の指定緊急避難場所の登録がないため、近隣自治体の候補を表示しています。実際の避難先（広域避難場所等）は自治体公式情報をご確認ください。`;
    }
  } else if (nearestEmgDist === null) {
    if (L === 'en') {
      message = 'No matching designated emergency evacuation sites were found in the offline dataset within the search radius. Check official municipal information and on-site signs as well.';
    } else if (L === 'zh') {
      message = '搜索半径内的离线收录数据中未找到符合条件的指定紧急避难场所。请同时确认当地政府官方信息及现场指示。';
    } else {
      message = '検索範囲内の収録データに該当する指定緊急避難場所が見つかりませんでした。自治体公式情報や現場の案内もご確認ください。';
    }
  } else {
    if (L === 'en') {
      message = `The nearest listed designated emergency evacuation site is approx. ${nearestEmgDist} m away (~${emgWalkMin} min walk). Nearby sites may not appear depending on municipal registration coverage; check official municipal information and on-site signs as well.`;
    } else if (L === 'zh') {
      message = `最近的指定紧急避难场所候选相距直线约${nearestEmgDist}米（步行约${emgWalkMin}分钟）。受自治体登记范围影响，附近设施可能未收录，请同时确认当地政府官方信息及现场指示。`;
    } else {
      message = `最寄りの指定緊急避難場所候補が直線約${nearestEmgDist}m（徒歩約${emgWalkMin}分）離れています。収録データの未掲載や自治体ごとの登録方針により近くに表示されない場合があるため、自治体公式情報や現場の案内もご確認ください。`;
    }
  }

  let designatedDistanceNote = null;
  if (nearestDesDist !== null && (nearestEmgDist === null || nearestDesDist < nearestEmgDist)) {
    const desWalkMin = estimateWalkMinutes(nearestDesDist);
    if (L === 'en') {
      designatedDistanceNote = `Note: A Designated Shelter (for temporary stay after a disaster) is listed approx. ${nearestDesDist} m away (~${desWalkMin} min walk); note that its legal role differs from a Designated Emergency Evacuation Site.`;
    } else if (L === 'zh') {
      designatedDistanceNote = `※ 另一方面，灾后一定期间暂住用的“指定避难所”在直线约${nearestDesDist}米（步行约${desWalkMin}分钟）处有候选（与紧急避险用的指定紧急避难场所法定区分不同）。`;
    } else {
      designatedDistanceNote = `※ 一方で、一定期間滞在用の「指定避難所」は直線約${nearestDesDist}m（徒歩約${desWalkMin}分）に候補があります（緊急退避用の指定緊急避難場所とは法的区分が異なります）。`;
    }
  }

  return {
    reason,
    municipality_code: muniCode || null,
    municipality: muniLabel || null,
    municipality_total_emergency_sites: muniCov ? muniCov.total_sites : null,
    municipality_hazard_sites: muniCov ? muniCov.hazard_sites : null,
    hazard_type: hazardType,
    nearest_emergency_distance_m: nearestEmgDist,
    nearest_designated_distance_m: nearestDesDist,
    showing_neighboring_municipalities: Boolean(muniCode && topCandidateMuniCode && topCandidateMuniCode !== muniCode),
    message,
    ...(designatedDistanceNote ? { designated_distance_note: designatedDistanceNote } : {}),
  };
}

function buildDisplayText(payload, lang) {
  const L = normalizeLang(lang);
  const lines = [];
  const add = (s) => { if (s !== undefined && s !== null && String(s).trim() !== '') lines.push(String(s).trim()); };

  const targetText = payload.query_location
    ? payload.query_location
    : (L === 'en' ? 'provided coordinates' : L === 'zh' ? '所提供坐标' : '指定地点');

  if (L === 'en') {
    add(`Shelter candidates near ${targetText} (snapshot date: ${payload.as_of})`);
    add('Note: Records are offline GSI municipal registration data; always confirm the latest official status and opening status with the relevant municipality.');
    add(payload.legal_distinction);
  } else if (L === 'zh') {
    add(`${targetText}附近的避难场所・避难所候选（数据基准日：${payload.as_of}）`);
    add('说明：以上为离线收录的国土地理院市町村登记数据，请务必向当地市町村确认最新官方状态及开放情况。');
    add(payload.legal_distinction);
  } else {
    add(`${targetText}周辺の避難場所・避難所候補（基準日: ${payload.as_of}）`);
    add('注意: オフライン収録の国土地理院市町村登録データです。最新の指定状況・開設状況は必ず当該市町村の公式情報でご確認ください。');
    add(payload.legal_distinction);
  }
  if (payload.nearest_municipality?.confidence === 'low' && payload.nearest_municipality?.note) {
    add(`ℹ️ ${payload.nearest_municipality.note}`);
  }
  lines.push('');

  // 指定緊急避難場所セクション
  const emg = payload.emergency_evacuation_sites;
  if (emg) {
    const hLabel = HAZARD_LABELS[emg.hazard_type]?.[L] || emg.hazard_type;
    if (L === 'en') add(`🏠 Designated Emergency Evacuation Sites (immediate life safety / hazard: ${hLabel})`);
    else if (L === 'zh') add(`🏠 指定紧急避难场所（紧急避险保命・灾害类型：${hLabel}）`);
    else add(`🏠 指定緊急避難場所（命を守る緊急退避・災害種別: ${hLabel}）`);

    if (emg.coverage_notice?.message) {
      add(`ℹ️ ${emg.coverage_notice.message}`);
      if (emg.coverage_notice.designated_distance_note) {
        add(emg.coverage_notice.designated_distance_note);
      }
    }

    if (emg.expanded_radius_m) {
      if (L === 'en') add(`(No matches within ${emg.requested_radius_m} m; expanded search radius to ${emg.expanded_radius_m} m.)`);
      else if (L === 'zh') add(`（${emg.requested_radius_m} 米内无结果，已自动扩大搜索半径至 ${emg.expanded_radius_m} 米。）`);
      else add(`（${emg.requested_radius_m}m 以内に該当なしのため ${emg.expanded_radius_m}m へ自動拡大）`);
    }

    if (emg.candidates.length === 0) {
      if (L === 'en') add('No matching designated emergency evacuation sites were found in the offline dataset within the search radius.');
      else if (L === 'zh') add('搜索半径内未找到符合条件的指定紧急避难场所。');
      else add('検索範囲内に該当条件の指定緊急避難場所が見つかりませんでした。');
    } else {
      for (const c of emg.candidates) {
        const d = L === 'en' ? `, approx. ${c.distance_m} m` : L === 'zh' ? `，约${c.distance_m}米` : `・直線約${c.distance_m}m`;
        const w = typeof c.walk_minutes === 'number'
          ? (L === 'en' ? ` (~${c.walk_minutes} min walk)` : L === 'zh' ? `（步行约${c.walk_minutes}分钟）` : `・徒歩約${c.walk_minutes}分`)
          : '';
        const b = c.bearing ? (L === 'en' ? ` [${c.bearing}]` : `・${c.bearing}`) : '';
        const coTag = c.same_address_as_shelter
          ? (L === 'en' ? ' [also designated shelter]' : L === 'zh' ? '［兼指定避难所］' : '［指定避難所併設］')
          : '';
        const openTag = L === 'en' ? ' (opening status: unknown)' : L === 'zh' ? '（开放状态：不明）' : '（開設状況: 不明）';
        const mapTag = c.map_url
          ? (L === 'en' ? ` [Map](${c.map_url})` : L === 'zh' ? ` [地图](${c.map_url})` : ` [地図](${c.map_url})`)
          : '';
        add(`・${c.name}${d}${w}${b}${coTag}${openTag}${mapTag}`);
        if (c.remarks) {
          add(L === 'en' ? `  Note: ${c.remarks}` : L === 'zh' ? `  备注：${c.remarks}` : `  備考: ${c.remarks}`);
        }
      }
    }
    lines.push('');
  }

  // 指定避難所セクション
  const shl = payload.designated_shelters;
  if (shl) {
    const scopeLabel = shl.welfare_only
      ? (L === 'en' ? 'welfare only' : L === 'zh' ? '仅福利避难所' : '福祉避難所のみ')
      : (L === 'en' ? 'general / welfare' : L === 'zh' ? '一般・福利' : '一般・福祉');
    if (L === 'en') add(`🏫 Designated Shelters (temporary stay after a disaster / ${scopeLabel})`);
    else if (L === 'zh') add(`🏫 指定避难所（灾后一定期间暂住・${scopeLabel}）`);
    else add(`🏫 指定避難所（一定期間滞在・${scopeLabel}）`);

    if (shl.expanded_radius_m) {
      if (L === 'en') add(`(No matches within ${shl.requested_radius_m} m; expanded search radius to ${shl.expanded_radius_m} m.)`);
      else if (L === 'zh') add(`（${shl.requested_radius_m} 米内无结果，已自动扩大搜索半径至 ${shl.expanded_radius_m} 米。）`);
      else add(`（${shl.requested_radius_m}m 以内に該当なしのため ${shl.expanded_radius_m}m へ自動拡大）`);
    }

    if (shl.candidates.length === 0) {
      if (L === 'en') add('No matching designated shelters were found in the offline dataset within the search radius.');
      else if (L === 'zh') add('搜索半径内未找到符合条件的指定避难所。');
      else add('検索範囲内に該当条件の指定避難所が見つかりませんでした。');
    } else {
      for (const c of shl.candidates) {
        const typeLbl = DESIGNATION_LABELS[c.shelter_designation_type]?.[L] || c.shelter_designation_type;
        const d = L === 'en' ? `, approx. ${c.distance_m} m` : L === 'zh' ? `，约${c.distance_m}米` : `・直線約${c.distance_m}m`;
        const w = typeof c.walk_minutes === 'number'
          ? (L === 'en' ? ` (~${c.walk_minutes} min walk)` : L === 'zh' ? `（步行约${c.walk_minutes}分钟）` : `・徒歩約${c.walk_minutes}分`)
          : '';
        const b = c.bearing ? (L === 'en' ? ` [${c.bearing}]` : `・${c.bearing}`) : '';
        const openTag = L === 'en' ? ' (opening status: unknown)' : L === 'zh' ? '（开放状态：不明）' : '（開設状況: 不明）';
        const mapTag = c.map_url
          ? (L === 'en' ? ` [Map](${c.map_url})` : L === 'zh' ? ` [地图](${c.map_url})` : ` [地図](${c.map_url})`)
          : '';
        add(`・${c.name} [${typeLbl}]${d}${w}${b}${openTag}${mapTag}`);
        if (c.target_recipients) {
          add(L === 'en' ? `  Target recipients: ${c.target_recipients}` : L === 'zh' ? `  接收对象：${c.target_recipients}` : `  受入対象者: ${c.target_recipients}`);
        }
        if (c.remarks) {
          add(L === 'en' ? `  Note: ${c.remarks}` : L === 'zh' ? `  备注：${c.remarks}` : `  備考: ${c.remarks}`);
        }
      }
    }
    lines.push('');
  }

  add(payload.walk_estimate_note);
  lines.push('');

  if (Array.isArray(payload.official_links) && payload.official_links.length > 0) {
    add(L === 'en' ? 'Official information (verify live status here):'
      : L === 'zh' ? '官方信息（请在此确认最新状态）：'
      : '公式情報（最新状況・開設状況の確認先）:');
    for (const link of payload.official_links.slice(0, 4)) {
      if (link?.label && link?.url) add(`・[${link.label}](${link.url})`);
    }
    lines.push('');
  }

  add(payload.source);
  for (const n of (payload.gsi_notices || [])) {
    add(n);
  }
  return lines.join('\n');
}

/**
 * 周辺の指定緊急避難場所・指定避難所を検索する MCP ツールハンドラ。
 */
export async function findNearbyShelters(args = {}, ctx = {}) {
  const signal = ctx?.signal || null;
  const L = normalizeLang(resolveLang(args) || 'ja');
  if (isAbortError(null, signal)) return cancelledResponse(L);

  const hasLatInput = args?.lat !== undefined && args?.lat !== null && String(args.lat).trim() !== '';
  const hasLonInput = args?.lon !== undefined && args?.lon !== null && String(args.lon).trim() !== '';
  const hasLocation = typeof args?.location === 'string' && args.location.trim() !== '';

  let refLat = null;
  let refLon = null;
  let queryLocationLabel = null;

  if (hasLatInput || hasLonInput) {
    const lat = parseCoord(args?.lat);
    const lon = parseCoord(args?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return jsonResponse(buildErrorResponse('INVALID_INPUT',
        L === 'en' ? 'Please provide valid numeric lat (-90 to 90) and lon (-180 to 180).'
          : L === 'zh' ? '请提供有效的数值型纬度 lat（-90～90）和经度 lon（-180～180）。'
          : '有効な緯度（lat: -90〜90）と経度（lon: -180〜180）を数値で指定してください。',
        { userLang: L }
      ));
    }
    refLat = lat;
    refLon = lon;
  } else if (hasLocation) {
    const resolved = resolveLocationInput(args.location);
    if (!resolved) {
      return jsonResponse(buildErrorResponse('NOT_FOUND',
        L === 'en' ? `Could not resolve location "${args.location}". Try a major station name, landmark, or provide lat/lon coordinates.`
          : L === 'zh' ? `无法解析地点“${args.location}”。请尝试主要车站名、地标名，或直接提供 lat/lon 坐标。`
          : `地点「${args.location}」の座標を解決できませんでした。駅名・ランドマーク名または緯度経度（lat/lon）で指定してください。`,
        { userLang: L }
      ));
    }
    refLat = resolved.lat;
    refLon = resolved.lon;
    queryLocationLabel = resolved.name;
  } else {
    return jsonResponse(buildErrorResponse('INVALID_INPUT',
      L === 'en' ? 'Please specify either location (station/landmark name) or lat/lon coordinates.'
        : L === 'zh' ? '请指定 location（车站/地标名）或 lat/lon 坐标。'
        : 'location（駅名・ランドマーク名）または lat/lon（緯度経度）のいずれかを指定してください。',
      { userLang: L }
    ));
  }

  const hazardType = VALID_HAZARD_TYPES.includes(args?.hazard_type) ? args.hazard_type : 'earthquake';
  const shelterType = VALID_SHELTER_TYPES.includes(args?.shelter_type) ? args.shelter_type : 'both';
  const welfareOnly = Boolean(args?.welfare_only);
  const requestedRadiusM = clampInt(args?.radius_m, DEFAULT_RADIUS_M, MIN_RADIUS_M, MAX_RADIUS_M);
  const limit = clampInt(args?.limit, DEFAULT_LIMIT, MIN_LIMIT, MAX_LIMIT);
  const accuracyM = args?.accuracy_m;
  const radiusSteps = buildRadiusSteps(requestedRadiusM);

  const effectiveHazardForLinks = hazardType === 'all' ? 'earthquake' : hazardType;

  // 運行圏（9 都県）外チェック
  if (!isWithinEvacuationCoverage(refLat, refLon, MAX_RADIUS_M)) {
    const officialLinks = buildOfficialLinks({
      municipalityCode: null,
      prefectureCode: null,
      hazardType: effectiveHazardForLinks,
      userLang: L,
    });
    const noDataPayload = {
      status: 'NO_DATA',
      detected_language: L,
      reason: 'outside_coverage_area',
      query_location: queryLocationLabel,
      as_of: EVACUATION_DATASET_META.retrieved_date,
      data_freshness: 'snapshot',
      source: EVACUATION_DATASET_META.attribution[L],
      source_url: EVACUATION_DATASET_META.source_url,
      gsi_notices: EVACUATION_DATASET_META.gsi_notices[L],
      legal_distinction: EVACUATION_DATASET_META.legal_distinction[L],
      official_links: officialLinks,
      message: L === 'en'
        ? 'This location is outside the offline coverage area (Ibaraki, Tochigi, Gunma, Saitama, Chiba, Tokyo, Kanagawa, Yamanashi, Shizuoka). Check the GSI Hazard Map Portal and your local municipality.'
        : L === 'zh'
          ? '该地点不在离线收录范围内（茨城・栃木・群马・埼玉・千叶・东京・神奈川・山梨・静冈）。请查阅国土地理院灾害风险地图门户及当地市町村官方信息。'
          : '指定された地点はオフライン収録範囲（茨城・栃木・群馬・埼玉・千葉・東京・神奈川・山梨・静岡）外です。国土地理院ハザードマップポータルおよび当該市町村の公式情報をご確認ください。',
    };
    const outLines = [
      noDataPayload.message,
      '',
      ...(officialLinks.map(l => `・[${l.label}](${l.url})`)),
      '',
      noDataPayload.source,
    ];
    return jsonResponse(noDataPayload, { displayText: outLines.join('\n') });
  }

  // 自治体解決: 駅・港辞書の既知自治体コードを優先し、未登録地点・座標入力では2表比較の最近傍推定を使う
  const dictMuniCode = queryLocationLabel ? getGsiMunicipalityCode(queryLocationLabel) : null;
  let nearestMuni = null;
  if (dictMuniCode && /^\d{5}$/.test(dictMuniCode)) {
    nearestMuni = {
      municipality_code: dictMuniCode,
      prefecture_code: dictMuniCode.slice(0, 2),
      municipality: GSI_MUNICIPALITY_LABELS[dictMuniCode] || getMunicipalityLabelFromSnapshot(dictMuniCode) || dictMuniCode,
      estimated: false,
      confidence: 'exact',
      distance_m: 0,
      basis: 'station_dictionary',
    };
  } else {
    const snapMuni = findNearestMunicipalityFromSnapshot(refLat, refLon, MAX_RADIUS_M);
    if (snapMuni) {
      nearestMuni = {
        municipality_code: snapMuni.municipality_code,
        prefecture_code: snapMuni.prefecture_code,
        municipality: snapMuni.municipality,
        estimated: true,
        confidence: snapMuni.confidence,
        distance_m: snapMuni.distance_m,
        basis: snapMuni.source,
        ...(snapMuni.confidence === 'low' ? { note: buildLowConfidenceMuniNote(snapMuni.distance_m, L) } : {}),
      };
    }
  }

  // 推定確度が低い場合は誤った市区町村ポータルを避け、都道府県・気象庁・国レベルに留める
  const officialLinks = buildOfficialLinks({
    municipalityCode: (nearestMuni && nearestMuni.confidence !== 'low') ? nearestMuni.municipality_code : null,
    prefectureCode: nearestMuni?.prefecture_code || null,
    hazardType: effectiveHazardForLinks,
    userLang: L,
  });

  // 指定避難所の検索（該当する場合）
  let designatedSection = undefined;
  if (shelterType === 'designated' || shelterType === 'both') {
    let rawRes = null;
    let usedRadius = requestedRadiusM;
    for (const r of radiusSteps) {
      usedRadius = r;
      rawRes = searchOfflineDesignatedShelters(refLat, refLon, {
        shelterType: welfareOnly ? 'welfare' : 'all',
        welfareOnly,
        limit,
        maxRadiusM: r,
      });
      if (rawRes.candidates.length > 0) break;
    }
    const candidates = (rawRes?.candidates || []).map((c, i) => enrichCandidate(c, i, {
      refLat, refLon, accuracyM, lang: L,
    }));
    designatedSection = {
      welfare_only: welfareOnly,
      requested_radius_m: requestedRadiusM,
      effective_radius_m: usedRadius,
      ...(usedRadius > requestedRadiusM && candidates.length > 0 ? { expanded_radius_m: usedRadius } : {}),
      candidates,
      map_features: buildShelterMapFeatures(candidates, { hazardType: 'designated_shelter', mock: false }),
    };
  }

  // 指定緊急避難場所の検索（該当する場合）
  let emergencySection = undefined;
  if (shelterType === 'emergency' || shelterType === 'both') {
    let rawRes = null;
    let usedRadius = requestedRadiusM;
    for (const r of radiusSteps) {
      usedRadius = r;
      rawRes = searchOfflineEmergencySites(refLat, refLon, { hazardType, limit, maxRadiusM: r });
      if (rawRes.candidates.length > 0) break;
    }
    const candidates = (rawRes?.candidates || []).map((c, i) => enrichCandidate(c, i, {
      refLat, refLon, accuracyM, lang: L,
    }));

    const muniCov = (nearestMuni && nearestMuni.confidence !== 'low')
      ? getMunicipalityEmergencyCoverage(nearestMuni.municipality_code, hazardType)
      : null;
    const nearestEmgDist = candidates.length > 0 && Number.isFinite(Number(candidates[0].distance_m))
      ? Number(candidates[0].distance_m)
      : null;
    let nearestDesDist = designatedSection?.candidates?.[0]?.distance_m ?? null;
    if (nearestDesDist === null && shelterType === 'emergency') {
      const auxDes = searchOfflineDesignatedShelters(refLat, refLon, { limit: 1, maxRadiusM: 3000 });
      nearestDesDist = auxDes.candidates[0]?.distance_m ?? null;
    }
    const coverageNotice = buildEmergencyCoverageNotice({
      nearestMuni,
      muniCov,
      hazardType,
      nearestEmgDist,
      nearestDesDist,
      topCandidateMuniCode: candidates[0]?.municipality_code || null,
      lang: L,
    });

    emergencySection = {
      hazard_type: hazardType,
      hazard_label: HAZARD_LABELS[hazardType]?.[L] || hazardType,
      requested_radius_m: requestedRadiusM,
      effective_radius_m: usedRadius,
      ...(usedRadius > requestedRadiusM && candidates.length > 0 ? { expanded_radius_m: usedRadius } : {}),
      ...(coverageNotice ? { coverage_notice: coverageNotice } : {}),
      candidates,
      map_features: buildShelterMapFeatures(candidates, { hazardType: effectiveHazardForLinks, mock: false }),
    };
  }

  const payload = {
    status: 'SUCCESS',
    detected_language: L,
    query_location: queryLocationLabel,
    nearest_municipality: nearestMuni ? {
      municipality_code: nearestMuni.municipality_code,
      municipality: nearestMuni.municipality,
      estimated: nearestMuni.estimated,
      confidence: nearestMuni.confidence,
      distance_m: nearestMuni.distance_m,
      basis: nearestMuni.basis,
      ...(nearestMuni.note ? { note: nearestMuni.note } : {}),
    } : null,
    shelter_type: shelterType,
    hazard_type: hazardType,
    welfare_only: welfareOnly,
    as_of: EVACUATION_DATASET_META.retrieved_date,
    data_freshness: 'snapshot',
    source: EVACUATION_DATASET_META.attribution[L],
    source_url: EVACUATION_DATASET_META.source_url,
    gsi_portal_url: EVACUATION_DATASET_META.gsi_portal_url,
    gsi_terms_url: EVACUATION_DATASET_META.gsi_terms_url,
    legal_distinction: EVACUATION_DATASET_META.legal_distinction[L],
    gsi_notices: EVACUATION_DATASET_META.gsi_notices[L],
    opening_status_note: buildOpeningStatusNote(L),
    walk_speed_m_per_min: SHELTER_WALK_M_PER_MIN,
    distance_basis: 'straight_line',
    walk_estimate_note: buildWalkEstimateNote(L),
    official_links: officialLinks,
    presentation: buildDisasterPresentation({
      hazardType: effectiveHazardForLinks,
      isSimulation: false,
      containsMockCandidates: false,
      userLang: L,
    }),
    ...(emergencySection ? { emergency_evacuation_sites: emergencySection } : {}),
    ...(designatedSection ? { designated_shelters: designatedSection } : {}),
  };

  return jsonResponse(payload, { displayText: buildDisplayText(payload, L) });
}
