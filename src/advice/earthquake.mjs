/**
 * 災害・地震時安全レスポンス・国土地理院指定緊急避難場所（Issue #155 対応）
 * 依存: config / data/misc / data/official-links / data/railway-lines / lib/geo / lib/common / lib/lang
 */
import { cache, DEFAULT_HTTP_HEADERS, gsiTileBreaker } from '../config.mjs';
import { GSI_MUNICIPALITY_CODES, GSI_MUNICIPALITY_LABELS, GSI_SHELTER_HAZARD_FIELDS,
         MULTILINGUAL_ADVICE, EMERGENCY_EVACUATION_SEARCH_URL } from '../data/misc.mjs';
import { buildOfficialLinks } from '../data/official-links.mjs';
import { STATION_COORDS } from '../data/railway-lines.mjs';
import { STATION_COORDS_EXTRA } from '../data/station-coords-extra.mjs';
import {
  haversineDistance,
  SHELTER_WALK_M_PER_MIN,
  estimateWalkMinutes,
  calculateBearingDeg,
  bearingToCompass8,
  googleMapsPinUrl,
  osmPinUrl,
  buildShelterMapFeatures,
} from '../lib/geo.mjs';
import { jsonResponse, parseJsonResponse } from '../lib/common.mjs';
import { toJapaneseStationName } from '../lib/lang.mjs';
import {
  EVACUATION_DATASET_META,
  getMunicipalityLabelFromSnapshot,
  findNearestMunicipalityFromSnapshot,
  isWithinEvacuationCoverage,
  searchOfflineEmergencySites,
} from '../data/evacuation-shelters.mjs';
import axios from 'axios';

// 避難場所検索の基準座標。STATION_COORDS（主要駅）に無い駅は STATION_COORDS_EXTRA
// （ODPT geo + JR検証済み）で補う。weather.mjs / search-route.mjs と同じ統合パターン。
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
// フェリー正規化港名のエイリアス補完
if (!SHELTER_COORD_LOOKUP['東京・竹芝'] && SHELTER_COORD_LOOKUP['竹芝']) {
  SHELTER_COORD_LOOKUP['東京・竹芝'] = SHELTER_COORD_LOOKUP['竹芝'];
}
if (!SHELTER_COORD_LOOKUP['横浜・大さん橋'] && SHELTER_COORD_LOOKUP['横浜']) {
  SHELTER_COORD_LOOKUP['横浜・大さん橋'] = SHELTER_COORD_LOOKUP['横浜'];
}

// 徒歩圏目安（m）と全候補が遠い場合の警告閾値（m）
export const SHELTER_WALK_RADII_M = [500, 1000];
export const SHELTER_FAR_THRESHOLD_M = 1500;

// 地理院タイル（指定緊急避難場所 skhb01..08）レイヤ定義（CDN 高速配信・境界越え対応）
export const GSI_TILE_HAZARD_LAYERS = {
  flood: 'skhb01',
  landslide: 'skhb02',
  storm_surge: 'skhb03',
  earthquake: 'skhb04',
  tsunami: 'skhb05',
  fire: 'skhb06',
  inland_flood: 'skhb07',
  volcanic: 'skhb08',
};

const GSI_TILE_DISASTER_KEYS = {
  flood: 'disaster1',
  landslide: 'disaster2',
  storm_surge: 'disaster3',
  earthquake: 'disaster4',
  tsunami: 'disaster5',
  fire: 'disaster6',
  inland_flood: 'disaster7',
  volcanic: 'disaster8',
};

const GSI_TILE_ZOOM = 10;
const GSI_TILE_EDGE_MARGIN = 0.15; // タイル端から約 4.8km 以内なら隣接タイルも並列取得
const GSI_HTTP_TIMEOUT_MS = 5000;

/**
 * 緯度経度から地理院タイル（z/x/y）座標群を算出する。
 * タイル端に近い場合は隣接タイルも含め、自治体・タイル境界付近の候補漏れを防ぐ。
 */
export function latLonToGsiTileCoords(lat, lon, z = GSI_TILE_ZOOM) {
  const n = 2 ** z;
  const xFloat = ((lon + 180) / 360) * n;
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const yFloat = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const x = Math.floor(xFloat);
  const y = Math.floor(yFloat);
  const fx = xFloat - x;
  const fy = yFloat - y;

  const xs = [x];
  if (fx < GSI_TILE_EDGE_MARGIN) xs.push((x - 1 + n) % n);
  else if (fx > 1 - GSI_TILE_EDGE_MARGIN) xs.push((x + 1) % n);

  const ys = [y];
  if (fy < GSI_TILE_EDGE_MARGIN && y > 0) ys.push(y - 1);
  else if (fy > 1 - GSI_TILE_EDGE_MARGIN && y < n - 1) ys.push(y + 1);

  const coords = [];
  for (const tx of xs) {
    for (const ty of ys) {
      coords.push({ z, x: tx, y: ty, primary: tx === x && ty === y });
    }
  }
  return coords;
}

/**
 * 地理院タイル CDN（cyberjapandata.gsi.go.jp/xyz/skhb01..08）から
 * 指定座標周辺の指定緊急避難場所 GeoJSON を取得する（タイル単位キャッシュ・404 空タイル許容・サーキットブレイカー付き）。
 */
export async function fetchGsiTileEmergencyShelters(lat, lon, hazardType) {
  const layer = GSI_TILE_HAZARD_LAYERS[hazardType];
  if (!layer || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) {
    return { available: false, source_url: null, features: [], error: 'Unsupported hazard type or invalid coordinates' };
  }

  const tileCoords = latLonToGsiTileCoords(Number(lat), Number(lon), GSI_TILE_ZOOM);
  const entries = tileCoords.map((tc) => {
    const key = `${cache.gsiTileShelters.key}:${layer}:${tc.z}:${tc.x}:${tc.y}`;
    const url = `https://cyberjapandata.gsi.go.jp/xyz/${layer}/${tc.z}/${tc.x}/${tc.y}.geojson`;
    return { ...tc, key, url, cached: cache.get(key) };
  });

  const primary = entries.find(e => e.primary) || entries[0];
  const uncached = entries.filter(e => !e.cached);

  // 全対象タイルがキャッシュ命中なら再通信しない
  if (uncached.length === 0) {
    const features = entries.flatMap(e => (Array.isArray(e.cached.features) ? e.cached.features : []));
    const fetchedAt = primary.cached.fetched_at || entries[0].cached.fetched_at;
    return {
      available: true,
      source_url: primary.url,
      features,
      fetched_at: fetchedAt,
      from_cache: true,
    };
  }

  // サーキットブレイカー OPEN 中は通信せず、stale があれば返す
  if (!gsiTileBreaker.canExecute()) {
    const stale = cache.getStale(primary.key);
    if (stale?.data) {
      const cachedAt = new Date(stale.fetchedAt).toISOString();
      return { ...stale.data, source_url: stale.data.source_url || primary.url, stale: true, cached_at: cachedAt, fetched_at: cachedAt, from_cache: true };
    }
    return { available: false, source_url: primary.url, features: [], error: 'Circuit breaker OPEN' };
  }

  const fetchResults = await Promise.all(uncached.map(async (entry) => {
    try {
      const res = await axios.get(entry.url, { timeout: GSI_HTTP_TIMEOUT_MS, headers: DEFAULT_HTTP_HEADERS });
      const parsed = parseJsonResponse(res.data);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.features)) {
        return { entry, ok: false, error: 'Invalid GeoJSON response' };
      }
      const fetchedAt = new Date().toISOString();
      const data = { available: true, source_url: entry.url, features: parsed.features, fetched_at: fetchedAt };
      cache.set(entry.key, data, cache.gsiTileShelters.ttl);
      return { entry, ok: true, data };
    } catch (error) {
      // 地理院タイルは施設 0 件のタイル（海上等）で 404 を返すため、正常な空タイルとして扱う
      if (error?.response?.status === 404) {
        const fetchedAt = new Date().toISOString();
        const data = { available: true, source_url: entry.url, features: [], fetched_at: fetchedAt };
        cache.set(entry.key, data, cache.gsiTileShelters.ttl);
        return { entry, ok: true, data };
      }
      return { entry, ok: false, error: error?.message || 'Unknown error' };
    }
  }));

  const byKey = new Map();
  for (const e of entries) {
    if (e.cached) byKey.set(e.key, e.cached);
  }
  const failures = [];
  for (const r of fetchResults) {
    if (r.ok) byKey.set(r.entry.key, r.data);
    else failures.push(r);
  }

  const primaryFailed = failures.some(f => f.entry.primary);
  if (primaryFailed || byKey.size === 0) {
    gsiTileBreaker.onFailure();
    const stale = cache.getStale(primary.key);
    if (stale?.data) {
      const cachedAt = new Date(stale.fetchedAt).toISOString();
      return { ...stale.data, source_url: stale.data.source_url || primary.url, stale: true, cached_at: cachedAt, fetched_at: cachedAt, from_cache: true };
    }
    const errMsg = failures[0]?.error || 'Upstream tile fetch failed';
    return { available: false, source_url: primary.url, features: [], error: errMsg };
  }

  gsiTileBreaker.onSuccess();
  const mergedFeatures = [];
  for (const e of entries) {
    const d = byKey.get(e.key);
    if (d && Array.isArray(d.features)) mergedFeatures.push(...d.features);
  }
  const primaryData = byKey.get(primary.key) || [...byKey.values()][0];
  return {
    available: true,
    source_url: primary.url,
    features: mergedFeatures,
    fetched_at: primaryData?.fetched_at || new Date().toISOString(),
    from_cache: false,
  };
}

/**
 * 旧 hinanmap GeoJSON 形式と地理院タイル skhb GeoJSON 形式の両方から
 * 対象災害対応の避難場所候補を重複排除＋距離昇順（最大5件）で抽出する。
 */
export function extractShelterCandidatesFromFeatures(features, hazardField, hazardType, loc) {
  const disasterKey = GSI_TILE_DISASTER_KEYS[hazardType];
  const seen = new Set();
  const list = [];

  for (const f of (features || [])) {
    const coords = f?.geometry?.coordinates;
    if (!Array.isArray(coords)) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;

    const p = f?.properties || {};
    const isLegacyFormat = Object.prototype.hasOwnProperty.call(p, '施設・場所名')
      || (hazardField && Object.prototype.hasOwnProperty.call(p, hazardField));

    if (isLegacyFormat) {
      if (String(p[hazardField]) !== '1') continue;
    } else if (disasterKey && Object.prototype.hasOwnProperty.call(p, disasterKey)) {
      const flag = p[disasterKey];
      if (flag === 0 || flag === '0' || flag === false) continue;
    }

    const name = p['施設・場所名'] ?? p.name ?? '';
    const address = p['住所'] ?? p.address ?? '';
    const commonId = p['共通ID'] ?? p.common_id ?? undefined;
    const remarks = p['備考'] || p.remarks || undefined;
    if (!name) continue;

    const dedupeKey = commonId ? String(commonId) : `${name}@${lat.toFixed(5)},${lon.toFixed(5)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    list.push({
      name,
      address,
      common_id: commonId,
      distance_m: haversineDistance(loc.lat, loc.lon, lat, lon),
      hazard_compatible: true,
      latitude: lat,
      longitude: lon,
      remarks,
    });
  }

  return list
    .sort((a, b) => a.distance_m - b.distance_m)
    .slice(0, 5);
}

const PHASE_ORDER = { immediate: 1, next: 2, verify: 3 };

function sortStructuredGuidance(items) {
  return [...items]
    .sort((a, b) => (PHASE_ORDER[a.phase] || 99) - (PHASE_ORDER[b.phase] || 99) || (a.priority || 99) - (b.priority || 99));
}

function normalizeLang(lang) {
  return (lang === 'en' || lang === 'zh') ? lang : 'ja';
}

/**
 * LLM が言い過ぎず、パニックを煽らず、模擬を実データと混同しないための表示制約ヒントを返す。
 */
export function buildDisasterPresentation({
  hazardType = 'earthquake',
  isSimulation = false,
  containsMockCandidates = false,
  userLang = 'ja',
} = {}) {
  const L = normalizeLang(userLang);
  const llmInstruction = {
    ja: '落ち着いた簡潔な表現で、1.今すぐすること → 2.次にすること → 3.公式確認 の順序を維持して伝えてください。避難所の開設状況や安全性を断定せず、情報の鮮度（取得時刻）を添えてください。模擬候補は一覧・地図の双方で実在施設と誤認されないよう必ず「模擬」と明記してください。',
    en: 'Use a calm, concise tone and preserve the order: 1. Immediate actions -> 2. Next steps -> 3. Official verification. Do not claim shelters are open or areas are safe, and always include data freshness (as_of). Always label mock candidates as mock in both lists and maps so they are not mistaken for real facilities.',
    zh: '请使用冷静简洁的语气，按 1.立即行动 → 2.下一步 → 3.核实官方信息 的顺序传达。不要断定避难所已开放或区域安全，并附上信息时间（as_of）。模拟候选必须在列表和地图中均标注为模拟，避免被误认为实际设施。',
  };
  return {
    audience: 'end_user_under_stress',
    tone: 'calm_concise_direct',
    format_priority: 'display_text_verbatim',
    hazard_type: hazardType,
    order: [
      'simulation_banner',
      'immediate_actions',
      'next_actions',
      'verify_official',
      'shelter_candidates',
      'official_links',
      'notes',
    ],
    is_simulation: Boolean(isSimulation),
    contains_mock_candidates: Boolean(containsMockCandidates),
    must_preserve: [
      'opening_status_unknown',
      'as_of_freshness',
      'simulation_notice_if_any',
      'straight_line_walk_assumption',
      'official_links',
    ],
    must_not: [
      'claim_shelter_is_open',
      'claim_route_or_area_is_safe',
      'present_mock_candidates_as_real',
      'invent_urls_or_exact_arrival_times',
      'omit_phase_order',
    ],
    max_items_per_phase: 3,
    llm_instruction: llmInstruction[L],
  };
}

// 災害種別 × 交通モード別の安全行動テーブル（行動逆転をサーバー側で確定）
const DISASTER_GUIDANCE_TABLE = {
  earthquake: {
    ground: {
      ja: {
        title: '🚨 【地震時：地上交通の安全確保】',
        action: '鉄道・トラム・バス等は安全確認のため運転見合わせとなる可能性が高いため、通常経路の利用を控えてください。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '揺れが収まるまで、落下物・ガラス・架線・ホーム端から離れ、その場で身の安全を確保してください。' },
          { phase: 'next', priority: 2, text: '駅・停留所では勝手に線路や道路へ出ず、係員や自治体の指示に従って移動してください。沿岸部で津波の恐れがある場合は直ちに高台へ避難してください。' },
          { phase: 'verify', priority: 3, text: '運転再開・余震・津波情報・避難所の開設状況は、気象庁および自治体の公式情報で確認してください。' },
        ],
      },
      en: {
        title: '🚨 [Earthquake: Ground-Transport Safety]',
        action: 'Rail, tram, and bus services may be suspended for safety checks. Pause normal route travel.',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: 'Until shaking stops, stay clear of falling objects, glass, overhead wires, and platform edges, and protect yourself where you are.' },
          { phase: 'next', priority: 2, text: 'Do not enter tracks or roads on your own. Follow staff and local-authority instructions. If near the coast with tsunami risk, move to higher ground immediately.' },
          { phase: 'verify', priority: 3, text: 'Check official JMA and local-authority updates for service restart, aftershocks, tsunami warnings, and shelter opening status.' },
        ],
      },
      zh: {
        title: '🚨 【地震时：地面交通安全】',
        action: '铁路、有轨电车和公交可能因安全检查暂停运行，请暂缓按常规路线出行。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '震动停止前请远离高空坠物、玻璃、架空电线和站台边缘，在原地保护自身安全。' },
          { phase: 'next', priority: 2, text: '不要自行进入轨道或道路，请遵从工作人员和当地政府指示。如身处沿海且有海啸风险，请立即前往高处避难。' },
          { phase: 'verify', priority: 3, text: '请通过气象厅及当地政府官方信息确认恢复运行、余震、海啸警报及避难所开放状态。' },
        ],
      },
    },
    water: {
      ja: {
        title: '🚨 【地震時：水上交通の安全確保】',
        action: 'フェリー・水上バスの検索結果は運航可否を保証しないため、航路の利用・乗船を中止してください。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '乗船前は揺れに注意しつつ岸辺・桟橋・水面から離れ、乗船中は自己判断で下船・入水せず船長・乗組員の指示に従ってください。' },
          { phase: 'next', priority: 2, text: '沿岸部では津波に備え、自治体の避難情報に従って高台または指定緊急避難場所へ移動してください。' },
          { phase: 'verify', priority: 3, text: '津波警報・注意報や港の閉鎖情報は気象庁・港湾管理者・自治体の公式情報で確認し、安全確認まで水路移動を再開しないでください。' },
        ],
      },
      en: {
        title: '🚨 [Earthquake: Water-Transport Safety]',
        action: 'Do not board or rely on ferry/water-bus routes: search results cannot confirm safe operation after an earthquake.',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: 'Before boarding, move away from shorelines, piers, and water. On board, do not disembark or enter the water on your own; follow captain and crew instructions.' },
          { phase: 'next', priority: 2, text: 'Near the coast, move to higher ground or a designated emergency shelter following local-authority evacuation instructions.' },
          { phase: 'verify', priority: 3, text: 'Verify tsunami notices, port closures, and official safety confirmations before resuming water travel.' },
        ],
      },
      zh: {
        title: '🚨 【地震时：水上交通安全】',
        action: '地震后无法保证轮渡或水上巴士安全运行，请停止乘船和水路出行。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '登船前请远离岸边、码头和水面；乘船中不要自行下船或进入水中，请遵从船长和船员指示。' },
          { phase: 'next', priority: 2, text: '在沿海地区请防备海啸，遵照当地政府避难信息前往高处或指定紧急避难场所。' },
          { phase: 'verify', priority: 3, text: '在官方确认海啸警报及港口关闭解除且安全之前，请勿恢复水路出行。' },
        ],
      },
    },
  },
  tsunami: {
    ground: {
      ja: {
        title: '🚨 【津波時：地上交通の安全確保】',
        action: '津波の恐れがある場合、通常経路の利用を直ちに中止し、高台や津波避難ビルへの退避を最優先してください。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '続報や荷物を待たず、直ちに沿岸・河口・低地・地下から離れ、より高い場所または頑丈な建物の高層階へ移動してください。' },
          { phase: 'next', priority: 2, text: '第2波以降に備え、警報・注意報が解除されるまで沿岸部や低地へ戻らないでください。' },
          { phase: 'verify', priority: 3, text: '気象庁の津波情報と自治体の避難指示・避難所開設状況を公式情報で確認してください。' },
        ],
      },
      en: {
        title: '🚨 [Tsunami: Ground-Transport Safety]',
        action: 'Stop normal travel immediately and prioritize moving to higher ground or a tsunami evacuation building.',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: 'Do not wait for further updates or belongings. Move away from coasts, river mouths, lowlands, and underground areas to higher ground or upper floors now.' },
          { phase: 'next', priority: 2, text: 'Do not return to coastal or low-lying areas until warnings and advisories are officially lifted, as later waves may arrive.' },
          { phase: 'verify', priority: 3, text: 'Check official JMA tsunami updates and local-authority evacuation and shelter opening status.' },
        ],
      },
      zh: {
        title: '🚨 【海啸时：地面交通安全】',
        action: '存在海啸风险时，请立即停止常规出行，优先前往高处或海啸避难大楼。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '不要等待后续通知或收拾行李，请立即远离沿海、河口、低地和地下空间，前往高处或坚固建筑高层。' },
          { phase: 'next', priority: 2, text: '防备后续海浪，在官方解除警报和注意报前不要返回沿海或低洼地区。' },
          { phase: 'verify', priority: 3, text: '请通过气象厅海啸信息及当地政府官方信息确认避难指示和避难所开放状态。' },
        ],
      },
    },
    water: {
      ja: {
        title: '🚨 【津波時：水上交通の安全確保】',
        action: '津波警報・注意報の対象海域では、乗船および水路での移動を直ちに中止してください。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '乗船前は荷物を持たず直ちに岸壁・桟橋・水面から離れ、高台や高い建物へ移動してください。乗船中は自己判断で下船・入水せず船長・乗組員の指示に従ってください。' },
          { phase: 'next', priority: 2, text: '警報・注意報が解除されるまで港湾部・岸辺へ戻らないでください。' },
          { phase: 'verify', priority: 3, text: '気象庁の津波情報・港湾管理者・自治体の公式情報を確認し、安全確認まで乗船を控えてください。' },
        ],
      },
      en: {
        title: '🚨 [Tsunami: Water-Transport Safety]',
        action: 'Do not board or continue water travel while a tsunami warning or advisory affects this area.',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: 'Before boarding, leave belongings and move away from piers, shores, and water to higher ground immediately. On board, do not disembark or enter the water; follow captain and crew instructions.' },
          { phase: 'next', priority: 2, text: 'Do not return to ports or shorelines until all warnings and advisories are officially lifted.' },
          { phase: 'verify', priority: 3, text: 'Verify official JMA tsunami updates, port-authority notices, and local-authority shelter status.' },
        ],
      },
      zh: {
        title: '🚨 【海啸时：水上交通安全】',
        action: '受海啸警报或注意报影响的水域，请立即停止登船和水路出行。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '登船前请放下行李，立即远离码头、岸边和水面前往高处。乘船中不要自行下船或入水，请遵从船长和船员指示。' },
          { phase: 'next', priority: 2, text: '在警报和注意报解除前，不要返回港口或岸边。' },
          { phase: 'verify', priority: 3, text: '请确认气象厅海啸信息、港口管理者和当地政府的官方通报。' },
        ],
      },
    },
  },
  typhoon: {
    ground: {
      ja: {
        title: '⚠️ 【台風・荒天時：地上交通の安全確保】',
        action: '暴風・大雨による運転見合わせや飛来物の危険があるため、不要不急の移動を控えてください。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '外出・移動を控えて安全な屋内で待機し、屋外にいる場合は頑丈な建物内へ退避してください（看板・倒木・高架下に注意）。' },
          { phase: 'next', priority: 2, text: '荒天が本格化する前に予定の延期・早めの避難を判断し、無理な乗換や長距離移動は避けてください。' },
          { phase: 'verify', priority: 3, text: '気象庁の台風・警報情報、各鉄道事業者の運行情報、自治体の避難所開設状況を公式情報で確認してください。' },
        ],
      },
      en: {
        title: '⚠️ [Typhoon / Severe Weather: Ground-Transport Safety]',
        action: 'Avoid non-essential travel due to likely service suspensions, high winds, heavy rain, and flying debris.',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: 'Stay indoors in a safe building. If outdoors, move into a sturdy structure and watch out for signs, fallen trees, and viaducts.' },
          { phase: 'next', priority: 2, text: 'Postpone travel or evacuate early before conditions worsen. Avoid unnecessary transfers or long trips.' },
          { phase: 'verify', priority: 3, text: 'Check official JMA typhoon/warning updates, rail operator status, and local-authority shelter openings.' },
        ],
      },
      zh: {
        title: '⚠️ 【台风・恶劣天气：地面交通安全】',
        action: '强风和暴雨可能导致停运及高空坠物风险，请避免非必要出行。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '请暂缓外出并在安全室内等待；如在室外，请进入坚固建筑内避险，注意广告牌、倒伏树木和高架下方。' },
          { phase: 'next', priority: 2, text: '在天气进一步恶化前决定延期或提前避难，避免勉强换乘或长途出行。' },
          { phase: 'verify', priority: 3, text: '请确认气象厅台风及警报信息、各铁路运营商运行状态和当地政府避难所开放信息。' },
        ],
      },
    },
    water: {
      ja: {
        title: '⚠️ 【台風・荒天時：水上交通の安全確保】',
        action: '強風・高波により欠航・危険が生じる恐れがあるため、乗船と港への接近を控えてください。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '乗船・桟橋や岸壁への接近を中止し、安全な屋内へ退避してください。乗船中は船長・乗組員の指示に従ってください。' },
          { phase: 'next', priority: 2, text: '安全が確認されるまで航路利用を延期してください。' },
          { phase: 'verify', priority: 3, text: '気象庁の警報・波浪情報、港湾管理者、運航会社の公式情報で最新状況を確認してください。' },
        ],
      },
      en: {
        title: '⚠️ [Typhoon / Rough Seas: Water-Transport Safety]',
        action: 'Strong winds and high waves make boarding unsafe. Stay away from piers and suspend water travel.',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: 'Stop boarding and stay away from piers and shorelines; shelter inside a safe building. On board, follow captain and crew instructions.' },
          { phase: 'next', priority: 2, text: 'Postpone water travel until safety is officially confirmed.' },
          { phase: 'verify', priority: 3, text: 'Check official JMA weather/wave warnings, port authorities, and the ferry operator for updates.' },
        ],
      },
      zh: {
        title: '⚠️ 【台风・风浪：水上交通安全】',
        action: '强风和大浪可能导致停航及危险，请停止登船并远离港口。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '停止登船并远离码头和岸边，前往安全室内避险。乘船中请遵从船长和船员指示。' },
          { phase: 'next', priority: 2, text: '在官方确认安全前，请延期水路出行。' },
          { phase: 'verify', priority: 3, text: '请通过气象厅警报・浪高信息、港口管理者和运营公司官方渠道确认最新状态。' },
        ],
      },
    },
  },
  flood: {
    ground: {
      ja: {
        title: '⚠️ 【浸水・豪雨時：地上交通の安全確保】',
        action: '冠水や地下への流入の危険があるため、通常経路の利用を控え安全な高い場所へ退避してください。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '地下街・地下駅・アンダーパス・冠水道路には入らず、直ちに地上または頑丈な建物の高い階へ退避してください。' },
          { phase: 'next', priority: 2, text: '水が引くまで高い安全な場所で待機し、足元が見えない冠水路を無理に歩かないでください。' },
          { phase: 'verify', priority: 3, text: '気象庁のキキクル（危険度分布）・警報および自治体の避難情報・避難所開設状況を公式情報で確認してください。' },
        ],
      },
      en: {
        title: '⚠️ [Flood / Heavy Rain: Ground-Transport Safety]',
        action: 'Avoid flooded areas and underground spaces, and move to higher safe ground.',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: 'Do not enter underground malls, subway stations, underpasses, or flooded roads. Move to ground level or upper floors of a sturdy building now.' },
          { phase: 'next', priority: 2, text: 'Wait in a high, safe location until water recedes; do not walk through floodwater where hazards are hidden.' },
          { phase: 'verify', priority: 3, text: 'Check official JMA Kikikuru risk maps, warnings, and local-authority shelter opening status.' },
        ],
      },
      zh: {
        title: '⚠️ 【积水・暴雨：地面交通安全】',
        action: '存在淹水和地下倒灌风险，请暂缓常规出行并前往高处安全地带。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '不要进入地下街、地下车站、地下通道或积水道路，立即前往地面或坚固建筑的高层避险。' },
          { phase: 'next', priority: 2, text: '在水退去前停留在高处安全地点，切勿强行涉水行走。' },
          { phase: 'verify', priority: 3, text: '请通过气象厅风险分布图、警报及当地政府官方信息确认避难和避难所开放情况。' },
        ],
      },
    },
    water: {
      ja: {
        title: '⚠️ 【浸水・増水時：水上交通の安全確保】',
        action: '増水・浸水により航行や乗下船が危険なため、水辺から離れ乗船を中止してください。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '河口・河川敷・桟橋・水面から離れ、より高い場所または頑丈な建物の高層階へ移動してください。乗船中は船長・乗組員の指示に従ってください。' },
          { phase: 'next', priority: 2, text: '増水・浸水が収まるまで岸辺へ近づかないでください。' },
          { phase: 'verify', priority: 3, text: '気象庁・河川や港湾の管理者・自治体の公式情報で最新状況を確認してください。' },
        ],
      },
      en: {
        title: '⚠️ [Flood / Rising Water: Water-Transport Safety]',
        action: 'Rising water makes boarding and navigation unsafe. Move away from the water immediately.',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: 'Move away from river mouths, riverbanks, piers, and water to higher ground or upper floors. On board, follow captain and crew instructions.' },
          { phase: 'next', priority: 2, text: 'Stay clear of shorelines until flooding and high water subside.' },
          { phase: 'verify', priority: 3, text: 'Check official JMA, river/port authority, and local-authority updates.' },
        ],
      },
      zh: {
        title: '⚠️ 【洪水・涨水：水上交通安全】',
        action: '涨水和淹水会导致航行及上下船危险，请远离水面并停止登船。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '请远离河口、河滩、码头和水面，前往更高处或坚固建筑高层。乘船中请遵从船长和船员指示。' },
          { phase: 'next', priority: 2, text: '在涨水和积水消退前不要靠近岸边。' },
          { phase: 'verify', priority: 3, text: '请确认气象厅、河流与港口管理者及当地政府的官方信息。' },
        ],
      },
    },
  },
  fire: {
    ground: {
      ja: {
        title: '🚨 【火災時：地上交通の安全確保】',
        action: '火災発生のため、煙・火気から離れる避難を最優先し、現場付近への移動を中止してください。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '煙を吸わないよう口と鼻を覆い、低い姿勢で風上の屋外へ避難してください。エレベーターは使わず、係員・消防の指示に従ってください。' },
          { phase: 'next', priority: 2, text: '建物および煙の届く範囲から十分に離れて待機し、現場へ戻らないでください。' },
          { phase: 'verify', priority: 3, text: '消防・自治体・鉄道事業者の公式発表で安全と運行状況を確認してください。' },
        ],
      },
      en: {
        title: '🚨 [Fire: Ground-Transport Safety]',
        action: 'Evacuate away from smoke and flames immediately, and do not approach the affected station or area.',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: 'Cover your mouth and nose, stay low, and evacuate upwind to open air. Do not use elevators; follow staff and fire-service instructions.' },
          { phase: 'next', priority: 2, text: 'Stay well away from the building and smoke plume, and do not re-enter the area.' },
          { phase: 'verify', priority: 3, text: 'Check official fire-service, local-authority, and transit operator announcements.' },
        ],
      },
      zh: {
        title: '🚨 【火灾时：地面交通安全】',
        action: '发生火灾时，请优先远离烟雾和火源，不要前往受影响区域。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '请捂住口鼻、低姿向上风向室外疏散。切勿使用电梯，遵从工作人员和消防人员指示。' },
          { phase: 'next', priority: 2, text: '远离建筑物及烟雾扩散范围等待，不要返回现场。' },
          { phase: 'verify', priority: 3, text: '请通过消防、当地政府和铁路运营商官方发布确认安全与运行状态。' },
        ],
      },
    },
    water: {
      ja: {
        title: '🚨 【火災時：水上交通の安全確保】',
        action: '火災発生のため、煙・火気から離れる行動を最優先し、乗船および現場港湾への接近を中止してください。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '煙から離れるよう風上の安全な陸側へ移動してください。乗船中は自己判断で入水せず船長・乗組員の指示に従ってください。' },
          { phase: 'next', priority: 2, text: '港湾・消防の規制線外で待機し、現場へ戻らないでください。' },
          { phase: 'verify', priority: 3, text: '消防・海上保安庁・港湾管理者の公式情報を確認してください。' },
        ],
      },
      en: {
        title: '🚨 [Fire: Water-Transport Safety]',
        action: 'Move away from smoke and flames immediately, and do not board or approach the affected port.',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: 'Move upwind to a safe landside area away from smoke. On board, do not enter the water on your own; follow captain and crew instructions.' },
          { phase: 'next', priority: 2, text: 'Wait outside fire and port restriction zones and do not return to the scene.' },
          { phase: 'verify', priority: 3, text: 'Verify official updates from fire services, coast guard, and port authorities.' },
        ],
      },
      zh: {
        title: '🚨 【火灾时：水上交通安全】',
        action: '发生火灾时，请优先远离烟雾和火源，停止登船并远离受影响港口。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '请向上风向的陆上安全区域移动以远离烟雾。乘船中不要自行入水，请遵从船长和船员指示。' },
          { phase: 'next', priority: 2, text: '在港口和消防警戒线外等待，不要返回现场。' },
          { phase: 'verify', priority: 3, text: '请确认消防、海上保安厅和港口管理者的官方信息。' },
        ],
      },
    },
  },
  // API 障害等で安全情報が取得不能な場合（地震・台風の誤認を防ぎ、落ち着いたトーンで案内する）
  maritime_safety_unknown: {
    water: {
      ja: {
        title: '⚠️ 【水上交通：安全情報未確認のため案内停止】',
        action: '津波・気象の最新情報を確認できないため、航路案内を一時停止しています（実際の警報発表を断定するものではありません）。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '慌てず周囲の安全を確認し、最新の安全状況が分かるまで乗船を控えて安全な場所で待機してください。' },
          { phase: 'next', priority: 2, text: '時間を置いて再確認するか、陸上の安全な場所から移動手段を判断してください。' },
          { phase: 'verify', priority: 3, text: '気象庁・港湾管理者・運航会社の公式情報で最新の津波・気象・運航状況を確認してください。' },
        ],
      },
      en: {
        title: '⚠️ [Water-Transport: Safety Info Unavailable]',
        action: 'Latest tsunami and weather data could not be confirmed, so route guidance is paused. This does not confirm an active warning.',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: 'Stay calm, check your surroundings, and hold off on boarding until current safety conditions are confirmed.' },
          { phase: 'next', priority: 2, text: 'Check again after a short while, or plan travel from a safe area on land.' },
          { phase: 'verify', priority: 3, text: 'Confirm the latest tsunami, weather, and sailing status with JMA, port authorities, and the ferry operator.' },
        ],
      },
      zh: {
        title: '⚠️ 【水上交通安全：暂无法确认安全信息】',
        action: '目前无法确认最新的海啸与气象信息，已暂停航线指引（这并不代表已发布实际警报）。',
        structured_guidance: [
          { phase: 'immediate', priority: 1, text: '请保持冷静并确认周围环境，在确认最新安全情况前暂缓登船，在安全处等待。' },
          { phase: 'next', priority: 2, text: '请稍后再次确认，或在陆上安全地点重新判断出行方式。' },
          { phase: 'verify', priority: 3, text: '请通过气象厅、港口管理者和运营公司官方信息确认最新海啸、气象与运行状况。' },
        ],
      },
    },
  },
};

/**
 * 災害種別 × 交通モードに応じた構造化安全ガイダンスを返す。
 * 後方互換のため guidance（string[]）も structured_guidance から自動導出する。
 */
export function buildDisasterTransportSafety(hazardType = 'earthquake', transport = 'ground', userLang = 'ja') {
  const mode = transport === 'water' ? 'water' : 'ground';
  const L = normalizeLang(userLang);
  const hazardEntry = DISASTER_GUIDANCE_TABLE[hazardType] || DISASTER_GUIDANCE_TABLE.earthquake;
  const modeEntry = hazardEntry[mode] || hazardEntry.water || hazardEntry.ground;
  const localized = modeEntry[L] || modeEntry.ja;
  const structuredGuidance = sortStructuredGuidance(localized.structured_guidance);
  return {
    title: localized.title,
    action: localized.action,
    hazard_type: hazardType,
    transport_mode: mode,
    structured_guidance: structuredGuidance,
    guidance: structuredGuidance.map(g => g.text),
  };
}

export function buildEarthquakeTransportSafety(transport, userLang = 'ja') {
  return buildDisasterTransportSafety('earthquake', transport, userLang);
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
  if (cached) return { ...cached, from_cache: true };
  const url = `https://hinanmap.gsi.go.jp/hinanjocp/defaultFtpData/geoJSON/${municipalityCode}_2.geojson`;
  try {
    const res = await axios.get(url, { timeout: GSI_HTTP_TIMEOUT_MS, headers: DEFAULT_HTTP_HEADERS });
    const parsed = parseJsonResponse(res.data);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.features)) {
      const stale = cache.getStale(key);
      if (stale?.data) {
        const cachedAt = new Date(stale.fetchedAt).toISOString();
        return { ...stale.data, stale: true, cached_at: cachedAt, fetched_at: cachedAt, from_cache: true };
      }
      return { available: false, source_url: url, features: [], error: 'Invalid GeoJSON response' };
    }
    const fetchedAt = new Date().toISOString();
    const data = { available: true, source_url: url, features: parsed.features, fetched_at: fetchedAt };
    cache.set(key, data, cache.gsiEmergencyShelters.ttl);
    return { ...data, from_cache: false };
  } catch (error) {
    const stale = cache.getStale(key);
    if (stale?.data) {
      const cachedAt = new Date(stale.fetchedAt).toISOString();
      return { ...stale.data, stale: true, cached_at: cachedAt, fetched_at: cachedAt, from_cache: true };
    }
    return { available: false, source_url: url, features: [], error: error.message };
  }
}

function buildFallbackGuidance(kind, hazardType, userLang) {
  const L = normalizeLang(userLang);
  const isTsunami = hazardType === 'tsunami';
  const immediateText = {
    ja: isTsunami
      ? 'データ取得の有無にかかわらず、津波の恐れがある場合は直ちに高台・頑丈な建物の高層階へ移動してください。'
      : '慌てて移動せず、まず周囲の安全を確保して頭や身を守ってください。',
    en: isTsunami
      ? 'Regardless of data availability, if a tsunami risk exists, move to higher ground or upper floors of a sturdy building immediately.'
      : 'Do not rush to move. Stay calm, protect yourself, and check your immediate surroundings first.',
    zh: isTsunami
      ? '无论是否获取到数据，如有海啸风险请立即前往高处或坚固建筑的高层避险。'
      : '请不要慌忙移动，先保持冷静并保护自身安全、确认周围环境。',
  };
  if (kind === 'simulation_no_fetch') {
    const simItems = {
      ja: [
        { phase: 'immediate', priority: 1, text: 'これはシミュレーション（-test）のため外部データを取得していません。実際の災害では周囲の安全を優先してください。' },
        { phase: 'verify', priority: 2, text: '実際の指定緊急避難場所・開設状況は自治体公式ポータルや国のハザードマップポータルで確認してください。' },
      ],
      en: [
        { phase: 'immediate', priority: 1, text: 'Simulation mode (-test) did not fetch external shelter data. In a real emergency, prioritize immediate safety.' },
        { phase: 'verify', priority: 2, text: 'For real emergencies, verify designated shelters and opening status via official municipal portals or the national hazard map portal.' },
      ],
      zh: [
        { phase: 'immediate', priority: 1, text: '当前为模拟模式（-test），未获取外部避难场所数据。如遇实际灾害，请优先确保人身安全。' },
        { phase: 'verify', priority: 2, text: '实际避难场所与开放状态请通过地方政府官方门户或国家灾害风险地图门户确认。' },
      ],
    };
    return sortStructuredGuidance(simItems[L]);
  }
  const verifyMap = {
    location_not_covered: {
      ja: 'この地点がデータ対象外であっても施設が存在しないという意味ではありません。国のハザードマップポータルや自治体公式情報・周囲の案内表示を確認してください。',
      en: 'Being outside the dataset does not mean no shelters exist. Check the national hazard map portal, local-authority updates, and nearby street signs.',
      zh: '该地点不在数据覆盖范围内并不代表没有避难场所。请确认国家灾害风险地图门户、当地政府官方信息及周边指示牌。',
    },
    upstream_fetch_failed: {
      ja: '一時的な通信障害により候補を取得できませんでした（施設が存在しないという意味ではありません）。自治体公式ポータルや国のハザードマップポータルで確認してください。',
      en: 'Temporary outage prevented retrieving candidates (this does not mean no shelters exist). Check official municipal portals or the national hazard map portal.',
      zh: '因临时通信故障未能获取候选地点（并不代表没有避难场所）。请通过地方政府官方门户或国家灾害风险地图门户确认。',
    },
    no_matching_shelters: {
      ja: '取得した自治体データに該当災害種別へ適合する登録候補がありませんでした（近隣自治体や公式最新指定には存在する場合があります）。自治体公式情報で確認してください。',
      en: 'The retrieved dataset listed no shelters flagged for this hazard type (nearby municipalities or updated official lists may include some). Verify with the local authority.',
      zh: '已获取的自治体数据中未登记适用于该灾害类型的避难场所（邻近自治体或官方最新名单中可能存在）。请向当地政府官方信息核实。',
    },
  };
  const nextMap = {
    ja: isTsunami
      ? '最寄りの高い建物（津波避難ビル）や高台への徒歩移動を優先してください。'
      : '安全な場所に留まれる場合は無理な長距離移動を避け、係員・自治体の指示を待ってください。',
    en: isTsunami
      ? 'Prioritize moving on foot to the nearest sturdy tall building (tsunami evacuation building) or higher ground.'
      : 'If your current location is safe, avoid unnecessary long-distance travel and follow staff or official instructions.',
    zh: isTsunami
      ? '请优先步行前往最近的坚固高层建筑（海啸避难大楼）或高处。'
      : '如当前地点安全，请避免不必要的长距离移动，听从工作人员及官方指示。',
  };
  return sortStructuredGuidance([
    { phase: 'immediate', priority: 1, text: immediateText[L] },
    { phase: 'next', priority: 2, text: nextMap[L] },
    { phase: 'verify', priority: 3, text: (verifyMap[kind] || verifyMap.location_not_covered)[L] },
  ]);
}

function buildOpeningStatusNote(userLang) {
  const L = normalizeLang(userLang);
  if (L === 'en') return 'opening_status: "unknown" means real-time opening and capacity status cannot be confirmed here. Always verify opening status on official municipal pages.';
  if (L === 'zh') return 'opening_status: "unknown" 表示当前无法确认实时开放与拥挤状态。请务必通过地方政府官方页面确认开放情况。';
  return 'opening_status: "unknown" はリアルタイムの開設・満空状況を確認できていないことを示します。開設状況は自治体の公式情報で必ず確認してください。';
}

function buildWalkEstimateNote(userLang) {
  const L = normalizeLang(userLang);
  if (L === 'en') return `Estimated at ${SHELTER_WALK_M_PER_MIN} m/min using straight-line distance. Actual walking time may be longer due to signals, detours, crowds, debris, weather, or personal pace.`;
  if (L === 'zh') return `步行时间按直线距离每分钟 ${SHELTER_WALK_M_PER_MIN} 米估算。受红绿灯、绕行、拥挤、杂物、天气及个人体力影响，实际用时可能更长。`;
  return `徒歩分数は直線距離を分速${SHELTER_WALK_M_PER_MIN}mで換算した概算です。信号・迂回・混雑・落下物・天候・体力などにより実際はさらに時間がかかります。`;
}

function buildFarWarning(nearestDistanceM, hazardType, userLang) {
  const L = normalizeLang(userLang);
  const walkMin = estimateWalkMinutes(nearestDistanceM);
  if (hazardType === 'tsunami') {
    if (L === 'en') return `The nearest listed candidate is approx. ${nearestDistanceM} m away (over ~${walkMin} min on foot). Do not wait in low-lying areas—prioritize moving immediately to the closest sturdy tall building (tsunami evacuation building) or higher ground, and verify official updates.`;
    if (L === 'zh') return `最近的候选地点相距约 ${nearestDistanceM} 米（步行超过约 ${walkMin} 分钟）。请勿在低洼地带停留等待，优先立即前往最近的坚固高层建筑（海啸避难大楼）或高处，并确认官方信息。`;
    return `最寄りの候補まで直線約${nearestDistanceM}m（徒歩約${walkMin}分超）離れています。低地で待機せず、直近の頑丈な高い建物（津波避難ビル）や高台への緊急退避を最優先し、自治体公式情報を確認してください。`;
  }
  if (L === 'en') return `The nearest listed candidate is approx. ${nearestDistanceM} m away (over ~${walkMin} min on foot). Avoid risky long-distance travel; prioritize staying safe where you are and verifying official local-authority information.`;
  if (L === 'zh') return `最近的候选地点相距约 ${nearestDistanceM} 米（步行超过约 ${walkMin} 分钟）。请避免冒险长距离移动，优先确保当前位置安全并确认当地政府官方信息。`;
  return `最寄りの候補まで直線約${nearestDistanceM}m（徒歩約${walkMin}分超）離れています。無理な長距離移動を避け、現在地の安全確保と自治体公式情報の確認を優先してください。`;
}

function enrichShelterCandidate(raw, index, { userLang, refLoc, userLoc, isMock }) {
  const distM = Number.isFinite(Number(raw.distance_m)) ? Number(raw.distance_m) : null;
  const lat = Number(raw.latitude);
  const lon = Number(raw.longitude);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lon);

  const enriched = {
    ...raw,
    opening_status: 'unknown',
    walk_minutes: distM !== null ? estimateWalkMinutes(distM) : null,
    display_order: index + 1,
    rank_reason: isMock ? 'simulation_mock_order' : 'hazard_compatible_and_nearest_distance',
  };

  // 8方位ラベルのみ出力（精密方位角は露出しない）。測位誤差内・極近接時は誤誘導防止のため省略
  const accuracyM = userLoc && userLoc.accuracy_m !== undefined && userLoc.accuracy_m !== null && userLoc.accuracy_m !== ''
    ? Number(userLoc.accuracy_m)
    : null;
  const withinAccuracy = accuracyM !== null && Number.isFinite(accuracyM) && distM !== null && distM <= accuracyM;
  if (
    hasCoords
    && refLoc
    && Number.isFinite(Number(refLoc.lat))
    && Number.isFinite(Number(refLoc.lon))
    && distM !== null
    && distM >= 10
    && !withinAccuracy
  ) {
    const deg = calculateBearingDeg(refLoc.lat, refLoc.lon, lat, lon);
    const compass = bearingToCompass8(deg, userLang);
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

export async function getGroundEmergencyShelters(location, hazardType, userLang = 'ja', options = {}) {
  const L = normalizeLang(userLang);
  const normLoc = normalizeShelterLocation(location);
  const disableOfflineFallback = Boolean(options?.disableOfflineFallback);
  const hazardField = GSI_SHELTER_HAZARD_FIELDS[hazardType];
  const stationLoc = SHELTER_COORD_LOOKUP[normLoc] || null;
  const userLoc = (options?.userLocation && Number.isFinite(Number(options.userLocation.lat)) && Number.isFinite(Number(options.userLocation.lon)))
    ? { lat: Number(options.userLocation.lat), lon: Number(options.userLocation.lon), accuracy_m: options.userLocation.accuracy_m }
    : null;
  // 実データ検索の距離計算基準は userLocation 優先、なければ駅座標
  const loc = userLoc || stationLoc;

  // 辞書登録の自治体コード優先。未登録地点では非シミュレーション時かつオフラインフォールバック有効時に
  // 収録スナップショットから最寄り自治体コードを自動逆引きし、全駅・全港・任意座標へ対応する。
  let municipalityCode = getGsiMunicipalityCode(normLoc);
  let inferredMunicipalityName = null;
  if (!municipalityCode && !disableOfflineFallback && !options.skipNetwork && loc) {
    const inferred = findNearestMunicipalityFromSnapshot(loc.lat, loc.lon);
    if (inferred?.municipality_code) {
      municipalityCode = inferred.municipality_code;
      inferredMunicipalityName = inferred.municipality || null;
    }
  }

  const ZH_HAZARD_LABELS = { earthquake: '地震', tsunami: '海啸', flood: '洪水', storm_surge: '风暴潮', inland_flood: '内涝', landslide: '山体滑坡', fire: '火灾', volcanic: '火山现象' };
  const labelTable = {
    ja: { source: '国土地理院', hazard: hazardField, disclaimer: '国土地理院の公開データに基づく候補です。最新の指定状況、開設状況、避難経路は自治体の公式情報と現場の指示を必ず確認してください。' },
    en: { source: 'Geospatial Information Authority of Japan', hazard: hazardType, disclaimer: 'These are candidates from GSI public data. Always verify current designation, opening status, and evacuation routes through local-authority information and on-site instructions.' },
    zh: { source: '日本国土地理院', hazard: ZH_HAZARD_LABELS[hazardType] || hazardField, disclaimer: '这些是基于国土地理院公开数据的候选地点。请务必通过当地政府官方信息和现场指示确认最新指定、开放状态与避难路线。' },
  };
  const labels = labelTable[L];

  // 取得できなかった理由を明示する（無言の data_available:false にしない）
  const failureNote = (kind, detail) => {
    if (L === 'en') {
      if (kind === 'simulation') return 'Shelter candidates were not retrieved because simulation mode (-test) does not call external data sources. Use the shelter search link and local-authority information.';
      if (kind === 'upstream') return `Shelter candidates could not be retrieved from GSI data (reason: ${detail || 'unknown error'}). Use the shelter search link and local-authority information.`;
      if (kind === 'no_match') return 'GSI data was retrieved, but no designated emergency shelters matched this hazard type for this municipality. Check official municipal information and nearby areas.';
      return 'This location is not covered by the shelter dataset, so candidates could not be retrieved. Use the shelter search link and local-authority information.';
    }
    if (L === 'zh') {
      if (kind === 'simulation') return '模拟模式（-test）不调用外部数据源，因此未获取避难场所候选。请使用避难场所搜索链接及当地政府信息。';
      if (kind === 'upstream') return `无法从国土地理院数据获取避难场所候选（原因：${detail || '未知错误'}）。请使用避难场所搜索链接及当地政府信息。`;
      if (kind === 'no_match') return '已获取国土地理院数据，但该自治体中未登记适用于此灾害类型的指定紧急避难场所。请确认当地政府官方信息及邻近地区。';
      return '该地点不在避难场所数据覆盖范围内，因此未能获取候选。请使用避难场所搜索链接及当地政府信息。';
    }
    if (kind === 'simulation') return 'シミュレーションモード（-test）では外部データを取得しないため、避難場所候補は取得していません。避難場所検索リンクと自治体の公式情報を確認してください。';
    if (kind === 'upstream') return `国土地理院データから避難場所候補を取得できませんでした（理由: ${detail || '不明なエラー'}）。避難場所検索リンクと自治体の公式情報を確認してください。`;
    if (kind === 'no_match') return '国土地理院データは取得できましたが、この自治体データ内に該当災害種別へ適合する指定緊急避難場所が登録されていませんでした。自治体の公式情報や近隣地域の情報を確認してください。';
    return 'この地点は避難場所データの対象外のため、候補を取得できませんでした。避難場所検索リンクと自治体の公式情報を確認してください。';
  };

  const officialLinks = buildOfficialLinks({ municipalityCode, hazardType, userLang: L });
  const isSimulationMode = Boolean(options.skipNetwork || options.mock);

  const buildMeta = ({ asOf, freshness, isStale = false, isMock = false, candidates = [] }) => {
    const nearestDistanceM = candidates.length > 0 && Number.isFinite(Number(candidates[0].distance_m))
      ? Number(candidates[0].distance_m)
      : null;
    const allCandidatesFar = nearestDistanceM !== null && nearestDistanceM > SHELTER_FAR_THRESHOLD_M;
    return {
      as_of: asOf,
      data_freshness: freshness,
      ...(isStale ? { stale: true } : {}),
      opening_status_note: buildOpeningStatusNote(L),
      walk_speed_m_per_min: SHELTER_WALK_M_PER_MIN,
      distance_basis: 'straight_line',
      walk_estimate_note: buildWalkEstimateNote(L),
      walk_radii_m: [...SHELTER_WALK_RADII_M],
      nearest_distance_m: nearestDistanceM,
      all_candidates_far: allCandidatesFar,
      ...(allCandidatesFar ? { far_warning: buildFarWarning(nearestDistanceM, hazardType, L) } : {}),
      map_features: buildShelterMapFeatures(candidates, { hazardType, mock: isMock }),
      official_links: officialLinks,
      presentation: buildDisasterPresentation({
        hazardType,
        isSimulation: isSimulationMode,
        containsMockCandidates: isMock,
        userLang: L,
      }),
    };
  };

  const base = {
    source: labels.source,
    source_url: null,
    municipality: municipalityCode
      ? (GSI_MUNICIPALITY_LABELS[municipalityCode] || inferredMunicipalityName || getMunicipalityLabelFromSnapshot(municipalityCode) || municipalityCode)
      : (normLoc || null),
    municipality_code: municipalityCode,
    hazard_type: labels.hazard,
    hazard_field: hazardField || null,
    candidates: [],
    disclaimer: labels.disclaimer,
  };

  if (options.skipNetwork && options.mock && hazardField) {
    // 重要プライバシー保護: 模擬候補の座標は公開駅座標（stationLoc）からのみ生成し、
    // userLocation からは絶対に生成しない（引き算で現在地を逆算されるのを防ぐ）。
    const isEn = L === 'en';
    const isZh = L === 'zh';
    const mockNames = isEn ? ['Mock Shelter A', 'Mock Shelter B', 'Mock Shelter C']
      : isZh ? ['模拟避难场所A', '模拟避难场所B', '模拟避难场所C']
      : ['模擬避難場所A', '模擬避難場所B', '模擬避難場所C'];
    const prefix = isEn ? '[Mock] ' : isZh ? '【模拟】' : '【模擬】';
    const muni = base.municipality || (isEn ? 'Nearby area' : isZh ? '附近地区' : '周辺エリア');
    const dists = [300, 650, 1100];
    const mockCandidates = mockNames.map((nm, i) => enrichShelterCandidate({
      name: prefix + nm,
      address: isEn ? `${muni} (mock)` : isZh ? `${muni}（模拟）` : `${muni}（模擬）`,
      common_id: `MOCK-SHELTER-${i + 1}`,
      distance_m: dists[i],
      hazard_compatible: true,
      ...(stationLoc ? {
        latitude: Number((stationLoc.lat + (i + 1) * 0.002).toFixed(5)),
        longitude: Number((stationLoc.lon + (i + 1) * 0.002).toFixed(5)),
      } : {}),
      remarks: isEn ? 'Simulation mock data (not a real facility)'
        : isZh ? '模拟用虚构数据（非实际设施）'
        : 'シミュレーション用の架空データ（実在しません）',
      mock: true,
    }, i, { userLang: L, refLoc: stationLoc, userLoc: null, isMock: true }));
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
      ...buildMeta({
        asOf: new Date().toISOString(),
        freshness: 'simulation_mock',
        isMock: true,
        candidates: mockCandidates,
      }),
    };
  }

  if (!municipalityCode || !hazardField || !loc) {
    return {
      ...base,
      data_available: false,
      reason: 'location_not_covered',
      note: failureNote('covered'),
      fallback_guidance: buildFallbackGuidance('location_not_covered', hazardType, L),
      ...buildMeta({
        asOf: new Date().toISOString(),
        freshness: 'unavailable',
        candidates: [],
      }),
    };
  }

  if (options.skipNetwork) {
    return {
      ...base,
      data_available: false,
      reason: 'simulation_no_fetch',
      note: failureNote('simulation'),
      fallback_guidance: buildFallbackGuidance('simulation_no_fetch', hazardType, L),
      ...buildMeta({
        asOf: new Date().toISOString(),
        freshness: 'unavailable',
        candidates: [],
      }),
    };
  }

  const data = await fetchGsiTileEmergencyShelters(loc.lat, loc.lon, hazardType);
  if (!data.available) {
    // 上流 GSI 通信失敗時: 運行圏内ならオフラインスナップショット（自治体境界越え対応）へフォールバックする
    if (!disableOfflineFallback && isWithinEvacuationCoverage(loc.lat, loc.lon)) {
      const snap = searchOfflineEmergencySites(loc.lat, loc.lon, { hazardType, limit: 5 });
      if (snap.available) {
        const snapCandidates = snap.candidates.map((c, i) => enrichShelterCandidate(c, i, {
          userLang: L,
          refLoc: loc,
          userLoc,
          isMock: false,
        }));
        const zeroSnap = snapCandidates.length === 0;
        const snapDisclaimer = L === 'en'
          ? `Offline snapshot fallback (${snap.retrieved_date}) of GSI municipal-registered Designated Emergency Evacuation Sites. Designated Emergency Evacuation Sites differ from Designated Shelters (temporary stay). Records may be outdated or incomplete; always confirm the latest status and opening status with the relevant municipality.`
          : L === 'zh'
            ? `由于上游通信故障，已回退至离线快照（${snap.retrieved_date}）中的国土地理院市町村登记“指定紧急避难场所”数据。请注意“指定紧急避难场所”与“指定避难所”（一定期间暂住）的区别。数据可能并非最新，请务必向当地市町村确认最新及开放状态。`
            : `上流取得失敗のため、国土地理院市町村登録データのオフライン収録スナップショット（${snap.retrieved_date} 取得）から抽出しています。「指定緊急避難場所」（命を守る緊急退避先・災害種別ごと）と「指定避難所」（一定期間滞在）は法的区分が異なります。最新・詳細の状況や開設状況は必ず当該市町村の公式情報で確認してください。`;
        return {
          ...base,
          source: EVACUATION_DATASET_META.attribution[L],
          source_url: snap.source_url,
          candidates: snapCandidates,
          data_available: true,
          snapshot_fallback: true,
          upstream_error: data.error || 'unknown',
          gsi_notices: EVACUATION_DATASET_META.gsi_notices[L],
          disclaimer: snapDisclaimer,
          ...(zeroSnap ? {
            reason: 'no_matching_shelters',
            note: failureNote('no_match'),
            fallback_guidance: buildFallbackGuidance('no_matching_shelters', hazardType, L),
          } : {}),
          ...buildMeta({
            asOf: snap.retrieved_date,
            freshness: 'snapshot',
            isStale: false,
            isMock: false,
            candidates: snapCandidates,
          }),
        };
      }
    }
    return {
      ...base,
      source_url: data.source_url,
      data_available: false,
      reason: 'upstream_fetch_failed',
      error: data.error || 'unknown',
      note: failureNote('upstream', data.error),
      fallback_guidance: buildFallbackGuidance('upstream_fetch_failed', hazardType, L),
      ...buildMeta({
        asOf: new Date().toISOString(),
        freshness: 'unavailable',
        candidates: [],
      }),
    };
  }

  const sortedRaw = extractShelterCandidatesFromFeatures(data.features, hazardField, hazardType, loc);

  const candidates = sortedRaw.map((c, i) => enrichShelterCandidate(c, i, {
    userLang: L,
    refLoc: loc,
    userLoc,
    isMock: false,
  }));

  const isStale = Boolean(data.stale);
  const freshness = isStale ? 'stale' : (data.from_cache ? 'cached' : 'live');
  const asOf = isStale
    ? (data.cached_at || data.fetched_at || new Date().toISOString())
    : (data.fetched_at || new Date().toISOString());

  const zeroMatch = candidates.length === 0;
  return {
    ...base,
    source_url: data.source_url,
    candidates,
    data_available: true,
    ...(zeroMatch ? {
      reason: 'no_matching_shelters',
      note: failureNote('no_match'),
      fallback_guidance: buildFallbackGuidance('no_matching_shelters', hazardType, L),
    } : {}),
    ...buildMeta({
      asOf,
      freshness,
      isStale,
      isMock: false,
      candidates,
    }),
  };
}

const PHASE_HEADINGS = {
  ja: { immediate: '1. 今すぐすること', next: '2. 次にすること', verify: '3. 公式確認' },
  en: { immediate: '1. Immediate actions', next: '2. Next steps', verify: '3. Official verification' },
  zh: { immediate: '1. 立即行动', next: '2. 下一步', verify: '3. 核实官方信息' },
};

function formatFreshnessLine(gs, lang) {
  if (!gs?.as_of || gs.mock) return '';
  if (gs.data_freshness === 'snapshot') {
    if (lang === 'en') return `Data snapshot date: ${gs.as_of} (offline GSI municipal registration data; always confirm latest status with the local municipality)`;
    if (lang === 'zh') return `数据基准日：${gs.as_of}（离线收录的国土地理院市町村登记数据・请务必向当地市町村确认最新及详细情况）`;
    return `情報基準日: ${gs.as_of}（オフライン収録の国土地理院市町村登録データ・最新かつ詳細の状況は必ず当該市町村にご確認ください）`;
  }
  if (gs.stale) {
    if (lang === 'en') return `Data freshness: cached copy from ${gs.as_of} (upstream temporarily unavailable)`;
    if (lang === 'zh') return `信息时间：来自 ${gs.as_of} 的缓存数据（上游临时不可用）`;
    return `情報取得時点: ${gs.as_of}（通信障害のためキャッシュ情報を表示）`;
  }
  if (gs.data_freshness === 'cached') {
    if (lang === 'en') return `Data freshness: cached from ${gs.as_of}`;
    if (lang === 'zh') return `信息时间：缓存于 ${gs.as_of}`;
    return `情報取得時点: ${gs.as_of}（キャッシュ）`;
  }
  if (lang === 'en') return `Data freshness: retrieved at ${gs.as_of}`;
  if (lang === 'zh') return `信息时间：获取于 ${gs.as_of}`;
  return `情報取得時点: ${gs.as_of}`;
}

/**
 * 避難場所候補ブロック（ground_emergency_shelters / tsunami_emergency_shelter）を
 * displayText 用の行配列へ追記する共通ヘルパー（Issue #157）。
 */
export function appendShelterSectionLines(lines, gs, lang = 'ja') {
  if (!gs) return;
  const L = normalizeLang(lang);
  const add = (s) => { if (s !== undefined && s !== null && String(s).trim() !== '') lines.push(String(s).trim()); };
  if (gs.data_available && Array.isArray(gs.candidates) && gs.candidates.length) {
    add(gs.mock
      ? (L === 'en' ? '🏠 Mock shelter candidates (simulation only; not real data, nearest first)'
        : L === 'zh' ? '🏠 模拟避难场所候选（仅供模拟・非真实数据・按距离排序）'
        : '🏠 模擬避難場所候補（シミュレーション用・実データではありません・近い順）')
      : (L === 'en' ? `🏠 Designated emergency shelter candidates near ${gs.municipality} (GSI data, nearest first)`
        : L === 'zh' ? `🏠 ${gs.municipality}附近的指定紧急避难场所候选（国土地理院数据・按距离排序）`
        : `🏠 ${gs.municipality}の指定緊急避難場所候補（国土地理院データ・近い順）`));
    const freshnessLine = formatFreshnessLine(gs, L);
    if (freshnessLine) add(freshnessLine);
    for (const c of gs.candidates) {
      const d = typeof c.distance_m === 'number'
        ? (L === 'en' ? `, approx. ${c.distance_m} m` : L === 'zh' ? `，约${c.distance_m}米` : `・直線約${c.distance_m}m`)
        : '';
      const w = typeof c.walk_minutes === 'number'
        ? (L === 'en' ? ` (~${c.walk_minutes} min walk)` : L === 'zh' ? `（步行约${c.walk_minutes}分钟）` : `・徒歩約${c.walk_minutes}分`)
        : '';
      const b = c.bearing
        ? (L === 'en' ? ` [${c.bearing}]` : L === 'zh' ? `・${c.bearing}` : `・${c.bearing}`)
        : '';
      const openTag = L === 'en' ? ' (opening status: unknown)' : L === 'zh' ? '（开放状态：不明）' : '（開設状況: 不明）';
      const coTag = c.same_address_as_shelter
        ? (L === 'en' ? ' [also designated shelter]' : L === 'zh' ? '［兼指定避难所］' : '［指定避難所と同一所在地］')
        : '';
      // 模擬候補は実在施設との誤認防止のため地図リンクを出さない
      const mapTag = (!gs.mock && !c.mock && c.map_url)
        ? (L === 'en' ? ` [Map](${c.map_url})` : L === 'zh' ? ` [地图](${c.map_url})` : ` [地図](${c.map_url})`)
        : '';
      add(`・${c.name || ''}${d}${w}${b}${coTag}${openTag}${mapTag}`);
      if (!gs.mock && !c.mock && c.remarks && gs.data_freshness === 'snapshot') {
        const remLabel = L === 'en' ? '  Note: ' : L === 'zh' ? '  备注：' : '  備考: ';
        add(`${remLabel}${c.remarks}`);
      }
    }
    if (gs.walk_estimate_note) add(gs.walk_estimate_note);
    if (gs.all_candidates_far && gs.far_warning) add(`⚠️ ${gs.far_warning}`);
    if (gs.mock && gs.note) add(`⚠️ ${gs.note}`);
  } else if (gs.data_available && Array.isArray(gs.candidates) && gs.candidates.length === 0) {
    add(`ℹ️ ${gs.note || (L === 'en' ? 'No shelters matching this hazard type were listed in the retrieved dataset.'
      : L === 'zh' ? '已获取的数据中未登记适用于该灾害类型的避难场所。'
      : 'データは取得できましたが、該当災害種別に適合する登録候補がありませんでした。')}`);
    const freshnessLine = formatFreshnessLine(gs, L);
    if (freshnessLine) add(freshnessLine);
    for (const fg of (gs.fallback_guidance || [])) {
      if (fg?.text) add(`・${fg.text}`);
    }
  } else {
    add(`⚠️ ${gs.note || (L === 'en' ? 'Shelter candidates could not be retrieved. Use the shelter search link and local-authority information.'
      : L === 'zh' ? '无法获取避难场所候选。请使用避难场所搜索链接及当地政府信息。'
      : '避難場所候補を取得できませんでした。避難場所検索リンクと自治体の公式情報を確認してください。')}`);
    for (const fg of (gs.fallback_guidance || [])) {
      if (fg?.text) add(`・${fg.text}`);
    }
  }
  if (gs.disclaimer) add(gs.disclaimer);
  if (gs.data_freshness === 'snapshot' && gs.source) add(gs.source);
  lines.push('');
}

export function buildDisasterDisplayText(payload, lang = 'ja') {
  const L = normalizeLang(lang);
  const lines = [];
  const add = (s) => { if (s !== undefined && s !== null && String(s).trim() !== '') lines.push(String(s).trim()); };

  // 0. 模擬実行であることの明示（最上部）
  if (payload.test_mode) {
    add(L === 'en' ? '🧪 [Simulation] This is a -test simulation result. It is not real service information.'
      : L === 'zh' ? '🧪 【模拟】这是 -test 模拟结果，并非实际运行信息。'
      : '🧪 シミュレーション（-test）による模擬結果です。実際の運行情報ではありません。');
    lines.push('');
  }

  // 1. 行動ファーストの 3 段階安全ガイダンス
  const safety = payload.transport_safety || {};
  if (safety.title) add(safety.title);
  if (safety.action) add(safety.action);
  if (Array.isArray(safety.structured_guidance) && safety.structured_guidance.length) {
    const headings = PHASE_HEADINGS[L];
    let currentPhase = null;
    for (const item of sortStructuredGuidance(safety.structured_guidance)) {
      if (item.phase && item.phase !== currentPhase && headings[item.phase]) {
        currentPhase = item.phase;
        add(headings[item.phase]);
      }
      if (item.text) add(`・${item.text}`);
    }
  } else {
    for (const g of (safety.guidance || [])) add(`・${g}`);
  }
  lines.push('');

  if (payload.message) add(payload.message);

  // 2. 避難場所候補ブロック（地上・津波水上共通）
  const gs = payload.ground_emergency_shelters || payload.tsunami_emergency_shelter;
  if (gs) {
    appendShelterSectionLines(lines, gs, L);
  }

  // 3. 公式情報リンク（最大 4 件）
  const officialLinks = payload.official_links || gs?.official_links;
  if (Array.isArray(officialLinks) && officialLinks.length) {
    add(L === 'en' ? 'Official information (check live status here):'
      : L === 'zh' ? '官方信息（请在此确认最新状态）：'
      : '公式情報（最新状況・開設状況の確認先）:');
    for (const link of officialLinks.slice(0, 4)) {
      if (link?.label && link?.url) add(`・[${link.label}](${link.url})`);
    }
    lines.push('');
  }

  // 4. 地図検索リンク（従来互換）
  const ev = payload.emergency_evacuation_search;
  if (ev) {
    if (ev.label && ev.link) add(`[${ev.label}](${ev.link})`);
    if (ev.disclaimer) add(ev.disclaimer);
    lines.push('');
  }

  if (typeof payload.ai_transit_advice === 'string' && payload.ai_transit_advice) add(payload.ai_transit_advice);
  return lines.join('\n');
}

export function buildEarthquakeDisplayText(payload, lang = 'ja') {
  return buildDisasterDisplayText(payload, lang);
}

export async function buildEarthquakeSafetyResponse(transport, userLang = 'ja', context = {}) {
  const L = normalizeLang(userLang);
  const hazardType = context?.hazardType || 'earthquake';
  const mode = transport === 'water' ? 'water' : 'ground';
  const isTestMode = context?.test_mode !== false;
  const safety = buildDisasterTransportSafety(hazardType, mode, L);
  const isTsunami = hazardType === 'tsunami';
  const isFire = hazardType === 'fire';
  const message = isTsunami
    ? (L === 'en'
      ? 'Normal route guidance is suspended during a tsunami safety response.'
      : L === 'zh'
        ? '海啸安全响应期间，已停止提供常规路线指引。'
        : '津波時の安全確保を優先するため、通常の経路・航路案内を停止しています。')
    : isFire
      ? (L === 'en'
        ? 'Normal route guidance is suspended during a fire safety response.'
        : L === 'zh'
          ? '火灾安全响应期间，已停止提供常规路线指引。'
          : '火災時の安全確保を優先するため、通常の経路・航路案内を停止しています。')
      : (L === 'en'
        ? 'Normal route guidance is suspended during an earthquake safety response.'
        : L === 'zh'
          ? '地震安全响应期间，已停止提供常规路线指引。'
          : '地震時の安全確保を優先するため、通常の経路・航路案内を停止しています。');
  // 地上交通では、シミュレーション時は模擬候補（通信なし・userLocation 非導出）、
  // 実データ経路（test_mode: false）では GSI の対象災害候補を同一構造で返す（#156）。
  const locationHint = context.from || context.busstop_name;
  const shelterOptions = isTestMode
    ? { skipNetwork: true, mock: true, userLocation: context.userLocation }
    : { skipNetwork: false, mock: false, userLocation: context.userLocation };
  const groundShelters = mode === 'ground'
    ? await getGroundEmergencyShelters(locationHint, hazardType, L, shelterOptions)
    : null;
  const {
    userLocation: _ignoredLoc,
    hazardType: _ignoredHazard,
    compoundAdvice: _ignoredCompoundAdvice,
    ...safeContext
  } = context || {};
  const officialLinks = groundShelters?.official_links
    || buildOfficialLinks({
      municipalityCode: getGsiMunicipalityCode(locationHint || context.from_port),
      hazardType,
      userLang: L,
    });
  const adviceKey = isTsunami ? 'emergency' : (isFire ? 'fire' : 'earthquake');
  const aiTransitAdvice = context?.compoundAdvice
    || MULTILINGUAL_ADVICE[adviceKey]?.[L]
    || MULTILINGUAL_ADVICE[adviceKey]?.ja;
  const payload = {
    // 安全フィールドが context により上書きされないよう、context を先に展開する
    // ユーザー座標自体はレスポンスへ生露出しない
    ...safeContext,
    status: 'EMERGENCY_MODE_ACTIVE',
    detected_language: L,
    emergency_type: hazardType,
    transport_mode: mode,
    as_of: groundShelters?.as_of || new Date().toISOString(),
    ground_emergency_shelters: groundShelters || undefined,
    // #148: 通信せずに返した模擬データの種類を機械可読に明示する
    mock_data: groundShelters?.mock ? ['ground_emergency_shelters'] : [],
    route_guidance_suspended: true,
    message,
    transport_safety: safety,
    official_links: officialLinks,
    presentation: buildDisasterPresentation({
      hazardType,
      isSimulation: isTestMode,
      containsMockCandidates: Boolean(groundShelters?.mock),
      userLang: L,
    }),
    // 現在地・自治体・災害種別に適合する避難場所データを本サーバーは保持しない。
    // 「最寄りの指定避難場所」を断定せず、自治体の公式情報と照合する外部検索として返す。
    emergency_evacuation_search: {
      type: 'external_search_only',
      link: EMERGENCY_EVACUATION_SEARCH_URL,
      label: L === 'en' ? 'Search designated emergency shelters (verify with local authority)'
        : L === 'zh' ? '搜索指定紧急避难场所（请向当地政府核实）'
        : '指定緊急避難場所を検索（自治体の公式情報で確認）',
      disclaimer: L === 'en'
        ? 'This is a map search, not a verified nearest or hazard-specific shelter assignment. Follow local-authority evacuation instructions.'
        : L === 'zh'
          ? '这是地图搜索，并非已核实的最近或适用于该灾害的避难场所分配。请遵从当地政府的避难指示。'
          : '地図検索であり、最寄り・災害種別に適合した避難場所を確定するものではありません。自治体の避難情報に従ってください。',
    },
    ai_transit_advice: aiTransitAdvice,
    test_mode: isTestMode,
    ...(isTestMode ? { simulated_failure_type: context.simulated_failure_type || hazardType } : {}),
    external_api_called: isTestMode ? false : Boolean(groundShelters?.source_url),
  };
  return jsonResponse(payload, { displayText: buildDisasterDisplayText(payload, L) });
}
