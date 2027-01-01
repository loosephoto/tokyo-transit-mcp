/**
 * 経路探索エンジン・searchRoute ハンドラ（責務分割済み）
 * 駅名ローマ字マップ・シェアサイクル取得・searchRoute / searchRouteInner 本体。
 * グラフ探索は route-graph.mjs、表示整形は route-format.mjs に分離し、全 export を再エクスポートする。
 * 依存: handlers/advice → data/lib → config（一方通行）
 */
import { cache, jmaBreaker, odptBreaker, API_BASE_URL, retryOnRateLimit, DEFAULT_HTTP_HEADERS } from '../config.mjs';
import { RAILWAY_LINES, CIRCULAR_LINES, AMBIGUOUS_STATION_LINES, STATION_COORDS } from '../data/railway-lines.mjs';
import { STATION_COORDS_EXTRA } from '../data/station-coords-extra.mjs';
import { STATION_DISPLAY_NAMES, STATION_NAME_MAP, ODPT_RAILWAY_NAME_MAP } from '../data/station-names.mjs';
import { BUS_STATION_DISPLAY_NAMES } from '../data/bus-station-display-names.mjs';
import { STATION_READINGS } from '../data/station-readings.mjs';
import { FERRY_PORT_MAP } from '../data/ferry-ports.mjs';
import { MULTILINGUAL_ADVICE, EMERGENCY_EVACUATION_SEARCH_URL, GSI_SHELTER_HAZARD_FIELDS, GBFS_BASE, GBFS_BASE_HELLOCYCLING, JMA_AREA_LABELS, FARE_OPERATORS, lineToOperatorId, FAILURE_SEVERITY_BY_ADVICE_KEY, UNSUPPORTED_FAILURE_ADVICE } from '../data/misc.mjs';
import { buildOfficialLinks } from '../data/official-links.mjs';
import { getDisplayStationName, getDisplayLineName, getLineDisplayName, detectLanguage, resolveLang, translateWeather, translateTrainInfoDetail } from '../lib/lang.mjs';
import { kanaToRomaji, simplify } from '../lib/kana-romaji.mjs';
import {
  isActiveDisruptionForRouting,
  hasSubstituteTransportText,
  hasDerailmentText,
  parseLineDisruption,
  segmentHitsBlockedEdges,
  segmentUsesTurnbackSection,
} from '../lib/train-status.mjs';
import {
  parseSimulatedFailureSpec, resolveLineByHint, findLinesMentionedInText,
  resolveSectionOnLine, buildSectionDisruption,
} from '../lib/simulated-incident.mjs';
import { jsonResponse, buildErrorResponse, getParams, buildGovFacilitySearchSupport, isInternalError, parseJsonResponse, isAbortError, cancelledResponse } from '../lib/common.mjs';
import { haversineDistance, haversineM, roundCoord, directionsUrl, evaluateLocationQuality } from '../lib/geo.mjs';
import { buildStationGeoMap, rankNearby, walkMinutes } from './nearby-format.mjs';
import { parseTestMode, detectFailureType, detectFailureTypes, failureMatchToDisasterHazard, selectPrimaryDisasterHazard, rankDisasterHazards } from '../advice/transit-advice.mjs';
import { getWeatherAdvice, stationToJmaArea } from '../advice/weather.mjs';
import {
  buildEarthquakeSafetyResponse,
  buildDisasterTransportSafety,
  buildDisasterPresentation,
  getGsiMunicipalityCode,
  getGroundEmergencyShelters,
} from '../advice/earthquake.mjs';
import axios from 'axios';
import {
  resolveSuspendedLineNames, STATION_TO_LINES, normalizeLineHint, extractRailwayHint,
  resolveStation, findShortestPath, buildRouteSegments, commonLines, computeRoutes,
  getDestinationCulturalFacilities, resolveLandmark, STATION_NAME_MAP_LOWER,
  normalizeStationName, detectPrivateExpressOperator, detectLimitedExpressRequest,
  findLimitedExpressStation,
} from './route-graph.mjs';
import {
  buildLimitedExpressGuidance, findCommunityBusAccess, buildCommunityBusAccessBlock,
  buildDisplayText,
} from './route-format.mjs';
import { fetchDirectOperatorDisruptions } from './running-status.mjs';

export {
  resolveSuspendedLineNames, STATION_TO_LINES, normalizeLineHint, extractRailwayHint,
  resolveStation, findShortestPath, buildRouteSegments, commonLines, computeRoutes,
  getDestinationCulturalFacilities, resolveLandmark, STATION_NAME_MAP_LOWER,
  normalizeStationName, detectPrivateExpressOperator, detectLimitedExpressRequest,
  findLimitedExpressStation,
  buildLimitedExpressGuidance, findCommunityBusAccess, buildCommunityBusAccessBlock,
  buildDisplayText,
};

// timetable.mjs との循環依存を避けるため、時刻表対象事業者の接頭辞をここに定義する
const TIMETABLE_OP_PREFIXES = new Set(['TokyoMetro', 'Toei', 'YokohamaMunicipal', 'TWR', 'MIR', 'TamaMonorail']);

// ODPT 固有の空港・旧称駅 ID 末尾の補完辞書
const ODPT_DESTINATION_ALIASES = {
  hanedaairportdomesticterminal: '羽田空港第1・第2ターミナル',
  hanedaairportinternationalterminal: '羽田空港第3ターミナル',
  hanedaairportterminal1and2: '羽田空港第1・第2ターミナル',
  hanedaairportterminal1: '羽田空港第1ターミナル',
  hanedaairportterminal2: '羽田空港第2ターミナル',
  hanedaairportterminal3: '羽田空港第3ターミナル',
  naritaairportterminal1: '成田空港',
  naritaairportterminal2and3: '空港第2ビル',
  shinzushi: '逗子・葉山',
};

function normRomanKey(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

let _staticStationRomanToJa = null;

/**
 * 直通先の他社駅（東武・東急・小田急・西武・埼玉高速・JR 等）を含む
 * 静的「ローマ字末尾 → 日本語駅名」対応表を構築する（初回 1 回のみ構築・メモ化）。
 * 時刻表対象駅・鉄道駅をバス停や他社同名駅より優先して登録し、既存照合を壊さない。
 */
export function buildStaticStationRomanToJa() {
  if (_staticStationRomanToJa) return _staticStationRomanToJa;
  const map = {};
  const putIfEmpty = (k, ja) => {
    if (k && ja && !map[k]) map[k] = ja;
  };

  const ttLines = new Set(
    Object.entries(ODPT_RAILWAY_NAME_MAP)
      .filter(([sid]) => TIMETABLE_OP_PREFIXES.has(sid.split('.')[0]))
      .map(([, ja]) => ja)
  );
  const ttStations = new Set();
  for (const [st, arr] of Object.entries(STATION_TO_LINES)) {
    if (arr.some(e => ttLines.has(e.line))) {
      ttStations.add(st.replace(/[（(][^）)]+[）)]$/, '').trim());
    }
  }

  const railDisp = [];
  const busDisp = [];
  for (const entry of Object.entries(STATION_DISPLAY_NAMES)) {
    const isBus = Object.hasOwn(BUS_STATION_DISPLAY_NAMES, entry[0]) && /(?:駅前|駅|バス停)$/.test(entry[0]);
    (isBus ? busDisp : railDisp).push(entry);
  }

  // 1) STATION_DISPLAY_NAMES の鉄道駅（時刻表対象駅優先）
  for (const [ja, tr] of railDisp) {
    if (!tr?.en || !ttStations.has(ja)) continue;
    putIfEmpty(tr.en.toLowerCase(), ja);
    putIfEmpty(normRomanKey(tr.en), ja);
  }
  for (const [ja, tr] of railDisp) {
    if (!tr?.en || ttStations.has(ja)) continue;
    putIfEmpty(tr.en.toLowerCase(), ja);
    putIfEmpty(normRomanKey(tr.en), ja);
  }

  // 2) STATION_READINGS（全 1,646 駅、時刻表対象駅優先・括弧付き同名駅キー除外）
  const addReading = (ja, kana) => {
    if (/[（(]/.test(ja)) return;
    const r = kanaToRomaji(kana);
    for (const v of [simplify(r), simplify(r, { ouAtEndOnly: true }), r]) {
      const n = normRomanKey(v);
      putIfEmpty(n, ja);
      putIfEmpty(n.replace(/n([bmp])/g, 'm$1'), ja);
      putIfEmpty(n.replace(/ii/g, 'i'), ja);
    }
  };
  for (const [ja, kana] of Object.entries(STATION_READINGS)) {
    if (ttStations.has(ja)) addReading(ja, kana);
  }
  for (const [ja, kana] of Object.entries(STATION_READINGS)) {
    if (!ttStations.has(ja)) addReading(ja, kana);
  }

  // 3) STATION_NAME_MAP（ASCII キーのみ・末尾 station/sta. 除外・括弧注記除去）
  for (const [k, ja] of Object.entries(STATION_NAME_MAP)) {
    if (!/^[a-z0-9\s\-.]+$/i.test(k)) continue;
    if (/(?:station|sta\.?)$/i.test(k.trim())) continue;
    const cleanJa = String(ja).replace(/[（(][^）)]+[）)]$/, '').trim();
    if (!cleanJa) continue;
    putIfEmpty(k.toLowerCase(), cleanJa);
    putIfEmpty(normRomanKey(k), cleanJa);
  }

  // 4) ODPT 固有の空港・旧称駅 ID 末尾エイリアス
  for (const [k, ja] of Object.entries(ODPT_DESTINATION_ALIASES)) {
    putIfEmpty(k, ja);
  }

  // 5) バス停等の残り（既存互換・鉄道駅は上書きしない）
  for (const [ja, tr] of busDisp) {
    if (!tr?.en) continue;
    putIfEmpty(tr.en.toLowerCase(), ja);
    putIfEmpty(normRomanKey(tr.en), ja);
  }

  _staticStationRomanToJa = map;
  return map;
}

export async function getStationRomanToJa(signal = null) {
  // 🔴 #94: モジュール変数の無期限保持をやめ、cache（TTL付き）に一本化。
  // キャッシュ期限切れ後は再取得する（ODPTデータ更新を反映し、古いマップを返し続けない）。
  const cached = cache.get(cache.stationRomanToJa.key);
  if (cached) return cached;
  // 直通先の他社駅を含む静的辞書で初期化（オフライン時でも全 1,646 駅が解決可能）
  const map = { ...buildStaticStationRomanToJa() };
  // ODPT odpt:Station から全駅を取得して上書き（より網羅的）
  try {
    const ops = ['TokyoMetro', 'Toei'];
    const responses = await Promise.allSettled(ops.map(op =>
      retryOnRateLimit(
        () => axios.get(`${API_BASE_URL}/odpt:Station`, { params: getParams(op), timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal }),
        { label: `stationRoman/${op}`, signal }
      )
    ));
    for (const r of responses) {
      if (r.status !== 'fulfilled') continue;
      const rows = parseJsonResponse(r.value.data);
      for (const s of (Array.isArray(rows) ? rows : [])) {
        const id = (s['owl:sameAs'] || '').split('.').pop();
        const title = s['dc:title'];
        if (id && title) {
          map[id.toLowerCase()] = title;
          const n = normRomanKey(id);
          if (n) map[n] = title;
        }
      }
    }
  } catch (_) { /* フォールバックのみで続行 */ }
  cache.set(cache.stationRomanToJa.key, map, cache.stationRomanToJa.ttl);
  return map;
};


export async function fetchBikeShareData(signal = null) {
  const cached = cache.get(cache.bikeShare.key);
  if (cached) return cached;
  // 🔴 v2.45.0: ドコモ・バイクシェア（東京都心）+ ハローサイクリング（日本全国・CC BY）を並列取得し統合。
  // 各ポートに network フィールドを付与し、どちらの事業者のポートかを判別できるようにする。
  const networks = [
    { base: GBFS_BASE, network: 'docomo-cycle-tokyo' },
    { base: GBFS_BASE_HELLOCYCLING, network: 'hellocycling' }
  ];
  const infoCacheKey = `${cache.bikeShare.key}:station_info`;
  const cachedInfo = cache.get(infoCacheKey);
  const fetched = await Promise.allSettled(networks.map(async ({ base, network }) => {
    const infoPromise = cachedInfo?.[network]
      ? Promise.resolve(cachedInfo[network])
      : axios.get(`${base}/station_information.json`, { timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal })
          .then(res => parseJsonResponse(res.data)?.data?.stations || []);
    const statusPromise = axios.get(`${base}/station_status.json`, { timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal })
      .then(res => parseJsonResponse(res.data)?.data?.stations || []);
    return Promise.all([infoPromise, statusPromise]);
  }));
  const stations = [];
  const statuses = {};
  const availableNetworks = [];
  const nextInfoCache = cachedInfo ? { ...cachedInfo } : {};
  let infoUpdated = false;
  fetched.forEach((res, i) => {
    if (res.status !== 'fulfilled') return;
    const [infoStations, statusStations] = res.value;
    if (!Array.isArray(infoStations) || !infoStations.length) return;
    const net = networks[i].network;
    if (!nextInfoCache[net]) {
      nextInfoCache[net] = infoStations;
      infoUpdated = true;
    }
    availableNetworks.push(net);
    for (const s of infoStations) stations.push({ ...s, network: net });
    // ネットワーク間で station_id が衝突しないよう `${net}:${station_id}` を正キーとする
    for (const s of (Array.isArray(statusStations) ? statusStations : [])) {
      statuses[`${net}:${s.station_id}`] = s;
    }
  });
  const data = { stations, statuses, sources: availableNetworks };
  // 🔴 v2.58.40: キャンセル中断時・全ネットワーク取得失敗時の空結果をキャッシュしない。
  if (!signal?.aborted && availableNetworks.length > 0) {
    cache.set(cache.bikeShare.key, data, cache.bikeShare.ttl);
    if (infoUpdated) cache.set(infoCacheKey, nextInfoCache, 3600000); // station_information は 1 時間 TTL（非永続）
  }
  return data;
}


const BIKE_COORD_LOOKUP = {};
for (const [k, v] of Object.entries(STATION_COORDS)) BIKE_COORD_LOOKUP[k] = v;
for (const [k, v] of Object.entries(STATION_COORDS_EXTRA)) {
  const [lat, lon] = Array.isArray(v) ? v : [v.lat, v.lon];
  if (!BIKE_COORD_LOOKUP[k]) BIKE_COORD_LOOKUP[k] = { lat, lon };
}

export async function findNearestBikeStations(stationName, userLocation = null, maxResults = 5, maxDistance = 2000, signal = null) {
  try {
    const data = await fetchBikeShareData(signal);
    // 基準座標: ユーザーの現在位置（GPS）が指定されていればそれを優先、なければ出発駅座標
    let coord = (userLocation && typeof userLocation.lat === 'number' && typeof userLocation.lon === 'number')
      ? { lat: userLocation.lat, lon: userLocation.lon }
      : BIKE_COORD_LOOKUP[stationName];
    if (!coord) return null;
    const baseLabel = (userLocation && typeof userLocation.lat === 'number') ? 'user_location' : 'station';
    const dLat = maxDistance / 111_320;
    const dLon = maxDistance / (111_320 * Math.max(0.1, Math.cos((coord.lat * Math.PI) / 180)));
    const minLat = coord.lat - dLat, maxLat = coord.lat + dLat;
    const minLon = coord.lon - dLon, maxLon = coord.lon + dLon;
    const available = data.stations
      .filter(s => {
        if (typeof s.lat !== 'number' || typeof s.lon !== 'number') return false;
        if (s.lat < minLat || s.lat > maxLat || s.lon < minLon || s.lon > maxLon) return false;
        const st = data.statuses[`${s.network}:${s.station_id}`] || data.statuses[s.station_id];
        return st && st.is_renting && st.num_bikes_available > 0;
      })
      .map(s => {
        const st = data.statuses[`${s.network}:${s.station_id}`] || data.statuses[s.station_id];
        const name = typeof s.name === 'string' ? s.name : s.name?.ja || s.name?.[0]?.text || '?';
        return { station_id: s.station_id, name, network: s.network, distance: haversineDistance(coord.lat, coord.lon, s.lat, s.lon), bikes_available: st.num_bikes_available, docks_available: st.num_docks_available, lat: s.lat, lon: s.lon, reference: baseLabel };
      })
      .filter(s => s.distance <= maxDistance)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, maxResults);
    return available.length > 0 ? available : null;
  } catch (e) {
    console.log(`[WARN] Bike share API error: ${e.message}`);
    return null;
  }
}


function parseCoordLocation(raw) {
  let loc = null;
  if (raw && typeof raw === 'object' && typeof raw.lat === 'number' && typeof raw.lon === 'number') {
    loc = { lat: raw.lat, lon: raw.lon };
    if (raw.accuracy_m !== undefined) loc.accuracy_m = raw.accuracy_m;
    if (raw.observed_at !== undefined) loc.observed_at = raw.observed_at;
  } else if (typeof raw === 'string') {
    const m = raw.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
    if (m) loc = { lat: parseFloat(m[1]), lon: parseFloat(m[2]) };
  }
  if (!loc) return null;
  if (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lon) || loc.lat < -90 || loc.lat > 90 || loc.lon < -180 || loc.lon > 180) {
    return null;
  }
  return loc;
}

function getStationCoord(name) {
  if (!name) return null;
  if (BIKE_COORD_LOOKUP[name]) return BIKE_COORD_LOOKUP[name];
  const base = String(name).replace(/[（(][^）)]+[）)]$/, '').trim();
  return BIKE_COORD_LOOKUP[base] || null;
}

let _cachedBuiltInStationGeo = null;
function getBuiltInStationGeo() {
  if (!_cachedBuiltInStationGeo) _cachedBuiltInStationGeo = buildStationGeoMap(null);
  return _cachedBuiltInStationGeo;
}

function resolveNearestRailCandidates(lat, lon, maxCandidates, maxRadiusM = 5000) {
  return rankNearby(lat, lon, getBuiltInStationGeo(), maxRadiusM, maxCandidates);
}

export async function searchRoute(args, ctx = {}) {
  const signal = ctx?.signal || null;
  const cancelLang = resolveLang(args) || detectLanguage(`${args?.from || ''} ${args?.to || ''} ${args?.to_name || ''}`) || 'ja';
  if (signal?.aborted) {
    return cancelledResponse(cancelLang);
  }
  try {
    const res = await searchRouteInner(args, { ...ctx, signal });
    if (signal?.aborted) {
      return cancelledResponse(cancelLang);
    }
    return res;
  } catch (error) {
    if (isAbortError(error, signal)) {
      return cancelledResponse(cancelLang);
    }
    throw error;
  }
}

async function searchRouteInner(args, ctx = {}) {
  // 🔴 v2.58.21: キャンセルを HTTP まで貫通させる（extra.signal）
  const signal = ctx?.signal || null;
  const parsedArgs = parseTestMode({ from: args.from, to: args.to, '-test': args['-test'], test: args.test, test_mode: args.test_mode });
  let fromInput = parsedArgs.from, toInput = parsedArgs.to;
  let simulatedFailure = parsedArgs.simulatedFailure;
  // #147: 種別@路線[:区間] の発生場所指定を分解する
  const simSpec = simulatedFailure ? parseSimulatedFailureSpec(simulatedFailure) : null;

  // 座標入力（#143 / #144）: from_location / user_location / to_location / to_name
  const parsedUserLoc = parseCoordLocation(args.user_location);
  const parsedFromLoc = parseCoordLocation(args.from_location);
  const parsedToLoc = parseCoordLocation(args.to_location);
  const userLocation = parsedFromLoc || parsedUserLoc;
  const toLocation = parsedToLoc;
  const toNameLabel = (typeof args.to_name === 'string' && args.to_name.trim()) ? args.to_name.trim() : '';

  const fromTrim = String(fromInput || '').trim();
  const toTrim = String(toInput || '').trim();
  const originIsCoord = !fromTrim && !!userLocation;
  const destIsCoord = !toTrim && !!toLocation;
  const hasCoordMode = originIsCoord || destIsCoord;

  let userLang = 'ja';
  // 明示的な言語指定（args.language / args.lang）が最優先。
  // 例: ユーザーが英語で質問したのに駅名が日本語（浅草等）の場合、
  //     自動判定では ja になるため、クライアントが language:'en' を渡して英語応答を強制できる。
  const explicitLang = resolveLang(args);
  if (explicitLang) {
    userLang = explicitLang;
  } else if (simulatedFailure) {
    // fromInput の駅名部分（'-test' より前）の言語を優先判定。
    // ja/zh 共通キーワード（地震・人身事故等）でも、駅名が日本語なら ja、中国語なら zh となる。
    const stationPart = fromInput.split(/\s*-+\s*test/i)[0].trim();
    const stationLang = detectLanguage(stationPart);
    if (stationLang !== 'ja') {
      userLang = stationLang;
    }
    // 駅名が日本語（ja）の場合は userLang を 'ja' のままにする。
    // （ja/zh 共通キーワードの場合、駅名の言語を信頼する）
  } else {
    // 明示指定なし: from/to/to_name 双方を判定し、いずれかが zh/en ならその言語を採用
    const fL = fromTrim ? detectLanguage(fromInput) : 'ja';
    const tL = toTrim ? detectLanguage(toInput) : (toNameLabel ? detectLanguage(toNameLabel) : 'ja');
    userLang = fL !== 'ja' ? fL : tL !== 'ja' ? tL : 'ja';
  }
  const locQuality = evaluateLocationQuality(userLocation, { lang: userLang });
  const privacyNote = (userLocation || toLocation)
    ? (userLang === 'en'
      ? 'Coordinates are rounded to 5 decimal places and used only to process this request; they are not stored or logged. Opening or sharing a directions link sends the rounded start coordinates to Google Maps.'
      : userLang === 'zh'
        ? '坐标会四舍五入至小数点后5位，仅用于本次检索的处理，不会被保存或记录。打开或分享步行路线链接时，舍入后的起点坐标会发送给 Google 地图。'
        : '入力された緯度経度は小数点以下5桁に丸めたうえ、この検索の処理以外に保存・記録されません。徒歩経路リンクを開いたり共有したりすると、丸め後の起点座標が Google マップへ渡されます。')
    : undefined;

  // 津波・地震（およびそれらを含む複合災害）時は鉄道・トラム・バス等の通常経路を提示せず、
  // 生命安全優先順位（津波＞火災＞地震＞浸水＞台風）に従って最優先災害の誘導と避難候補を返す（#156）。
  if (simulatedFailure) {
    const matchedSimTypes = detectFailureTypes(simSpec.failureSpec, userLang);
    const rankedHazards = rankDisasterHazards(matchedSimTypes);
    const primaryHazard = selectPrimaryDisasterHazard(matchedSimTypes);
    const hasTsunamiOrQuake = rankedHazards.includes('tsunami') || rankedHazards.includes('earthquake');
    if (hasTsunamiOrQuake && primaryHazard) {
      const primaryAdviceKey = primaryHazard === 'tsunami' ? 'emergency' : primaryHazard;
      const orderedKeys = [
        primaryAdviceKey,
        ...matchedSimTypes.map(m => m?.adviceKey).filter(Boolean),
      ];
      const compoundTexts = [...new Set(
        orderedKeys.map(k => MULTILINGUAL_ADVICE[k]?.[userLang] || MULTILINGUAL_ADVICE[k]?.ja).filter(Boolean)
      )];
      const compoundAdvice = compoundTexts.length > 1 ? compoundTexts.join('\n') : undefined;
      return await buildEarthquakeSafetyResponse('ground', userLang, {
        from: fromInput || toNameLabel,
        to: toInput || toNameLabel,
        userLocation,
        hazardType: primaryHazard,
        simulated_failure_type: simulatedFailure,
        simulated_failure_types: matchedSimTypes.map(m => m?.adviceKey).filter(Boolean),
        ...(rankedHazards.length > 1 ? { compound_hazards: rankedHazards } : {}),
        compoundAdvice,
      });
    }
  }

  // 🚄 特急・新幹線リクエスト: 経路グラフは普通列車ベースのため、該当駅の窓口案内を返す。
  // （新幹線・特急の乗り換え対応は大規模改修が必要なため見送り。窓口案内のみ表示）
  if ((fromTrim || toTrim) && detectLimitedExpressRequest(fromInput, toInput)) {
    return jsonResponse(buildLimitedExpressGuidance(userLang, fromInput, toInput));
  }

  if ((!fromTrim && !originIsCoord) || (!toTrim && !destIsCoord)) {
    const msg = userLang === 'en' ? 'Please specify both origin (from or from_location) and destination (to or to_location).' :
                userLang === 'zh' ? '请同时指定出发地（from 或 from_location）和目的地（to 或 to_location）。' :
                '出発地（from または from_location）と到着地（to または to_location）の両方を指定してください。';
    return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang }));
  }

  // 座標モードの最寄り駅候補を先に抽出（天気エリア解決にも利用、通信前にエリア外を判定）
  const originCoordCands = originIsCoord ? resolveNearestRailCandidates(userLocation.lat, userLocation.lon, 2, 5000) : [];
  const destCoordCands = destIsCoord ? resolveNearestRailCandidates(toLocation.lat, toLocation.lon, 3, 5000) : [];
  if (originIsCoord && originCoordCands.length === 0) {
    const msg = userLang === 'en' ? 'No railway stations found within 5 km of the origin coordinates (outside the covered Tokyo area).'
      : userLang === 'zh' ? '出发地坐标半径5公里内未找到铁路车站（可能位于东京圈服务范围外）。'
        : '出発地の座標から半径5km以内に鉄道駅が見つかりませんでした（対応エリア外の可能性があります）。';
    return jsonResponse({ status: 'NO_DATA', detected_language: userLang, message: msg, routes: [], privacy_note: privacyNote });
  }
  if (destIsCoord && destCoordCands.length === 0) {
    const msg = userLang === 'en' ? 'No railway stations found within 5 km of the destination coordinates (outside the covered Tokyo area).'
      : userLang === 'zh' ? '目的地坐标半径5公里内未找到铁路车站（可能位于东京圈服务范围外）。'
        : '目的地の座標から半径5km以内に鉄道駅が見つかりませんでした（対応エリア外の可能性があります）。';
    return jsonResponse({ status: 'NO_DATA', detected_language: userLang, message: msg, routes: [], privacy_note: privacyNote });
  }

  let fromName = originIsCoord ? originCoordCands[0].name : normalizeStationName(fromInput);
  let toName = destIsCoord ? destCoordCands[0].name : normalizeStationName(toInput);
  if (!hasCoordMode && fromName === toName) {
    const msg = userLang === 'en' ? `Departure and arrival are the same station (${fromName}).` :
                userLang === 'zh' ? `出发站和到达站是同一个站（${fromName}）。` : `出発駅と到着駅が同じです（${fromName}）。`;
    return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang }));
  }

  let isRainy = false, isSevereWeather = false, isSevereWind = false, weatherText = "未取得", isTrainSuspended = false, delayMessage = "";
  let busTransferDetected = false, busTransferDetail = "", isHot = false;
  let failureType = null, failureAdviceKey = null; // -test で指定された障害種別
  let simulatedFc = null;
  let simulatedMatches = [];
  let simulatedAdviceKeys = [];
  let simulatedServiceContinues = false;
  let simulatedLine = null;
  let simulatedIncidentState = null;
  const suspendedLineNames = new Set(); // 全線封鎖する路線名
  const disruptedLineNames = new Set(); // 全線・区間・折り返しを含む全障害路線名
  const blockedEdges = new Set();       // 区間運休・折り返し区間外の駅間エッジ封鎖
  const lineDisruptions = new Map();    // lineName -> { fullLineSuspended, blockedEdges, suspendedSections, turnbackSections }

  const registerLineDisruption = (lineName, text) => {
    if (!lineName) return;
    disruptedLineNames.add(lineName);
    const stations = RAILWAY_LINES[lineName];
    // #147: 区間指定から組み立てた障害オブジェクトを直接受け取ることもある
    const parsed = (text && typeof text === 'object')
      ? text
      : parseLineDisruption(lineName, text, stations, { isCircular: CIRCULAR_LINES.has(lineName) });
    const prev = lineDisruptions.get(lineName);
    if (!prev) {
      lineDisruptions.set(lineName, parsed);
    } else {
      const mergedEdges = new Set([...prev.blockedEdges, ...parsed.blockedEdges]);
      const mergeSec = (a, b) => {
        const out = [];
        const seen = new Set();
        for (const r of [...a, ...b]) {
          const k = `${Math.min(r.fromIdx, r.toIdx)}-${Math.max(r.fromIdx, r.toIdx)}`;
          if (seen.has(k)) continue;
          seen.add(k);
          out.push(r);
        }
        return out;
      };
      const mergedSusp = mergeSec(prev.suspendedSections, parsed.suspendedSections);
      const mergedTb = mergeSec(prev.turnbackSections, parsed.turnbackSections);
      lineDisruptions.set(lineName, {
        lineName,
        fullLineSuspended: (prev.fullLineSuspended || parsed.fullLineSuspended) && mergedSusp.length === 0 && mergedTb.length === 0,
        blockedEdges: mergedEdges,
        suspendedSections: mergedSusp,
        turnbackSections: mergedTb,
      });
    }
    const cur = lineDisruptions.get(lineName);
    if (cur.fullLineSuspended) suspendedLineNames.add(lineName);
    for (const e of cur.blockedEdges) blockedEdges.add(e);
  };

  // -test シミュレーション（#147: 種別@路線[:区間] の発生場所指定に対応）
  if (simulatedFailure) {
    const matches = detectFailureTypes(simSpec.failureSpec, userLang);
    simulatedMatches = matches;
    // #157: 地震・津波を含まない複合災害でも生命安全優先順位（津波＞火災＞地震＞浸水＞台風）で主種別を選ぶ
    const primarySimHazard = selectPrimaryDisasterHazard(matches);
    const fc = (primarySimHazard && matches.find(m => failureMatchToDisasterHazard(m) === primarySimHazard))
      || matches[0]
      || detectFailureType(simSpec.failureSpec, userLang);
    simulatedFc = fc;
    simulatedAdviceKeys = matches.map(m => m.adviceKey).filter(Boolean);
    simulatedServiceContinues = matches.length > 0 && matches.every(m => !m.isTrainSuspended);
    // 注意: userLang は初期化部で fromInput の駅名言語に基づき決定済み。
    // ja/zh 共通キーワード（地震等）でも駅名の言語を優先するため、ここでは上書きしない。
    isRainy = matches.some(m => m.isRainy); isSevereWeather = matches.some(m => m.isSevereWeather);
    isHot = matches.some(m => m.isHot); isTrainSuspended = matches.some(m => m.isTrainSuspended);
    weatherText = fc.weatherText || (userLang === 'en' ? "Disruption detected" : userLang === 'zh' ? "检测到交通故障" : "障害検知");
    delayMessage = "🚨 " + (fc.delayMessage || (userLang === 'en' ? "Simulated disruption" : userLang === 'zh' ? "模拟交通故障" : "シミュレーション障害"));
    failureType = simulatedFailure; failureAdviceKey = fc.adviceKey || null;
    // 路線の解決: 明示指定（@路線）または本文中の正式名・略称から特定する
    const lineRes = simSpec.lineHint
      ? resolveLineByHint(simSpec.lineHint)
      : findLinesMentionedInText(simSpec.failureSpec);
    if (lineRes.ambiguous) {
      const cands = lineRes.candidates.map(l => getDisplayLineName(l, userLang));
      const promptMsg = userLang === 'en'
        ? `Multiple lines match "${simSpec.lineHint || simSpec.failureSpec}". Please choose one: ${cands.join(' / ')}`
        : userLang === 'zh'
          ? `“${simSpec.lineHint || simSpec.failureSpec}”匹配到多条线路。请选择其一：${cands.join(' / ')}`
          : `「${simSpec.lineHint || simSpec.failureSpec}」に一致する路線が複数あります。どれかを選択してください：${cands.join(' / ')}`;
      return jsonResponse(buildErrorResponse('AMBIGUOUS_LINE', promptMsg, {
        userLang, from: fromInput, to: toInput,
        disambiguation: {
          hint_type: 'line',
          input: simSpec.lineHint || simSpec.failureSpec,
          candidates: cands,
          candidates_raw: lineRes.candidates,
          message: promptMsg
        }
      }));
    }
    simulatedLine = lineRes.line || null;
    if (simulatedLine) {
      if (simSpec.sectionSpec) {
        const sec = resolveSectionOnLine(simulatedLine, simSpec.sectionSpec);
        if (!sec.ok) {
          const lineDisp = getDisplayLineName(simulatedLine, userLang);
          const msg = userLang === 'en'
            ? `The section "${simSpec.sectionSpec}" could not be interpreted on ${lineDisp}. Specify stations on the line as "A-B".`
            : userLang === 'zh'
              ? `无法在${lineDisp}上解析区间“${simSpec.sectionSpec}”。请用“A-B”格式指定该线路的车站。`
              : `区間指定「${simSpec.sectionSpec}」を${lineDisp}の駅として解釈できませんでした。「A-B」形式で路線上の駅名を指定してください。`;
          return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang, from: fromInput, to: toInput }));
        }
        registerLineDisruption(simulatedLine, buildSectionDisruption(simulatedLine, sec.fromIdx, sec.toIdx));
        simulatedIncidentState = { section_specified: true };
      } else {
        registerLineDisruption(simulatedLine, simSpec.failureSpec);
      }
    }
  }

  // 通常API（並列実行＋統一キャッシュ）
  let apiDegraded = false;
  if (!simulatedFailure) {
    const [weatherResult, trainResult] = await Promise.allSettled([
      (async () => {
        if (!jmaBreaker.canExecute()) return { error: 'CIRCUIT_OPEN' };
        try {
          // #88/#89: 出発・到着駅の県から地域コードを解決（従来の 130000 固定を廃止）
          const areas = [...new Set([stationToJmaArea(fromName), stationToJmaArea(toName)])];
          const results = await Promise.all(areas.map(a =>
            // 🔴 v2.58.40: 上で探査枠を取得済みなので skipBreakerCheck を渡す（HALF-OPEN 二重取得の修正）
            getWeatherAdvice(userLang, a, null, { skipBreakerCheck: true, signal }).then(w => ({ code: a, ...w })).catch(() => null)
          ));
          const ok = results.filter(r => r && r.weather);
          if (ok.length === 0) return { error: 'WEATHER_FETCH_FAILED' };
          let text = '', isRainy = false, isSevere = false, isSpecial = false,
            isSevereWind = false, isHighWave = false, isHot = false;
          for (const r of ok) {
            const lbl = (JMA_AREA_LABELS[r.code] && JMA_AREA_LABELS[r.code][userLang]) || r.code;
            text += (text ? ' ／ ' : '') + `${lbl}: ${r.weather}`;
            isRainy = isRainy || r.isRainy;
            isSevere = isSevere || r.isSevere;
            isSpecial = isSpecial || r.isSpecial;
            isSevereWind = isSevereWind || r.isSevereWind;
            isHighWave = isHighWave || r.isHighWave;
            isHot = isHot || r.isHot;
          }
          return { weather: text, isRainy, isSevere, isSpecial, isSevereWind, isHighWave, isHot };
        } catch (e) { if (!isInternalError(e)) jmaBreaker.onFailure(e); return { error: e.message }; }
      })(),
      (async () => {
        if (!odptBreaker.canExecute()) return { error: 'CIRCUIT_OPEN' };
        try {
          const operators = ['TokyoMetro', 'Toei', 'TamaMonorail', 'MIR', 'TWR', 'YokohamaMunicipal'];
          const directPromise = Array.isArray(ctx._directOperatorDisruptions)
            ? Promise.resolve(ctx._directOperatorDisruptions)
            : fetchDirectOperatorDisruptions(signal).catch(() => []);
          const [results, directDisruptions] = await Promise.all([
            Promise.allSettled(operators.map(op =>
              retryOnRateLimit(
                () => axios.get(`${API_BASE_URL}/odpt:TrainInformation`, { params: getParams(op), timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal }),
                { label: `trainInfo/${op}`, signal }
              )
            )),
            directPromise
          ]);
          const allDelays = []; let fb = false, fd = '';
          const transferCandidates = [];
          const fulfilledCount = results.filter(res => res.status === 'fulfilled').length;
          if (fulfilledCount === 0 && (!Array.isArray(directDisruptions) || directDisruptions.length === 0)) {
            const firstErr = results.find(res => res.status === 'rejected')?.reason;
            if (isAbortError(firstErr, signal)) {
              odptBreaker.releaseHalfOpenProbe();
              return { error: 'CANCELLED' };
            }
            throw firstErr || new Error('All ODPT train information requests failed');
          }
          for (const res of results) {
            if (res.status === 'rejected') continue;
            const rows = parseJsonResponse(res.value.data);
            for (const info of (Array.isArray(rows) ? rows : [])) {
              if (!info['odpt:trainInformationStatus']) continue;
              const t = typeof info['odpt:trainInformationText'] === 'object'
                ? (info['odpt:trainInformationText']?.ja || '')
                : String(info['odpt:trainInformationText'] || '');
              const rw = info['odpt:railway'];
              if (isActiveDisruptionForRouting(t)) {
                allDelays.push({ railway: rw, text: t });
                for (const lineName of resolveSuspendedLineNames(rw)) registerLineDisruption(lineName, t);
              }
              if (hasSubstituteTransportText(t)) {
                transferCandidates.push({ railway: rw, text: t });
              }
            }
          }
          // JR東日本・東武・京急（公式運行状況ページ直接取得）の障害を統合
          for (const item of (Array.isArray(directDisruptions) ? directDisruptions : [])) {
            const t = String(item?.text || '');
            if (!t || !isActiveDisruptionForRouting(t)) continue;
            const lineNames = Array.isArray(item.lineNames) ? item.lineNames : [];
            const label = lineNames[0] || item.rawLine || item.operator || '';
            allDelays.push({ railway: label, resolvedLineName: lineNames[0] || null, text: t });
            for (const ln of lineNames) registerLineDisruption(ln, t);
            if (hasSubstituteTransportText(t)) {
              transferCandidates.push({ railway: label, lineNames, text: t });
            }
          }
          // 振替輸送は「現在停止中・折り返し中（disruptedLineNames に載った）路線」の情報のみ採用する。
          // 復旧済み（resumed 判定）の路線は disruptedLineNames に入らないため、
          // 無関係路線の「再開しました」案内が経路に混入する問題を防ぐ。
          const relevantTransfer = transferCandidates.find(c => {
            const resolved = Array.isArray(c.lineNames) && c.lineNames.length ? c.lineNames : resolveSuspendedLineNames(c.railway);
            return resolved.some(l => disruptedLineNames.has(l));
          });
          if (relevantTransfer) { fb = true; fd = relevantTransfer.text; }
          busTransferDetected = fb; busTransferDetail = fd;
          if (fulfilledCount > 0) odptBreaker.onSuccess();
          else odptBreaker.releaseHalfOpenProbe();
          return { delays: allDelays, busTransfer: fb, busTransferDetail: fd, suspendedLineNames: [...suspendedLineNames] };
        } catch (e) {
          if (isAbortError(e, signal)) {
            odptBreaker.releaseHalfOpenProbe();
            return { error: 'CANCELLED' };
          }
          if (!isInternalError(e)) odptBreaker.onFailure(e);
          return { error: e.message };
        }
      })()
    ]);

    if (weatherResult.status === 'fulfilled' && weatherResult.value && !weatherResult.value.error) {
      const w = weatherResult.value;
      weatherText = w.weather; isRainy = w.isRainy;
      // #88/#89: EMERGENCY（経路抑止）は特別警報・津波のみ。強風・高波は荒天注意（自転車非表示・typhoonアドバイス）
      isSevereWeather = w.isSpecial || false;
      isSevereWind = w.isSevereWind || w.isHighWave || false;
      isHot = w.isHot || false;
    } else if (weatherResult.status === 'fulfilled' && weatherResult.value?.error === 'CIRCUIT_OPEN') {
      // #93: 気象庁APIが遮断（OPEN）されても内蔵経路エンジンでルート算出を継続する（Graceful Degradation）。
      // 従来は即座にエラー応答で全体を中断していたが、自己完結型グラフ探索の強みを活かし
      // degraded_mode フラグ付きで結果を返し、天気情報のみ取得不可であることを明示する。
      apiDegraded = true;
      weatherText = userLang === 'en'
        ? 'Weather info unavailable (JMA API offline).'
        : userLang === 'zh'
          ? '天气信息不可用（气象厅API离线）。'
          : '天気情報を取得できませんでした（気象庁API利用不可）。';
    } else { apiDegraded = true; } // 天気API取得失敗
    if (trainResult.status === 'fulfilled' && trainResult.value && !trainResult.value.error) {
      const t = trainResult.value;
      for (const lineName of (t.suspendedLineNames || [])) suspendedLineNames.add(lineName);
      if (t.delays.length > 0) {
        isTrainSuspended = true;
        const seenDetails = new Set();
        const linesOut = [];
        for (const d of t.delays) {
          const resolvedNames = d.resolvedLineName ? [d.resolvedLineName] : resolveSuspendedLineNames(d.railway);
          const lineLabel = resolvedNames.length
            ? getDisplayLineName(resolvedNames[0], userLang)
            : String(d.railway || '').replace(/^odpt[.:]Railway:/, '');
          const translated = translateTrainInfoDetail(d.text, userLang);
          const entry = `🚨 ${lineLabel}: ${translated}`;
          if (!seenDetails.has(entry)) {
            seenDetails.add(entry);
            linesOut.push(entry);
          }
        }
        delayMessage = linesOut.join('\n');
        if (!failureAdviceKey && t.delays.some(d => hasDerailmentText(d.text))) {
          failureAdviceKey = 'derailment';
        }
      }
      if (t.busTransfer && !delayMessage) delayMessage = `🚨 ${translateTrainInfoDetail(t.busTransferDetail, userLang)}`;
    } else if (trainResult.status === 'fulfilled' && trainResult.value?.error === 'CIRCUIT_OPEN') {
      // #93: 運行情報APIが遮断（OPEN）されても内蔵経路エンジンでルート算出を継続する（Graceful Degradation）。
      // 従来は即座にエラー応答で全体を中断していたが、degraded_mode フラグ付きで結果を返す。
      apiDegraded = true;
    } else { apiDegraded = true; } // 運行情報API取得失敗
  }

  const isEmergencyActive = isTrainSuspended || isSevereWeather;
  // 障害種別→アドバイス連動：failureAdviceKeyがある場合は専用アドバイス、なければ災害・運転見合わせ・天候ベース
  // ライブ運転見合わせ（非災害）では避難場所リンクを付けないため、避難場所リンクを促す emergency ではなく service_suspension を使う。
  let adviceKey;
  if (failureAdviceKey) {
    adviceKey = failureAdviceKey;
  } else if (isSevereWeather) {
    adviceKey = 'emergency';
  } else if (isTrainSuspended) {
    adviceKey = 'service_suspension';
  } else if (isSevereWind) {
    // #89: 強風・高波は typhoon（荒天）アドバイスに昇格（経路は抑止しない）
    adviceKey = 'typhoon';
  } else if (isHot) {
    adviceKey = 'hot';
  } else if (isRainy) {
    adviceKey = 'rainy';
  } else {
    adviceKey = 'fair';
  }
  const aiAdvice = MULTILINGUAL_ADVICE[adviceKey]?.[userLang] || MULTILINGUAL_ADVICE[adviceKey]?.ja || "情報なし";

  // 🚲 運転見合わせ時のみ自転車。ただし降雪・凍結時は転倒リスクが高いため非表示。
  // failureAdviceKey を見ることで、実際の降雪警報だけでなく -test 降雪も安全に抑止する。
  const isSnowRisk = failureAdviceKey === 'snow' || /雪|積雪|凍結/i.test(weatherText || '');
  // 🔴 #97: 災害系（地震・津波・洪水・台風・火災等）の -test では、運転見合わせ時の代替として
  // 自転車を案内しない。津波・浸水・強風時は自転車移動そのものが危険なため。
  // 従来は isSevereWeather（実天気の特別警報・津波のみ）で抑止していたため、
  // -test 津波（failureAdviceKey='emergency'）では isSevereWeather が false のまま
  // 自転車が表示される不都合があった（実測確認）。
  const isDisasterRisk = failureAdviceKey && ['emergency', 'earthquake', 'typhoon', 'flood', 'fire'].includes(failureAdviceKey);
  // 🗺️ 経路探索エンジン（ODPTキー不要・自己完結型）で実ルートを算出
  let routeOperational = true;
  let routeResult = null;
  let candidateRoutesOut = undefined;
  let winningOriginWalk = null;
  let winningDestWalk = null;
  const hasBlockingConstraints = suspendedLineNames.size > 0 || blockedEdges.size > 0;
  const routeBlockOpts = { blockedLines: suspendedLineNames, blockedEdges };

  if (simulatedFailure && !simulatedLine && !simulatedServiceContinues) {
    routeResult = { error: 'TEST_MODE' };
  } else if (hasCoordMode) {
    const origList = originIsCoord ? originCoordCands : [{ name: fromName, lat: null, lon: null, distance_m: 0 }];
    const destList = destIsCoord ? destCoordCands : [{ name: toName, lat: null, lon: null, distance_m: 0 }];
    const evaluated = [];
    const seenPairs = new Set();
    let lastErrorResult = null;
    for (const oc of origList) {
      for (const dc of destList) {
        if (oc.name === dc.name) continue;
        const pairKey = `${oc.name}\t${dc.name}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        let op = true;
        let rr = computeRoutes(oc.name, dc.name, routeBlockOpts);
        if (hasBlockingConstraints && rr?.error === 'NO_ROUTE') {
          const fb = computeRoutes(oc.name, dc.name);
          if (fb?.routes) { rr = fb; op = false; }
        }
        if (!rr?.routes?.length) {
          lastErrorResult = rr;
          continue;
        }
        const best = rr.routes[0];
        const oCoord = getStationCoord(rr.from || oc.name);
        const dCoord = getStationCoord(rr.to || dc.name);
        const origWalkM = userLocation && oCoord ? Math.round(haversineM(userLocation.lat, userLocation.lon, oCoord.lat, oCoord.lon)) : 0;
        const origWalkMin = origWalkM > 0 ? walkMinutes(origWalkM) : 0;
        const destWalkM = toLocation && dCoord ? Math.round(haversineM(dCoord.lat, dCoord.lon, toLocation.lat, toLocation.lon)) : 0;
        const destWalkMin = destWalkM > 0 ? walkMinutes(destWalkM) : 0;
        const transitMin = Number(best.summary?.estimated_minutes) || 0;
        evaluated.push({
          rawFrom: rr.from || oc.name,
          rawTo: rr.to || dc.name,
          routeResult: rr,
          routeOperational: op,
          oCoord,
          dCoord,
          origin_walk_m: origWalkM,
          origin_walk_minutes: origWalkMin,
          transit_minutes: transitMin,
          dest_walk_m: destWalkM,
          dest_walk_minutes: destWalkMin,
          total_walk_m: origWalkM + destWalkM,
          total_minutes: origWalkMin + transitMin + destWalkMin,
          transfers: Number(best.summary?.transfers) || 0,
          total_stops: Number(best.summary?.total_stops) || 0,
          main_line: best.summary?.main_line || ''
        });
      }
    }
    if (evaluated.length > 0) {
      evaluated.sort((a, b) =>
        (Number(b.routeOperational) - Number(a.routeOperational))
        || (a.total_minutes - b.total_minutes)
        || (a.transfers - b.transfers)
        || (a.total_walk_m - b.total_walk_m)
      );
      const winner = evaluated[0];
      routeResult = winner.routeResult;
      routeOperational = winner.routeOperational;
      fromName = winner.rawFrom;
      toName = winner.rawTo;
      winningOriginWalk = { m: winner.origin_walk_m, min: winner.origin_walk_minutes, coord: winner.oCoord };
      winningDestWalk = { m: winner.dest_walk_m, min: winner.dest_walk_minutes, coord: winner.dCoord };
      candidateRoutesOut = evaluated.map((ev, idx) => ({
        rank: idx + 1,
        from: getDisplayStationName(ev.rawFrom, userLang),
        to: getDisplayStationName(ev.rawTo, userLang),
        route_operational: ev.routeOperational,
        origin_walk_m: ev.origin_walk_m,
        origin_walk_minutes: ev.origin_walk_minutes,
        origin_directions_url: (userLocation && ev.oCoord) ? directionsUrl(userLocation, ev.oCoord) : undefined,
        transit_minutes: ev.transit_minutes,
        dest_walk_m: ev.dest_walk_m,
        dest_walk_minutes: ev.dest_walk_minutes,
        dest_directions_url: (toLocation && ev.dCoord) ? directionsUrl(ev.dCoord, toLocation) : undefined,
        total_walk_m: ev.total_walk_m,
        total_minutes: ev.total_minutes,
        transfers: ev.transfers,
        total_stops: ev.total_stops,
        main_line: getDisplayLineName(ev.main_line, userLang)
      }));
    } else if (originIsCoord && destIsCoord && origList[0].name === destList[0].name) {
      // 出発・到着ともに同一最寄り駅圏内のため徒歩移動を直接案内
      const directM = Math.round(haversineM(userLocation.lat, userLocation.lon, toLocation.lat, toLocation.lon));
      const directMin = walkMinutes(directM);
      const directUrl = directionsUrl(userLocation, toLocation);
      const nearestDisp = getDisplayStationName(origList[0].name, userLang);
      const targetDisp = toNameLabel || (userLang === 'en' ? 'Destination' : userLang === 'zh' ? '目的地' : '目的地');
      const walkOnlyPayload = {
        status: 'SUCCESS',
        mode: 'LIVE',
        detected_language: userLang,
        detected_user_language: userLang,
        from: nearestDisp,
        to: targetDisp,
        routes: [],
        distance_basis: 'straight_line',
        destination_place: {
          name: toNameLabel || undefined,
          lat: roundCoord(toLocation.lat, 5),
          lon: roundCoord(toLocation.lon, 5),
          nearest_station: nearestDisp,
          walk_distance_m: directM,
          walk_minutes: directMin,
          directions_url: directUrl,
          direct_directions_url: directUrl,
          link_label: userLang === 'en' ? 'Walking directions' : userLang === 'zh' ? '步行路线' : '徒歩経路'
        },
        weather_text: translateWeather(weatherText, userLang),
        ai_transit_advice: userLang === 'en'
          ? `Both origin and ${targetDisp} are nearest to ${nearestDisp} Station; walking directly (~${directM} m straight-line, ~${directMin} min) is recommended.`
          : userLang === 'zh'
            ? `出发地与${targetDisp}均以${nearestDisp}站为最近车站，建议直接步行前往（直线约${directM}米，约${directMin}分钟）。`
            : `出発地・${targetDisp}のどちらも最寄り駅は${nearestDisp}駅です。直接の徒歩移動（直線約${directM}m・約${directMin}分）をご検討ください。`,
        location_quality: locQuality || undefined,
        privacy_note: privacyNote
      };
      return jsonResponse(walkOnlyPayload, { displayText: buildDisplayText(walkOnlyPayload, userLang) });
    } else {
      routeResult = lastErrorResult || { error: 'NO_ROUTE', from: fromName, to: toName };
    }
  } else {
    routeResult = computeRoutes(fromName, toName, routeBlockOpts);
    if (hasBlockingConstraints && routeResult?.error === 'NO_ROUTE') {
      const fallbackRoute = computeRoutes(fromName, toName);
      if (fallbackRoute?.routes) {
        routeResult = fallbackRoute;
        routeOperational = false;
      }
    }
  }

  // ライブ運行障害が今回の検索経路に関係するか切り分ける（無関係路線運休での誤 EMERGENCY を防ぐ）
  let disruptionAffectsRoute = isTrainSuspended;
  let otherDisruptedLinesOut = undefined;
  if (!simulatedFailure && !isSevereWeather && isTrainSuspended && disruptedLineNames.size > 0 && routeResult?.routes?.length) {
    const rFrom = routeResult.from || fromName;
    const rTo = routeResult.to || toName;
    const touchesEndpoint = [rFrom, rTo].some(st =>
      (STATION_TO_LINES[st] || []).some(e => disruptedLineNames.has(e.line))
    );
    const chosenUsesDisrupted = routeResult.routes[0].segments.some(s => !s.walk && disruptedLineNames.has(s.line));
    let baselineUsesDisrupted = false;
    if (routeOperational && !touchesEndpoint && !chosenUsesDisrupted) {
      const baseline = computeRoutes(rFrom, rTo);
      baselineUsesDisrupted = !!(baseline?.routes?.[0]?.segments?.some(s => !s.walk && disruptedLineNames.has(s.line)));
    }
    disruptionAffectsRoute = !routeOperational || touchesEndpoint || chosenUsesDisrupted || baselineUsesDisrupted;
    if (!disruptionAffectsRoute) {
      otherDisruptedLinesOut = [...disruptedLineNames].map(line => getDisplayLineName(line, userLang));
    }
  }
  const effectiveTrainSuspended = isTrainSuspended && disruptionAffectsRoute;
  const effectiveEmergencyActive = effectiveTrainSuspended || isSevereWeather;
  // 無関係路線のみ運休の場合は、アドバイスも通常天候ベースへ戻す
  const effectiveAdviceKey = (!disruptionAffectsRoute && !simulatedFailure && !isSevereWeather)
    ? (isSevereWind ? 'typhoon' : isHot ? 'hot' : isRainy ? 'rainy' : 'fair')
    : adviceKey;
  const effectiveAiAdvice = MULTILINGUAL_ADVICE[effectiveAdviceKey]?.[userLang] || MULTILINGUAL_ADVICE[effectiveAdviceKey]?.ja || aiAdvice;
  // #148/#157: 複合障害は最優先災害の留意を先頭に各留意を併記し、未対応種別は専用留意に差し替える
  let finalAiAdvice = effectiveAiAdvice;
  if (simulatedFailure && simulatedFc?.unsupported) {
    finalAiAdvice = UNSUPPORTED_FAILURE_ADVICE[userLang] || UNSUPPORTED_FAILURE_ADVICE.ja;
  } else if (simulatedFailure && simulatedAdviceKeys.length > 1) {
    const orderedKeys = [
      ...(simulatedFc?.adviceKey ? [simulatedFc.adviceKey] : []),
      ...simulatedAdviceKeys,
    ];
    const advTexts = [...new Set(orderedKeys.map(k => MULTILINGUAL_ADVICE[k]?.[userLang] || MULTILINGUAL_ADVICE[k]?.ja).filter(Boolean))];
    if (advTexts.length) finalAiAdvice = advTexts.join('\n');
  }
  // #148: 重災害時は移動を促す補助情報を地震形式と同基準で抑止する
  const isSevereDisaster = ['emergency', 'earthquake', 'typhoon', 'flood', 'fire'].includes(effectiveAdviceKey);
  const auxiliarySuppressedNote = userLang === 'en'
    ? 'Severe disaster in progress: supporting information that encourages travel (community buses, nearby bus stops, public-facility search, external transit search links) is suppressed, as in the earthquake safety response. Follow official evacuation information.'
    : userLang === 'zh'
      ? '重大灾害期间，与地震安全响应相同，抑制促进出行的辅助信息（社区公交、车站周边巴士站、公共机构搜索、外部换乘搜索链接等）。请遵从官方避难信息。'
      : '重災害時のため、移動を促す補助情報（コミュニティバス・駅周辺バス停・公的機関検索・外部乗換検索リンク等）を地震時の安全応答と同基準で抑止しています。自治体の避難情報に従ってください。';

  const webSearchUrl = `https://transit.yahoo.co.jp/search/result?from=${encodeURIComponent(fromName)}&to=${encodeURIComponent(toName)}`;
  // #148: 自転車代替の適否（直線距離の目安）と -test での外部取得停止
  const BIKE_ALT_MAX_KM = 5;
  const fromCoordForBike = getStationCoord(fromName);
  const toCoordForBike = getStationCoord(toName);
  const bikeAltDistanceKm = (fromCoordForBike && toCoordForBike)
    ? Math.round(haversineM(fromCoordForBike.lat, fromCoordForBike.lon, toCoordForBike.lat, toCoordForBike.lon) / 100) / 10
    : null;
  let bikeShareInfo = null;
  let destinationBikeShareInfo = null;
  let cyclingSuppressed = null;
  const bikeBaseEligible = !isSevereWeather && !isSevereWind && !isSnowRisk && !isDisasterRisk && !isHot && !simulatedFailure;
  if (effectiveTrainSuspended && bikeBaseEligible) {
    if (bikeAltDistanceKm !== null && bikeAltDistanceKm > BIKE_ALT_MAX_KM) {
      cyclingSuppressed = {
        reason: 'distance_too_far',
        straight_line_distance_km: bikeAltDistanceKm,
        note: userLang === 'en'
          ? `Bike-share alternative is not offered for this trip (approx. ${bikeAltDistanceKm} km straight-line, over ${BIKE_ALT_MAX_KM} km). Use rail, bus, or walking instead.`
          : userLang === 'zh'
            ? `本行程不提示共享单车替代（直线约${bikeAltDistanceKm}公里，超过${BIKE_ALT_MAX_KM}公里）。请改用铁路、巴士或步行。`
            : `この経路（直線約${bikeAltDistanceKm}km）は${BIKE_ALT_MAX_KM}kmを超えるため、シェアサイクル代替は案内しません。鉄道・バス・徒歩をご検討ください。`
      };
    } else {
      bikeShareInfo = await findNearestBikeStations(fromName, userLocation, 5, 2000, signal);
    }
  } else if (effectiveTrainSuspended && isHot && !simulatedFailure) {
    cyclingSuppressed = {
      reason: 'heat',
      note: userLang === 'en' ? 'Bike-share alternative is not offered during extreme heat (heatstroke risk).'
        : userLang === 'zh' ? '高温（中暑风险）期间不提示共享单车替代。'
        : '高温（熱中症リスク）のため、シェアサイクル代替は案内しません。'
    };
  }
  // 荒天・降雪・凍結・高温時と -test を除き、到着地点周辺のラストワンマイル用ポートを案内する。
  // リアルタイムAPIが取得できない場合は推測せず、案内ブロック自体を省略する。
  if (bikeBaseEligible) {
    destinationBikeShareInfo = await findNearestBikeStations(toName, null, 5, 2000, signal);
  }

  const displayFrom = getDisplayStationName(fromName, userLang);
  const displayTo = getDisplayStationName(toName, userLang);

  // #149: 運行可能な代替経路がない場合（route_operational=false のフォールバック）は、
  // 近距離なら駅間の直線距離から徒歩代替を提示し、出せない場合も「現在利用できる経路はありません」を明示する。
  // 重災害・特別警報時は #148 の抑止基準に従って徒歩代替を出さない。
  const WALK_ALTERNATIVE_MAX_M = 1500;
  let alternativeRouteOut = undefined;
  if (!routeOperational && routeResult?.routes?.length) {
    const resolvedFromForAlt = routeResult.from || fromName;
    const resolvedToForAlt = routeResult.to || toName;
    const altFromCoord = getStationCoord(resolvedFromForAlt);
    const altToCoord = getStationCoord(resolvedToForAlt);
    const altDistM = (altFromCoord && altToCoord)
      ? Math.round(haversineM(altFromCoord.lat, altFromCoord.lon, altToCoord.lat, altToCoord.lon))
      : null;
    const walkSuppressedBySevere = isSevereDisaster || isSevereWeather;
    if (!walkSuppressedBySevere && altDistM !== null && altDistM <= WALK_ALTERNATIVE_MAX_M) {
      const walkMin = walkMinutes(altDistM);
      const weatherCaution = isSnowRisk
        ? (userLang === 'en' ? ' Snow/ice: walkways are slippery; allow extra time.'
          : userLang === 'zh' ? '降雪/结冰时路面湿滑，请预留时间。'
          : '降雪・凍結時は足元が滑りやすいため、時間に余裕を持ってください。')
        : isRainy
          ? (userLang === 'en' ? ' Rain: walkways are slippery; allow extra time.'
            : userLang === 'zh' ? '雨天路面湿滑，请预留时间。'
            : '雨天は足元が滑りやすいため、時間に余裕を持ってください。')
          : '';
      alternativeRouteOut = {
        available: true,
        type: 'walk',
        from: displayFrom,
        to: displayTo,
        straight_line_distance_m: altDistM,
        walk_minutes: walkMin,
        directions_url: directionsUrl(altFromCoord, altToCoord),
        link_label: userLang === 'en' ? 'Walking directions' : userLang === 'zh' ? '步行路线' : '徒歩経路',
        caution: userLang === 'en'
          ? 'Walking distance/time are straight-line estimates; check the directions link for the actual route and watch for traffic signals, sidewalks, weather and luggage.' + weatherCaution
          : userLang === 'zh'
            ? '步行距离和时间为直线距离估算，请以步行路线链接确认实际路线，注意红绿灯、人行道、天气和行李。' + weatherCaution
            : '徒歩距離・時間は直線距離ベースの概算です。実際の道順は徒歩経路リンクで確認し、信号・歩道・天候・荷物に注意してください。' + weatherCaution,
      };
    } else {
      const reason = walkSuppressedBySevere ? 'severe_disaster_suppression'
        : (altDistM !== null && altDistM > WALK_ALTERNATIVE_MAX_M ? 'walking_distance_too_far' : 'no_operational_route');
      const note = reason === 'severe_disaster_suppression'
        ? (userLang === 'en'
          ? 'No usable alternative route is currently available, and walking alternatives are not offered during a severe disaster. Check official evacuation and service information.'
          : userLang === 'zh'
            ? '当前没有可用的替代路线；重大灾害期间不提示步行替代。请确认官方避难信息与运行信息。'
            : '重災害時のため徒歩代替は案内しません。現在利用できる経路はありません。自治体の避難情報と運行情報を確認してください。')
        : reason === 'walking_distance_too_far'
          ? (userLang === 'en'
            ? 'No usable route is currently available (the straight-line distance exceeds the 1.5 km walking-alternative guideline). Check service information and follow station staff instructions.'
            : userLang === 'zh'
              ? '当前没有可用的路线（站间直线距离超过步行替代参考值 1.5 公里）。请确认运行信息并遵从车站工作人员指示。'
              : '現在利用できる経路はありません（駅間の直線距離が徒歩代替の目安 1.5km を超えるため）。運休・障害の情報を確認し、駅係員の案内に従ってください。')
          : (userLang === 'en'
            ? 'No usable route is currently available. Check service information and follow station staff instructions.'
            : userLang === 'zh'
              ? '当前没有可用的路线。请确认运行信息并遵从车站工作人员指示。'
              : '現在利用できる経路はありません。運休・障害の情報を確認し、駅係員の案内に従ってください。');
      alternativeRouteOut = { available: false, reason, note };
    }
  }

  // 🚌 駅⇔コミュニティバス接続（降車後の足＝ラストマイル。目的地＝降車駅のみを案内）
  const communityBusAccess = [
    buildCommunityBusAccessBlock(toName, userLang)
  ].filter(Boolean);
  const communityBusAccessOut = communityBusAccess.length ? communityBusAccess : undefined;

  // ルートが見つからない場合は、エラー種別に応じた統一エラー応答を返す（SUCCESSを誤って返さない）
  if (routeResult && routeResult.error && routeResult.error !== 'TEST_MODE') {
    if (routeResult.error === 'AMBIGUOUS_STATION') {
      // 同名・類似駅名が複数あり、誤認リスクがあるため検索を中断し選択を促す
      const sideLabel = routeResult.side === 'from'
        ? (userLang === 'en' ? 'departure' : userLang === 'zh' ? '出发' : '出発')
        : (userLang === 'en' ? 'arrival' : userLang === 'zh' ? '到达' : '到着');
      // #64: 候補に所属路線名（ja/en/zh）を併記し、多言語ユーザーでも選択しやすくする。
      // 例: 入谷（東京メトロ日比谷線）/ 入谷（相模線）
      const candidatesDisp = (routeResult.candidates || []).map((c, i) => {
        const stationDisp = getDisplayStationName(c, userLang);
        // 括弧付き正式キー（例: 入谷（相模線））は表示名に既に路線名が含まれるため併記しない
        if (c.includes('（') || stationDisp.includes('(')) return stationDisp;
        // かな入力（「おがわまち」等）でも基準駅候補 c 自体から路線名を引けるようにする
        const directLineRefs = AMBIGUOUS_STATION_LINES[c];
        const lineRefs = directLineRefs || AMBIGUOUS_STATION_LINES[routeResult.input] || AMBIGUOUS_STATION_LINES[normalizeStationName(routeResult.input)] || [];
        const lineRef = directLineRefs ? directLineRefs[0] : lineRefs[i];
        const lineName = lineRef ? getLineDisplayName(lineRef, userLang) : '';
        if (!lineName) return stationDisp;
        // 言語に応じて括弧を切り替え（en: 半角 / ja・zh: 全角）
        return userLang === 'en' ? `${stationDisp} (${lineName})` : `${stationDisp}（${lineName}）`;
      });
      const promptMsg = userLang === 'en'
        ? `Multiple stations match "${routeResult.input}" (${sideLabel}). Please choose one: ${candidatesDisp.join(' / ')}`
        : userLang === 'zh'
          ? `「${routeResult.input}」匹配到多个车站（${sideLabel}）。请选择其一：${candidatesDisp.join(' / ')}`
          : `「${routeResult.input}」に一致する駅が複数あります（${sideLabel}）。どれかを選択してください：${candidatesDisp.join(' / ')}`;
      const disambiguation = {
        input: routeResult.input,
        side: routeResult.side,
        candidates: candidatesDisp,
        candidates_raw: routeResult.candidates, // #64: 再入力可能な正式キー（括弧付き表記）も併記
        message: promptMsg
      };
      return jsonResponse(buildErrorResponse('AMBIGUOUS_STATION', promptMsg, {
        userLang, from: displayFrom, to: displayTo, disambiguation
      }));
    }
    const errType = routeResult.error === 'STATION_NOT_FOUND' ? 'STATION_NOT_FOUND' : 'NO_ROUTE';
    // 未収録の側（出発/到着）を特定して明示する（両方不明な場合は従来どおり併記）
    const missingFrom = errType === 'STATION_NOT_FOUND' && !routeResult.from;
    const missingTo = errType === 'STATION_NOT_FOUND' && !routeResult.to;
    const sideMsg = (missingFrom && missingTo)
      ? null
      : missingFrom
        ? (userLang === 'en' ? `Departure station "${displayFrom}" is not in the route search data.`
           : userLang === 'zh' ? `出发站“${displayFrom}”不在路线检索数据中。`
           : `出発駅「${displayFrom}」は経路検索データに含まれていません。`)
        : (userLang === 'en' ? `Arrival station "${displayTo}" is not in the route search data.`
           : userLang === 'zh' ? `到达站“${displayTo}”不在路线检索数据中。`
           : `到着駅「${displayTo}」は経路検索データに含まれていません。`);
    const errMsg = errType === 'STATION_NOT_FOUND'
      ? (sideMsg || (userLang === 'en' ? `Station not found: ${displayFrom} / ${displayTo}`
         : userLang === 'zh' ? `未找到车站：${displayFrom} / ${displayTo}`
         : `駅が見つかりません：${displayFrom} / ${displayTo}`))
      : (userLang === 'en' ? `No route found from ${displayFrom} to ${displayTo}.`
         : userLang === 'zh' ? `未找到从 ${displayFrom} 到 ${displayTo} 的路线。`
         : `${displayFrom} から ${displayTo} への経路が見つかりません。`);
    return jsonResponse(buildErrorResponse(errType, errMsg, {
      userLang, from: displayFrom, to: displayTo,
      suggestion_from: routeResult.suggestion_from, suggestion_to: routeResult.suggestion_to
    }));
  }

  let routesPayload = undefined;
  const landmarkInfo = {};
  const turnbackTransferNotes = [];
  if (routeResult && routeResult.routes) {
    routesPayload = routeResult.routes.map((r, rIdx) => {
      const mappedSegments = r.segments.map(s => {
        if (s.walk) {
          return {
            // 近接異名駅（連絡駅）間の徒歩連絡セグメント
            line: userLang === 'en' ? '🚶 Walk transfer' : userLang === 'zh' ? '🚶 步行换乘' : '🚶 徒歩連絡',
            from: getDisplayStationName(s.from, userLang),
            to: getDisplayStationName(s.to, userLang),
            stops: s.stops,
            walk_minutes: s.minutes
          };
        }
        const isSegSuspended = suspendedLineNames.has(s.line) || segmentHitsBlockedEdges(s.line, s.stations, blockedEdges);
        const ld = lineDisruptions.get(s.line);
        const isSegTurnback = !isSegSuspended && segmentUsesTurnbackSection(s.line, s.stations, RAILWAY_LINES[s.line], ld?.turnbackSections);
        return {
          line: getDisplayLineName(s.line, userLang),
          from: getDisplayStationName(s.from, userLang),
          to: getDisplayStationName(s.to, userLang),
          stops: s.stops,
          ...(isSegSuspended ? { suspended: true } : {}),
          ...(isSegTurnback ? { turnback: true } : {})
        };
      });
      // 第1ルートで折り返し運転区間と別路線の乗り換えが発生する場合、終端駅・接続駅での乗換案内文を生成
      if (rIdx === 0 && mappedSegments.length >= 2) {
        for (let i = 0; i < mappedSegments.length - 1; i++) {
          const curSeg = mappedSegments[i];
          const nextSeg = mappedSegments[i + 1];
          if (curSeg.turnback && !nextSeg.turnback) {
            const st = curSeg.to;
            const note = userLang === 'en'
              ? `Turn-back transfer at ${st}: transfer from ${curSeg.line} (turn-back operation) to ${nextSeg.line}. Check platform changes and intervals.`
              : userLang === 'zh'
                ? `折返换乘提示（${st}）：请从折返运行中的${curSeg.line}换乘至${nextSeg.line}，注意发车站台变更与行车间隔。`
                : `乗換案内（折り返し運転）：${st}駅で折り返し運転中の${curSeg.line}から${nextSeg.line}へ乗り換えてください（発着番線変更・本数減少に注意）。`;
            turnbackTransferNotes.push(note);
          } else if (!curSeg.turnback && nextSeg.turnback) {
            const st = nextSeg.from;
            const note = userLang === 'en'
              ? `Turn-back transfer at ${st}: transfer from ${curSeg.line} to ${nextSeg.line} (turn-back operation). Check platform changes and intervals.`
              : userLang === 'zh'
                ? `折返换乘提示（${st}）：请从${curSeg.line}换乘至折返运行中的${nextSeg.line}，注意发车站台变更与行车间隔。`
                : `乗換案内（折り返し運転）：${st}駅で${curSeg.line}から折り返し運転中の${nextSeg.line}へ乗り換えてください（発着番線変更・本数減少に注意）。`;
            turnbackTransferNotes.push(note);
          }
        }
      }
      return {
        summary: {
          from: getDisplayStationName(r.summary.from, userLang),
          to: getDisplayStationName(r.summary.to, userLang),
          transfers: r.summary.transfers,
          total_stops: r.summary.total_stops,
          estimated_minutes: r.summary.estimated_minutes,
          main_line: getDisplayLineName(r.summary.main_line, userLang)
        },
        segments: mappedSegments
      };
    });
    // ランドマーク（施設名）から変換された場合、ユーザーへの案内として付与
    // note は言語別オブジェクト {ja,en,zh} → 応答言語(userLang)で解決
    const pickLang = (noteObj) => (noteObj && typeof noteObj === 'object' ? (noteObj[userLang] || noteObj.ja || '') : (noteObj || ''));
    if (routeResult.fromLandmark) {
      const noteStr = pickLang(routeResult.fromLandmarkNote);
      landmarkInfo.from = {
        landmark: routeResult.fromLandmark,
        nearest_station: getDisplayStationName(routeResult.from, userLang),
        note: userLang === 'en' ? `Nearest station to ${routeResult.fromLandmark}: ${getDisplayStationName(routeResult.from, userLang)}${noteStr ? ' — ' + noteStr : ''}`
          : userLang === 'zh' ? `${routeResult.fromLandmark} 的最近车站：${getDisplayStationName(routeResult.from, userLang)}${noteStr ? ' — ' + noteStr : ''}`
          : `${routeResult.fromLandmark} の最寄り駅：${getDisplayStationName(routeResult.from, userLang)}${noteStr ? ' — ' + noteStr : ''}`
      };
    }
    if (routeResult.toLandmark) {
      const noteStr = pickLang(routeResult.toLandmarkNote);
      landmarkInfo.to = {
        landmark: routeResult.toLandmark,
        nearest_station: getDisplayStationName(routeResult.to, userLang),
        note: userLang === 'en' ? `Nearest station to ${routeResult.toLandmark}: ${getDisplayStationName(routeResult.to, userLang)}${noteStr ? ' — ' + noteStr : ''}`
          : userLang === 'zh' ? `${routeResult.toLandmark} 的最近车站：${getDisplayStationName(routeResult.to, userLang)}${noteStr ? ' — ' + noteStr : ''}`
          : `${routeResult.toLandmark} の最寄り駅：${getDisplayStationName(routeResult.to, userLang)}${noteStr ? ' — ' + noteStr : ''}`
      };
    }
  }

  // 運賃カバレッジ判定（#144: ODPT 運賃対象外の事業者を含む経路では欠落とフォールバックを明示）
  const primaryRawSegments = routeResult?.routes?.[0]?.segments || [];
  const unsupportedFareLines = [...new Set(
    primaryRawSegments
      .filter(s => !s.walk && s.line)
      .filter(s => {
        const op = lineToOperatorId(s.line);
        return !op || !FARE_OPERATORS.includes(op);
      })
      .map(s => s.line)
  )];
  const fareCovered = primaryRawSegments.length === 0 ? true : unsupportedFareLines.length === 0;
  const unsupportedFareLinesDisp = unsupportedFareLines.map(l => getDisplayLineName(l, userLang));
  const fareNote = fareCovered
    ? (userLang === 'en' ? "Use search_fare tool to find station-to-station fares." :
       userLang === 'zh' ? "使用 search_fare 工具查询车站间票价。" :
       "search_fareツールで駅間運賃を検索できます。")
    : (userLang === 'en'
      ? `ODPT fare data does not cover line(s) in this route (${unsupportedFareLinesDisp.join(', ')}). Check exact fare via the fallback link.`
      : userLang === 'zh'
        ? `ODPT 票价数据未收录此路线中的线路（${unsupportedFareLinesDisp.join('、')}）。请通过备选链接查询准确票价。`
        : `この経路には ODPT 運賃データ対象外の路線（${unsupportedFareLinesDisp.join('・')}）が含まれるため、正確な運賃はフォールバックリンクでご確認ください。`);

  // #143: 出発駅までの徒歩経路リンク（user_location / from_location 指定時）
  let originWalkOut = undefined;
  const resolvedOriginName = routeResult?.from || fromName;
  const resolvedOriginCoord = winningOriginWalk?.coord || getStationCoord(resolvedOriginName);
  if (userLocation && resolvedOriginCoord) {
    const owDistM = winningOriginWalk?.m ?? Math.round(haversineM(userLocation.lat, userLocation.lon, resolvedOriginCoord.lat, resolvedOriginCoord.lon));
    const owMin = winningOriginWalk?.min ?? walkMinutes(owDistM);
    originWalkOut = {
      from_location: { lat: roundCoord(userLocation.lat, 5), lon: roundCoord(userLocation.lon, 5) },
      station: displayFrom,
      station_location: { lat: roundCoord(resolvedOriginCoord.lat, 5), lon: roundCoord(resolvedOriginCoord.lon, 5) },
      distance_m: owDistM,
      walk_minutes: owMin,
      directions_url: directionsUrl(userLocation, resolvedOriginCoord),
      link_label: userLang === 'en' ? 'Walking directions' : userLang === 'zh' ? '步行路线' : '徒歩経路'
    };
  }

  // #144: 到着駅 → 目的地座標の徒歩経路リンク（to_location 指定時）
  let destPlaceOut = undefined;
  const resolvedDestName = routeResult?.to || toName;
  const resolvedDestCoord = winningDestWalk?.coord || getStationCoord(resolvedDestName);
  if (toLocation && resolvedDestCoord) {
    const dwDistM = winningDestWalk?.m ?? Math.round(haversineM(resolvedDestCoord.lat, resolvedDestCoord.lon, toLocation.lat, toLocation.lon));
    const dwMin = winningDestWalk?.min ?? walkMinutes(dwDistM);
    destPlaceOut = {
      name: toNameLabel || undefined,
      lat: roundCoord(toLocation.lat, 5),
      lon: roundCoord(toLocation.lon, 5),
      nearest_station: displayTo,
      station_location: { lat: roundCoord(resolvedDestCoord.lat, 5), lon: roundCoord(resolvedDestCoord.lon, 5) },
      walk_distance_m: dwDistM,
      walk_minutes: dwMin,
      directions_url: directionsUrl(resolvedDestCoord, toLocation),
      direct_directions_url: userLocation ? directionsUrl(userLocation, toLocation) : undefined,
      link_label: userLang === 'en' ? 'Walking directions' : userLang === 'zh' ? '步行路线' : '徒歩経路'
    };
  }

  // 区間運休・折り返し運転の構造化サマリー（経路に関係する障害時のみ表示）
  const suspendedSectionsOut = [];
  const turnbackOperationsOut = [];
  if (disruptionAffectsRoute) {
    for (const [lineName, d] of lineDisruptions.entries()) {
      const dispLine = getDisplayLineName(lineName, userLang);
      if (d.suspendedSections.length) {
        suspendedSectionsOut.push({
          line: dispLine,
          sections: d.suspendedSections.map(sec => ({
            from: getDisplayStationName(sec.from, userLang),
            to: getDisplayStationName(sec.to, userLang),
          }))
        });
      }
      if (d.turnbackSections.length) {
        turnbackOperationsOut.push({
          line: dispLine,
          sections: d.turnbackSections.map(sec => ({
            from: getDisplayStationName(sec.from, userLang),
            to: getDisplayStationName(sec.to, userLang),
          }))
        });
      }
    }
  }

  // #146: 全線運休と一部区間運休・折り返し運転を区別する（suspended_lines は互換のため全障害路線を残す）
  const disruptedRaw = (disruptionAffectsRoute && disruptedLineNames.size) ? [...disruptedLineNames] : [];
  const fullSuspendedRaw = disruptedRaw.filter(line => lineDisruptions.get(line)?.fullLineSuspended);
  const partialSuspendedRaw = disruptedRaw.filter(line => { const d = lineDisruptions.get(line); return d && !d.fullLineSuspended; });
  const fullSuspendedOut = fullSuspendedRaw.map(line => getDisplayLineName(line, userLang));
  const partialSuspendedOut = partialSuspendedRaw.map(line => getDisplayLineName(line, userLang));

  // #147: 構造化出力に模擬事故の発生場所と既定の仮定を明示する
  let simulatedIncidentOut = undefined;
  if (simulatedFailure) {
    const ld = simulatedLine ? lineDisruptions.get(simulatedLine) : null;
    const sec0 = ld?.suspendedSections?.[0] || null;
    const tb0 = ld?.turnbackSections?.[0] || null;
    const locationSpecified = !!(ld && (ld.suspendedSections.length || ld.turnbackSections.length));
    const lineDisp = simulatedLine ? getDisplayLineName(simulatedLine, userLang) : null;
    const unsupportedType = !!simulatedFc?.unsupported;
    const serviceContinues = !!(simulatedServiceContinues && !simulatedLine && !unsupportedType);
    const assumption = unsupportedType
      ? 'unsupported_type'
      : serviceContinues
      ? 'service_continues'
      : !simulatedLine
        ? 'no_route_calculated'
        : locationSpecified ? 'location_specified' : 'full_line_suspended';
    const assumptionNote = assumption === 'unsupported_type'
      ? (userLang === 'en'
        ? 'This disruption type is not supported, so no service impact is applied and the normal route is calculated.'
        : userLang === 'zh'
          ? '未支持的障碍类型，因此不反映对运行信息的影响，仅计算正常路线。'
          : '未対応の障害種別のため、運行情報への影響は反映せず、通常経路のみを算出しています。')
      : assumption === 'service_continues'
      ? (userLang === 'en'
        ? 'This disruption type assumes service continues, so the normal route is calculated. No suspension from this disruption is applied.'
        : userLang === 'zh'
          ? '该障碍类型假设运行继续，因此计算正常路线，不反映该障碍导致的停运。'
          : '運転継続が前提の種別のため、通常経路を算出しています（この障害による運休は反映していません）。')
      : assumption === 'no_route_calculated'
      ? (userLang === 'en'
        ? 'The incident line and section were not specified, so no alternative route was calculated. This simulation does not reflect live service information.'
        : userLang === 'zh'
          ? '未指定事故线路和区间，因此未计算替代路线。本模拟未反映实际运行信息。'
          : '発生路線・区間が未指定のため、代替経路は算出していません。この結果は実際の運行情報を反映していません。')
      : assumption === 'full_line_suspended'
        ? (userLang === 'en'
          ? `The incident section was not specified, so the entire ${lineDisp} line is assumed suspended. To specify a section, write "-test <type>@<line>:<from>-<to>".`
          : userLang === 'zh'
            ? `未指定事故区间，因此假设${lineDisp}全线停运。如需指定区间，请写成“-test <类型>@<线路>:<起点>-<终点>”。`
            : `発生区間が未指定のため、${lineDisp}の全線運休と仮定しています。区間を指定するには「-test 障害種別@路線名:起点駅-終点駅」と書きます。`)
        : null;
    const pickSec = sec0 || (assumption === 'location_specified' ? tb0 : null);
    const SEV_RANK = { advisory: 1, suspension: 2, emergency: 3 };
    const sevLevels = simulatedAdviceKeys.map(k => FAILURE_SEVERITY_BY_ADVICE_KEY[k] || 'advisory');
    const severityLevel = unsupportedType ? 'unsupported' : (sevLevels.sort((a, b) => (SEV_RANK[b] || 0) - (SEV_RANK[a] || 0))[0] || undefined);
    simulatedIncidentOut = {
      failure_type: simulatedFc?.adviceKey || 'unknown',
      failure_types: simulatedAdviceKeys.length ? simulatedAdviceKeys : (unsupportedType ? [] : undefined),
      supported: !unsupportedType,
      severity_level: severityLevel,
      failure_text: simSpec.failureSpec,
      line: lineDisp,
      line_raw: simulatedLine || null,
      line_specified: !!simulatedLine,
      section_specified: locationSpecified,
      section: pickSec ? {
        from: getDisplayStationName(pickSec.from, userLang),
        to: getDisplayStationName(pickSec.to, userLang),
      } : null,
      assumption,
      assumption_note: assumptionNote || undefined,
      // #148: 模擬では ODPT/JMA/GBFS/GSI への外部取得を行わない
      external_api_called: false,
    };
  }

  const resultPayload = {
    status: simulatedFailure ? (effectiveEmergencyActive ? "EMERGENCY_MODE_ACTIVE" : "TEST_MODE") : (effectiveEmergencyActive ? "EMERGENCY_MODE_ACTIVE" : "SUCCESS"),
    from: displayFrom, to: displayTo, mode: simulatedFailure ? "TEST_MODE" : "LIVE",
    detected_language: userLang,
    detected_user_language: userLang,
    degraded_mode: apiDegraded ? true : undefined,
    // #143/#144: 徒歩経路リンク・座標候補比較・精度/直線距離注記
    origin_walk: originWalkOut,
    destination_place: destPlaceOut,
    candidate_routes: candidateRoutesOut,
    distance_basis: (originWalkOut || destPlaceOut) ? 'straight_line' : undefined,
    location_quality: locQuality || undefined,
    // 実ルート（自己完結型経路エンジンで算出）
    routes: routesPayload,
    // LLM向けの留意（実ルートの直後に配置）
    ai_transit_advice: finalAiAdvice,
    route_operational: routeOperational && (!effectiveTrainSuspended || disruptedLineNames.size > 0),
    // #146: suspended_lines は互換のため全障害路線（全線＋一部）を残し、内訳を別フィールドで示す
    suspended_lines: disruptedRaw.length ? disruptedRaw.map(line => getDisplayLineName(line, userLang)) : undefined,
    full_suspended_lines: disruptedRaw.length ? fullSuspendedOut : undefined,
    partially_suspended_lines: disruptedRaw.length ? partialSuspendedOut : undefined,
    // #147: 模擬事故の発生場所（路線・区間）と既定の仮定
    simulated_incident: simulatedIncidentOut,
    simulated_failure_types: simulatedIncidentOut?.failure_types,
    severity_level: simulatedIncidentOut?.severity_level,
    unsupported_failure_type: (simulatedIncidentOut && simulatedIncidentOut.supported === false) ? true : undefined,
    suspended_sections: suspendedSectionsOut.length ? suspendedSectionsOut : undefined,
    turnback_operations: turnbackOperationsOut.length ? turnbackOperationsOut : undefined,
    turnback_transfer_notes: (disruptionAffectsRoute && turnbackTransferNotes.length) ? turnbackTransferNotes : undefined,
    other_disrupted_lines: otherDisruptedLinesOut,
    // #149: 運行可能な経路がない場合は routes が参考表示であることを示し、代替の有無を機械可読に返す
    routes_are_reference_only: routeOperational ? undefined : true,
    alternative_route: alternativeRouteOut,
    // ランドマーク（施設名）入力時の最寄り駅案内
    landmark_info: Object.keys(landmarkInfo).length ? landmarkInfo : undefined,
    // 降車駅周辺の文化・芸能・芸術施設（到着地側のみ表示）
    destination_cultural_facilities: (!isSevereDisaster && getDestinationCulturalFacilities(routeResult.to, userLang).length)
      ? getDestinationCulturalFacilities(routeResult.to, userLang)
      : undefined,
    // #88: weatherText は出発・到着駅の県コードから組み立て済み（「地域名: 予報」形式）。地域プレフィックスは weatherText 側に含まれる
    weather_text: translateWeather(weatherText, userLang),
    // 路線情報の外部検索URLはフォールバックとして維持（重災害時は抑止）
    direct_search_url: isSevereDisaster ? undefined : ((isRainy || effectiveEmergencyActive) ? `${webSearchUrl}&useLocalBus=true&walkSpeed=slow` : webSearchUrl),
    // 運賃情報はsearch_fareツールで取得可能（非対応事業者はフォールバックリンク付きで明示）
    fare_available: fareCovered,
    fare_unsupported_lines: fareCovered ? undefined : unsupportedFareLinesDisp,
    fare_fallback_url: (fareCovered || isSevereDisaster) ? undefined : webSearchUrl,
    fare_note: fareNote,
    // 公的機関の検索案内: GPS共有があれば現在地、なければ到着駅名・バス停名を基準に表示する。
    // （ご老人等が「駅名」で公的機関を探すケースに対応。v2.36.3）
    gov_facility_search_support: isSevereDisaster ? undefined : buildGovFacilitySearchSupport(userLocation, userLang, displayTo),
    // 🚌 駅⇔コミュニティバス接続（足の悪いユーザーの駅までの足・駅からの足。重災害時は抑止）
    community_bus_access: isSevereDisaster ? undefined : communityBusAccessOut,
    auxiliary_info_suppressed: isSevereDisaster ? { reason: 'severe_disaster', note: auxiliarySuppressedNote } : undefined,
    privacy_note: privacyNote
  };

  if (!isSevereWeather && !isSnowRisk && destinationBikeShareInfo) {
    resultPayload.destination_bike_share = {
      note: userLang === 'en' ? "🚲 [Bike Share Near Destination]" :
            userLang === 'zh' ? "🚲 【到达地点附近的共享单车】" :
            "🚲 【到着地点周辺のレンタサイクル】",
      recommendation: userLang === 'en' ? "Bike-share ports near the destination are available for last-mile travel." :
        userLang === 'zh' ? "可使用到达地点附近的共享单车进行最后一段行程。" :
        "到着地点周辺のポートを、ラストワンマイルの移動に利用できます。",
      based_on: 'destination',
      stations: destinationBikeShareInfo,
      total_nearby: destinationBikeShareInfo.length,
      data_source: "docomo-cycle-tokyo GBFS + HELLOCYCLING GBFS (OpenStreet, CC BY 4.0)",
      caution: userLang === 'en' ? "Availability and return eligibility may change; check the official app." :
        userLang === 'zh' ? "可用车辆和还车状态可能变化，请通过官方应用确认。" :
        "利用可能台数・返却可否は変動するため、利用前に公式アプリでご確認ください。"
    };
  }

  if (effectiveTrainSuspended && !isSevereWeather && bikeShareInfo) {
    const ref = bikeShareInfo[0]?.reference;
    const isUserLoc = ref === 'user_location';
    resultPayload.cycling_alternative = {
      note: userLang === 'en' ? "🚲 [Transit Suspension - Bike Share Guidance]" :
            userLang === 'zh' ? "🚲 【暂停运营 - 共享单车指南】" :
            "🚲 【運転見合わせ - シェアサイクル案内】",
      recommendation: isUserLoc
        ? (userLang === 'en' ? "🚲 Nearest bike share ports from your current location:" :
           userLang === 'zh' ? "🚲 您当前位置附近的共享单车停靠点：" :
           "🚲 現在地最寄りのシェアサイクルポート：")
        : (userLang === 'en' ? "🚲 Nearest bike share ports from origin station:" :
           userLang === 'zh' ? "🚲 出发站附近的共享单车停靠点：" :
           "🚲 出発駅最寄りのシェアサイクルポート："),
      based_on: isUserLoc ? 'user_location' : 'origin_station',
      stations: bikeShareInfo, total_nearby: bikeShareInfo.length,
      straight_line_distance_km: bikeAltDistanceKm ?? undefined,
      estimated_cycling_minutes: (bikeAltDistanceKm !== null && bikeAltDistanceKm !== undefined)
        ? Math.max(1, Math.round(bikeAltDistanceKm / 12 * 60)) : undefined,
      caution: userLang === 'en'
        ? 'Cycling depends on traffic, weather and your fitness. Follow traffic rules, ride only if you feel able, and check availability in the official app before use.'
        : userLang === 'zh'
          ? '骑行受路况、天气和体力影响。请遵守交通规则，量力而行，使用前在官方应用确认可用情况。'
          : '自転車は道路事情・天候・体力に左右されます。交通ルールを守り、無理のない範囲で利用し、利用前に公式アプリで空き状況を確認してください。',
      data_source: "docomo-cycle-tokyo GBFS + HELLOCYCLING GBFS (OpenStreet, CC BY 4.0)"
    };
  }
  if (cyclingSuppressed) resultPayload.cycling_alternative_suppressed = cyclingSuppressed;

  // フェリー代替
  if (FERRY_PORT_MAP[fromName] || FERRY_PORT_MAP[toName]) {
    resultPayload.ferry_alternative = {
      note: userLang === 'en' ? "🚢 [Ferry Service Guidance]" :
            userLang === 'zh' ? "🚢 【轮渡航线指南】" :
            "🚢 【フェリー航路のご案内】",
      suggestion: userLang === 'en' ? "Use search_ferry tool for details." :
                  userLang === 'zh' ? "使用 search_ferry 工具查看详情。" :
                  "search_ferryツールで詳細を検索できます。"
    };
  }

  // 🚉 目的地（降車駅）周辺のバス停を案内する。降車後の移動手段として、コミュニティ
  // バスや振替輸送の有無に関わらず表示する。
  if (toName && !isSevereDisaster) {
    const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(toName + '駅 バス停')}`;
    resultPayload.station_bus_stops = {
      note: userLang === 'en' ? "🚉 [Bus Stops Near Your Destination]" :
            userLang === 'zh' ? "🚉 【目的地车站周边巴士站】" :
            "🚉 【目的地駅周辺バス停】",
      link: mapUrl,
      basis: communityBusAccessOut?.length ? 'community_bus_access'
           : busTransferDetected ? 'substitute_transport'
           : 'destination',
      hint: userLang === 'en' ? `Verify the nearest exit and bus stop with station staff or the bus operator near ${displayTo} Station.` :
            userLang === 'zh' ? `请向车站工作人员或巴士运营商确认${displayTo}站附近的出站口与巴士站。` :
            `${displayTo}駅での降車後の出口・バス停は、駅係員またはバス事業者の案内でご確認ください。`,
      link_label: userLang === 'en' ? `📍 Show bus stops near ${displayTo} Station on Google Maps` :
                  userLang === 'zh' ? `📍 在地图上查看${displayTo}站周边巴士站` :
                  `📍 ${displayTo}駅周辺のバス停を地図で確認`
    };
  }

  // 振替輸送
  if (effectiveTrainSuspended && busTransferDetected && busTransferDetail) {
    resultPayload.bus_transfer_alternative = {
      note: userLang === 'en' ? "🚌 [Substitutive Bus Transport]" :
            userLang === 'zh' ? "🚌 【接驳换乘巴士指南】" :
            "🚌 【振替輸送のご案内】",
      detail: translateTrainInfoDetail(busTransferDetail, userLang),
      suggestion: userLang === 'en' ? "Please inquire with station staff." :
                  userLang === 'zh' ? "请咨询车站工作人员。" :
                  "駅係員にお問い合わせください。"
    };
  }

  // 🚨 緊急避難場所の検索リンクは、災害時のみ表示する。
  // 人身事故・降雪・通常の運行障害は避難場所の適合性を意味しないためリンクを付けない。
  // （isDisasterRisk は上記で定義済み。災害系 failureAdviceKey と同期）
  const isDisasterEvacuationCase = isDisasterRisk;
  if (effectiveEmergencyActive) {
    const alertHazardType = isDisasterEvacuationCase
      ? ((simulatedFailure && selectPrimaryDisasterHazard(simulatedMatches))
        || (effectiveAdviceKey === 'emergency' ? 'tsunami' : (['earthquake', 'typhoon', 'flood', 'fire'].includes(effectiveAdviceKey) ? effectiveAdviceKey : 'typhoon')))
      : null;
    const alertSafety = alertHazardType
      ? buildDisasterTransportSafety(alertHazardType, 'ground', userLang)
      : null;
    const alertOfficialLinks = alertHazardType
      ? buildOfficialLinks({
          municipalityCode: getGsiMunicipalityCode(fromName || fromInput),
          hazardType: alertHazardType,
          userLang,
        })
      : undefined;
    let alertShelters = null;
    if (alertHazardType && GSI_SHELTER_HAZARD_FIELDS[alertHazardType]) {
      // #157: 火災（大規模な火事）・浸水（洪水）でも地震・津波と同じ構造で避難候補を返す
      const shelterOpts = simulatedFailure
        ? { skipNetwork: true, mock: true, userLocation }
        : { skipNetwork: false, mock: false, userLocation };
      alertShelters = await getGroundEmergencyShelters(fromName || fromInput, alertHazardType, userLang, shelterOpts);
      const rankedSimHazards = simulatedFailure ? rankDisasterHazards(simulatedMatches) : [];
      resultPayload.emergency_type = alertHazardType;
      resultPayload.transport_safety = alertSafety;
      resultPayload.ground_emergency_shelters = alertShelters;
      resultPayload.mock_data = alertShelters?.mock ? ['ground_emergency_shelters'] : [];
      resultPayload.official_links = alertShelters?.official_links || alertOfficialLinks;
      if (rankedSimHazards.length > 1) resultPayload.compound_hazards = rankedSimHazards;
    }
    if (alertHazardType) {
      resultPayload.presentation = buildDisasterPresentation({
        hazardType: alertHazardType,
        isSimulation: Boolean(simulatedFailure),
        containsMockCandidates: Boolean(alertShelters?.mock),
        userLang,
      });
    }
    resultPayload.emergency_alert = {
      status: "ALERT_ACTIVE",
      reason: userLang === 'en' ? (effectiveTrainSuspended ? "Train line suspension detected" : "Emergency disaster warning detected") :
              userLang === 'zh' ? (effectiveTrainSuspended ? "检测到铁路线路暂停运营" : "检测到特别预警级重大灾害") :
              (effectiveTrainSuspended ? "鉄道路線の運行不能を検知" : "特別警報級の重大災害を検知"),
      detail: delayMessage,
      note: finalAiAdvice,
      ...(alertHazardType ? {
        hazard_type: alertHazardType,
        as_of: alertShelters?.as_of || new Date().toISOString(),
        structured_guidance: alertSafety.structured_guidance,
        official_links: alertShelters?.official_links || alertOfficialLinks,
      } : {}),
      evacuation_search: isDisasterEvacuationCase ? {
        type: 'external_search_only',
        link: EMERGENCY_EVACUATION_SEARCH_URL,
        label: userLang === 'en' ? 'Search designated emergency shelters (verify with local authority)'
          : userLang === 'zh' ? '搜索指定紧急避难场所（请向当地政府核实）'
          : '指定緊急避難場所を検索（自治体の公式情報で確認）',
        disclaimer: userLang === 'en'
          ? 'This is a map search, not a verified nearest or hazard-specific shelter assignment. Follow local-authority evacuation instructions.'
          : userLang === 'zh'
            ? '这是地图搜索，并非已核实的最近或适用于该灾害的避难场所分配。请遵从当地政府的避难指示。'
            : '地図検索であり、最寄り・災害種別に適合した避難場所を確定するものではありません。自治体の避難情報に従ってください。'
      } : undefined
    };
  }

  if (simulatedFailure) { resultPayload.test_mode = true; resultPayload.simulated_failure_type = simulatedFailure; }
  // ✅ #122: content に「表示済みマークダウン」を返し、structuredContent には従来通りJSONを維持。
  // ホストLLMがJSONを要約して安全情報（運転見合わせ・緊急避難・振替輸送）を失うのを防ぐ。
  return jsonResponse(resultPayload, { displayText: buildDisplayText(resultPayload, userLang) });
}

