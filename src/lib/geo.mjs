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
