/**
 * 天気・AI天気アドバイス（モノリス分割 Phase 4a）
 * 依存: config / data/misc / lib/lang / lib/common
 */
import { jmaBreaker, openMeteoBreaker, cache, DEFAULT_HTTP_HEADERS } from '../config.mjs';
import { MULTILINGUAL_ADVICE, JMA_AREA_MAP, JMA_AREA_LABELS, PLACE_MUNICIPALITY, PLACE_SUBAREA, TEMP_AREA_BY_SUBAREA } from '../data/misc.mjs';
import { STATION_COORDS } from '../data/railway-lines.mjs';
import { STATION_COORDS_EXTRA } from '../data/station-coords-extra.mjs';
import { STATION_DISPLAY_NAMES } from '../data/station-names.mjs';
import { getPrefectureBounds } from '../data/prefecture-bounds.mjs';
import { resolveLang, detectLanguage, translateWeather, toJapaneseStationName, getDisplayStationName } from '../lib/lang.mjs';
import { jsonResponse, buildErrorResponse, parseJsonResponse, isAbortError, cancelledResponse } from '../lib/common.mjs';
import { parseUserLocation, evaluateLocationQuality, formatLocationPrivacyNote, roundCoord, haversineM } from '../lib/geo.mjs';
import axios from 'axios';

// #96: 座標→府県 自動解決。駅名は手動辞書（JMA_AREA_MAP）より先に検索するのではなく、
// 座標を持つ駅を point-in-polygon で府県（JIS→JMA府県コード）へ解決する。
// STATION_COORDS（主要駅・フェリー港）と STATION_COORDS_EXTRA（ODPT geo + JR検証済み駅）を統合。
// STATION_COORDS（主要駅・フェリー港）を優先し、不足分を STATION_COORDS_EXTRA で補う（他モジュールと統一）
const COORD_LOOKUP = {};
for (const [k, v] of Object.entries(STATION_COORDS)) COORD_LOOKUP[k] = [v.lat, v.lon];
for (const [k, v] of Object.entries(STATION_COORDS_EXTRA)) {
  if (!COORD_LOOKUP[k]) COORD_LOOKUP[k] = v;
}

function inBbox(lon, lat, bbox) {
  return lon >= bbox.minLon && lon <= bbox.maxLon && lat >= bbox.minLat && lat <= bbox.maxLat;
}

// point-in-polygon（レイキャスティング）。ring = [[lon,lat],...]
function pointInPolygon(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > lat) !== (yj > lat) && (lon < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

// 座標 → JMA府県予報区コード（JIS府県コード×10000）。島などポリゴン外は null。
export function prefectureCodeFromCoords(lat, lon) {
  const bounds = getPrefectureBounds();
  for (const f of bounds) {
    if (!inBbox(lon, lat, f.bbox)) continue;
    if (f.rings.some(r => inBbox(lon, lat, r.bbox) && pointInPolygon(lon, lat, r.ring))) {
      return String(f.code).padStart(2, '0') + '0000';
    }
  }
  return null;
}

// #96: 駅名 → 座標 → 府県コード（自動解決）。該当なしは null。
function jmaCodeFromStationCoords(name) {
  const raw = (name || '').trim();
  if (!raw) return null;
  const c = COORD_LOOKUP[raw] || COORD_LOOKUP[raw.replace(/駅$/, '')];
  return c ? prefectureCodeFromCoords(c[0], c[1]) : null;
}

// 47都道府県＋離島一次細分区域の代表座標（Open-Meteo jma_seamless フォールバック用）
export const JMA_AREA_COORDS = {
  '011000': { lat: 45.415, lon: 141.673 }, '012000': { lat: 43.770, lon: 142.365 },
  '013000': { lat: 44.020, lon: 144.273 }, '014030': { lat: 42.923, lon: 143.196 },
  '014100': { lat: 42.984, lon: 144.381 }, '015000': { lat: 42.315, lon: 140.974 },
  '016000': { lat: 43.062, lon: 141.354 }, '017000': { lat: 41.768, lon: 140.728 },
  '020000': { lat: 40.824, lon: 140.740 }, '030000': { lat: 39.703, lon: 141.152 },
  '040000': { lat: 38.268, lon: 140.869 }, '050000': { lat: 39.720, lon: 140.102 },
  '060000': { lat: 38.255, lon: 140.339 }, '070000': { lat: 37.760, lon: 140.474 },
  '080000': { lat: 36.341, lon: 140.446 }, '090000': { lat: 36.565, lon: 139.883 },
  '100000': { lat: 36.391, lon: 139.060 }, '110000': { lat: 35.861, lon: 139.645 },
  '120000': { lat: 35.607, lon: 140.106 }, '130000': { lat: 35.689, lon: 139.691 },
  '130020': { lat: 34.746, lon: 139.397 }, '130030': { lat: 33.111, lon: 139.789 },
  '130040': { lat: 27.095, lon: 142.197 }, '140000': { lat: 35.443, lon: 139.638 },
  '150000': { lat: 37.902, lon: 139.023 }, '160000': { lat: 36.695, lon: 137.211 },
  '170000': { lat: 36.594, lon: 136.625 }, '180000': { lat: 36.065, lon: 136.221 },
  '190000': { lat: 35.664, lon: 138.568 }, '200000': { lat: 36.651, lon: 138.181 },
  '210000': { lat: 35.391, lon: 136.722 }, '220000': { lat: 34.976, lon: 138.383 },
  '230000': { lat: 35.180, lon: 136.906 }, '240000': { lat: 34.730, lon: 136.508 },
  '250000': { lat: 35.004, lon: 135.868 }, '260000': { lat: 35.021, lon: 135.755 },
  '270000': { lat: 34.686, lon: 135.520 }, '280000': { lat: 34.691, lon: 135.183 },
  '290000': { lat: 34.685, lon: 135.832 }, '300000': { lat: 34.226, lon: 135.167 },
  '310000': { lat: 35.503, lon: 134.238 }, '320000': { lat: 35.472, lon: 133.050 },
  '330000': { lat: 34.661, lon: 133.934 }, '340000': { lat: 34.396, lon: 132.459 },
  '350000': { lat: 34.185, lon: 131.471 }, '360000': { lat: 34.065, lon: 134.559 },
  '370000': { lat: 34.340, lon: 134.043 }, '380000': { lat: 33.841, lon: 132.765 },
  '390000': { lat: 33.559, lon: 133.531 }, '400000': { lat: 33.606, lon: 130.418 },
  '410000': { lat: 33.249, lon: 130.298 }, '420000': { lat: 32.744, lon: 129.873 },
  '430000': { lat: 32.789, lon: 130.741 }, '440000': { lat: 33.238, lon: 131.612 },
  '450000': { lat: 31.911, lon: 131.423 }, '460000': { lat: 31.560, lon: 130.558 },
  '471000': { lat: 26.212, lon: 127.680 },
};

const OPEN_METEO_TIMEOUT_MS = 5000;
const OPEN_METEO_SOURCE = 'Open-Meteo (JMA model fallback)';

/**
 * WMO 天気コード（Open-Meteo）を日本語の簡易天気表現へ変換する。
 */
export function mapWmoCodeToJaWeather(wmoCode) {
  const code = Number(wmoCode);
  if (!Number.isFinite(code)) return 'くもり';
  if (code === 0) return '晴れ';
  if (code === 1 || code === 2) return '晴れ 時々 くもり';
  if (code === 3) return 'くもり';
  if (code === 45 || code === 48) return '霧';
  if ((code >= 51 && code <= 57) || code === 61 || code === 63 || code === 80 || code === 81) return '雨';
  if (code === 65 || code === 66 || code === 67 || code === 82) return '大雨';
  if (code === 71 || code === 73 || code === 77 || code === 85) return '雪';
  if (code === 75 || code === 86) return '大雪';
  if (code === 95 || code === 96 || code === 99) return '雨で雷を伴い激しく降る';
  return 'くもり';
}

/**
 * JMA 本家 API 障害時の地上天気フォールバック（Open-Meteo API / models=jma_seamless）。
 * 波高・特別警報は含まれないため、水上安全判定には使用しないこと。
 */
export async function fetchOpenMeteoJmaFallback(areaCode, subAreaCode = null, { signal = null, userLocation = null } = {}) {
  if (!openMeteoBreaker.canExecute()) return null;
  const coord = (userLocation && Number.isFinite(Number(userLocation.lat)) && Number.isFinite(Number(userLocation.lon)))
    ? { lat: Number(userLocation.lat), lon: Number(userLocation.lon) }
    : (JMA_AREA_COORDS[subAreaCode] || JMA_AREA_COORDS[areaCode] || null);
  if (!coord) return null;

  const url = `https://api.open-meteo.com/v1/forecast?latitude=${coord.lat}&longitude=${coord.lon}`
    + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max'
    + '&models=jma_seamless&timezone=Asia%2FTokyo&forecast_days=1';
  try {
    const res = await axios.get(url, { timeout: OPEN_METEO_TIMEOUT_MS, headers: DEFAULT_HTTP_HEADERS, signal });
    const parsed = parseJsonResponse(res.data);
    const daily = parsed?.daily;
    if (!daily || !Array.isArray(daily.weather_code) || daily.weather_code.length === 0) {
      throw new Error('Open-Meteo response missing daily.weather_code');
    }
    const weather = mapWmoCodeToJaWeather(daily.weather_code[0]);
    const windMax = Number(daily.wind_speed_10m_max?.[0]);
    // Open-Meteo の風速既定単位は km/h（54km/h ≒ 15m/s, 36km/h ≒ 10m/s）
    const windText = Number.isFinite(windMax) && windMax >= 54
      ? '非常に強い風'
      : (Number.isFinite(windMax) && windMax >= 36 ? 'やや強い風' : '');
    const rawMaxTemp = Number(daily.temperature_2m_max?.[0]);
    const maxTemp = Number.isFinite(rawMaxTemp) ? Math.round(rawMaxTemp) : null;
    const isRainy = weather.includes('雨') || weather.includes('雪');
    const isHot = maxTemp !== null && maxTemp >= 33;
    const sev = parseSevereWeather(weather, windText, '', '');
    openMeteoBreaker.onSuccess();
    return {
      weather,
      windText,
      waveText: '',
      isRainy,
      isHot,
      isSevere: sev.isSevere,
      isSpecial: false, // 警報・特別警報テキストは含まれない
      isSevereWind: sev.isSevereWind,
      isHighWave: false,
      areaRegionName: '',
      maxTemp,
      source: OPEN_METEO_SOURCE,
      fallback: true,
    };
  } catch (error) {
    if (isAbortError(error, signal)) throw error;
    openMeteoBreaker.onFailure(error);
    return null;
  }
}

export async function getWeatherAdvice(userLang, areaCode = '130000', subAreaCode = null, options = {}) {
  const injectedForecast = options?.forecastData || null;
  const signal = options?.signal || null;
  const allowOpenMeteo = options?.allowOpenMeteoFallback !== false
    && (process.env.TOKYO_TRANSIT_OFFLINE_NO_NET !== '1' || Boolean(options?.allowFallbackInOfflineTest));
  const cacheKey = `${cache.jmaWeather.key}:${areaCode}:${subAreaCode || 'default'}`;
  // 新鮮キャッシュはブレーカー OPEN 時でも安全に返せるため canExecute() より先に参照する。
  const cached = injectedForecast ? null : cache.get(cacheKey);
  let acquiredProbe = false;
  if (!cached && !injectedForecast && !options?.skipBreakerCheck) {
    if (!jmaBreaker.canExecute()) {
      if (allowOpenMeteo) {
        const om = await fetchOpenMeteoJmaFallback(areaCode, subAreaCode, { signal, userLocation: options?.userLocation });
        if (om) {
          cache.set(cacheKey, om, cache.jmaWeather.ttl);
          const adviceKey = om.isSevere ? 'typhoon' : (om.isHot ? 'hot' : (om.isRainy ? 'rainy' : 'fair'));
          const advice = (MULTILINGUAL_ADVICE[adviceKey] && (MULTILINGUAL_ADVICE[adviceKey][userLang] || MULTILINGUAL_ADVICE[adviceKey].ja)) || '';
          return { ...om, advice, maxTemp: om.maxTemp ?? undefined };
        }
      }
      const err = new Error('JMA_API_UNAVAILABLE');
      err.code = 'JMA_UNAVAILABLE';
      throw err;
    }
    acquiredProbe = true;
  }
  let weather, windText = '', waveText = '', isRainy = false, isHot = false, isSevere = false, isSpecial = false, isSevereWind = false, isHighWave = false, maxTemp = null, areaRegionName = '', source = 'JMA', fallback = false;
  if (cached) {
    weather = cached.weather; windText = cached.windText || ''; waveText = cached.waveText || '';
    isRainy = cached.isRainy; isHot = cached.isHot; isSevere = cached.isSevere || false;
    isSpecial = cached.isSpecial || false; isSevereWind = cached.isSevereWind || false; isHighWave = cached.isHighWave || false;
    areaRegionName = cached.areaRegionName || ''; maxTemp = cached.maxTemp ?? null;
    source = cached.source || 'JMA'; fallback = Boolean(cached.fallback);
  }
  else {
    // #93: JMA API 呼び出しの失敗を jmaBreaker に必ず通知する。
    // 従来は getWeatherAdvice / search-route のどちらの呼び出し元でも例外が
    // 握り潰されるか無視され、失敗カウントが増えず jmaBreaker が機能しなかった。
    // さらに HTTP取得（axios.get）だけでなく、その後の JSON パース（data[0].timeSeries 等）も
    // 同一の try 内で処理し、200 OK だが不正な構造（マラフォームドな JSON や配列外アクセス）の
    // 例外も jmaBreaker.onFailure に通知して API 障害として数える。
    try {
      const parsed = injectedForecast
        ? injectedForecast
        : parseJsonResponse((await axios.get(`https://www.jma.go.jp/bosai/forecast/data/forecast/${areaCode}.json`, { timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal })).data);
      if (!Array.isArray(parsed) || !parsed[0]) {
        throw new Error(`JMA forecast response is not a valid JSON array for ${areaCode}`);
      }
      // 🔴 #93: 府県 JSON 内の一次細分区域（伊豆諸島北部等）を subAreaCode で選択。無ければ先頭区域（東京地方等）を使用。
      const allAreas = parsed[0]?.timeSeries?.[0]?.areas || [];
      const area = (subAreaCode && allAreas.find(a => a.area?.code === subAreaCode)) || allAreas[0];
      areaRegionName = area?.area?.name || '';
      weather = area?.weathers?.[0];
      windText = area?.winds?.[0] || '';
      waveText = area?.waves?.[0] || '';
      if (!weather) throw new Error(`JMA forecast area not found for ${areaCode}${subAreaCode ? `/${subAreaCode}` : ''}`);
      // JMA天気文の全角スペース整形: 複合句（例: 「雨　で　雷を伴い　激しく　降る」）が
      // スペースで分断されると translateWeather の最長一致辞書が効かない。
      // 複合句の構成語（で/を伴い/激しく/降る 等）の前後の全角スペースのみ除去し、
      // それ以外の全角スペースは半角スペース化して可読性を保つ。
      {
        // 複合句候補「雨/雪 で 雷を伴い 激しく 降る」パターンを一括結合
        let t = weather.replace(/(雨|雪)(\u3000+)で(\u3000+)雷を伴い(\u3000+)激しく(\u3000+)降る/g, '$1で雷を伴い激しく降る')
                       .replace(/(雨|雪)(\u3000+)で(\u3000+)雷を伴い/g, '$1で雷を伴い');
        t = t.split('\u3000').join(' ');
        weather = t;
      }
      isRainy = weather.includes("雨") || weather.includes("雪");
      // #89: 強風・高波・特別警報を予報文（winds/waves）から検出。
      // #93: 警報・注意報の概況文（response.data[0].text）も突合して特別警報検出を強化。
      const sev = parseSevereWeather(weather, windText, waveText, parsed[0]?.text || '');
      isSevere = sev.isSevere;      // 荒天全体（アドバイス昇格用）
      isSpecial = sev.isSpecial;    // 特別警報・津波（経路抑止用）
      isSevereWind = sev.isSevereWind;
      isHighWave = sev.isHighWave;
      // 🔴 v2.50.1: 最高気温は pickMaxTemp 純関数で抽出（subAreaCode 対応・詳細は関数コメント参照）
      maxTemp = pickMaxTemp(parsed[0]?.timeSeries, subAreaCode);
      if (maxTemp >= 33) isHot = true;
      // 🔴 #94/#95: maxTemp もキャッシュに保存・復元する。
      // 従来は maxTemp をキャッシュ保存せず、キャッシュヒット時に max_temp が応答から消えていた。
      if (!injectedForecast) {
        cache.set(cacheKey, { weather, windText, waveText, isRainy, isHot, isSevere, isSpecial, isSevereWind, isHighWave, areaRegionName, maxTemp, source: 'JMA', fallback: false }, cache.jmaWeather.ttl);
        jmaBreaker.onSuccess();
      }
    } catch (error) {
      if (isAbortError(error, signal)) {
        if (acquiredProbe) jmaBreaker.releaseHalfOpenProbe();
        throw error;
      }
      if (!injectedForecast) jmaBreaker.onFailure(error);
      if (!injectedForecast && allowOpenMeteo) {
        const om = await fetchOpenMeteoJmaFallback(areaCode, subAreaCode, { signal, userLocation: options?.userLocation });
        if (om) {
          cache.set(cacheKey, om, cache.jmaWeather.ttl);
          const adviceKey = om.isSevere ? 'typhoon' : (om.isHot ? 'hot' : (om.isRainy ? 'rainy' : 'fair'));
          const advice = (MULTILINGUAL_ADVICE[adviceKey] && (MULTILINGUAL_ADVICE[adviceKey][userLang] || MULTILINGUAL_ADVICE[adviceKey].ja)) || '';
          return { ...om, advice, maxTemp: om.maxTemp ?? undefined };
        }
      }
      throw error;
    }
  }
  // #89: 荒天（強風・高波・特別警報）は typhoon 系アドバイスに昇格
  const adviceKey = isSevere ? 'typhoon' : (isHot ? 'hot' : (isRainy ? 'rainy' : 'fair'));
  const advice = (MULTILINGUAL_ADVICE[adviceKey] && (MULTILINGUAL_ADVICE[adviceKey][userLang] || MULTILINGUAL_ADVICE[adviceKey].ja)) || '';
  return { advice, weather, windText, waveText, isRainy, isHot, isSevere, isSpecial, isSevereWind, isHighWave, areaRegionName, maxTemp: maxTemp ?? undefined, source, fallback };
}

// 🔴 v2.50.1: 気象庁府県予報 JSON から最高気温を抽出する純関数（単体テスト可能）。
// temps は専用の timeSeries（東京は index 2）に「観測地点名」エリアで入る。
// 従来は ts.areas?.[0]?.temps 固定だったため、父島・八丈島等を指定しても常に先頭地点
// （東京）の気温を返していた（実測で父島 32℃ が 30℃ = 東京値と表示されたバグ）。
// subAreaCode 指定時は TEMP_AREA_BY_SUBAREA で該当予報区の観測地点を選択する。
export function pickMaxTemp(timeSeries, subAreaCode = null) {
  const tempAreaName = subAreaCode ? TEMP_AREA_BY_SUBAREA[subAreaCode] : null;
  for (const ts of timeSeries || []) {
    const withTemps = (ts.areas || []).filter(a => a.temps);
    if (!withTemps.length) continue;
    const tempArea = (tempAreaName && withTemps.find(a => a.area?.name === tempAreaName)) || withTemps[0];
    if (!tempArea?.temps) return null;
    const nums = tempArea.temps.map(t => parseInt(t, 10)).filter(Number.isFinite);
    return nums.length ? Math.max(...nums) : null;
  }
  return null;
}

// #89: 予報文（weather/winds/waves）から強風・高波・特別警報を検出
// #93: 概況文（overviewText = 府県 JSON の text フィールド）も受け取り、特別警報・津波検出を警報・注意報情報と突合して強化。
export function parseSevereWeather(weatherText = '', windText = '', waveText = '', overviewText = '') {
  // #93: 強風検出表現を拡張（「風が強く」「強い風」「強風」等）。JMA 予報文で風が強まる表現を捕捉する。
  const isSevereWind = /非常に強く|猛烈|風が強く|強い風|強風|非常に強い/.test(windText || '');
  // 🔴 v2.58.3: 強風は風情報（windText）だけでなく予報文（weatherText）にも現れる。
  //   JMA の都區予報では「雷を伴い激しく降る」「和一些の雨 accompanies 強い風」のように
  //   風情報が空欄でも予報文本体に強風の記述がある。windText だけを見ていたため、
  //   予報文に「強風」「非常に強い風」が含まれる場合でも isSevereWind=false になっていた。
  const isSevereWindInText = /強風|非常に強い風|猛烈な風|暴風/.test(weatherText || '');
  // 🔴 JMA の waves は全角数字（「２．５メートル」）のため、半角化してから波高をパースする
  const waveNorm = (waveText || '').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/．/g, '.');
  const m = waveNorm.match(/(\d+(?:\.\d+)?)\s*(?:メートル|m)/g);
  const maxWave = m ? Math.max(...m.map(x => parseFloat(x))) : 0;
  const isHighWave = maxWave >= 2.5;
  // #93: 概況文（警報・注意報の文章）とも突合して特別警報・津波・記録的短時間大雨を検出
  const combined = `${weatherText || ''} ${overviewText || ''}`;
  const isSpecial = /特別警報|大雨特別|大雪特別|津波|記録的短時間大雨|暴風特別|高潮特別/.test(combined);
  // 🔴 v2.58.3: 台風・雷・霧などの荒天検出を追加。
  //   従来は強風・高波・特別警報のみを検出したため、
  //   「台風」予報（weather="台風"）が isSevere=false となり、
  //   adviceKey が 'fair'（晴れ）へ分岐していた（実測: 台風予報なのに晴れ表示）。
  //   → 荒天として扱うべき予報文を検出し、typhoon アドバイスへ昇格させる。
  const isTyphoon = !/台風一過/.test(weatherText || '') && (/台風|_typhoon|颱風/.test(weatherText || '') || /台風|颱風/.test(overviewText || ''));
  const isThunder = /雷[を伴]?|雷電|thunder/i.test(weatherText || '');
  const isHazard = /大雨|大雪|豪雨|豪雪|霧|濃霧|砂塵|砂あらし|氷結|着氷|ひょう|霰/.test(weatherText || '');
  // 🔴 v2.58.3: 風速・波高之外の荒天シグナルも isSevere に含める
  const isSevere = isSpecial || isSevereWind || isHighWave || isSevereWindInText || isTyphoon || isThunder || isHazard;
  return { isSevereWind, maxWave, isHighWave, isSpecial, isTyphoon, isThunder, isHazard, isSevere };
}

// JMA_AREA_LABELS（47都道府県の日英中ラベル）から逆引き Map を構築し、
// "Osaka" / "Saitama" / "Fukui" / "群马" / "静冈" 等の英中県名を駅名誤一致より先に解決する。
const _JMA_LABEL_TO_CODE = new Map();
for (const [code, labels] of Object.entries(JMA_AREA_LABELS)) {
  if (!labels) continue;
  for (const key of [labels.ja, labels.en, labels.zh]) {
    if (!key) continue;
    const low = String(key).toLowerCase();
    if (!_JMA_LABEL_TO_CODE.has(low)) _JMA_LABEL_TO_CODE.set(low, code);
  }
}
function lookupJmaLabelCode(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const low = s.toLowerCase();
  if (_JMA_LABEL_TO_CODE.has(low)) return _JMA_LABEL_TO_CODE.get(low);
  const stripped = low.replace(/\s*(prefecture|pref\.?|都|道|府|県|县|省)$/iu, '').trim();
  if (stripped && _JMA_LABEL_TO_CODE.has(stripped)) return _JMA_LABEL_TO_CODE.get(stripped);
  return null;
}

// #88: 駅名・地域名 → JMA 予報区コード（府県コード。JMA_AREA_MAP に主要駅・県を登録済み）
export function stationToJmaArea(name) {
  const raw = (name || '').trim();
  if (raw && JMA_AREA_MAP[raw]) return JMA_AREA_MAP[raw];
  const labelCode = lookupJmaLabelCode(raw);
  if (labelCode) return labelCode;
  const norm = raw.replace(/駅$/, '');
  if (norm !== raw && JMA_AREA_MAP[norm]) return JMA_AREA_MAP[norm];
  // 🔴 v2.58.3: 英語・中国語の駅名を日本語へ正規化してから解決する。
  //   JMA_AREA_MAP / PLACE_MUNICIPALITY / 座標辞書はすべて日本語キーのため、
  //   英語入力（"Yokohama" 等）はどこにもヒットせず東京都(130000)へ
  //   フォールバックしていた（実測: Shibuya/Yokohama/Shinjuku/Ueno/Chiba が全て東京）。
  //   → toJapaneseStationName() で日本語駅名へ変換して再解決する。
  const jaName = toJapaneseStationName(raw);
  if (jaName && jaName !== raw) {
    if (JMA_AREA_MAP[jaName]) return JMA_AREA_MAP[jaName];
    const jaNorm = jaName.replace(/駅$/, '');
    if (JMA_AREA_MAP[jaNorm]) return JMA_AREA_MAP[jaNorm];
  }
  // 🔴 #93: PLACE_MUNICIPALITY に駅名があれば、その自治体名（例: 上野→台東区）から県コードを解決。
  // これにより「上野」などの都内駅が東京（130000）に正しく解決される。
  const muniEntry = PLACE_MUNICIPALITY[raw] || PLACE_MUNICIPALITY[norm] || PLACE_MUNICIPALITY[jaName] || PLACE_MUNICIPALITY[jaName?.replace(/駅$/, '')];
  if (muniEntry) {
    const muniKey = muniEntry.ja.replace(/区$/, '');
    if (JMA_AREA_MAP[muniKey]) return JMA_AREA_MAP[muniKey];
  }
  // 🔴 #96: 手動辞書に無い駅名は座標→point-in-polygonで府県を自動解決（東京縮退を防止）。
  const coordCode = jmaCodeFromStationCoords(raw) || jmaCodeFromStationCoords(norm)
    || jmaCodeFromStationCoords(jaName) || jmaCodeFromStationCoords(jaName?.replace(/駅$/, ''));
  if (coordCode) return coordCode;
  return '130000'; // デフォルト: 東京（呼び出し側は resolveJmaArea で「未解決」を判定できる）
}

// 中国語表記の駅・地域名 → 日本語（toJapaneseStationName は CJK を含むと早期 return するため別途必要）
const ZH_TO_JA = new Map();
for (const [ja, v] of Object.entries(STATION_DISPLAY_NAMES)) {
  const zh = v && v.zh;
  if (zh && !ZH_TO_JA.has(zh)) ZH_TO_JA.set(zh, ja);
}
function zhJaName(name) {
  const raw = String(name || '').trim();
  // v2.58.42: 簡体字の「站」（涩谷站・横滨站）も駅と同じ接尾辞として落とす。
  return ZH_TO_JA.get(raw) || ZH_TO_JA.get(raw.replace(/(?:駅|站)$/, '')) || raw;
}

// 🔴 v2.58.14: 解決できなかった場合に null を返す版。getWeather はこちらを使い、
//   未対応の地域名（空文字・海外都市）を無言で東京に置換して SUCCESS を返さない。
export function resolveJmaArea(name) {
  const raw = (name || '').trim();
  if (!raw) return null;
  const ja = zhJaName(raw);
  const code = stationToJmaArea(ja);
  if (code !== '130000') return code;
  return (isTokyoAreaName(raw) || isTokyoAreaName(ja)) ? code : null;
}

// 東京（130000）に正当に解決される名前かどうか（既定値との区別に使う）
function isTokyoAreaName(name) {
  const raw = String(name || '').trim();
  if (!raw) return false;
  const zhJa = ZH_TO_JA.get(raw);
  if (zhJa && zhJa !== raw) return isTokyoAreaName(zhJa);
  if (JMA_AREA_MAP[raw] === '130000') return true;
  const norm = raw.replace(/(?:駅|站|\s*station)$/iu, '').trim();
  if (JMA_AREA_MAP[norm] === '130000') return true;
  const jaName = toJapaneseStationName(raw);
  const jaNorm = jaName ? jaName.replace(/駅$/, '') : '';
  if (jaName && (JMA_AREA_MAP[jaName] === '130000' || JMA_AREA_MAP[jaNorm] === '130000')) return true;
  const muni = PLACE_MUNICIPALITY[raw] || PLACE_MUNICIPALITY[norm] || PLACE_MUNICIPALITY[jaName] || PLACE_MUNICIPALITY[jaNorm];
  if (muni && /東京都|東京/.test(muni.ja || '')) return true;
  // 座標から東京に解決できる駅名（英語・中国語から逆引きした jaName も照合する: #139）
  return (
    jmaCodeFromStationCoords(raw) ||
    jmaCodeFromStationCoords(norm) ||
    jmaCodeFromStationCoords(jaName) ||
    jmaCodeFromStationCoords(jaNorm)
  ) === '130000';
}

// #93: 駅名・場所 → 自治体名ラベル（3言語）。該当なしは null
export function placeToMunicipality(name) {
  const raw = (name || '').trim();
  if (!raw) return null;
  const candidates = [raw, zhJaName(raw), toJapaneseStationName(raw)];
  for (const c of candidates) {
    if (!c) continue;
    const norm = c.replace(/駅$/, '');
    if (PLACE_MUNICIPALITY[c]) return PLACE_MUNICIPALITY[c];
    if (PLACE_MUNICIPALITY[norm]) return PLACE_MUNICIPALITY[norm];
  }
  return null;
}

// 島嶼の一次細分区域（鉄道駅を持たない離島）。駅サフィックス付き入力には当てない（#137）
const ISLAND_SUBAREAS = new Set(['130020', '130030', '130040']);

// #93: 駅名・場所 → JMA 一次細分区域コード（伊豆諸島・小笠原の島）。該当なしは null
export function placeToSubarea(name) {
  const raw = (name || '').trim();
  if (!raw) return null;
  if (PLACE_SUBAREA[raw]) return PLACE_SUBAREA[raw];
  const stripped = raw.replace(/(?:駅|站|\s*station)$/iu, '').trim();
  if (stripped && stripped !== raw) {
    const sub = PLACE_SUBAREA[stripped];
    if (sub && !ISLAND_SUBAREAS.has(sub)) return sub;
    return null;
  }
  return null;
}

// COORD_LOOKUP から BBox 事前フィルタ＋haversineM で最寄り地点を検索する（advice → handlers の逆方向依存を回避）
function findNearestKnownPlace(lat, lon, maxM = 5000) {
  const dLat = maxM / 111_320;
  const dLon = maxM / (111_320 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  const minLat = lat - dLat, maxLat = lat + dLat;
  const minLon = lon - dLon, maxLon = lon + dLon;
  let best = null;
  let bestMuni = null;
  for (const [name, coord] of Object.entries(COORD_LOOKUP)) {
    if (!Array.isArray(coord) || typeof coord[0] !== 'number' || typeof coord[1] !== 'number') continue;
    const cLat = coord[0], cLon = coord[1];
    if (cLat < minLat || cLat > maxLat || cLon < minLon || cLon > maxLon) continue;
    const d = haversineM(lat, lon, cLat, cLon);
    if (d > maxM) continue;
    const distM = Math.round(d);
    if (!best || distM < best.distance_m) best = { name, distance_m: distM };
    if (PLACE_MUNICIPALITY[name] && (!bestMuni || distM < bestMuni.distance_m)) {
      bestMuni = { name, distance_m: distM };
    }
  }
  return bestMuni || best;
}

export async function getWeather(args, ctx = {}) {
  const signal = ctx?.signal || null;
  const rawArea = args.area_name || '';
  const userLocation = parseUserLocation(args.user_location);
  const userLang = resolveLang(args) || (rawArea ? detectLanguage(rawArea) : 'ja') || 'ja';
  if (isAbortError(null, signal)) return cancelledResponse(userLang);

  let areaCode = null;
  let areaName = rawArea || '東京';
  let resolvedFromLocation = undefined;
  let locationQuality = undefined;
  let privacyNote = undefined;
  let locStationName = '';

  if (!rawArea.trim() && userLocation) {
    // 携帯利用時の位置情報から JMA 府県予報区コードと最寄り駅自治体を解決
    areaCode = prefectureCodeFromCoords(userLocation.lat, userLocation.lon);
    if (!areaCode) {
      const msg = userLang === 'en'
        ? 'Could not determine a Japanese weather area from the provided coordinates. Please specify an area_name in Japan.'
        : userLang === 'zh'
          ? '无法根据提供的坐标确定日本的天气预报区域，请指定日本境内的 area_name。'
          : '指定された座標から日本の気象予報区を特定できませんでした。日本の地域名または駅名を指定してください。';
      return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang }));
    }
    const nearest = findNearestKnownPlace(userLocation.lat, userLocation.lon, 5000);
    if (nearest?.name) locStationName = nearest.name;
    locationQuality = evaluateLocationQuality(userLocation, { lang: userLang }) || undefined;
    privacyNote = formatLocationPrivacyNote(userLang);
    const labelFallback = (JMA_AREA_LABELS[areaCode] && (JMA_AREA_LABELS[areaCode][userLang] || JMA_AREA_LABELS[areaCode].ja)) || areaCode;
    areaName = locStationName || labelFallback;
    resolvedFromLocation = {
      lat: roundCoord(userLocation.lat, 5),
      lon: roundCoord(userLocation.lon, 5),
      area_code: areaCode,
      ...(locStationName ? { nearest_station: getDisplayStationName(locStationName, userLang), distance_m: nearest.distance_m } : {})
    };
  } else {
    // 🔴 #93: stationToJmaArea 経由で府県予報区コードを解決（無効な区・市コードを使わない）
    // 🔴 v2.58.14: 未対応の地域名を無言で東京に置換しない（従来は 'ソウル' でも東京の天気を SUCCESS で返した）。
    const resolvedCode = resolveJmaArea(rawArea);
    if (!resolvedCode) {
      if (!rawArea.trim()) {
        const emptyMsg = userLang === 'en' ? 'Please specify an area or station name (e.g. Tokyo, Yokohama, Shibuya) or user_location.'
          : userLang === 'zh' ? '请指定地域或车站名称（如 东京、横滨、涩谷）或 user_location。'
            : '地域名・駅名（東京・横浜・渋谷など）または現在地（user_location）を指定してください。';
        return jsonResponse(buildErrorResponse('INVALID_INPUT', emptyMsg, { userLang }));
      }
      const msg = userLang === 'en'
        ? `Weather is not available for "${rawArea}". Specify a Japanese area or station (e.g. Tokyo, Yokohama, Shibuya).`
        : userLang === 'zh'
          ? `无法获取「${rawArea}」的天气。请指定日本的地域或车站（如 东京、横滨、涩谷）。`
          : `「${rawArea}」の天気は取得できません。日本の地域名または駅名（東京・横浜・渋谷など）を指定してください。`;
      return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang, area: rawArea }));
    }
    areaCode = resolvedCode;
    areaName = rawArea || '東京';
  }
  const injectedForecast = ctx?._jmaForecast || null;
  try {
    // getWeatherAdvice 側で新鮮キャッシュ確認→canExecute()→キャンセル時 releaseHalfOpenProbe() を一元管理する
    const lookupSource = (!rawArea.trim() && userLocation) ? locStationName : rawArea;
    const normalizedArea = zhJaName(toJapaneseStationName(lookupSource));
    // 駅サフィックス付き（例: 「大島駅」）や鉄道駅辞書由来の逆引き（例: 'Ojima' → '大島'）が
    // 離島一次細分区域（伊豆大島）へ誤解決されないようにする（#137）
    const hasStationSuffix = /(?:駅|站|\s*sta\.?|\s*station)$/iu.test(lookupSource.trim());
    const subAreaQuery = hasStationSuffix && !/(?:駅|站|\s*sta\.?|\s*station)$/iu.test(normalizedArea)
      ? `${normalizedArea}駅`
      : normalizedArea;
    const directSub = lookupSource ? placeToSubarea(lookupSource) : null;
    const fallbackSub = (!directSub && normalizedArea !== lookupSource) ? placeToSubarea(subAreaQuery) : null;
    const subArea = directSub || (fallbackSub && !ISLAND_SUBAREAS.has(fallbackSub) ? fallbackSub : null);
    const { advice, weather, windText, waveText, isHot, isSevere, maxTemp, areaRegionName, source, fallback } = await getWeatherAdvice(userLang, areaCode, subArea, { forecastData: injectedForecast, signal, userLocation });
    // #93: 駅名指定時は「上野（台東区）」のように自治体名を併記。「渋谷」→「渋谷区」等は自治体名のみ表示。
    const muni = lookupSource ? (placeToMunicipality(lookupSource) || (normalizedArea !== lookupSource ? placeToMunicipality(normalizedArea) : null)) : null;
    const muniLabel = muni ? (muni[userLang] || muni.ja) : null;
    let displayArea;
    if (!rawArea.trim() && userLocation) {
      const curLabel = userLang === 'en' ? 'Current location' : userLang === 'zh' ? '当前位置' : '現在地';
      if (muniLabel) {
        displayArea = userLang === 'en' ? `${curLabel} (${muniLabel})` : `${curLabel}（${muniLabel}）`;
      } else {
        const areaLabel = JMA_AREA_LABELS[areaCode];
        const pref = (areaLabel && areaLabel[userLang]) || areaName;
        displayArea = userLang === 'en' ? `${curLabel} (${pref})` : `${curLabel}（${pref}）`;
      }
    } else if (muniLabel) {
      const baseJa = (normalizedArea || rawArea).replace(/(?:駅|站|\s*sta\.?|\s*station)$/iu, '').trim();
      const inputShort = rawArea.replace(/(?:駅|站|\s*sta\.?|\s*station)$/iu, '').replace(/区$/, '').trim();
      const muniShort = muniLabel.replace(/区$/, '');
      const jaShort = (muni.ja || '').replace(/区$/, '');
      // 自治体名そのもの（例: 横浜）は、多言語ラベルだけを表示する。
      // 駅名（例: 上野）は要求言語の駅名と自治体名を併記する（英語は半角括弧）。
      if (inputShort === muniShort || inputShort === jaShort || baseJa.replace(/区$/, '') === jaShort) {
        displayArea = muniLabel;
      } else {
        const localizedPlace = userLang === 'ja' ? inputShort : getDisplayStationName(baseJa, userLang);
        displayArea = userLang === 'en' ? `${localizedPlace} (${muniLabel})` : `${localizedPlace}（${muniLabel}）`;
      }
    } else {
      // 🔴 #79: 地域表示を東京固定にしない。エリアコード 3言語ラベルを基本に表示。
      // 🔴 #93: 島（PLACE_SUBAREA 指定）は区域名（伊豆諸島北部等）を表示。それ以外は県ラベルを表示し、区域名は region フィールドで提供。
      const areaLabel = JMA_AREA_LABELS[areaCode];
      const label = (areaLabel && areaLabel[userLang]) || areaName;
      displayArea = subArea ? (areaRegionName || label) : label;
    }
    // #137: 「大島」単独は伊豆諸島北部（伊豆大島）として扱いつつ、江東区の大島駅との区別を案内する
    const disambiguationNote = rawArea.trim() === '大島'
      ? (userLang === 'en'
          ? 'Showing forecast for Northern Izu Islands (Izu Oshima). For Ojima Station in Koto Ward (Toei Shinjuku Line), specify "Ojima" or "大島駅".'
          : userLang === 'zh'
            ? '当前显示伊豆诸岛北部（伊豆大岛）的天气预报。如需查询江东区都营新宿线大岛站，请指定「大島駅」或「Ojima」。'
            : '「大島」は伊豆諸島北部（伊豆大島）の予報を表示しています。江東区・都営新宿線の大島駅を調べる場合は「大島駅」と指定してください。')
      : undefined;
    const fallbackWarningNote = fallback
      ? (userLang === 'en'
          ? 'Fallback to Open-Meteo (JMA seamless model) because the JMA API is currently unavailable. Official warnings and advisories are not included; please confirm with JMA.'
          : userLang === 'zh'
            ? '因日本气象厅 API 当前不可用，已回退至 Open-Meteo（气象厅数值模型）。不含警报与特别警报信息，请通过气象厅官方渠道核实。'
            : '気象庁APIに接続できないため、Open-Meteo（気象庁数値モデル）へフォールバックしました。警報・注意報・特別警報は含まれないため、気象庁公式情報をご確認ください。')
      : undefined;
    return jsonResponse({
      status: "SUCCESS",
      // 留意メモを先頭に配置（LLMが後半を省略しないよう）
      ai_transit_advice: advice,
      detected_language: userLang,
      area: displayArea,
      area_code: areaCode,
      region: areaRegionName || undefined,
      note: disambiguationNote,
      data_source: fallback ? source : undefined,
      weather_fallback: fallback || undefined,
      warning_note: fallbackWarningNote,
      weather: translateWeather(weather, userLang),
      // #89: 風・波・荒天情報を明示（強風・高波・特別警報の検出結果）
      wind: windText ? translateWeather(windText, userLang) : undefined,
      wave: waveText ? translateWeather(waveText, userLang) : undefined,
      is_severe_weather: isSevere || undefined,
      max_temp: maxTemp ?? undefined,
      heat_alert: isHot || undefined,
      resolved_from_location: resolvedFromLocation,
      location_quality: locationQuality,
      privacy_note: privacyNote
    });
  } catch (error) {
    if (isAbortError(error, signal)) return cancelledResponse(userLang);
    // 🔴 #79: 通信障害を SUCCESS/null として隠蔽しない。
    if (error?.code === 'JMA_UNAVAILABLE') {
      return jsonResponse(buildErrorResponse('CIRCUIT_BREAKER_OPEN', '気象庁APIが利用できません。', { userLang, area: areaName, breakerName: jmaBreaker.name, breakerState: jmaBreaker.state }));
    }
    const errType = error?.code === 'ECONNABORTED' ? 'API_TIMEOUT' : 'NETWORK_ERROR';
    const errMsg = errType === 'API_TIMEOUT'
      ? (userLang === 'en' ? 'Weather API timed out. Please try again later.' : userLang === 'zh' ? '天气API请求超时，请稍后重试。' : '気象庁APIがタイムアウトしました。しばらく待ってから再試行してください。')
      : (userLang === 'en' ? 'Failed to fetch weather data. Please try again.' : userLang === 'zh' ? '获取天气数据失败，请重试。' : '気象庁APIから天気情報を取得できませんでした。');
    return jsonResponse(buildErrorResponse(errType, errMsg, { userLang, area: areaName, area_code: areaCode }));
  }
}
