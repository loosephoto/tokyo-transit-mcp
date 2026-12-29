/**
 * 天気・AI天気アドバイス（モノリス分割 Phase 4a）
 * 依存: config / data/misc / lib/lang / lib/common
 */
import { jmaBreaker, cache, DEFAULT_HTTP_HEADERS } from '../config.mjs';
import { MULTILINGUAL_ADVICE, JMA_AREA_MAP, JMA_AREA_LABELS, PLACE_MUNICIPALITY, PLACE_SUBAREA, TEMP_AREA_BY_SUBAREA, SUBAREA_REGION_LABELS } from '../data/misc.mjs';
import { STATION_COORDS } from '../data/railway-lines.mjs';
import { STATION_COORDS_EXTRA } from '../data/station-coords-extra.mjs';
import { STATION_DISPLAY_NAMES } from '../data/station-names.mjs';
import { KANTO_SUBAREA } from '../data/kanto-stations.mjs';
import { foldStationName, buildFoldIndex } from '../lib/station-fold.mjs';
import { getPrefectureBounds } from '../data/prefecture-bounds.mjs';
import { resolveLang, detectLanguage, translateWeather, toJapaneseStationName } from '../lib/lang.mjs';
import { jsonResponse, buildErrorResponse, parseJsonResponse, isAbortError, cancelledResponse } from '../lib/common.mjs';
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

export async function getWeatherAdvice(userLang, areaCode = '130000', subAreaCode = null, options = {}) {
  const injectedForecast = options?.forecastData || null;
  const signal = options?.signal || null;
  // 🔴 v2.58.40: 呼び出し側（getWeather / searchRouteInner）が入口で jmaBreaker.canExecute() を
  //   済ませている場合は skipBreakerCheck: true を渡す。HALF-OPEN 探査枠を二重取得しようとして
  //   2 回目が false → HTTP 0 回で JMA_UNAVAILABLE になり、確認中フラグが残留して自動復旧できなかった（実測）。
  if (!injectedForecast && !options?.skipBreakerCheck && !jmaBreaker.canExecute()) {
    const err = new Error('JMA_API_UNAVAILABLE');
    err.code = 'JMA_UNAVAILABLE';
    throw err;
  }
  const cacheKey = `${cache.jmaWeather.key}:${areaCode}:${subAreaCode || 'default'}`;
  const cached = injectedForecast ? null : cache.get(cacheKey);
  if (cached && !injectedForecast) jmaBreaker.releaseHalfOpenProbe();
  let weather, windText = '', waveText = '', isRainy = false, isHot = false, isSevere = false, isSpecial = false, isSevereWind = false, isHighWave = false, maxTemp = null, areaRegionName = '';
  if (cached) {
    weather = cached.weather; windText = cached.windText || ''; waveText = cached.waveText || '';
    isRainy = cached.isRainy; isHot = cached.isHot; isSevere = cached.isSevere || false;
    isSpecial = cached.isSpecial || false; isSevereWind = cached.isSevereWind || false; isHighWave = cached.isHighWave || false;
    areaRegionName = cached.areaRegionName || ''; maxTemp = cached.maxTemp ?? null;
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
        cache.set(cacheKey, { weather, windText, waveText, isRainy, isHot, isSevere, isSpecial, isSevereWind, isHighWave, areaRegionName, maxTemp }, cache.jmaWeather.ttl);
        jmaBreaker.onSuccess();
      }
    } catch (error) {
      if (isAbortError(error, signal)) throw error;
      if (!injectedForecast) jmaBreaker.onFailure(error);
      throw error;
    }
  }
  // #89: 荒天（強風・高波・特別警報）は typhoon 系アドバイスに昇格
  const adviceKey = isSevere ? 'typhoon' : (isHot ? 'hot' : (isRainy ? 'rainy' : 'fair'));
  const advice = (MULTILINGUAL_ADVICE[adviceKey] && (MULTILINGUAL_ADVICE[adviceKey][userLang] || MULTILINGUAL_ADVICE[adviceKey].ja)) || '';
  return { advice, weather, windText, waveText, isRainy, isHot, isSevere, isSpecial, isSevereWind, isHighWave, areaRegionName, maxTemp: maxTemp ?? undefined };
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

// 座標を持つ駅名の表記ゆれ索引（茅ヶ崎 → 茅ケ崎）。未解決のまま東京の天気へ縮退するのを防ぐ
let _coordFold = null;
function unfoldStation(raw) {
  if (!raw || STATION_COORDS_EXTRA[raw] || STATION_COORDS[raw]) return raw;
  _coordFold ||= buildFoldIndex([...Object.keys(STATION_COORDS), ...Object.keys(STATION_COORDS_EXTRA)]);
  return _coordFold.get(foldStationName(raw)) || raw;
}

// #88: 駅名・地域名 → JMA 予報区コード（府県コード。JMA_AREA_MAP に主要駅・県を登録済み）
export function stationToJmaArea(name) {
  const input = (name || '').trim();
  const raw = JMA_AREA_MAP[input] ? input : unfoldStation(input);
  if (raw && JMA_AREA_MAP[raw]) return JMA_AREA_MAP[raw];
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
  // 区域を割り当て済みの駅はそこから県コードを決める（八景島のように県境データの外側に落ちる埋立地・島の対策）
  const kantoSub = stationToSubarea(raw);
  if (kantoSub) return `${kantoSub.slice(0, 2)}0000`;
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

// 駅名 → JMA 一次細分区域コード（関東全域への拡張で追加した駅のみ）。該当なしは null。
// 離島の区域（PLACE_SUBAREA）は同名の鉄道駅（大島など）と衝突するため、駅名の解決には使わない。
export function stationToSubarea(name) {
  const raw = (name || '').trim();
  if (!raw) return null;
  for (const n of [raw, unfoldStation(raw), zhJaName(raw), toJapaneseStationName(raw)]) {
    if (!n) continue;
    const hit = KANTO_SUBAREA[n] || KANTO_SUBAREA[n.replace(/(?:駅|站)$/u, '')];
    if (hit) return hit;
  }
  return null;
}

// 県名＋一次細分区域名（例: 千葉（南部） / Chiba (South)）
export function formatAreaLabel(prefLabel, regionName, userLang) {
  if (!regionName) return prefLabel;
  const region = userLang === 'ja' ? regionName : (SUBAREA_REGION_LABELS[regionName]?.[userLang] || regionName);
  return userLang === 'en' ? `${prefLabel} (${region})` : `${prefLabel}（${region}）`;
}

// #93: 駅名・場所 → JMA 一次細分区域コード（伊豆諸島・小笠原の島）。該当なしは null
export function placeToSubarea(name) {
  const raw = (name || '').trim();
  if (!raw) return null;
  if (PLACE_SUBAREA[raw]) return PLACE_SUBAREA[raw];
  const kanto = stationToSubarea(raw);
  if (kanto) return kanto;
  const stripped = raw.replace(/(?:駅|站|\s*station)$/iu, '').trim();
  if (stripped && stripped !== raw) {
    const sub = PLACE_SUBAREA[stripped];
    if (sub && !ISLAND_SUBAREAS.has(sub)) return sub;
    return null;
  }
  return null;
}

export async function getWeather(args, ctx = {}) {
  const signal = ctx?.signal || null;
  const rawArea = args.area_name || '';
  const userLang = resolveLang(args) || detectLanguage(rawArea) || 'ja';
  if (isAbortError(null, signal)) return cancelledResponse(userLang);
  // 🔴 #93: stationToJmaArea 経由で府県予報区コードを解決（無効な区・市コードを使わない）
  // 🔴 v2.58.14: 未対応の地域名を無言で東京に置換しない（従来は 'ソウル' でも東京の天気を SUCCESS で返した）。
  const resolvedCode = resolveJmaArea(rawArea);
  if (!resolvedCode) {
    if (!rawArea.trim()) {
      const emptyMsg = userLang === 'en' ? 'Please specify an area or station name (e.g. Tokyo, Yokohama, Shibuya).'
        : userLang === 'zh' ? '请指定地域或车站名称（如 东京、横滨、涩谷）。'
          : '地域名または駅名を指定してください（東京・横浜・渋谷など）。';
      return jsonResponse(buildErrorResponse('INVALID_INPUT', emptyMsg, { userLang }));
    }
    const msg = userLang === 'en'
      ? `Weather is not available for "${rawArea}". Specify a Japanese area or station (e.g. Tokyo, Yokohama, Shibuya).`
      : userLang === 'zh'
        ? `无法获取「${rawArea}」的天气。请指定日本的地域或车站（如 东京、横滨、涩谷）。`
        : `「${rawArea}」の天気は取得できません。日本の地域名または駅名（東京・横浜・渋谷など）を指定してください。`;
    return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang, area: rawArea }));
  }
  const areaCode = resolvedCode;
  const areaName = rawArea || '東京';
  const injectedForecast = ctx?._jmaForecast || null;
  if (!injectedForecast && !jmaBreaker.canExecute()) return jsonResponse(buildErrorResponse('CIRCUIT_BREAKER_OPEN', '気象庁APIが利用できません。', { userLang, area: areaName, breakerName: jmaBreaker.name, breakerState: jmaBreaker.state }));
  try {
    // 🔴 v2.58.40: 上で探査枠を取得済みなので getWeatherAdvice 内の canExecute() を省略する（二重取得で
    //   HALF-OPEN から自動復旧できない不具合の修正）。
    const normalizedArea = zhJaName(toJapaneseStationName(rawArea));
    // 駅サフィックス付き（例: 「大島駅」）や鉄道駅辞書由来の逆引き（例: 'Ojima' → '大島'）が
    // 離島一次細分区域（伊豆大島）へ誤解決されないようにする（#137）
    const hasStationSuffix = /(?:駅|站|\s*station)$/iu.test(rawArea.trim());
    const subAreaQuery = hasStationSuffix && !/(?:駅|站|\s*station)$/iu.test(normalizedArea)
      ? `${normalizedArea}駅`
      : normalizedArea;
    const directSub = placeToSubarea(rawArea);
    const fallbackSub = (!directSub && normalizedArea !== rawArea) ? placeToSubarea(subAreaQuery) : null;
    const subArea = directSub || (fallbackSub && !ISLAND_SUBAREAS.has(fallbackSub) ? fallbackSub : null);
    const { advice, weather, windText, waveText, isHot, isSevere, maxTemp, areaRegionName } = await getWeatherAdvice(userLang, areaCode, subArea, { forecastData: injectedForecast, skipBreakerCheck: true, signal });
    // #93: 駅名指定時は「上野（台東区）」のように自治体名を併記。「渋谷」→「渋谷区」等は自治体名のみ表示。
    const muni = placeToMunicipality(rawArea) || (normalizedArea !== rawArea ? placeToMunicipality(normalizedArea) : null);
    const muniLabel = muni ? (muni[userLang] || muni.ja) : null;
    let displayArea;
    if (muniLabel) {
      const inputShort = rawArea.replace(/駅$/, '').replace(/区$/, '');
      const muniShort = muniLabel.replace(/区$/, '');
      // 自治体名そのもの（例: 横浜）は、多言語ラベルだけを表示する。
      // 駅名（例: 渋谷駅）は駅名と自治体名を併記する。
      displayArea = inputShort === muniShort || inputShort === (muni.ja || '').replace(/区$/, '')
        ? muniLabel
        : `${inputShort}（${muniLabel}）`;
    } else {
      // 🔴 #79: 地域表示を東京固定にしない。エリアコード 3言語ラベルを基本に表示。
      // 🔴 #93: 島（PLACE_SUBAREA 指定）は区域名（伊豆諸島北部等）を表示。それ以外は県ラベルを表示し、区域名は region フィールドで提供。
      const areaLabel = JMA_AREA_LABELS[areaCode];
      const label = (areaLabel && areaLabel[userLang]) || areaName;
      displayArea = !subArea ? label
        : ISLAND_SUBAREAS.has(subArea) ? (areaRegionName || label)
          : formatAreaLabel(label, areaRegionName, userLang);
    }
    // #137: 「大島」単独は伊豆諸島北部（伊豆大島）として扱いつつ、江東区の大島駅との区別を案内する
    const disambiguationNote = rawArea.trim() === '大島'
      ? (userLang === 'en'
          ? 'Showing forecast for Northern Izu Islands (Izu Oshima). For Ojima Station in Koto Ward (Toei Shinjuku Line), specify "Ojima" or "大島駅".'
          : userLang === 'zh'
            ? '当前显示伊豆诸岛北部（伊豆大岛）的天气预报。如需查询江东区都营新宿线大岛站，请指定「大島駅」或「Ojima」。'
            : '「大島」は伊豆諸島北部（伊豆大島）の予報を表示しています。江東区・都営新宿線の大島駅を調べる場合は「大島駅」と指定してください。')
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
      weather: translateWeather(weather, userLang),
      // #89: 風・波・荒天情報を明示（強風・高波・特別警報の検出結果）
      wind: windText ? translateWeather(windText, userLang) : undefined,
      wave: waveText ? translateWeather(waveText, userLang) : undefined,
      is_severe_weather: isSevere || undefined,
      max_temp: maxTemp ?? undefined,
      heat_alert: isHot || undefined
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
