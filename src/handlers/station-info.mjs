/**
 * 駅情報・事業者一覧ハンドラ（モノリス分割 Phase 4b-5）
 * 依存: config / data / lib / advice / handlers/search-route（駅名解決）
 */
import { cache, odptBreaker, API_BASE_URL, API_KEY, retryOnRateLimit, DEFAULT_HTTP_HEADERS } from '../config.mjs';
import { OPERATOR_MAP, NON_RAIL_OPERATORS, RAIL_OPERATOR_LABELS } from '../data/misc.mjs';
import { RAILWAY_NAME_MAP, ODPT_RAILWAY_NAME_MAP } from '../data/station-names.mjs';
import { RAILWAY_LINES } from '../data/railway-lines.mjs';
import { TOKYO_COMMUNITY_BUSES } from '../data/bus-routes.mjs';
import { getMunicipalityDisplayName } from '../data/municipality-names.mjs';
import { getParams, jsonResponse, buildErrorResponse, handleApiError, buildGovFacilitySearchSupport, isInternalError, parseJsonResponse, isAbortError, cancelledResponse } from '../lib/common.mjs';
import { resolveLang, detectLanguage, getDisplayStationName, getLineDisplayName, getDisplayLineName, getCommunityBusDisplayName } from '../lib/lang.mjs';
import { normalizeStationName, getDestinationCulturalFacilities, STATION_TO_LINES } from './search-route.mjs';
import { resolveStationQueryName } from './route-graph.mjs';
import axios from 'axios';

// 事業者ID→路線名プレフィックス（getOperatorRoutes の路線名→事業者逆引き・内蔵グラフ補完に使用）
const LOCAL_LINE_PREFIX = {
  'JR-East': 'JR', 'TokyoMetro': '東京メトロ', 'Toei': '都営',
  'Odakyu': '小田急', 'Keio': '京王', 'Seibu': '西武', 'Tobu': '東武',
  'Keikyu': '京急', 'Keisei': '京成', 'Sotetsu': '相鉄', 'Tokyu': '東急',
  'YokohamaMunicipal': '横浜市営地下鉄', 'MIR': 'つくばエクスプレス', 'TWR': 'りんかい線',
  'Yurikamome': 'ゆりかもめ', 'Minatomirai': 'みなとみらい線', 'TsukubaExpress': 'つくばエクスプレス',
  'TokyoMonorail': '東京モノレール', 'TamaMonorail': '多摩モノレール',
  'ShonanMonorail': '湘南モノレール', 'ChibaUrbanMonorail': '千葉都市モノレール',
  'SaitamaNewUrbanTransit': '埼玉新都市交通', 'OdakyuHakone': '箱根登山線',
  'Hokuso': '北総鉄道', 'Shibayama': '芝山鉄道',
  'KantoRailway': '関東鉄道', 'SaitamaRailway': '埼玉高速鉄道', 'ToyoRapid': '東葉高速鉄道'
};

/**
 * #130: get_station_info の operator 引数を OPERATOR_MAP + NON_RAIL_OPERATORS の両方から解決する。
 * - AGT / モノレール / 路面電車（yurikamome, toden 等）も正しく ODPT 事業者ID（必要なら路線ID）へ変換する。
 * - バス・フェリー事業者や未知の事業者キーは無指定にフォールバックせず supported: false を返す。
 */
export function resolveStationOperator(rawOperator) {
  const key = String(rawOperator || '').trim().toLowerCase();
  if (!key) return { specified: false, key: null, opId: null, railwayId: null, supported: true, category: null, meta: null };
  if (OPERATOR_MAP[key]) {
    return { specified: true, key, opId: OPERATOR_MAP[key], railwayId: null, supported: true, category: 'rail', meta: null };
  }
  const nonRail = NON_RAIL_OPERATORS[key];
  if (nonRail) {
    if (nonRail.type === 'bus' || nonRail.type === 'ferry') {
      return { specified: true, key, opId: nonRail.id, railwayId: null, supported: false, category: nonRail.type, meta: nonRail };
    }
    return { specified: true, key, opId: nonRail.id, railwayId: nonRail.railwayId || null, supported: true, category: nonRail.type, meta: nonRail };
  }
  return { specified: true, key, opId: null, railwayId: null, supported: false, unknown: true, category: null, meta: null };
}

/**
 * #130: 内蔵グラフの路線名が指定事業者（resolveStationOperator の結果）に属するか判定する。
 */
export function lineBelongsToStationOperator(lineName, opResolved) {
  if (!opResolved || !opResolved.specified) return true;
  if (!lineName) return false;
  if (opResolved.railwayId) {
    const exactName = ODPT_RAILWAY_NAME_MAP[opResolved.railwayId];
    if (exactName) return lineName === exactName;
  }
  const opId = opResolved.opId;
  if (!opId) return false;
  if (opId === 'JR-East') return lineName.startsWith('JR') || lineName === '京浜東北線';
  if (opId === 'TokyoMetro') return lineName.startsWith('東京メトロ') || lineName === '丸ノ内線支線';
  if (opId === 'Toei') return lineName.startsWith('都営') || lineName === '都電荒川線' || lineName === '日暮里舎人ライナー';
  if (opId === 'Keisei') return lineName.startsWith('京成') || lineName === '東成田線';
  const prefix = LOCAL_LINE_PREFIX[opId];
  return !!(prefix && lineName.startsWith(prefix));
}

function buildInternalStationFallback(stationName, userLang, opResolved = null) {
  const allLocalLines = STATION_TO_LINES[stationName] || [];
  // #130: operator 指定がある場合は該当事業者の路線だけに絞る（他社路線を混ぜない）
  const localLines = opResolved?.specified
    ? allLocalLines.filter(entry => lineBelongsToStationOperator(entry.line, opResolved))
    : allLocalLines;
  if (localLines.length === 0) return null;
  const displayStation = getDisplayStationName(stationName, userLang);
  const fallbackResults = localLines.map(entry => ({
    id: `local:${entry.line}:${stationName}`,
    name: displayStation,
    code: `${entry.index + 1}`,
    line: getLineDisplayName(entry.line, userLang),
    source: 'internal_graph'
  }));
  return jsonResponse({
    status: "SUCCESS", detected_language: userLang, station: displayStation,
    operator: opResolved?.specified ? opResolved.key : undefined,
    source: "internal_graph_fallback", results: fallbackResults,
    note: userLang === 'en'
      ? "This station is not in the ODPT dataset or ODPT is unavailable; shown from the built-in route graph."
      : userLang === 'zh'
        ? "该车站不在ODPT数据集中或ODPT暂时不可用，已从内置路线图显示。"
        : "この駅はODPTデータにないかODPTが利用できないため、内蔵路線グラフから表示しています。",
    cultural_facilities: getDestinationCulturalFacilities(stationName, userLang).length
      ? getDestinationCulturalFacilities(stationName, userLang) : undefined,
    gov_facility_search_support: buildGovFacilitySearchSupport(null, userLang, displayStation)
  });
}

function buildInternalOperatorFallback(opId, opKey, opMeta, userLang, degradedReason = 'ODPT_UNAVAILABLE') {
  const fallbackPrefix = LOCAL_LINE_PREFIX[opId];
  const internalRoutes = fallbackPrefix ? Object.entries(RAILWAY_LINES)
    .filter(([lineName]) => opMeta.railwayId
      ? lineName === ODPT_RAILWAY_NAME_MAP[opMeta.railwayId]
      : (lineName === fallbackPrefix || lineName.startsWith(fallbackPrefix)))
    .map(([lineName, stationsArr]) => ({
      railway: getLineDisplayName(lineName, userLang),
      id: `local:${lineName}`,
      stations: stationsArr.map((st, idx) => ({ index: idx, name: getDisplayStationName(st, userLang) })),
      station_count: stationsArr.length,
      source: 'internal_graph'
    })) : [];
  if (!internalRoutes.length) return null;
  return jsonResponse({
    status: 'SUCCESS',
    degraded: true,
    degraded_reason: degradedReason,
    detected_language: userLang,
    operator_name: opKey,
    type: opMeta.type,
    routes: internalRoutes,
    total_routes: internalRoutes.length,
    website: opMeta.website || null
  });
}

export async function getStationInfo(args, ctx = {}) {
  const signal = ctx?.signal || null;
  const rawStation = args.station_name || '';
  const { stationName } = resolveStationQueryName(rawStation);
  const opResolved = resolveStationOperator(args.operator);
  const operator = opResolved.opId;
  const userLang = resolveLang(args) || detectLanguage(rawStation) || 'ja';
  if (isAbortError(null, signal)) return cancelledResponse(userLang);
  if (!rawStation || !String(rawStation).trim()) {
    const msg = userLang === 'en' ? 'Please specify a station name.' : userLang === 'zh' ? '请指定车站名称。' : '駅名を指定してください。';
    return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang }));
  }
  // #130: バス・フェリーなど駅検索の対象外事業者や未知の事業者キーは無指定扱いにせず明示エラーを返す
  if (opResolved.specified && !opResolved.supported) {
    let msg;
    if (opResolved.category === 'bus') {
      msg = userLang === 'en'
        ? `Operator "${args.operator}" is a bus operator and not supported by get_station_info. Please use search_bus instead.`
        : userLang === 'zh'
          ? `运营商「${args.operator}」为公交运营商，get_station_info 不支持查询，请改用 search_bus。`
          : `事業者「${args.operator}」はバス事業者のため get_station_info の対象外です。search_bus をご利用ください。`;
    } else if (opResolved.category === 'ferry') {
      msg = userLang === 'en'
        ? `Operator "${args.operator}" is a ferry operator and not supported by get_station_info. Please use list_ferry_ports or search_ferry instead.`
        : userLang === 'zh'
          ? `运营商「${args.operator}」为渡轮运营商，get_station_info 不支持查询，请改用 list_ferry_ports 或 search_ferry。`
          : `事業者「${args.operator}」はフェリー事業者のため get_station_info の対象外です。list_ferry_ports / search_ferry をご利用ください。`;
    } else {
      msg = userLang === 'en'
        ? `Unknown operator "${args.operator}". Check list_transit_operators for valid operator keys.`
        : userLang === 'zh'
          ? `未知的运营商「${args.operator}」。请通过 list_transit_operators 查看可用的运营商标识。`
          : `未対応の事業者指定です（${args.operator}）。list_transit_operators で利用可能な事業者キーを確認してください。`;
    }
    return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang, operator: args.operator }));
  }
  if (!odptBreaker.canExecute()) return buildInternalStationFallback(stationName, userLang, opResolved) || jsonResponse(buildErrorResponse('CIRCUIT_BREAKER_OPEN', 'ODPT APIが利用できません。', { userLang, station: stationName, breakerName: odptBreaker.name, breakerState: odptBreaker.state }));
  try {
    const queryExtra = { 'dc:title': stationName };
    if (opResolved.railwayId) queryExtra['odpt:railway'] = `odpt.Railway:${opResolved.railwayId}`;
    const response = await retryOnRateLimit(
      () => axios.get(`${API_BASE_URL}/odpt:Station`, { params: getParams(operator, queryExtra), timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal }),
      { label: 'station-info/odpt:Station', signal }
    );
    const parsed = parseJsonResponse(response.data);
    const stations = Array.isArray(parsed) ? parsed : [];
    odptBreaker.onSuccess();
    const displayStation = getDisplayStationName(stationName, userLang);
    if (!stations || stations.length === 0) {
      // #53 / #130: ODPTに無い駅（JR・私鉄の多く）は内蔵グラフからフォールバックする。
      // operator 指定がある場合は該当事業者の路線だけに絞り、0件なら他社路線を返さず STATION_NOT_FOUND とする。
      const localFallback = buildInternalStationFallback(stationName, userLang, opResolved);
      if (localFallback) return localFallback;
      const msg = opResolved.specified
        ? (userLang === 'en' ? `No station info found for ${displayStation} (operator: ${args.operator}).`
          : userLang === 'zh' ? `未找到 ${displayStation}（运营商：${args.operator}）的车站信息。`
            : `${displayStation} に指定事業者（${args.operator}）の駅情報は見つかりませんでした。`)
        : (userLang === 'en' ? `No station info found for ${displayStation}.`
          : userLang === 'zh' ? `未找到 ${displayStation} 的车站信息。`
            : '駅情報が見つかりませんでした。');
      return jsonResponse(buildErrorResponse('STATION_NOT_FOUND', msg, { userLang, station: displayStation, operator: opResolved.specified ? args.operator : undefined }));
    }
    return jsonResponse({
      status: "SUCCESS",
      detected_language: userLang,
      station: displayStation,
      operator: opResolved.specified ? opResolved.key : undefined,
      // 🔴 results[].name も表示言語に合わせ、owl:sameAs 由来 ID と路線・事業者を含める
      results: stations.map(s => {
        const rawId = s?.['owl:sameAs'] || s?.['@id'] || '';
        const rwRaw = (s?.['odpt:railway'] || '').replace(/^odpt[.:]Railway:/, '');
        const opRaw = (s?.['odpt:operator'] || '').replace(/^odpt[.:]Operator:/, '');
        return {
          id: rawId.replace(/^odpt[.:]Station:/, ''),
          name: getDisplayStationName(s?.['dc:title'], userLang),
          code: s?.['odpt:stationCode'],
          ...(rwRaw ? { line: rwRaw } : {}),
          ...(opRaw ? { operator: opRaw } : {})
        };
      }),
      // 駅周辺の文化施設（search_route と同じ自動選出ルーチン: LANDMARK_DEFS + 明示定義）
      cultural_facilities: getDestinationCulturalFacilities(stationName, userLang).length
        ? getDestinationCulturalFacilities(stationName, userLang)
        : undefined,
      // 公的機関の検索案内（駅名基準・v2.36.3 と同設計。駅検索でも表示する）
      gov_facility_search_support: buildGovFacilitySearchSupport(null, userLang, displayStation)
    });
  } catch (error) {
    if (isAbortError(error, signal)) {
      odptBreaker.releaseHalfOpenProbe();
      return cancelledResponse(userLang);
    }
    // ODPTが認証/API障害中でも、内蔵グラフにある駅（operator指定時は該当事業者のみ）は案内を継続する。
    const localFallback = buildInternalStationFallback(stationName, userLang, opResolved);
    if (localFallback) {
      if (!isInternalError(error)) odptBreaker.onFailure(error);
      return localFallback;
    }
    if (!isInternalError(error)) odptBreaker.onFailure(error);
    return handleApiError(error, { userLang, station: stationName, api: 'ODPT' });
  }
}

export async function listCommunityBuses(args, ctx = {}) {
  const userLang = resolveLang(args) || 'ja';
  if (isAbortError(null, ctx?.signal)) return cancelledResponse(userLang);
  const sorted = [...TOKYO_COMMUNITY_BUSES].sort((a, b) => a.municipality.localeCompare(b.municipality, 'ja'));
  return jsonResponse({
    status: "SUCCESS",
    detected_language: userLang,
    title: userLang === 'en' ? "🚌 Tokyo Community Buses" : userLang === 'zh' ? "🚌 东京都社区公交一览" : "🚌 東京都コミュニティバス一覧",
    note: userLang === 'en' ? "41 community buses across Tokyo wards/cities (source: Tokyo Bus Association tokyobus.or.jp). Timetables & routes are available on each municipality's official site." :
          userLang === 'zh' ? "东京都23区及多摩地区的41条社区公交（来源：东京巴士协会 tokyobus.or.jp）。时刻表与路线请参见各自治体官网。" :
          "東京都23区・多摩地域の41コミュニティバス（出典: 東京バス協会 tokyobus.or.jp）。時刻表・路線は各自治体公式サイトでご確認ください。",
    total: sorted.length,
    // 🔴 v2.58.3: バス名と自治体名を多言語化する。
    //   従来は name / municipality が常に日本語のまま返され、
    //   en / zh の利用者に全41件が日本語で応答されていた（実測）。
    //   COMMUNITY_BUS_NAME_MAP（バス名）と MUNICIPALITY_DISPLAY_NAMES（自治体名）を使う。
    community_buses: sorted.map(b => ({
      municipality: getMunicipalityDisplayName(b.municipality, userLang),
      name: getCommunityBusDisplayName(b.name, userLang),
      url: b.url
    })),
    source: "https://www.tokyobus.or.jp/sp/"
  });
}

export async function listTransitOperators(args, ctx = {}) {
  const userLang = resolveLang(args) || 'ja';
  if (isAbortError(null, ctx?.signal)) return cancelledResponse(userLang);
  const typeFilter = args?.type_filter || 'all';
  const tl = { ja: { rail: '鉄道', agt: 'AGT', monorail: 'モノレール', tram: '路面電車', bus: '路線バス', ferry: '水上バス・フェリー' }, en: { rail: 'Railway', agt: 'AGT', monorail: 'Monorail', tram: 'Tram', bus: 'Bus', ferry: 'Water bus / Ferry' }, zh: { rail: '铁路', agt: 'AGT', monorail: '单轨电车', tram: '路面电车', bus: '路线巴士', ferry: '水上巴士、渡轮' } }[userLang] || {};
  const seenIds = new Set();
  const railOps = Object.entries(OPERATOR_MAP).map(([k, id]) => {
    const lb = RAIL_OPERATOR_LABELS[id];
    const label = lb ? (lb[userLang] || lb.ja || id) : id;
    return { key: k, id, type: 'rail', typeLabel: tl.rail, label };
  }).filter(o => !seenIds.has(o.id) && seenIds.add(o.id));
  const nonRail = Object.entries(NON_RAIL_OPERATORS).map(([k, op]) => ({ key: k, id: op.id, type: op.type, typeLabel: tl[op.type] || op.type, label: userLang === 'en' ? op.labelEn : userLang === 'zh' ? op.labelZh : op.label, description: userLang === 'en' ? (op.descEn || op.description) : userLang === 'zh' ? (op.descZh || op.description) : op.description, website: op.website }));
  let all = [...railOps, ...nonRail];
  if (typeFilter !== 'all') all = all.filter(op => op.type === typeFilter);
  return jsonResponse({ status: "SUCCESS", detected_language: userLang, type_filter: typeFilter, total_operators: all.length, operators: all });
}

export async function getOperatorRoutes(args, ctx = {}) {
  const signal = ctx?.signal || null;
  const userLang = resolveLang(args) || 'ja';
  const rawOpKey = String(args.operator_name || '').trim();
  const opKey = rawOpKey;
  const opKeyLower = rawOpKey.toLowerCase();
  if (isAbortError(null, signal)) return cancelledResponse(userLang);
  const unknownOpMsg = (k) => userLang === 'en'
    ? `Unknown operator: ${k}. Check available keys with list_transit_operators.`
    : userLang === 'zh'
      ? `未知运营商：${k}。请使用 list_transit_operators 查看可用键名。`
      : `不明: ${k}。list_transit_operators で確認。`;
  if (!opKey) {
    const emptyMsg = userLang === 'en'
      ? 'Please specify operator_name.'
      : userLang === 'zh'
        ? '请指定 operator_name。'
        : 'operator_name を指定。';
    return jsonResponse(buildErrorResponse('INVALID_INPUT', emptyMsg, { userLang }));
  }
  let opId, opMeta;
  const normKey = RAILWAY_NAME_MAP[opKey] || RAILWAY_NAME_MAP[opKeyLower] || opKey;
  if (NON_RAIL_OPERATORS[opKey]) { opMeta = NON_RAIL_OPERATORS[opKey]; opId = opMeta.id; }
  else if (NON_RAIL_OPERATORS[opKeyLower]) { opMeta = NON_RAIL_OPERATORS[opKeyLower]; opId = opMeta.id; }
  else if (OPERATOR_MAP[opKey]) { opId = OPERATOR_MAP[opKey]; opMeta = { type: 'rail' }; }
  else if (OPERATOR_MAP[opKeyLower]) { opId = OPERATOR_MAP[opKeyLower]; opMeta = { type: 'rail' }; }
  else if (OPERATOR_MAP[normKey]) { opId = OPERATOR_MAP[normKey]; opMeta = { type: 'rail' }; }
  else if (RAILWAY_NAME_MAP[opKey] || RAILWAY_NAME_MAP[opKeyLower]) {
    const nk = RAILWAY_NAME_MAP[opKey] || RAILWAY_NAME_MAP[opKeyLower];
    if (OPERATOR_MAP[nk]) { opId = OPERATOR_MAP[nk]; opMeta = { type: 'rail' }; }
    // 路線名（例: 東武伊勢崎線・東武野田線）から事業者を逆引き。
    // アーバンパークライン→東武野田線 のように RAILWAY_NAME_MAP の値が路線名の場合、
    // OPERATOR_MAP には事業者キーしか無いため、LOCAL_LINE_PREFIX（事業者ID→日本語プレフィックス）で
    // 前方一致する事業者を特定する（東武野田線 → 東武 → Tobu）。
    else {
      const matched = Object.entries(LOCAL_LINE_PREFIX).find(([opIdCand, prefix]) => nk.startsWith(prefix) && Object.values(OPERATOR_MAP).includes(opIdCand));
      if (matched) { opId = matched[0]; opMeta = { type: 'rail' }; }
      else return jsonResponse(buildErrorResponse('INVALID_INPUT', unknownOpMsg(opKey), { userLang }));
    }
  }
  // list_transit_operators が表示する id（例: Toei, MIR, TWR, TokyoMonorail）でも解決可能に。
  // OPERATOR_MAP の id（Toei = 都営地下鉄）を NON_RAIL_OPERATORS（toden: id='Toei'）より先に照合する。
  else if (Object.values(OPERATOR_MAP).some(id => (id || '').toLowerCase() === opKeyLower)) {
    opId = Object.values(OPERATOR_MAP).find(id => (id || '').toLowerCase() === opKeyLower);
    opMeta = { type: 'rail' };
  }
  else if (Object.values(NON_RAIL_OPERATORS).some(op => (op.id || '').toLowerCase() === opKeyLower)) {
    opMeta = Object.values(NON_RAIL_OPERATORS).find(op => (op.id || '').toLowerCase() === opKeyLower);
    opId = opMeta.id;
  }
  else return jsonResponse(buildErrorResponse('INVALID_INPUT', unknownOpMsg(opKey), { userLang }));
  // バス・フェリー事業者は get_operator_routes（odpt:Railway）対象外のため専用ツールへ誘導する
  if (opMeta?.type === 'bus' || opMeta?.type === 'ferry') {
    const redirectMsg = opMeta.type === 'bus'
      ? (userLang === 'en'
        ? `Operator "${opKey}" is a bus operator and not supported by get_operator_routes. Please use search_bus or list_community_buses instead.`
        : userLang === 'zh'
          ? `运营商「${opKey}」为公交运营商，get_operator_routes 不支持查询，请改用 search_bus 或 list_community_buses。`
          : `事業者「${opKey}」はバス事業者のため get_operator_routes の対象外です。search_bus / list_community_buses をご利用ください。`)
      : (userLang === 'en'
        ? `Operator "${opKey}" is a ferry operator and not supported by get_operator_routes. Please use list_ferry_ports or search_ferry instead.`
        : userLang === 'zh'
          ? `运营商「${opKey}」为渡轮运营商，get_operator_routes 不支持查询，请改用 list_ferry_ports 或 search_ferry。`
          : `事業者「${opKey}」はフェリー事業者のため get_operator_routes の対象外です。list_ferry_ports / search_ferry をご利用ください。`);
    return jsonResponse(buildErrorResponse('INVALID_INPUT', redirectMsg, { userLang, operator: opKey }));
  }
  if (!odptBreaker.canExecute()) {
    // 🔴 v2.58.41: ODPT ブレーカー OPEN 時は内蔵 RAILWAY_LINES から路線一覧を組み立てて返す
    return buildInternalOperatorFallback(opId, opKey, opMeta, userLang, 'ODPT_BREAKER_OPEN')
      || jsonResponse(buildErrorResponse('CIRCUIT_BREAKER_OPEN', 'ODPT API利用不可。', { userLang }));
  }
  try {
    // 🔴 v2.58.10: 素の axios.get だったため 429 を 1 回食らうと即 ERROR になっていた
    //   （probe-all-lang の get_operator_routes en/zh が FAIL した直接原因）。
    //   retryOnRateLimit 経由にしてセマフォ・最小間隔・総予算付きリトライの配下に置く。
    // 🔴 v2.58.41: BOM 付き / text/plain で文字列化した JSON 応答も parseJsonResponse で確実に復号する。
    let railways = parseJsonResponse((await retryOnRateLimit(() => axios.get(`${API_BASE_URL}/odpt:Railway`, { params: { 'acl:consumerKey': API_KEY, 'odpt:operator': `odpt.Operator:${opId}` }, timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal }), { label: 'odpt:Railway', signal })).data);
    if (!Array.isArray(railways)) throw new Error('odpt:Railway response is not an array');
    if (opMeta.railwayId) { const tid = `odpt.Railway:${opMeta.railwayId}`; railways = railways.filter(r => r?.['owl:sameAs'] === tid); }
    odptBreaker.onSuccess();
    const routes = railways.map(r => ({
      railway: getDisplayLineName(r['dc:title'], userLang), id: r['owl:sameAs'],
      stations: (r['odpt:stationOrder'] || []).map((so, idx) => {
        const title = so['odpt:stationTitle'] || {};
        return { index: idx, name: title[userLang === 'zh' ? 'zh-Hans' : userLang] || title.ja || title.en || Object.values(title)[0] || `駅${idx}` };
      }),
      station_count: r['odpt:stationOrder']?.length || 0,
      _rawTitle: r['dc:title']
    }));
    // #53: ODPTに駅データが無い事業者（JR東日本等）は、内蔵 RAILWAY_LINES から補完する。
    // ODPT の odpt:Railway は路線定義を返すが、odpt:stationOrder が空（0駅）の路線が多い。
    // 内蔵グラフに同名路線（表記ゆれ吸収）があれば駅一覧を埋め、ODPT に無い路線
    // （例: 鶴見線）は事業者プレフィックスで追加する。
    const prefix = LOCAL_LINE_PREFIX[opId];
    const odptLineNorm = (name) => (name || '').replace(/[・\s]/g, '');
    // #fix: ODPT が stationOrder を返さない愛称路線（東武スカイツリーライン・東武アーバンパークライン等）は、
    // 路線ID（例: odpt.Railway:Tobu.TobuSkytree）を ODPT_RAILWAY_NAME_MAP で内部グラフ路線名に解決し、
    // 内蔵 RAILWAY_LINES の駅で補完する。タイトル文字列比較だと愛称と正式名が不一致で 0 駅のままになるため。
    for (const rt of routes) {
      if (rt.station_count > 0) continue;
      const shortId = String(rt.id || '').replace('odpt.Railway:', '');
      const internalName = ODPT_RAILWAY_NAME_MAP[shortId];
      if (!internalName || !RAILWAY_LINES[internalName]) continue;
      let fillStations = RAILWAY_LINES[internalName];
      // スカイツリーラインは伊勢崎線の浅草〜東武動物公園区間（久喜〜伊勢崎は含まない）
      if (shortId === 'Tobu.TobuSkytree') {
        const idx = fillStations.indexOf('東武動物公園');
        if (idx >= 0) fillStations = fillStations.slice(0, idx + 1);
      }
      // 押上-曳舟ブランチは2駅のみ
      if (shortId === 'Tobu.TobuSkytreeBranch') {
        fillStations = ['押上', '曳舟'];
      }
      rt.stations = fillStations.map((st, idx) => ({ index: idx, name: getDisplayStationName(st, userLang) }));
      rt.station_count = fillStations.length;
      rt._internalName = internalName;
      rt.source = 'internal_graph';
    }
    const routesWithFallback = [...routes];
    // 🔴 v2.58.41: railwayId（都電荒川線・日暮里・舎人ライナー等の単一路線）を指定された事業者では
    //   事業者プレフィックスによる内蔵路線の追加を行わない（都営バス・都営地下鉄4線が都電に混入していた）。
    if (prefix && !opMeta.railwayId) {
      for (const [lineName, stationsArr] of Object.entries(RAILWAY_LINES)) {
        // 内蔵路線がこの事業者に属するか（単一路線事業者は完全一致も許可）
        const belongsToOperator = lineName === prefix || lineName.startsWith(prefix);
        if (!belongsToOperator) continue;
        const normLocal = odptLineNorm(lineName === prefix ? lineName : lineName.replace(prefix, ''));
        // ODPT に既に同名路線（日本語生タイトルまたは路線名との比較）がある場合は、駅が空なら埋める
        const existing = routesWithFallback.find(rt => {
          // IDベースで補完済みの愛称路線（_internalName）はタイトル比較不要で直接マッチ
          if (rt._internalName === lineName) return true;
          const raw = rt._rawTitle || rt.railway;
          const normRt = odptLineNorm(raw);
          return normRt === normLocal || normRt.includes(normLocal) || normLocal.includes(normRt);
        });
        if (existing) {
          if (!existing.station_count) {
            existing.stations = stationsArr.map((st, idx) => ({ index: idx, name: getDisplayStationName(st, userLang) }));
            existing.station_count = stationsArr.length;
          }
          continue;
        }
        // ODPT に無い内蔵路線（例: 鶴見線）を追加
        routesWithFallback.push({
          railway: getLineDisplayName(lineName, userLang),
          id: `local:${lineName}`,
          stations: stationsArr.map((st, idx) => ({ index: idx, name: getDisplayStationName(st, userLang) })),
          station_count: stationsArr.length,
          source: 'internal_graph'
        });
      }
    }
    // 内部照合用 _rawTitle を削除して返却
    const cleanRoutes = routesWithFallback.map(rt => {
      const { _rawTitle, _internalName, ...rest } = rt;
      return rest;
    });
    return jsonResponse({ status: "SUCCESS", detected_language: userLang, operator_name: opKey, type: opMeta.type, routes: cleanRoutes, total_routes: cleanRoutes.length, website: opMeta.website || null });
  } catch (error) {
    if (isAbortError(error, signal)) {
      odptBreaker.releaseHalfOpenProbe();
      return cancelledResponse(userLang);
    }
    // 🔴 #95: 内部エラー（実装バグ）はブレーカー失敗として数えない（#91 方針との整合）。
    if (!isInternalError(error)) odptBreaker.onFailure(error);
    // 🔴 v2.58.10: ODPT が落ちても内蔵 RAILWAY_LINES から事業者の路線一覧を組み立てて返す。
    //   従来は ERROR を返していたため、レート制限や障害時に「路線一覧が出ない」だけでなく
    //   回帰プローブまで FAIL していた。内蔵データが無い事業者のみエラーにする。
    const internalFallback = buildInternalOperatorFallback(opId, opKey, opMeta, userLang, 'ODPT_UNAVAILABLE');
    if (internalFallback) return internalFallback;
    return handleApiError(error, { userLang });
  }
}
