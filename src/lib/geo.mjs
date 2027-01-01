// 地理ユーティリティ（モノリス分割 Phase 3）— 依存ゼロの純関数
export function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180) * Math.cos(lat2*Math.PI/180) * Math.sin(dLon/2)**2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a))));
}

export function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(Math.min(1, Math.max(0, a))));
}

/**
 * 緯度経度を小数点以下 decimals 桁（既定 5 桁 ≒ 1.1m 精度）に丸める。
 * 現在地座標の過度な高精度露出を抑える目的（#143）。
 */
export function roundCoord(value, decimals = 5) {
  const n = Number(value);
  if (!Number.isFinite(n)) return NaN;
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

/**
 * Google Maps URLs 公式仕様の 2 点間経路案内 URL を生成する（#143）。
 * 座標は小数点以下 5 桁に丸め、既定で travelmode=walking（dir_action=navigate は付けない）。
 */
export function directionsUrl(origin, dest, { mode = 'walking' } = {}) {
  const oLat = roundCoord(origin?.lat, 5);
  const oLon = roundCoord(origin?.lon, 5);
  const dLat = roundCoord(dest?.lat, 5);
  const dLon = roundCoord(dest?.lon, 5);
  if (
    !Number.isFinite(oLat) || !Number.isFinite(oLon) ||
    !Number.isFinite(dLat) || !Number.isFinite(dLon) ||
    oLat < -90 || oLat > 90 || oLon < -180 || oLon > 180 ||
    dLat < -90 || dLat > 90 || dLon < -180 || dLon > 180
  ) {
    return '';
  }
  const travelMode = ['walking', 'transit', 'driving', 'bicycling'].includes(mode) ? mode : 'walking';
  return `https://www.google.com/maps/dir/?api=1&origin=${oLat},${oLon}&destination=${dLat},${dLon}&travelmode=${travelMode}`;
}

export const LOCATION_LOW_ACCURACY_M = 100;
export const LOCATION_STALE_MS = 10 * 60 * 1000;

/**
 * 位置情報の精度（accuracy_m > 100m）と鮮度（observed_at が 10 分超古い）を評価し、
 * 注意喚起が必要な場合のみ構造化オブジェクトと 3 言語警告文を返す（#143）。
 */
export function evaluateLocationQuality(loc, { nowMs = Date.now(), lang = 'ja' } = {}) {
  if (!loc || typeof loc !== 'object') return null;
  const accRaw = loc.accuracy_m;
  const accuracyM = (accRaw !== null && accRaw !== undefined && accRaw !== '' && Number.isFinite(Number(accRaw)) && Number(accRaw) >= 0)
    ? Math.round(Number(accRaw))
    : null;
  const lowAccuracy = accuracyM !== null && accuracyM > LOCATION_LOW_ACCURACY_M;

  let ageMinutes = null;
  let stale = false;
  if (typeof loc.observed_at === 'string' && loc.observed_at.trim()) {
    const parsed = Date.parse(loc.observed_at.trim());
    if (Number.isFinite(parsed)) {
      const diffMs = nowMs - parsed;
      if (diffMs > LOCATION_STALE_MS) {
        stale = true;
        ageMinutes = Math.max(1, Math.round(diffMs / 60000));
      }
    }
  }

  if (!lowAccuracy && !stale) return null;

  const warnings = [];
  if (lowAccuracy) {
    warnings.push(
      lang === 'en'
        ? `Location accuracy is coarse (approx. ±${accuracyM}m); nearest stop order and walking distance may differ from your actual position.`
        : lang === 'zh'
          ? `当前定位精度较低（约 ±${accuracyM}米），最近站点顺序和步行距离可能与实际位置存在偏差。`
          : `現在地の測位精度が粗い（誤差約${accuracyM}m）ため、最寄り候補の順位や徒歩距離が実際と前後する場合があります。`
    );
  }
  if (stale) {
    warnings.push(
      lang === 'en'
        ? `Location timestamp is ${ageMinutes} min old; please refresh your location if you have moved.`
        : lang === 'zh'
          ? `定位时间已过去约 ${ageMinutes} 分钟，如您已移动请重新获取当前位置。`
          : `現在地の取得から約${ageMinutes}分経過しています。移動済みの場合は位置情報を再取得してください。`
    );
  }
  return {
    low_accuracy: lowAccuracy,
    stale,
    ...(accuracyM !== null ? { accuracy_m: accuracyM } : {}),
    ...(ageMinutes !== null ? { age_minutes: ageMinutes } : {}),
    warnings
  };
}

/**
 * 携帯利用時の位置情報入力（{ lat, lon, accuracy_m?, observed_at? } または "lat,lon"）を検証・正規化する。
 */
export function parseUserLocation(raw) {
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

/**
 * 位置情報利用時のプライバシー注記を 3 言語で返す（5桁丸め・非保存・徒歩経路リンクの注意）。
 */
export function formatLocationPrivacyNote(lang = 'ja') {
  if (lang === 'en') {
    return 'Coordinates are rounded to 5 decimal places and used only to process this request; they are not stored or logged. Opening or sharing a directions link sends the rounded start coordinates to Google Maps.';
  }
  if (lang === 'zh') {
    return '坐标会四舍五入至小数点后5位，仅用于本次检索的处理，不会被保存或记录。打开或分享步行路线链接时，舍入后的起点坐标会发送给 Google 地图。';
  }
  return '入力された緯度経度は小数点以下5桁に丸めたうえ、この検索の処理以外に保存・記録されません。徒歩経路リンクを開いたり共有したりすると、丸め後の起点座標が Google マップへ渡されます。';
}

// --------------------------------------------------
// 避難場所・地図表示向け純関数（Issue #155）
// 依存方向（handlers → advice / data / lib → config）を保つため geo.mjs に配置
// --------------------------------------------------

export const SHELTER_WALK_M_PER_MIN = 80;

function isValidLatLon(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon)
    && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

/**
 * 距離（m）から徒歩分数概算を算出する（既定: 80m/分、直線距離前提の目安）。
 */
export function estimateWalkMinutes(distanceM, speedMPerMin = SHELTER_WALK_M_PER_MIN) {
  const d = Number(distanceM);
  const s = Number(speedMPerMin);
  if (!Number.isFinite(d) || d < 0 || !Number.isFinite(s) || s <= 0) return null;
  return Math.max(1, Math.round(d / s));
}

/**
 * 2 点間の球面初期方位角（度・[0, 360)）を返す。非有限座標や同一点は null。
 */
export function calculateBearingDeg(lat1, lon1, lat2, lon2) {
  const aLat = Number(lat1);
  const aLon = Number(lon1);
  const bLat = Number(lat2);
  const bLon = Number(lon2);
  if (!isValidLatLon(aLat, aLon) || !isValidLatLon(bLat, bLon)) return null;
  if (aLat === bLat && aLon === bLon) return null;
  const phi1 = (aLat * Math.PI) / 180;
  const phi2 = (bLat * Math.PI) / 180;
  const dLam = ((bLon - aLon) * Math.PI) / 180;
  const y = Math.sin(dLam) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLam);
  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return (deg + 360) % 360;
}

const COMPASS8_CODES = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const COMPASS8_LABELS = {
  ja: ['北', '北東', '東', '南東', '南', '南西', '西', '北西'],
  en: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'],
  zh: ['北', '东北', '东', '东南', '南', '西南', '西', '西北'],
};

/**
 * 方位角（度）を 8 方位コードと 3 言語ラベルへ変換する。
 */
export function bearingToCompass8(deg, lang = 'ja') {
  const d = Number(deg);
  if (!Number.isFinite(d)) return null;
  const norm = ((d % 360) + 360) % 360;
  const idx = Math.round(norm / 45) % 8;
  const table = COMPASS8_LABELS[lang] || COMPASS8_LABELS.ja;
  return { code: COMPASS8_CODES[idx], label: table[idx] };
}

/**
 * Google Maps の単点ピン表示 URL（キー不要）。
 * 現在地座標（origin=）はプライバシー保護のため一切含めない。
 */
export function googleMapsPinUrl(lat, lon) {
  const rLat = roundCoord(lat, 5);
  const rLon = roundCoord(lon, 5);
  if (!isValidLatLon(rLat, rLon)) return '';
  return `https://www.google.com/maps/search/?api=1&query=${rLat},${rLon}`;
}

/**
 * OpenStreetMap の単点ピン表示 URL（キー不要）。
 * 現在地座標は一切含めない。
 */
export function osmPinUrl(lat, lon, zoom = 17) {
  const rLat = roundCoord(lat, 5);
  const rLon = roundCoord(lon, 5);
  if (!isValidLatLon(rLat, rLon)) return '';
  const z = Number.isFinite(Number(zoom)) ? Math.min(19, Math.max(1, Math.round(Number(zoom)))) : 17;
  return `https://www.openstreetmap.org/?mlat=${rLat}&mlon=${rLon}#map=${z}/${rLat}/${rLon}`;
}

/**
 * 避難場所候補配列から GeoJSON FeatureCollection を組み立てる。
 * ユーザー現在地ピンや LineString は一切生成せず、座標は GeoJSON 規約の [lon, lat] 順とする。
 */
export function buildShelterMapFeatures(candidates, { hazardType = 'earthquake', mock = false } = {}) {
  const isMock = Boolean(mock);
  const features = [];
  for (const c of (Array.isArray(candidates) ? candidates : [])) {
    const rawLat = Number(c?.latitude);
    const rawLon = Number(c?.longitude);
    if (!isValidLatLon(rawLat, rawLon)) continue;
    const rLat = roundCoord(rawLat, 5);
    const rLon = roundCoord(rawLon, 5);
    const props = {
      name: c.name ?? null,
      common_id: c.common_id ?? null,
      opening_status: c.opening_status || 'unknown',
      hazard_compatible: Boolean(c.hazard_compatible),
      hazard_type: hazardType,
      distance_m: Number.isFinite(Number(c.distance_m)) ? Number(c.distance_m) : null,
      walk_minutes: Number.isFinite(Number(c.walk_minutes)) ? Number(c.walk_minutes) : null,
      display_order: Number.isFinite(Number(c.display_order)) ? Number(c.display_order) : null,
      mock: isMock || Boolean(c.mock),
    };
    if (c.bearing) props.bearing = c.bearing;
    if (c.bearing_code) props.bearing_code = c.bearing_code;
    if (c.map_url) props.map_url = c.map_url;
    if (c.osm_map_url) props.osm_map_url = c.osm_map_url;
    if (props.mock) props.not_real_facility = true;
    features.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [rLon, rLat],
      },
      properties: props,
    });
  }
  return {
    type: 'FeatureCollection',
    mock: isMock,
    includes_user_location: false,
    features,
  };
}
