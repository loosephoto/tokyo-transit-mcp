/**
 * 地震時安全レスポンス・国土地理院指定緊急避難場所（モノリス分割 Phase 4a）
 * 依存: config / data/misc / data/railway-lines / lib/geo / lib/common
 */
import { cache, DEFAULT_HTTP_HEADERS } from '../config.mjs';
import { GSI_MUNICIPALITY_CODES, GSI_MUNICIPALITY_LABELS, GSI_SHELTER_HAZARD_FIELDS,
         MULTILINGUAL_ADVICE, EMERGENCY_EVACUATION_SEARCH_URL } from '../data/misc.mjs';
import { STATION_COORDS } from '../data/railway-lines.mjs';
import { STATION_COORDS_EXTRA } from '../data/station-coords-extra.mjs';
import { haversineDistance } from '../lib/geo.mjs';
import { jsonResponse, parseJsonResponse } from '../lib/common.mjs';
import { toJapaneseStationName } from '../lib/lang.mjs';
import axios from 'axios';

// 避難場所検索の基準座標。STATION_COORDS（主要駅）に無い駅は STATION_COORDS_EXTRA
// （ODPT geo + JR検証済み）で補う。weather.mjs / search-route.mjs と同じ統合パターン。
// 従来は STATION_COORDS のみを見ていたため、GSI_MUNICIPALITY_CODES 登録済みでも
// 竹芝・新橋・大手町・羽田空港等 14 地点が座標未解決で常に null を返していた（実測）。
const SHELTER_COORD_LOOKUP = {};
for (const [k, v] of Object.entries(STATION_COORDS)) SHELTER_COORD_LOOKUP[k] = v;
for (const [k, v] of Object.entries(STATION_COORDS_EXTRA)) {
  if (SHELTER_COORD_LOOKUP[k]) continue;
  SHELTER_COORD_LOOKUP[k] = Array.isArray(v) ? { lat: v[0], lon: v[1] } : v;
}
// 羽田空港（汎用キー）は第1・第2ターミナル座標を基準点として補完する
if (!SHELTER_COORD_LOOKUP['羽田空港'] && SHELTER_COORD_LOOKUP['羽田空港第1・第2ターミナル']) {
  SHELTER_COORD_LOOKUP['羽田空港'] = SHELTER_COORD_LOOKUP['羽田空港第1・第2ターミナル'];
}

export function buildEarthquakeTransportSafety(transport, userLang = 'ja') {
  const water = transport === 'water';
  const messages = water
    ? {
        ja: {
          title: '🚨 【地震時：水上交通の安全確保】',
          action: 'フェリー・水上バスの検索結果は運航可否を保証しないため、航路の利用・乗船を中止してください。',
          guidance: [
            '乗船前: 岸辺・桟橋・水面から離れ、自治体の避難情報に従って指定避難場所または高台へ避難してください。',
            '乗船中: 自己判断で下船・入水せず、船長・乗組員の指示に従ってください。',
            '津波警報・注意報や港の閉鎖情報を確認し、安全宣言まで水路での移動を再開しないでください。'
          ]
        },
        en: {
          title: '🚨 [Earthquake: Water-Transport Safety]',
          action: 'Do not board or rely on ferry/water-bus routes: search results cannot confirm safe operation after an earthquake.',
          guidance: [
            'Before boarding: move away from shorelines, piers, and the water. Follow official evacuation information to designated shelters or higher ground.',
            'On board: do not disembark or enter the water on your own. Follow the captain and crew instructions.',
            'Do not resume water travel until tsunami/port-closure notices are lifted and safety is officially confirmed.'
          ]
        },
        zh: {
          title: '🚨 【地震时：水上交通安全】',
          action: '地震后无法保证轮渡或水上巴士安全运行，请停止乘船和水路出行。',
          guidance: [
            '登船前：远离岸边、码头和水面，遵照官方避难信息前往指定避难场所或高处。',
            '乘船中：不要自行下船或进入水中，请遵从船长和船员的指示。',
            '在海啸、港口关闭等警报解除且官方确认安全前，不要恢复水路出行。'
          ]
        }
      }
    : {
        ja: {
          title: '🚨 【地震時：地上交通の安全確保】',
          action: '鉄道・トラム・バス等は安全確認のため運転見合わせとなる可能性が高いため、通常経路の利用を中止してください。',
          guidance: [
            '揺れが収まるまで、落下物・ガラス・架線等から離れ、係員や自治体の指示に従ってください。',
            '駅・停留所では勝手に線路、道路、ホーム端へ移動せず、安全な場所で情報を確認してください。',
            '運転再開・代替輸送・避難情報が公式に発表されるまで、移動の継続や別経路への乗換を急がないでください。'
          ]
        },
        en: {
          title: '🚨 [Earthquake: Ground-Transport Safety]',
          action: 'Rail, tram, and bus services may be suspended for safety checks. Do not proceed using normal route results.',
          guidance: [
            'Until shaking stops, stay clear of falling objects, glass, and overhead wires; follow staff and local-authority instructions.',
            'At stations and stops, do not move onto tracks, roads, or platform edges. Remain in a safe place and check official information.',
            'Do not rush to continue travel or change routes until official restart, substitute-service, or evacuation information is issued.'
          ]
        },
        zh: {
          title: '🚨 【地震时：地面交通安全】',
          action: '铁路、有轨电车和公交可能因安全检查暂停运行，请停止按常规路线继续出行。',
          guidance: [
            '震动停止前请远离高空坠物、玻璃和架空电线，遵从工作人员及当地政府指示。',
            '在车站和站点不要进入轨道、道路或站台边缘，应在安全处查看官方信息。',
            '在官方发布恢复运行、替代交通或避难信息前，不要急于继续出行或换乘其他路线。'
          ]
        }
      };
  return messages[userLang] || messages.ja;
}

export function isEarthquakeSimulation(testAdv) {
  return testAdv?.failureAdviceKey === 'earthquake';
}

function normalizeShelterLocation(location) {
  const raw = String(location || '').trim();
  if (!raw) return '';
  if (GSI_MUNICIPALITY_CODES[raw] || SHELTER_COORD_LOOKUP[raw]) return raw;
  const ja = toJapaneseStationName(raw);
  const candidates = [ja, ja.replace(/(?:駅|站|\s*station)$/iu, '').trim(), raw.replace(/(?:駅|站|\s*station)$/iu, '').trim()];
  for (const c of candidates) {
    if (c && (GSI_MUNICIPALITY_CODES[c] || SHELTER_COORD_LOOKUP[c])) return c;
  }
  return ja || raw;
}

export function getGsiMunicipalityCode(location) {
  const key = normalizeShelterLocation(location);
  return GSI_MUNICIPALITY_CODES[key] || null;
}

export async function fetchGsiEmergencyShelters(municipalityCode) {
  const key = `${cache.gsiEmergencyShelters.key}:${municipalityCode}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const url = `https://hinanmap.gsi.go.jp/hinanjocp/defaultFtpData/geoJSON/${municipalityCode}_2.geojson`;
  try {
    const res = await axios.get(url, { timeout: 15000, headers: DEFAULT_HTTP_HEADERS });
    const parsed = parseJsonResponse(res.data);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.features)) {
      const stale = cache.getStale(key);
      if (stale?.data) {
        return { ...stale.data, stale: true, cached_at: new Date(stale.fetchedAt).toISOString() };
      }
      return { available: false, source_url: url, features: [], error: 'Invalid GeoJSON response' };
    }
    const data = { available: true, source_url: url, features: parsed.features };
    cache.set(key, data, cache.gsiEmergencyShelters.ttl);
    return data;
  } catch (error) {
    const stale = cache.getStale(key);
    if (stale?.data) {
      return { ...stale.data, stale: true, cached_at: new Date(stale.fetchedAt).toISOString() };
    }
    return { available: false, source_url: url, features: [], error: error.message };
  }
}

export async function getGroundEmergencyShelters(location, hazardType, userLang = 'ja', options = {}) {
  const normLoc = normalizeShelterLocation(location);
  const municipalityCode = getGsiMunicipalityCode(normLoc);
  const hazardField = GSI_SHELTER_HAZARD_FIELDS[hazardType];
  const userLoc = options?.userLocation;
  const loc = (userLoc && Number.isFinite(Number(userLoc.lat)) && Number.isFinite(Number(userLoc.lon)))
    ? { lat: Number(userLoc.lat), lon: Number(userLoc.lon) }
    : SHELTER_COORD_LOOKUP[normLoc];
  const ZH_HAZARD_LABELS = { earthquake: '地震', tsunami: '海啸', flood: '洪水', storm_surge: '风暴潮', inland_flood: '内涝', landslide: '山体滑坡', fire: '火灾' };
  const labelTable = {
    ja: { source: '国土地理院', hazard: hazardField, disclaimer: '国土地理院の公開データに基づく候補です。最新の指定状況、開設状況、避難経路は自治体の公式情報と現場の指示を必ず確認してください。' },
    en: { source: 'Geospatial Information Authority of Japan', hazard: hazardType, disclaimer: 'These are candidates from GSI public data. Always verify current designation, opening status, and evacuation routes through local-authority information and on-site instructions.' },
    zh: { source: '日本国土地理院', hazard: ZH_HAZARD_LABELS[hazardType] || hazardField, disclaimer: '这些是基于国土地理院公开数据的候选地点。请务必通过当地政府官方信息和现场指示确认最新指定、开放状态与避难路线。' }
  };
  const labels = labelTable[userLang] || labelTable.ja;
  // #148: 取得できなかった理由を明示する（無言の data_available:false にしない）
  const failureNote = (kind, detail) => {
    if (userLang === 'en') {
      if (kind === 'simulation') return 'Shelter candidates were not retrieved because simulation mode (-test) does not call external data sources. Use the shelter search link and local-authority information.';
      if (kind === 'upstream') return `Shelter candidates could not be retrieved from GSI data (reason: ${detail || 'unknown error'}). Use the shelter search link and local-authority information.`;
      return 'This location is not covered by the shelter dataset, so candidates could not be retrieved. Use the shelter search link and local-authority information.';
    }
    if (userLang === 'zh') {
      if (kind === 'simulation') return '模拟模式（-test）不调用外部数据源，因此未获取避难场所候选。请使用避难场所搜索链接及当地政府信息。';
      if (kind === 'upstream') return `无法从国土地理院数据获取避难场所候选（原因：${detail || '未知错误'}）。请使用避难场所搜索链接及当地政府信息。`;
      return '该地点不在避难场所数据覆盖范围内，因此未能获取候选。请使用避难场所搜索链接及当地政府信息。';
    }
    if (kind === 'simulation') return 'シミュレーションモード（-test）では外部データを取得しないため、避難場所候補は取得していません。避難場所検索リンクと自治体の公式情報を確認してください。';
    if (kind === 'upstream') return `国土地理院データから避難場所候補を取得できませんでした（理由: ${detail || '不明なエラー'}）。避難場所検索リンクと自治体の公式情報を確認してください。`;
    return 'この地点は避難場所データの対象外のため、候補を取得できませんでした。避難場所検索リンクと自治体の公式情報を確認してください。';
  };
  const base = {
    source: labels.source,
    source_url: null,
    municipality: municipalityCode ? (GSI_MUNICIPALITY_LABELS[municipalityCode] || municipalityCode) : (normLoc || null),
    municipality_code: municipalityCode,
    hazard_type: labels.hazard,
    hazard_field: hazardField || null,
    candidates: [],
    disclaimer: labels.disclaimer,
  };
  if (options.skipNetwork && options.mock && hazardField) {
    // -test 地震シミュレーション: 通信は行わないため、自治体コードや座標が解決できない地点でも
    // 実データではなく模擬（モック）候補を明示付きで返す。
    const isEn = userLang === 'en';
    const isZh = userLang === 'zh';
    const mockNames = isEn ? ['Mock Shelter A', 'Mock Shelter B', 'Mock Shelter C']
      : isZh ? ['模拟避难场所A', '模拟避难场所B', '模拟避难场所C']
      : ['模擬避難場所A', '模擬避難場所B', '模擬避難場所C'];
    const prefix = isEn ? '[Mock] ' : isZh ? '【模拟】' : '【模擬】';
    const muni = base.municipality || (isEn ? 'Nearby area' : isZh ? '附近地区' : '周辺エリア');
    const dists = [300, 650, 1100];
    const mockCandidates = mockNames.map((nm, i) => ({
      name: prefix + nm,
      address: isEn ? `${muni} (mock)` : isZh ? `${muni}（模拟）` : `${muni}（模擬）`,
      common_id: `MOCK-SHELTER-${i + 1}`,
      distance_m: dists[i],
      hazard_compatible: true,
      ...(loc ? {
        latitude: Number((loc.lat + (i + 1) * 0.002).toFixed(5)),
        longitude: Number((loc.lon + (i + 1) * 0.002).toFixed(5)),
      } : {}),
      remarks: isEn ? 'Simulation mock data (not a real facility)'
        : isZh ? '模拟用虚构数据（非实际设施）'
        : 'シミュレーション用の架空データ（実在しません）',
      mock: true,
    }));
    return {
      ...base,
      source: isEn ? 'Simulation mock (not GSI data)'
        : isZh ? '模拟数据（非国土地理院数据）'
        : 'シミュレーション用模擬データ（国土地理院データではありません）',
      source_url: null,
      candidates: mockCandidates,
      data_available: true,
      mock: true,
      reason: 'simulation_mock',
      note: isEn
        ? 'These are mock shelter candidates for simulation only; they are not real designated emergency shelters.'
        : isZh
          ? '这些是仅供模拟使用的模拟避难场所候选，并非实际的指定紧急避难场所。'
          : 'これはシミュレーション用の模擬候補であり、実際の指定緊急避難場所ではありません。',
      disclaimer: isEn
        ? 'Simulation-only mock data. Always verify actual designated shelters, opening status and evacuation routes with local-authority information and on-site instructions.'
        : isZh
          ? '仅供模拟的虚构数据。请务必通过当地政府官方信息和现场指示确认实际的指定避难场所、开放状态与避难路线。'
          : 'シミュレーション用の模擬データです。実際の指定緊急避難場所・開設状況・避難経路は自治体の公式情報と現場の指示で必ず確認してください。',
    };
  }
  if (!municipalityCode || !hazardField || !loc) {
    return { ...base, data_available: false, reason: 'location_not_covered', note: failureNote('covered') };
  }
  if (options.skipNetwork) {
    return { ...base, data_available: false, reason: 'simulation_no_fetch', note: failureNote('simulation') };
  }
  const data = await fetchGsiEmergencyShelters(municipalityCode);
  if (!data.available) {
    return {
      ...base,
      source_url: data.source_url,
      data_available: false,
      reason: 'upstream_fetch_failed',
      error: data.error || 'unknown',
      note: failureNote('upstream', data.error),
    };
  }
  const candidates = data.features
    .filter(f => String(f?.properties?.[hazardField]) === '1' && Array.isArray(f?.geometry?.coordinates) && Number.isFinite(Number(f.geometry.coordinates[0])) && Number.isFinite(Number(f.geometry.coordinates[1])))
    .map(f => {
      const lon = Number(f.geometry.coordinates[0]);
      const lat = Number(f.geometry.coordinates[1]);
      return {
        name: f.properties['施設・場所名'], address: f.properties['住所'], common_id: f.properties['共通ID'],
        distance_m: haversineDistance(loc.lat, loc.lon, lat, lon), hazard_compatible: true,
        latitude: lat, longitude: lon, remarks: f.properties['備考'] || undefined
      };
    })
    .sort((a, b) => a.distance_m - b.distance_m)
    .slice(0, 5);
  return {
    ...base,
    source_url: data.source_url,
    candidates,
    data_available: true,
  };
}

export function buildEarthquakeDisplayText(payload, lang = 'ja') {
  const L = lang || 'ja';
  const lines = [];
  const add = (s) => { if (s !== undefined && s !== null && String(s).trim() !== '') lines.push(String(s).trim()); };
  // 模擬実行であることの明示（この応答は -test の地震シミュレーションから生成される）
  if (payload.test_mode) {
    add(L === 'en' ? '🧪 [Simulation] This is a -test simulation result. It is not real service information.'
      : L === 'zh' ? '🧪 【模拟】这是 -test 模拟结果，并非实际运行信息。'
      : '🧪 シミュレーション（-test）による模擬結果です。実際の運行情報ではありません。');
    lines.push('');
  }
  const safety = payload.transport_safety || {};
  if (safety.title) add(safety.title);
  if (safety.action) add(safety.action);
  for (const g of (safety.guidance || [])) add(`・${g}`);
  lines.push('');
  if (payload.message) add(payload.message);
  const gs = payload.ground_emergency_shelters;
  if (gs) {
    if (gs.data_available && Array.isArray(gs.candidates) && gs.candidates.length) {
      add(gs.mock
        ? (L === 'en' ? '🏠 Mock shelter candidates (simulation only; not real data, nearest first)'
          : L === 'zh' ? '🏠 模拟避难场所候选（仅供模拟・非真实数据・按距离排序）'
          : '🏠 模擬避難場所候補（シミュレーション用・実データではありません・近い順）')
        : (L === 'en' ? `🏠 Designated emergency shelter candidates near ${gs.municipality} (GSI data, nearest first)`
          : L === 'zh' ? `🏠 ${gs.municipality}附近的指定紧急避难场所候选（国土地理院数据・按距离排序）`
          : `🏠 ${gs.municipality}の指定緊急避難場所候補（国土地理院データ・近い順）`));
      for (const c of gs.candidates) {
        const d = typeof c.distance_m === 'number'
          ? (L === 'en' ? `, approx. ${c.distance_m} m` : L === 'zh' ? `，约${c.distance_m}米` : `・直線約${c.distance_m}m`)
          : '';
        add(`・${c.name || ''}${d}`);
      }
      if (gs.mock && gs.note) add(`⚠️ ${gs.note}`);
    } else {
      add(`⚠️ ${gs.note || (L === 'en' ? 'Shelter candidates could not be retrieved. Use the shelter search link and local-authority information.'
        : L === 'zh' ? '无法获取避难场所候选。请使用避难场所搜索链接及当地政府信息。'
        : '避難場所候補を取得できませんでした。避難場所検索リンクと自治体の公式情報を確認してください。')}`);
    }
    if (gs.disclaimer) add(gs.disclaimer);
    lines.push('');
  }
  const ev = payload.emergency_evacuation_search;
  if (ev) {
    if (ev.label && ev.link) add(`[${ev.label}](${ev.link})`);
    if (ev.disclaimer) add(ev.disclaimer);
    lines.push('');
  }
  if (typeof payload.ai_transit_advice === 'string' && payload.ai_transit_advice) add(payload.ai_transit_advice);
  return lines.join('\n');
}

export async function buildEarthquakeSafetyResponse(transport, userLang = 'ja', context = {}) {
  const safety = buildEarthquakeTransportSafety(transport, userLang);
  const mode = transport === 'water' ? 'water' : 'ground';
  const message = userLang === 'en'
    ? 'Normal route guidance is suspended during an earthquake safety response.'
    : userLang === 'zh'
      ? '地震安全响应期间，已停止提供常规路线指引。'
      : '地震時の安全確保を優先するため、通常の経路・航路案内を停止しています。';
  // 地上交通では、出発地点の自治体別GeoJSONから「地震」に対応する候補だけを抽出する。
  // -test の地震シミュレーションでは外部取得（GSI GeoJSON）を行わない（#148）
  const groundShelters = mode === 'ground'
    ? await getGroundEmergencyShelters(context.from || context.busstop_name, 'earthquake', userLang, { skipNetwork: true, mock: true, userLocation: context.userLocation })
    : null;
  const { userLocation: _ignoredLoc, ...safeContext } = context || {};
  const payload = {
    // 安全フィールドが context により上書きされないよう、context を先に展開する
    // ユーザー座標自体はレスポンスへ生露出しない
    ...safeContext,
    status: 'EMERGENCY_MODE_ACTIVE',
    detected_language: userLang,
    emergency_type: 'earthquake',
    transport_mode: mode,
    ground_emergency_shelters: groundShelters || undefined,
    // #148: 通信せずに返した模擬データの種類を機械可読に明示する
    mock_data: groundShelters?.mock ? ['ground_emergency_shelters'] : [],
    route_guidance_suspended: true,
    message,
    transport_safety: safety,
    // 現在地・自治体・災害種別に適合する避難場所データを本サーバーは保持しない。
    // 「最寄りの指定避難場所」を断定せず、自治体の公式情報と照合する外部検索として返す。
    emergency_evacuation_search: {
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
    },
    ai_transit_advice: MULTILINGUAL_ADVICE.earthquake[userLang] || MULTILINGUAL_ADVICE.earthquake.ja,
    test_mode: true,
    simulated_failure_type: 'earthquake',
    external_api_called: false
  };
  return jsonResponse(payload, { displayText: buildEarthquakeDisplayText(payload, userLang) });
}
