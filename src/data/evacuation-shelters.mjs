/**
 * 国土地理院「指定緊急避難場所・指定避難所データ」オフライン軽量データストア
 *
 * - 運行圏 9 都県（茨城・栃木・群馬・埼玉・千葉・東京・神奈川・山梨・静岡）の
 *   gzip 圧縮 JSON 2 表を遅延ロード（初回検索時のみ展開）し、空間グリッド索引で高速検索する。
 * - 依存方向規約遵守: Node 組み込みと ../lib/geo.mjs のみ参照（config.mjs / handlers 非依存）。
 * - 法的区分: 指定緊急避難場所（命を守る・災害種別ごと）と指定避難所（一定期間滞在・一般／福祉）を
 *   明確に別関数・別データとして管理する。
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { haversineDistance } from '../lib/geo.mjs';

const EMERGENCY_GZ_PATH = fileURLToPath(new URL('./evacuation-emergency-sites.json.gz', import.meta.url));
const DESIGNATED_GZ_PATH = fileURLToPath(new URL('./evacuation-designated-shelters.json.gz', import.meta.url));
const META_JSON_PATH = fileURLToPath(new URL('./evacuation-meta.json', import.meta.url));

// 軽量メタデータ（約 600 バイト）のみ即時読み込み、基準日等を自動更新へ追随させる
const DATASET_META_FILE = JSON.parse(fs.readFileSync(META_JSON_PATH, 'utf8'));
const RETRIEVED_DATE = String(DATASET_META_FILE.retrieved_date || '2026-11-14');

function formatYmdKanji(ymd) {
  const m = String(ymd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(ymd);
  return `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日`;
}
const RETRIEVED_DATE_KANJI = formatYmdKanji(RETRIEVED_DATE);

// 空間グリッドの 1 セル幅（度）。緯度 35°付近で約 5.5km × 4.5km。
const CELL_DEG = 0.05;
const KM_PER_DEG_LAT = 111.32;

// 自治体推定を高確度とみなす最大距離（m）。超える場合は low 確度として扱い自治体ポータルを断定しない。
export const MUNICIPALITY_HIGH_CONFIDENCE_MAX_M = 1500;

// 災害種別ビットマスク（scripts/build-evacuation-data.mjs と同一）
export const HAZARD_BITS = {
  earthquake: 1 << 0,    // 1: 地震
  tsunami: 1 << 1,       // 2: 津波
  flood: 1 << 2,         // 4: 洪水
  storm_surge: 1 << 3,   // 8: 高潮
  fire: 1 << 4,          // 16: 大規模な火事
  inland_flood: 1 << 5,  // 32: 内水氾濫
  landslide: 1 << 6,     // 64: 崖崩れ、土石流及び地滑り
  volcanic: 1 << 7,      // 128: 火山現象
};

const HAZARD_ORDER = [
  'earthquake',
  'tsunami',
  'flood',
  'storm_surge',
  'fire',
  'inland_flood',
  'landslide',
  'volcanic',
];

export const HAZARD_LABELS = {
  earthquake: { ja: '地震', en: 'Earthquake', zh: '地震' },
  tsunami: { ja: '津波', en: 'Tsunami', zh: '海啸' },
  flood: { ja: '洪水', en: 'Flood', zh: '洪水' },
  storm_surge: { ja: '高潮', en: 'Storm surge', zh: '风暴潮' },
  fire: { ja: '大規模な火事', en: 'Large-scale fire', zh: '大规模火灾' },
  inland_flood: { ja: '内水氾濫', en: 'Inland flooding', zh: '内涝' },
  landslide: { ja: '崖崩れ、土石流及び地滑り', en: 'Landslide / debris flow', zh: '山体滑坡及泥石流' },
  volcanic: { ja: '火山現象', en: 'Volcanic phenomena', zh: '火山现象' },
  all: { ja: '全災害種別', en: 'All hazards', zh: '全部灾害类型' },
};

// 出典・国土地理院「ご利用上の注意」4 項目・法的区分（日/英/中純度厳守・基準日は evacuation-meta.json から動的参照）
export const EVACUATION_DATASET_META = {
  dataset_id: DATASET_META_FILE.dataset_id || 'japan-opendata/japan-evacuation-shelters-gsi',
  retrieved_date: RETRIEVED_DATE,
  source_url: DATASET_META_FILE.source_url || 'https://huggingface.co/datasets/japan-opendata/japan-evacuation-shelters-gsi',
  gsi_portal_url: DATASET_META_FILE.gsi_portal_url || 'https://hinanmap.gsi.go.jp/hinanjocp/hinanbasho/koukaidate.html',
  gsi_terms_url: DATASET_META_FILE.gsi_terms_url || 'https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html',
  prefecture_codes: DATASET_META_FILE.prefecture_codes || [],
  files: DATASET_META_FILE.files || {},
  attribution: {
    ja: `出典：国土地理院「指定緊急避難場所・指定避難所データ」（市町村登録・${RETRIEVED_DATE_KANJI}取得）を加工して作成（Japan Open Data Lab）`,
    en: `Source: Geospatial Information Authority of Japan (GSI) "Designated Emergency Evacuation Sites and Designated Shelters Data" (municipal registrations, retrieved ${RETRIEVED_DATE}), processed via Japan Open Data Lab`,
    zh: `来源：日本国土地理院“指定紧急避难场所・指定避难所数据”（市町村登记・${RETRIEVED_DATE_KANJI}获取），经 Japan Open Data Lab 加工整理`,
  },
  gsi_notices: {
    ja: [
      '1. 本データは災害対策基本法第49条の4・第49条の7に基づき市町村長が指定し登録した情報です。最新でない場合や未掲載の場合があるため、最新かつ詳細の状況は必ず当該市町村にご確認ください。',
      '2. 「指定緊急避難場所」（命を守るため緊急的に避難する場所・災害種別ごとに指定）と「指定避難所」（被災者が一定期間滞在するための施設）の違いを理解した上でご利用ください。',
      `3. 本データ（国土地理院原典）は随時更新されます。本収録データは ${RETRIEVED_DATE} 時点のスナップショットです。`,
      '4. 本データを用いた情報を第三者に提供する場合は、上記 1〜3 の注意事項が正確に伝わるよう十分にご留意ください。',
    ],
    en: [
      '1. This data is registered by municipal mayors under Articles 49-4 and 49-7 of the Basic Act on Disaster Management. Records may be outdated or incomplete; always confirm the latest official status with the relevant municipality.',
      '2. Understand the distinction between Designated Emergency Evacuation Sites (immediate life-saving evacuation, designated per hazard type) and Designated Shelters (facilities for temporary stay after a disaster).',
      `3. Upstream GSI data is updated continuously. This offline snapshot reflects data retrieved on ${RETRIEVED_DATE}.`,
      '4. When sharing derived information with third parties, ensure notices 1 to 3 above are accurately conveyed.',
    ],
    zh: [
      '1. 本数据依据《灾害对策基本法》第49条之4及第49条之7，由各市町村长指定并登记。数据可能并非最新或存在未收录情况，请务必向当地市町村核实最新及详细状况。',
      '2. 请理解“指定紧急避难场所”（为保护生命而紧急避难的场所，按灾害类型分别指定）与“指定避难所”（受灾者一定期间暂住的设施）的区别。',
      `3. 国土地理院原始数据会不定期更新。本离线快照为 ${RETRIEVED_DATE} 获取时的数据。`,
      '4. 向第三方提供基于本数据的信息时，请确保准确传达上述 1 至 3 项注意事项。',
    ],
  },
  legal_distinction: {
    ja: '指定緊急避難場所は災害の危険から命を守るため緊急的に避難する場所（災害種別ごとに指定）、指定避難所は災害発生後に一定期間滞在するための施設（一般・福祉区分）です。両者は法的役割が異なります。',
    en: 'Designated Emergency Evacuation Sites are for immediate life-saving evacuation (designated per hazard type), whereas Designated Shelters are facilities for temporary stay after a disaster (general or welfare). Their legal roles differ.',
    zh: '指定紧急避难场所是为保护生命安全而紧急避难的场所（按灾害类型分别指定）；指定避难所是灾害发生后供一定期间暂住的设施（一般或福利区分）。两者的法定职能不同。',
  },
};

// 遅延ロード用キャッシュ
let _emergencyStore = null;
let _designatedStore = null;

function cellKey(latIdx, lonIdx) {
  return `${latIdx}:${lonIdx}`;
}

function buildSpatialGrid(rows, latCol = 4, lonCol = 5) {
  const grid = new Map();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const latIdx = Math.floor(r[latCol] / CELL_DEG);
    const lonIdx = Math.floor(r[lonCol] / CELL_DEG);
    const key = cellKey(latIdx, lonIdx);
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(i);
  }
  return grid;
}

function loadCompressedStore(filePath) {
  const gzBuf = fs.readFileSync(filePath);
  const raw = zlib.gunzipSync(gzBuf);
  const data = JSON.parse(raw.toString('utf8'));
  const grid = buildSpatialGrid(data.rows || []);
  return {
    ...data,
    grid,
  };
}

function buildMunicipalityStats(rows) {
  const stats = new Map();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const code = String(r[1] || '').trim().padStart(5, '0');
    if (!code) continue;
    let entry = stats.get(code);
    if (!entry) {
      entry = { total: 0, byHazard: {} };
      stats.set(code, entry);
    }
    entry.total++;
    const mask = Number(r[6]) || 0;
    for (const key of HAZARD_ORDER) {
      if ((mask & HAZARD_BITS[key]) !== 0) {
        entry.byHazard[key] = (entry.byHazard[key] || 0) + 1;
      }
    }
  }
  return stats;
}

function getEmergencyStore() {
  if (!_emergencyStore) {
    const loaded = loadCompressedStore(EMERGENCY_GZ_PATH);
    loaded.municipalityStats = buildMunicipalityStats(loaded.rows || []);
    _emergencyStore = loaded;
  }
  return _emergencyStore;
}

function getDesignatedStore() {
  if (!_designatedStore) {
    _designatedStore = loadCompressedStore(DESIGNATED_GZ_PATH);
  }
  return _designatedStore;
}

/**
 * 指定座標と半径（m）から走査すべきグリッドセルインデックス配列を返す。
 */
function iterCandidateIndices(store, lat, lon, maxRadiusM) {
  const radiusKm = maxRadiusM / 1000;
  const latDeg = radiusKm / KM_PER_DEG_LAT;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const lonDeg = radiusKm / (KM_PER_DEG_LAT * cosLat);

  const minLatIdx = Math.floor((lat - latDeg) / CELL_DEG);
  const maxLatIdx = Math.floor((lat + latDeg) / CELL_DEG);
  const minLonIdx = Math.floor((lon - lonDeg) / CELL_DEG);
  const maxLonIdx = Math.floor((lon + lonDeg) / CELL_DEG);

  const indices = [];
  for (let la = minLatIdx; la <= maxLatIdx; la++) {
    for (let lo = minLonIdx; lo <= maxLonIdx; lo++) {
      const bucket = store.grid.get(cellKey(la, lo));
      if (!bucket) continue;
      for (let k = 0; k < bucket.length; k++) {
        indices.push(bucket[k]);
      }
    }
  }
  return indices;
}

/**
 * ビットマスクをハザードキー配列へ展開する。
 */
export function decodeHazardMask(mask) {
  const m = Number(mask) || 0;
  const list = [];
  for (const key of HAZARD_ORDER) {
    if ((m & HAZARD_BITS[key]) !== 0) list.push(key);
  }
  return list;
}

/**
 * 収録データ 2 表の統計情報を返す（遅延ロードを発火）。
 */
export function getEvacuationDatasetStats() {
  const emg = getEmergencyStore();
  const shl = getDesignatedStore();
  return {
    dataset_id: EVACUATION_DATASET_META.dataset_id,
    retrieved_date: emg.retrieved_date || EVACUATION_DATASET_META.retrieved_date,
    prefecture_codes: emg.prefecture_codes || [],
    emergency_site_count: emg.rows.length,
    emergency_municipality_count: Object.keys(emg.municipalities || {}).length,
    designated_shelter_count: shl.rows.length,
    designated_municipality_count: Object.keys(shl.municipalities || {}).length,
  };
}

/**
 * 5 桁 JIS 自治体コードから都道府県＋市区町村名を返す。
 */
export function getMunicipalityLabelFromSnapshot(municipalityCode) {
  const code = municipalityCode ? String(municipalityCode).trim().padStart(5, '0') : '';
  if (!code) return null;
  const emg = getEmergencyStore();
  if (emg.municipalities?.[code]) return emg.municipalities[code];
  const shl = getDesignatedStore();
  if (shl.municipalities?.[code]) return shl.municipalities[code];
  return null;
}

/**
 * 指定自治体のオフライン指定緊急避難場所の収録件数（全体・災害種別別）を返す。
 */
export function getMunicipalityEmergencyCoverage(municipalityCode, hazardType = 'earthquake') {
  const code = municipalityCode ? String(municipalityCode).trim().padStart(5, '0') : '';
  if (!code) return null;
  const emg = getEmergencyStore();
  const entry = emg.municipalityStats.get(code);
  const totalSites = entry ? entry.total : 0;
  const hazardSites = hazardType === 'all'
    ? totalSites
    : (entry ? (entry.byHazard[hazardType] || 0) : 0);
  return {
    municipality_code: code,
    municipality: getMunicipalityLabelFromSnapshot(code) || code,
    total_sites: totalSites,
    hazard_sites: hazardSites,
    has_any_emergency_sites: totalSites > 0,
    has_hazard_sites: hazardSites > 0,
  };
}

function findNearestRowInStore(store, lat, lon, maxRadiusM) {
  const indices = iterCandidateIndices(store, lat, lon, maxRadiusM);
  let best = null;
  for (let i = 0; i < indices.length; i++) {
    const r = store.rows[indices[i]];
    const d = haversineDistance(lat, lon, r[4], r[5]);
    if (d > maxRadiusM) continue;
    if (!best || d < best.distance_m || (d === best.distance_m && String(r[0]) < String(best.common_id))) {
      const code = r[1];
      best = {
        common_id: r[0],
        municipality_code: code,
        prefecture_code: code.slice(0, 2),
        municipality: store.municipalities?.[code] || code,
        distance_m: d,
      };
    }
  }
  return best;
}

/**
 * 座標から最寄りの指定緊急避難場所・指定避難所の両方を比較し、距離が近い方の自治体情報を逆引きする。
 * 同距離の場合は指定緊急避難場所（emergency_site）を優先する。
 */
export function findNearestMunicipalityFromSnapshot(lat, lon, maxRadiusM = 15000) {
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return null;
  const qLat = Number(lat);
  const qLon = Number(lon);
  const emgBest = findNearestRowInStore(getEmergencyStore(), qLat, qLon, maxRadiusM);
  const shlBest = findNearestRowInStore(getDesignatedStore(), qLat, qLon, maxRadiusM);
  if (!emgBest && !shlBest) return null;

  let chosen = null;
  let source = null;
  if (emgBest && shlBest) {
    if (shlBest.distance_m < emgBest.distance_m) {
      chosen = shlBest;
      source = 'designated_shelter';
    } else {
      chosen = emgBest;
      source = 'emergency_site';
    }
  } else if (emgBest) {
    chosen = emgBest;
    source = 'emergency_site';
  } else {
    chosen = shlBest;
    source = 'designated_shelter';
  }

  return {
    municipality_code: chosen.municipality_code,
    prefecture_code: chosen.prefecture_code,
    municipality: chosen.municipality,
    distance_m: chosen.distance_m,
    source,
    confidence: chosen.distance_m <= MUNICIPALITY_HIGH_CONFIDENCE_MAX_M ? 'high' : 'low',
  };
}

/**
 * 指定座標がオフライン収録データのカバレッジ範囲内かを判定する。
 */
export function isWithinEvacuationCoverage(lat, lon, maxRadiusM = 20000) {
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return false;
  return findNearestMunicipalityFromSnapshot(Number(lat), Number(lon), maxRadiusM) !== null;
}

/**
 * オフライン指定緊急避難場所を距離順で検索する（自治体境界越え対応）。
 *
 * タプル形式: [common_id, muni_code, facility_name, address, lat, lon, hazard_mask, same_as_shelter, remarks]
 */
export function searchOfflineEmergencySites(lat, lon, { hazardType = 'earthquake', limit = 5, maxRadiusM = 20000 } = {}) {
  const qLat = Number(lat);
  const qLon = Number(lon);
  if (!Number.isFinite(qLat) || !Number.isFinite(qLon)) {
    return {
      available: false,
      retrieved_date: EVACUATION_DATASET_META.retrieved_date,
      source_url: EVACUATION_DATASET_META.source_url,
      candidates: [],
    };
  }

  const reqBit = hazardType === 'all' ? 0 : HAZARD_BITS[hazardType];
  if (hazardType !== 'all' && !reqBit) {
    return {
      available: true,
      retrieved_date: EVACUATION_DATASET_META.retrieved_date,
      source_url: EVACUATION_DATASET_META.source_url,
      candidates: [],
    };
  }

  const store = getEmergencyStore();
  const indices = iterCandidateIndices(store, qLat, qLon, maxRadiusM);
  const hits = [];

  for (let i = 0; i < indices.length; i++) {
    const r = store.rows[indices[i]];
    const mask = Number(r[6]) || 0;
    if (hazardType !== 'all' && (mask & reqBit) === 0) continue;
    const dist = haversineDistance(qLat, qLon, r[4], r[5]);
    if (dist > maxRadiusM) continue;
    hits.push({ row: r, distance_m: dist });
  }

  hits.sort((a, b) => a.distance_m - b.distance_m || String(a.row[0]).localeCompare(String(b.row[0])));
  const topN = Math.max(1, Math.min(Number(limit) || 5, 50));
  const candidates = hits.slice(0, topN).map(({ row, distance_m }) => {
    const muniCode = row[1];
    const obj = {
      name: row[2],
      address: row[3],
      common_id: row[0],
      municipality_code: muniCode,
      municipality: store.municipalities?.[muniCode] || muniCode,
      distance_m,
      hazard_compatible: true,
      supported_hazards: decodeHazardMask(row[6]),
      same_address_as_shelter: Boolean(row[7]),
      latitude: row[4],
      longitude: row[5],
    };
    if (row[8]) obj.remarks = row[8];
    return obj;
  });

  return {
    available: true,
    retrieved_date: store.retrieved_date || EVACUATION_DATASET_META.retrieved_date,
    source_url: store.source_url || EVACUATION_DATASET_META.source_url,
    candidates,
  };
}

/**
 * オフライン指定避難所（一定期間滞在・一般／福祉）を距離順で検索する（自治体境界越え対応）。
 *
 * タプル形式: [common_id, muni_code, facility_name, address, lat, lon, designation_bit, same_as_emergency, target_recipients, remarks]
 */
export function searchOfflineDesignatedShelters(lat, lon, { shelterType = 'all', welfareOnly = false, limit = 5, maxRadiusM = 20000 } = {}) {
  const qLat = Number(lat);
  const qLon = Number(lon);
  if (!Number.isFinite(qLat) || !Number.isFinite(qLon)) {
    return {
      available: false,
      retrieved_date: EVACUATION_DATASET_META.retrieved_date,
      source_url: EVACUATION_DATASET_META.source_url,
      candidates: [],
    };
  }

  const effectiveType = welfareOnly ? 'welfare' : (shelterType || 'all');
  const store = getDesignatedStore();
  const indices = iterCandidateIndices(store, qLat, qLon, maxRadiusM);
  const hits = [];

  for (let i = 0; i < indices.length; i++) {
    const r = store.rows[indices[i]];
    const bit = Number(r[6]) || 0;
    const isGeneral = (bit & 1) !== 0;
    const isWelfare = (bit & 2) !== 0;
    if (effectiveType === 'welfare' && !isWelfare) continue;
    if (effectiveType === 'general' && !isGeneral) continue;
    const dist = haversineDistance(qLat, qLon, r[4], r[5]);
    if (dist > maxRadiusM) continue;
    hits.push({ row: r, distance_m: dist, isGeneral, isWelfare });
  }

  hits.sort((a, b) => a.distance_m - b.distance_m || String(a.row[0]).localeCompare(String(b.row[0])));
  const topN = Math.max(1, Math.min(Number(limit) || 5, 50));
  const candidates = hits.slice(0, topN).map(({ row, distance_m, isGeneral, isWelfare }) => {
    const muniCode = row[1];
    const designationType = (isGeneral && isWelfare)
      ? 'general_and_welfare'
      : (isWelfare ? 'welfare' : 'general');
    const obj = {
      name: row[2],
      address: row[3],
      common_id: row[0],
      municipality_code: muniCode,
      municipality: store.municipalities?.[muniCode] || muniCode,
      distance_m,
      shelter_designation_type: designationType,
      is_general_shelter: isGeneral,
      is_welfare_shelter: isWelfare,
      same_address_as_emergency: Boolean(row[7]),
      latitude: row[4],
      longitude: row[5],
    };
    if (row[8]) obj.target_recipients = row[8];
    if (row[9]) obj.remarks = row[9];
    return obj;
  });

  return {
    available: true,
    retrieved_date: store.retrieved_date || EVACUATION_DATASET_META.retrieved_date,
    source_url: store.source_url || EVACUATION_DATASET_META.source_url,
    candidates,
  };
}
