/**
 * フェリー・水上バス・津波安全ハンドラ（モノリス分割 Phase 4b-2）
 * 依存: config / data/ferry-ports / data/misc / lib / advice（一方通行）
 */
import { cache, odptBreaker, jmaBreaker, p2pTsunamiBreaker, API_BASE_URL, API_KEY, DEFAULT_HTTP_HEADERS } from '../config.mjs';
import { FERRY_PORT_MAP, FERRY_PORT_NAMES, FERRY_GTFS_SOURCES, FERRY_PORT_TSUNAMI_AREAS } from '../data/ferry-ports.mjs';
import { MULTILINGUAL_ADVICE } from '../data/misc.mjs';
import { buildOfficialLinks, JMA_OFFICIAL_LINKS } from '../data/official-links.mjs';
import { getParams, jsonResponse, buildErrorResponse, isInternalError, parseJsonResponse, isAbortError, cancelledResponse, redactApiSecrets } from '../lib/common.mjs';
import { parseCsvRecords } from '../lib/csv.mjs';
import { gtfsFetchDates, normalizeOvernightTime } from '../lib/time.mjs';
import { fetchGtfsZipBuffer } from '../lib/gtfs.mjs';
import { resolveLang, detectLanguage, getDisplayStationName, translateWeather } from '../lib/lang.mjs';
import { parseTestMode, buildTestAdvice, getTransitAdvice, detectFailureType } from '../advice/transit-advice.mjs';
import {
  isEarthquakeSimulation,
  buildEarthquakeSafetyResponse,
  buildDisasterTransportSafety,
  buildDisasterDisplayText,
  buildDisasterPresentation,
  getGsiMunicipalityCode,
  getGroundEmergencyShelters,
} from '../advice/earthquake.mjs';
import { getWeatherAdvice, stationToJmaArea, placeToSubarea } from '../advice/weather.mjs';
import axios from 'axios';

export async function fetchFerryData(signal = undefined) {
  if (isAbortError(null, signal)) {
    const e = new Error('aborted');
    e.name = 'AbortError';
    throw e;
  }
  const cached = cache.get(cache.ferryGtfs.key);
  if (cached) return cached;
  // 新規取得時のみサーキットブレーカーをチェック。
  // ただしブレーカーが OPEN でもハードコード水上バス（東京クルーズ）は提供するため、
  // 実 GTFS（ODPT）ソースだけをスキップし、ハードコードソースは処理を続ける。
  // 🔴 v2.58.40: 従来は OPEN をログで出すだけで skip フラグが無く、実 GTFS ループが
  //   そのまま走り ODPT へ HTTP 4 回発火していた（実測）。OPEN 中は実ソースを continue する。
  const skipLive = !odptBreaker.canExecute();
  const acquiredProbe = !skipLive;
  if (skipLive) {
    console.log('[Ferry] ODPT breaker OPEN — skip live GTFS, use hardcoded fallback');
  }
  const AdmZip = (await import('adm-zip')).default;
  const parseCsv = (content) => {
    const records = parseCsvRecords(content);
    if (!records.length) return [];
    const headers = records[0];
    return records.slice(1).map(values => {
      const obj = {};
      headers.forEach((h, i) => { obj[h] = values[i] || ''; });
      return obj;
    });
  };
  let allStops = [], allRoutes = [], allTrips = [], allStopTimes = [];
  const seenStopIds = new Set(), seenRouteIds = new Set();
  // イシュー#76 復旧監視: 東海汽船の実GTFS取得可否をトラッキング（最終サマリで明示）
  let tokaiRealOk = false;
  for (const src of FERRY_GTFS_SOURCES) {
    if (src.hardCoded) {
      // フォールバック: ハードコード港リストを stop として展開（東海汽船 GTFS 取得不可時）
      for (const name of src.stops) {
        const sid = `TokaiKisenHC:${name}`;
        if (!seenStopIds.has(sid)) {
          allStops.push({ stop_id: sid, stop_name: name, stop_lat: '0', stop_lon: '0' });
          seenStopIds.add(sid);
        }
      }
      // 航路データも合成: 基点（東京・竹芝/竹芝）から各島への往復航路を生成
      const bases = src.stops.filter(s => s === '東京・竹芝' || s === '竹芝');
      const dests = src.stops.filter(s => s !== '東京・竹芝' && s !== '竹芝');
      let tripSeq = 0;
      for (const base of bases) {
        for (const dest of dests) {
          const rid = `TokaiKisenHC:${base}-${dest}`;
          if (!seenRouteIds.has(rid)) {
            allRoutes.push({ route_id: rid, route_short_name: `${base}→${dest}`, route_long_name: `${base}〜${dest}`, _source: src.name });
            seenRouteIds.add(rid);
          }
          for (const [f, t] of [[base, dest], [dest, base]]) {
            const tripId = `TokaiKisenHC:T${tripSeq++}`;
            allTrips.push({ route_id: rid, trip_id: tripId, _source: src.name });
            allStopTimes.push({ trip_id: tripId, stop_id: `TokaiKisenHC:${f}`, stop_sequence: '1', arrival_time: '', departure_time: '' });
            allStopTimes.push({ trip_id: tripId, stop_id: `TokaiKisenHC:${t}`, stop_sequence: '2', arrival_time: '', departure_time: '' });
          }
        }
      }
      console.log(`[Ferry] ${src.name}: loaded (hardcoded ${src.stops.length} ports, synthesized routes)`);
      continue;
    }
    // ODPT ブレーカー OPEN 中は実 GTFS（ODPT）を取得しない（ハードコードは継続）。
    if (skipLive) continue;
    try {
      const zipBuf = await fetchGtfsZipBuffer(src, 10000, signal);
      const zip = new AdmZip(Buffer.from(zipBuf));
      const safeParse = (entryName) => { const e = zip.getEntry(entryName); return e ? parseCsv(e.getData().toString('utf8')) : []; };
      for (const s of safeParse('stops.txt')) { if (!seenStopIds.has(s.stop_id)) { allStops.push(s); seenStopIds.add(s.stop_id); } }
      for (const r of safeParse('routes.txt')) { const rid = src.name + ':' + r.route_id; if (!seenRouteIds.has(rid)) { allRoutes.push({ ...r, route_id: rid, _source: src.name }); seenRouteIds.add(rid); } }
      for (const t of safeParse('trips.txt')) allTrips.push({ ...t, route_id: src.name + ':' + t.route_id, _source: src.name });
      for (const st of safeParse('stop_times.txt')) allStopTimes.push({ ...st, _source: src.name });
      if (src.name === '東海汽船') tokaiRealOk = true;
      // イシュー#76 復旧監視: 実GTFSの復旧を検知したら明示（ハードコード併用でも実データが優先される）
      if (src.name === '東海汽船') console.log(`[Ferry] 東海汽船: real GTFS recovered — merged with hardcoded fallback (stop_name dedupe)`);
      console.log(`[Ferry] ${src.name}: loaded`); odptBreaker.onSuccess();
    } catch (e) {
      if (isAbortError(e, signal)) {
        if (acquiredProbe) odptBreaker.releaseHalfOpenProbe();
        throw e;
      }
      const is404 = /404|ENOTFOUND|ETIMEDOUT|getaddrinfo/i.test(e.message || '');
      console.warn(`[Ferry] ${src.name}: GTFS fetch failed (${redactApiSecrets(e.message)}) — ${is404 ? 'endpoint unavailable (404) ' : ''}using hardcoded fallback. Auto-retry on next cache refresh (TTL 1h).`);
      odptBreaker.onFailure(e);
    }
  }
  // 水上バス（東京クルーズ）の実 GTFS 取得失敗時のフォールバック。
    // ODPT 静的 GTFS（TokyoCruiseShip/AllLines.zip）が 404 化したため、浅草・お台場海浜公園 等の
    // 主要直行航路を合成し、search_ferry で検索可能にする（実 GTFS が復旧しても重複しないよう stop_name で補完）。
    {
    const wbPorts = ['浅草', '浜離宮', '日の出桟橋', 'お台場海浜公園', '豊洲', '竹芝'];
    const wbEdges = [
    ['浅草', 'お台場海浜公園'],       // ヒミコ / エメラルダスライン（直行）
    ['浅草', '日の出桟橋'],           // ホタルナ / 隅田川ライン
    ['浅草', '浜離宮'],               // 隅田川ライン
    ['日の出桟橋', 'お台場海浜公園'], // お台場ライン
    ['浜離宮', '日の出桟橋'],
    ['日の出桟橋', '豊洲'],
    ['お台場海浜公園', '豊洲'],
    ['浅草', '豊洲'],
    ];
    for (const p of wbPorts) {
    const sid = `TokyoCruiseHC:${p}`;
    if (!seenStopIds.has(sid)) { allStops.push({ stop_id: sid, stop_name: p, stop_lat: '0', stop_lon: '0' }); seenStopIds.add(sid); }
    }
    let wbSeq = 0;
    for (const [a, b] of wbEdges) {
    const rid = `TokyoCruiseHC:${a}-${b}`;
    if (!seenRouteIds.has(rid)) {
      allRoutes.push({ route_id: rid, route_short_name: `${a}→${b}`, route_long_name: `${a}〜${b}`, _source: '東京クルーズ（水上バス）（ハードコード）' });
      seenRouteIds.add(rid);
    }
    for (const [from, to] of [[a, b], [b, a]]) {
      const tripId = `TokyoCruiseHC:T${wbSeq++}`;
      allTrips.push({ route_id: rid, trip_id: tripId, _source: '東京クルーズ（水上バス）（ハードコード）' });
      allStopTimes.push({ trip_id: tripId, stop_id: `TokyoCruiseHC:${from}`, stop_sequence: '1', arrival_time: '', departure_time: '' });
      allStopTimes.push({ trip_id: tripId, stop_id: `TokyoCruiseHC:${to}`, stop_sequence: '2', arrival_time: '', departure_time: '' });
    }
    }
    console.log(`[Ferry] 東京クルーズ（水上バス）（ハードコード）: loaded (${wbPorts.length} ports, ${wbEdges.length} routes)`);
    }
    // stop_name 重複を排除（実 GTFS とハードコードで同名港が混在する場合の表示重複防止）
    const seenNames = new Set();
    const dedupedStops = allStops.filter(s => { if (seenNames.has(s.stop_name)) return false; seenNames.add(s.stop_name); return true; });
    const data = { stops: dedupedStops, routes: allRoutes, trips: allTrips, stopTimes: allStopTimes };
  // 全ライブソース失敗時は stale な実 GTFS スナップショットが残っていればそれを優先利用する
  // （ブレーカー状態は変更せず、ハードコードのみのデータで正常キャッシュを上書きしない）。
  if (!tokaiRealOk) {
    const stale = cache.getStale(cache.ferryGtfs.key);
    const hasRealStale = Array.isArray(stale?.data?.stops)
      && stale.data.stops.some(s => !String(s.stop_id || '').includes('HC:'));
    if (hasRealStale) {
      console.warn('[Ferry] Using stale real GTFS snapshot from SQLite cache during outage/breaker OPEN');
      return { ...stale.data, stale: true };
    }
  }
  // イシュー#76 復旧監視サマリ: 東海汽船の実GTFS状態を起動ログで確認可能にする
  // （1時間TTLのキャッシュ更新時に自動再試行されるため、復旧すれば次回ロードで実データに切り替わる）
  if (tokaiRealOk) console.log('[Ferry] 東海汽船: real GTFS OK (hardcoded fallback merged, stop_name dedupe)');
  else console.warn('[Ferry] 東海汽船: real GTFS unavailable — hardcoded 19-port fallback in use. Auto-retry on next 1h cache refresh.');
  // skipLive（ブレーカー OPEN または並列 HALF-OPEN 探査中）で実取得を省略した場合は、
  // 座標なしハードコード結果で ferry_gtfs キャッシュを汚染しない。
  if (!skipLive) {
    const ferryTtl = tokaiRealOk ? cache.ferryGtfs.ttl : Math.min(cache.ferryGtfs.ttl, 300000);
    cache.set(cache.ferryGtfs.key, data, ferryTtl);
  }
  return data;
}

export function normalizeFerryPortName(name) {
  const trimmed = (name || '').trim();
  // 🔴 v2.58.3: 空文字入力の早期リターンを追加。
  //   従来は空文字が部分一致フェーズへ入り、`k.includes('')` が全キーで真となるため
  //   最長キー「横浜・大さん橋」が選ばれ、空の from_port が
  //   「港が見つかりません」ではなく実在の港として扱われていた（実測）。
  if (!trimmed) return '';
  if (FERRY_PORT_MAP[trimmed]) return FERRY_PORT_MAP[trimmed];
  // 中黒・スペース・括弧・suffix（桟橋/ピア/码头/港）を除去した正規化形でも試す
  const norm = trimmed.replace(/[・\s()（）]/g, '').replace(/(桟橋|ピア|码头|港|ターミナル)$/g, '');
  if (FERRY_PORT_MAP[norm]) return FERRY_PORT_MAP[norm];
  // 部分一致: 候補が入力を含む（具体的）を優先、その次に入力が候補を含む
  const containsKey = [];
  const includedByKey = [];
  for (const [k, v] of Object.entries(FERRY_PORT_MAP)) {
    const kNorm = k.replace(/[・\s()（）]/g, '');
    if (k.includes(trimmed) || kNorm.includes(norm)) { if (!containsKey.includes(v)) containsKey.push(v); }
    else if (trimmed.includes(k) || norm.includes(kNorm)) { if (!includedByKey.includes(v)) includedByKey.push(v); }
  }
  if (containsKey.length) { containsKey.sort((a, b) => b.length - a.length); return containsKey[0]; }
  if (includedByKey.length) { includedByKey.sort((a, b) => b.length - a.length); return includedByKey[0]; }
  return trimmed;
}

export async function listFerryPorts(args, ctx = {}) {
  const signal = ctx?.signal || null;
  const userLang = resolveLang(args) || 'ja';
  if (isAbortError(null, signal)) return cancelledResponse(userLang);
  try {
    const data = await fetchFerryData(signal);
    const PORT_LABELS = {
      ja: { title: "🚢 フェリー & 水上バス 港一覧", note: "東海汽船 + 東京クルーズ（水上バス）" },
      en: { title: "🚢 Ferry & Water Bus Ports", note: "Tokai Kisen + Tokyo Cruise (Water Bus)" },
      zh: { title: "🚢 轮渡及水上巴士港口列表", note: "东海汽船 + 东京游览船（水上巴士）" }
    };
    const ports = data.stops.map(s => {
      const canonicalName = s.stop_name;
      const trans = FERRY_PORT_NAMES[canonicalName] || {};
      return {
        id: s.stop_id,
        name: canonicalName,
        name_en: trans.en || canonicalName,
        name_zh: trans.zh || canonicalName,
        // 🔴 v2.58.14: ハードコード港は座標を持たない（stop_lat/lon = '0'）ため、
        //   (0,0) を有効な座標として返さない（実測: 竹芝が lat 0 / lon 0 で返っていた）。
        ...(() => {
          const lat = parseFloat(s.stop_lat), lon = parseFloat(s.stop_lon);
          const has = Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0);
          return has ? { location: { lat, lon } } : { coordinates_available: false };
        })()
      };
    });
    return jsonResponse({
      status: "SUCCESS",
      detected_language: userLang,
      ...PORT_LABELS[userLang] || PORT_LABELS.ja,
      ports,
      total_ports: ports.length
    });
  } catch (error) {
    if (isAbortError(error, signal)) return cancelledResponse(userLang);
    const errMsg = redactApiSecrets(error.message || String(error));
    if (errMsg.includes('Circuit Breaker') || errMsg.includes('CIRCUIT_OPEN')) {
      return jsonResponse(buildErrorResponse('CIRCUIT_BREAKER_OPEN', 'ODPT APIが利用できません。', { userLang, breakerName: odptBreaker.name, breakerState: odptBreaker.state }));
    }
    return jsonResponse(buildErrorResponse(
      error.code === 'ECONNABORTED' ? 'API_TIMEOUT' : 'NETWORK_ERROR',
      'フェリーデータ取得失敗: ' + errMsg, { userLang, api: 'Ferry GTFS' }
    ));
  }
}

export const JMA_TSUNAMI_LIST_URL = 'https://www.jma.go.jp/bosai/tsunami/data/list.json';
const JMA_TSUNAMI_DETAIL_BASE_URL = 'https://www.jma.go.jp/bosai/tsunami/data/';
export const P2P_TSUNAMI_URL = 'https://api.p2pquake.net/v2/jma/tsunami?limit=3';
const P2P_TSUNAMI_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const P2P_TSUNAMI_TIMEOUT_MS = 5000;
const P2P_CANCEL_TIE_WINDOW_MS = 5000;
export const P2P_TSUNAMI_FALLBACK_CACHE_TTL_MS = 60000;

const P2P_GRADE_MAP = {
  MajorWarning: { kind: '大津波警報', en_kind: 'Major Tsunami Warning' },
  Warning: { kind: '津波警報', en_kind: 'Tsunami Warning' },
  Watch: { kind: '津波注意報', en_kind: 'Tsunami Advisory' },
};

function parseP2pJstTimestamp(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^(\d{4})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/);
  if (!m) return null;
  const ms = (m[7] || '0').padEnd(3, '0');
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${ms}+09:00`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? { ms: parsed, iso } : null;
}

/**
 * P2P地震情報 API（v2/jma/tsunami）のレスポンスから「直近 24 時間以内の有効な津波警報・注意報」のみを抽出する。
 * 配列順序に依存せず最新時刻で評価し、解除電文（cancelled: true）を優先する。
 * 解除済み・古い電文は null を返し、安全判定を「解除済み（安全）」へ誤倒させない。
 */
export function parseP2pTsunamiActiveWarning(records, nowMs = Date.now()) {
  if (!Array.isArray(records) || records.length === 0) return null;

  const timestamped = [];
  for (const item of records) {
    if (!item || typeof item !== 'object') continue;
    const ts = parseP2pJstTimestamp(item.issue?.time || item.time);
    if (!ts) continue;
    timestamped.push({ item, ts });
  }
  if (timestamped.length === 0) return null;

  // 最新時刻の降順で評価（同一時刻なら cancelled: true を先頭にして解除優先）
  timestamped.sort((a, b) => {
    if (b.ts.ms !== a.ts.ms) return b.ts.ms - a.ts.ms;
    return (b.item.cancelled === true ? 1 : 0) - (a.item.cancelled === true ? 1 : 0);
  });

  const { item: latest, ts } = timestamped[0];
  if (latest.cancelled === true) return null;

  // 最新電文の時刻以降（または 5 秒以内）に解除電文があれば解除優先として昇格しない
  const hasNewerOrTieCancel = timestamped.some(
    (entry) => entry.item.cancelled === true && entry.ts.ms >= ts.ms - P2P_CANCEL_TIE_WINDOW_MS
  );
  if (hasNewerOrTieCancel) return null;

  if (nowMs - ts.ms > P2P_TSUNAMI_MAX_AGE_MS || ts.ms - nowMs > 60 * 60 * 1000) return null;

  const rawAreas = Array.isArray(latest.areas) ? latest.areas : [];
  const areas = [];
  for (const a of rawAreas) {
    const mapped = P2P_GRADE_MAP[a?.grade];
    if (!mapped || !a?.name) continue;
    areas.push({
      name: String(a.name),
      en_name: '',
      kind: mapped.kind,
      en_kind: mapped.en_kind,
      code: '',
      max_height_m: a?.maxHeight?.description || (a?.maxHeight?.value != null ? `${a.maxHeight.value}m` : null),
      arrival_condition: a?.firstHeight?.condition || null,
    });
  }
  if (areas.length === 0) return null;

  return {
    available: true,
    active: true,
    fallback: true,
    areas,
    source: 'P2PQuake (JMA Tsunami Relay Fallback)',
    updated_at: ts.iso,
    headline: 'P2P地震情報リレーにより津波警報・注意報を検知（気象庁API到達不能時の安全側フォールバック）',
    detail_url: JMA_OFFICIAL_LINKS.tsunami,
  };
}

async function fetchP2pTsunamiFallback(signal = null) {
  if (!p2pTsunamiBreaker.canExecute()) return null;
  try {
    const res = await axios.get(P2P_TSUNAMI_URL, { timeout: P2P_TSUNAMI_TIMEOUT_MS, headers: DEFAULT_HTTP_HEADERS, signal });
    const parsed = parseJsonResponse(res.data);
    p2pTsunamiBreaker.onSuccess();
    return parseP2pTsunamiActiveWarning(parsed);
  } catch (error) {
    if (isAbortError(error, signal)) throw error;
    p2pTsunamiBreaker.onFailure(error);
    return null;
  }
}

export function isActiveTsunamiWarning(kind) {
  const text = String(kind || '');
  return /大津波警報|津波警報|津波注意報|Major Tsunami Warning|Tsunami Warning|Tsunami Advisory/i.test(text)
    && !/解除|No Tsunami/i.test(text);
}

export async function fetchJmaTsunamiSafety(signal = null, options = {}) {
  if (isAbortError(null, signal)) {
    const e = new Error('aborted');
    e.name = 'AbortError';
    throw e;
  }
  const allowP2p = options?.allowP2pFallback !== false
    && (process.env.TOKYO_TRANSIT_OFFLINE_NO_NET !== '1' || Boolean(options?.allowFallbackInOfflineTest));
  const cached = cache.get(cache.jmaTsunami.key);
  if (cached) return cached;
  if (!jmaBreaker.canExecute()) {
    // JMA 断時は P2P 地震情報リレーで有効な津波警報・注意報を検知できた場合のみ fail-safe 昇格する。
    // 解除済み・未検知・通信失敗時は安全と断定せず MARITIME_SAFETY_UNKNOWN を維持する。
    if (allowP2p) {
      const p2p = await fetchP2pTsunamiFallback(signal);
      if (p2p?.active) {
        cache.set(cache.jmaTsunami.key, p2p, P2P_TSUNAMI_FALLBACK_CACHE_TTL_MS);
        return p2p;
      }
    }
    return { available: false, active: false, areas: [], source: 'JMA Tsunami Information', error: 'JMA circuit breaker OPEN' };
  }
  try {
    const listRes = await axios.get(JMA_TSUNAMI_LIST_URL, { timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal });
    const parsedList = parseJsonResponse(listRes.data);
    const list = Array.isArray(parsedList) ? parsedList : [];
    // 最新の津波警報・注意報・予報電文を1件取得。最新電文が解除なら active=false となる。
    const latest = list.find(item => /津波警報・注意報・予報|Tsunami (Advisory|Warning|Forecast)/.test(item.ttl || item.en_ttl || ''));
    if (!latest?.json) {
      const none = { available: true, active: false, areas: [], source: 'JMA Tsunami Information', updated_at: null };
      cache.set(cache.jmaTsunami.key, none, cache.jmaTsunami.ttl);
      jmaBreaker.onSuccess();
      return none;
    }
    const detailRes = await axios.get(`${JMA_TSUNAMI_DETAIL_BASE_URL}${latest.json}`, { timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal });
    const detailData = parseJsonResponse(detailRes.data) || {};
    const body = detailData?.Body || {};
    const forecastItems = body?.Tsunami?.Forecast?.Item || [];
    const items = Array.isArray(forecastItems) ? forecastItems : [forecastItems];
    const areas = items.map(item => {
      const kind = item?.Category?.Kind || {};
      return {
        name: item?.Area?.Name || '',
        en_name: item?.Area?.enName || '',
        kind: kind.Name || '',
        en_kind: kind.enName || '',
        code: kind.Code || '',
        max_height_m: item?.MaxHeight?.TsunamiHeight || null,
        arrival_condition: item?.FirstHeight?.Condition || null
      };
    }).filter(a => a.name && isActiveTsunamiWarning(a.kind || a.en_kind));
    const result = {
      available: true,
      active: areas.length > 0,
      areas,
      source: 'JMA Tsunami Information',
      updated_at: detailData?.Head?.ReportDateTime || latest.rdt || null,
      headline: detailData?.Head?.Headline?.Text || '',
      detail_url: `${JMA_TSUNAMI_DETAIL_BASE_URL}${latest.json}`
    };
    cache.set(cache.jmaTsunami.key, result, cache.jmaTsunami.ttl);
    jmaBreaker.onSuccess();
    return result;
  } catch (error) {
    if (isAbortError(error, signal)) throw error;
    jmaBreaker.onFailure(error);
    if (allowP2p) {
      const p2p = await fetchP2pTsunamiFallback(signal);
      if (p2p?.active) {
        cache.set(cache.jmaTsunami.key, p2p, P2P_TSUNAMI_FALLBACK_CACHE_TTL_MS);
        return p2p;
      }
    }
    // 安全判定APIの一時障害は航路そのものを「安全」と断定しない。
    return { available: false, active: false, areas: [], source: 'JMA Tsunami Information', error: redactApiSecrets(error.message) };
  }
}

export function getTsunamiAreasForPorts(...ports) {
  return [...new Set(ports.flatMap(p => FERRY_PORT_TSUNAMI_AREAS[p] || []))];
}

export function isTsunamiRelevantToPorts(tsunami, ...ports) {
  // 安全情報を取得できない場合は「警報なし」とみなさず、安全側で航路を停止する。
  if (tsunami?.available === false) return true;
  if (!tsunami.active) return false;
  const portAreas = getTsunamiAreasForPorts(...ports);
  // 港の予報区が未登録なら、安全側で有効な津波警報を航路停止対象とする。
  if (!portAreas.length) return true;
  return tsunami.areas.some(a => portAreas.some(pa => a.name.includes(pa) || pa.includes(a.name)));
}

export async function buildTsunamiWaterSafetyResponse(userLang, tsunami, context = {}) {
  const L = (userLang === 'en' || userLang === 'zh') ? userLang : 'ja';
  const safetyUnavailable = tsunami?.available === false;
  const hazardType = safetyUnavailable ? 'maritime_safety_unknown' : 'tsunami';
  const safety = buildDisasterTransportSafety(hazardType, 'water', L);
  const advisory = safetyUnavailable
    ? (L === 'en'
      ? 'Maritime safety information is currently unavailable, so water-route guidance is paused. This does not confirm an active warning. Check JMA, the port authority, and the operator, then retry later.'
      : L === 'zh'
        ? '当前无法获取水上安全信息，已暂停航线指引（这并不代表已发布实际警报）。请确认气象厅、港口管理者和运营公司官方信息，稍后重试。'
        : '安全判定に必要な最新情報を取得できないため、航路案内を一時停止しています（実際の警報発表を断定するものではありません）。気象庁・港湾管理者・運航会社の公式情報を確認し、後ほど再試行してください。')
    : (L === 'en'
      ? 'An active tsunami warning/advisory affects this water-transport area. Do not board or continue water travel.'
      : L === 'zh'
        ? '该水路区域受到有效海啸警报/注意报影响。请停止登船和水路出行。'
        : 'この水路地域に有効な津波警報・注意報が発表されています。乗船・水路移動を中止してください。');
  const normFromPort = normalizeFerryPortName(context.from_port) || context.from_port;
  // 安全情報取得不能時は不要な外部避難所取得を行わず公式リンク誘導のみ行う。
  // -test 津波シミュレーション時は外部通信をせず模擬候補を返す。
  const shelterOptions = context.test_mode ? { skipNetwork: true, mock: true } : {};
  const tsunamiShelters = safetyUnavailable
    ? null
    : await getGroundEmergencyShelters(normFromPort, 'tsunami', L, shelterOptions);
  const officialLinks = tsunamiShelters?.official_links
    || buildOfficialLinks({
      municipalityCode: getGsiMunicipalityCode(normFromPort),
      hazardType,
      userLang: L,
    });
  const adviceKey = safetyUnavailable ? 'unavailable' : 'emergency';
  const payload = {
    status: safetyUnavailable ? 'MARITIME_SAFETY_UNKNOWN' : 'EMERGENCY_MODE_ACTIVE',
    detected_language: L,
    emergency_type: hazardType,
    transport_mode: 'water',
    route_guidance_suspended: true,
    as_of: tsunamiShelters?.as_of || tsunami?.updated_at || new Date().toISOString(),
    message: advisory,
    maritime_safety_status: {
      tsunami_warning_active: safetyUnavailable ? null : true,
      safety_check_available: !safetyUnavailable,
      weather_check_available: !safetyUnavailable,
      source: tsunami.source,
      updated_at: tsunami.updated_at,
      headline: tsunami.headline || undefined,
      affected_areas: tsunami.areas,
      official_detail_url: tsunami.detail_url
    },
    transport_safety: safety,
    tsunami_emergency_shelter: tsunamiShelters || undefined,
    mock_data: tsunamiShelters?.mock ? ['tsunami_emergency_shelter'] : [],
    official_links: officialLinks,
    presentation: buildDisasterPresentation({
      hazardType,
      isSimulation: Boolean(context.test_mode),
      containsMockCandidates: Boolean(tsunamiShelters?.mock),
      userLang: L,
    }),
    ai_transit_advice: MULTILINGUAL_ADVICE[adviceKey]?.[L] || MULTILINGUAL_ADVICE[adviceKey]?.ja || '',
    ...context
  };
  return jsonResponse(payload, { displayText: buildDisasterDisplayText(payload, L) });
}

// #90: 港の予報（winds/waves）から強風・高波を検出。暴風・高波レベルなら航路を返さず運航見合わせの可能性を案内する
export async function checkSevereWaterWeather(fromPort, toPort, userLang, signal = null) {
  // 🔴 #93: 島港（大島・八丈島・父島等）は PLACE_SUBAREA で一次細分区域を選択しないと、
  // 府県の先頭区域（東京地方）の天気を見てしまい島の強風・高波を検出できない（実測で波3mを検出漏れ）。
  const ports = [...new Set([fromPort, toPort])];
  const targets = ports.map((p) => ({
    port: p,
    areaCode: stationToJmaArea(p),
    subArea: placeToSubarea(p),
  }));
  const needsFetch = targets.some((t) => !cache.get(`${cache.jmaWeather.key}:${t.areaCode}:${t.subArea || 'default'}`));
  let acquiredProbe = false;
  if (needsFetch) {
    if (!jmaBreaker.canExecute()) {
      return { available: false, isSevereWind: false, isHighWave: false, wind: '', wave: '' };
    }
    acquiredProbe = true;
  }
  let results;
  try {
    results = await Promise.all(targets.map((t) =>
      getWeatherAdvice(userLang, t.areaCode, t.subArea, { signal, skipBreakerCheck: true, allowOpenMeteoFallback: false }).catch((e) => {
        if (isAbortError(e, signal)) throw e;
        return null;
      })
    ));
  } catch (e) {
    if (acquiredProbe) jmaBreaker.releaseHalfOpenProbe();
    throw e;
  }
  const ok = results.filter(r => r && r.weather);
  let isSevereWind = false, isHighWave = false, wind = '', wave = '';
  for (const r of ok) {
    isSevereWind = isSevereWind || r.isSevereWind;
    isHighWave = isHighWave || r.isHighWave;
    if (r.isSevereWind && !wind) wind = r.windText || '';
    if (r.isHighWave && !wave) wave = r.waveText || '';
  }
  // 片方でも荒天（強風・高波）を検知した場合は即座に安全抑止へ倒す。
  if (isSevereWind || isHighWave) return { available: true, isSevereWind, isHighWave, wind, wave };
  // 対象港のうち1港でも気象取得に失敗した場合は、安全確認未了（fail-closed）として判定不能を返す。
  if (ok.length < ports.length) return { available: false, isSevereWind: false, isHighWave: false, wind: '', wave: '' };
  return { available: true, isSevereWind, isHighWave, wind, wave };
}

export async function buildSevereWeatherWaterSafetyResponse(userLang, wind, wave, context = {}) {
  const L = (userLang === 'en' || userLang === 'zh') ? userLang : 'ja';
  const unavailable = context.weather_check_available === false;
  const hazardType = unavailable ? 'maritime_safety_unknown' : 'typhoon';
  const safety = buildDisasterTransportSafety(hazardType, 'water', L);
  const normFromPort = normalizeFerryPortName(context.from_port) || context.from_port;
  const advisory = unavailable
    ? (L === 'en'
      ? 'Port weather information is currently unavailable, so water-route guidance is paused. This does not confirm severe weather. Check JMA, the port authority, and the operator, then retry later.'
      : L === 'zh'
        ? '当前无法获取港口天气信息，已暂停航线指引（这并不代表已确认恶劣天气）。请确认气象厅、港口管理者和运营公司官方信息，稍后重试。'
        : '港の最新気象情報を取得できないため、航路案内を一時停止しています（荒天・警報を断定するものではありません）。気象庁・港湾管理者・運航会社の公式情報を確認し、後ほど再試行してください。')
    : (L === 'en'
      ? 'Strong winds or high waves may suspend ferry operations. Do not board until the operator confirms safety.'
      : L === 'zh'
        ? '强风或大浪可能导致停航。请停止乘船，待航运公司确认安全后再出行。'
        : '強風・高波により運航見合わせの可能性があります。乗船は安全確認が取れるまでお控えください。');
  const officialLinks = buildOfficialLinks({
    municipalityCode: getGsiMunicipalityCode(normFromPort),
    hazardType,
    userLang: L,
  });
  const adviceKey = unavailable ? 'unavailable' : 'typhoon';
  const payload = {
    status: unavailable ? 'MARITIME_SAFETY_UNKNOWN' : 'SEVERE_WEATHER_ADVISORY',
    detected_language: L,
    emergency_type: unavailable ? 'maritime_safety_unknown' : 'severe_weather',
    transport_mode: 'water',
    route_guidance_suspended: true,
    as_of: new Date().toISOString(),
    message: advisory,
    maritime_safety_status: {
      tsunami_warning_active: unavailable ? null : false,
      wind_wave_warning_active: unavailable ? null : true,
      weather_check_available: !unavailable,
      safety_check_available: !unavailable,
      wind: wind ? translateWeather(wind, L) : undefined,
      wave: wave ? translateWeather(wave, L) : undefined,
      official_info_url: JMA_OFFICIAL_LINKS.portal
    },
    transport_safety: safety,
    official_links: officialLinks,
    presentation: buildDisasterPresentation({
      hazardType,
      isSimulation: Boolean(context.test_mode),
      containsMockCandidates: false,
      userLang: L,
    }),
    ai_transit_advice: MULTILINGUAL_ADVICE[adviceKey]?.[L] || MULTILINGUAL_ADVICE[adviceKey]?.ja || '',
    ...context
  };
  return jsonResponse(payload, { displayText: buildDisasterDisplayText(payload, L) });
}

// #127: 同一便の中で出発港の後に到着港へ寄港する（stop_sequence 昇順）便だけを残す。
// 同じ港を再訪する循環便（例: A→B→C→A）も扱えるよう、最初の出発港出現位置 < 最後の到着港出現位置 で判定する。
export function filterTripsByPortOrder(routeTrips, stopTimesByTrip, fromStopId, toStopId) {
  const fromIds = fromStopId instanceof Set ? fromStopId : new Set([fromStopId]);
  const toIds = toStopId instanceof Set ? toStopId : new Set([toStopId]);
  return (routeTrips || []).filter((t) => {
    const sts = stopTimesByTrip.get(t.trip_id);
    if (!sts || sts.length < 2) return false;
    let firstFromIdx = -1;
    let firstFromSeq = Infinity;
    let lastToIdx = -1;
    let lastToSeq = -Infinity;
    for (let i = 0; i < sts.length; i++) {
      const seq = Number(sts[i].stop_sequence);
      if (fromIds.has(sts[i].stop_id) && firstFromIdx === -1) {
        firstFromIdx = i;
        firstFromSeq = seq;
      }
      if (toIds.has(sts[i].stop_id)) {
        lastToIdx = i;
        lastToSeq = seq;
      }
    }
    if (firstFromIdx < 0 || lastToIdx < 0 || firstFromIdx >= lastToIdx) return false;
    if (Number.isFinite(firstFromSeq) && Number.isFinite(lastToSeq) && firstFromSeq >= lastToSeq) return false;
    return true;
  });
}

export async function searchFerry(args, ctx = {}) {
  const signal = ctx?.signal || null;
  const rawFrom = args.from_port || '';
  const rawTo = args.to_port || '';
  const fromPort = normalizeFerryPortName(rawFrom);
  const toPort = normalizeFerryPortName(rawTo);
  const fromLang = detectLanguage(rawFrom);
  const toLang = detectLanguage(rawTo);
  const userLang = resolveLang(args) || (fromLang !== 'ja' ? fromLang : (toLang !== 'ja' ? toLang : 'ja'));
  if (isAbortError(null, signal)) return cancelledResponse(userLang);
  const parsedTest = parseTestMode({ from: rawFrom, to: rawTo, '-test': args['-test'], test: args.test, test_mode: args.test_mode });
  const testAdv = buildTestAdvice(parsedTest.simulatedFailure, userLang);
  // 津波・地震（およびそれらを含む複合災害）時は優先順位（津波＞地震）に従って水上避難を優先する（#156）。
  if (testAdv.primaryDisasterHazard === 'tsunami') {
    const simulatedTsunami = {
      active: true,
      source: 'JMA Tsunami Information (simulation)',
      updated_at: null,
      headline: userLang === 'en' ? 'Tsunami warning simulation' : userLang === 'zh' ? '海啸警报模拟' : '津波警報シミュレーション',
      detail_url: JMA_OFFICIAL_LINKS.tsunami,
      areas: []
    };
    return await buildTsunamiWaterSafetyResponse(userLang, simulatedTsunami, {
      from_port: rawFrom,
      to_port: rawTo,
      test_mode: true,
      simulated_failure_type: parsedTest.simulatedFailure,
      ...(testAdv.compoundHazards.length > 1 ? { compound_hazards: testAdv.compoundHazards } : {}),
    });
  }
  if (testAdv.primaryDisasterHazard === 'earthquake' || isEarthquakeSimulation(testAdv)) {
    return await buildEarthquakeSafetyResponse('water', userLang, {
      from_port: rawFrom,
      to_port: rawTo,
      simulated_failure_type: parsedTest.simulatedFailure,
      ...(testAdv.compoundHazards.length > 1 ? { compound_hazards: testAdv.compoundHazards } : {}),
    });
  }
  if (!fromPort || !toPort) {
    const errMsg = userLang === 'en' ? 'Please specify both origin and destination ports.' :
                   userLang === 'zh' ? '请同时指定出发港口和到达港口。' :
                   '両方の港を指定してください。';
    return jsonResponse(buildErrorResponse('INVALID_INPUT', errMsg, { userLang }));
  }
  // #134: 通常入力の同一港指定は航路が存在しないため、気象庁への外部通信より前に INVALID_INPUT を返す
  if (!parsedTest.simulatedFailure && fromPort === toPort) {
    const msg = userLang === 'en' ? `Departure and arrival ports are the same (${fromPort}).` :
                userLang === 'zh' ? `出发港和到达港相同（${fromPort}）。` : `出発港と到着港が同じです（${fromPort}）。`;
    return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang }));
  }
  // JMAの有効な津波警報・注意報を確認してから時刻表を取得する。
  // 警報区域に該当する航路は、運航情報より避難行動を優先して抑止する。
  // v2.58.42: -test の疑似障害モードでは外部 API に依存せず決定的にシミュレートする
  //   （オフライン環境で JMA 取得に失敗すると、台風シミュレーションが
  //    MARITIME_SAFETY_UNKNOWN に化けていた）。ctx に明示注入された値は常に優先する。
  const isTestMode = !!testAdv?.testMode;
  let tsunamiSafety;
  try {
    tsunamiSafety = ctx?._tsunamiSafety !== undefined
      ? ctx._tsunamiSafety
      : (isTestMode ? { available: true, active: false, areas: [] } : await fetchJmaTsunamiSafety(signal));
  } catch (e) {
    if (isAbortError(e, signal)) return cancelledResponse(userLang);
    throw e;
  }
  if (isTsunamiRelevantToPorts(tsunamiSafety, fromPort, toPort)) {
    return await buildTsunamiWaterSafetyResponse(userLang, tsunamiSafety, { from_port: rawFrom, to_port: rawTo });
  }
  // #90: -test 台風・高波・荒天・強風（typhoon / ferry_rough_seas）は、実天気が平穏でも
  // 強風・高波ゲートをシミュレーションして運航見合わせを返す（実測で -test 台風が水上バスに SUCCESS を返す不都合を修正）
  const typhoonLike = ['typhoon', 'ferry_rough_seas'];
  if (testAdv.failureAdviceKey && typhoonLike.includes(testAdv.failureAdviceKey)) {
    let live;
    try {
      live = ctx?._waterWeather !== undefined
        ? ctx._waterWeather
        : (isTestMode ? { available: true } : await checkSevereWaterWeather(fromPort, toPort, userLang, signal));
    } catch (e) {
      if (isAbortError(e, signal)) return cancelledResponse(userLang);
      throw e;
    }
    return await buildSevereWeatherWaterSafetyResponse(userLang, live?.wind, live?.wave, {
      from_port: rawFrom, to_port: rawTo, weather_check_available: live?.available !== false,
      test_mode: true, simulated_failure_type: parsedTest.simulatedFailure
    });
  }
  // #90: 強風・高波ゲート（津波がなくても、荒天・高波で運航見合わせの可能性がある場合は抑止）
  let severeWaterWeather;
  try {
    severeWaterWeather = ctx?._waterWeather !== undefined ? ctx._waterWeather : await checkSevereWaterWeather(fromPort, toPort, userLang, signal);
  } catch (e) {
    if (isAbortError(e, signal)) return cancelledResponse(userLang);
    throw e;
  }
  if (severeWaterWeather?.available === false || severeWaterWeather?.isSevereWind || severeWaterWeather?.isHighWave) {
    return await buildSevereWeatherWaterSafetyResponse(userLang, severeWaterWeather.wind, severeWaterWeather.wave, {
      from_port: rawFrom, to_port: rawTo, weather_check_available: severeWaterWeather.available !== false
    });
  }
  const aiAdvice = ctx?._aiAdvice !== undefined ? ctx._aiAdvice : await getTransitAdvice(testAdv, userLang);
  try {
    const data = ctx?._ferryData || await fetchFerryData(signal);
    // 正規化後の名前でも部分一致させる（中黒・スペース・suffix の揺れに対応）
    const fromPortNorm = fromPort.replace(/[・\s()（）]/g, '').replace(/(桟橋|ピア|码头|港|ターミナル)$/g, '');
    const toPortNorm = toPort.replace(/[・\s()（）]/g, '').replace(/(桟橋|ピア|码头|港|ターミナル)$/g, '');
    const matchStop = (port, portNorm) => {
      if (!portNorm) return null; // 「港」「桟橋」等サフィックスのみの入力で先頭港に誤マッチしない
      return data.stops.find(s => {
        const sn = s.stop_name;
        const snNorm = sn.replace(/[・\s()（）]/g, '').replace(/(桟橋|ピア|码头|港|ターミナル)$/g, '');
        return sn.includes(port) || port.includes(sn) || (snNorm && (snNorm.includes(portNorm) || portNorm.includes(snNorm)));
      }) || null;
    };
    const fromStop = matchStop(fromPort, fromPortNorm);
    const toStop = matchStop(toPort, toPortNorm);
    if (!fromStop || !toStop) {
      const errMsg = userLang === 'en' ? 'Port not found. Please check list_ferry_ports for available ports.' :
                     userLang === 'zh' ? '未找到港口，请在 list_ferry_ports 中查看可用港口。' :
                     '港が見つかりません。list_ferry_portsで確認。';
      return jsonResponse(buildErrorResponse('INVALID_INPUT', errMsg, { userLang }));
    }
    // 🔴 出発港と到着港が同じ場合は航路が存在しないため INVALID_INPUT にする
    //   （表記ゆれで同一 stop_id に解決した場合も含めて判定する）
    if (fromPort === toPort || fromStop.stop_id === toStop.stop_id) {
      const msg = userLang === 'en' ? `Departure and arrival ports are the same (${fromPort}).` :
                  userLang === 'zh' ? `出发港和到达港相同（${fromPort}）。` : `出発港と到着港が同じです（${fromPort}）。`;
      return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang }));
    }
    // trip_id → そのtripの全stop_times（stop_sequence 数値昇順・深夜0時越えは正規化）
    const stopTimesByTrip = new Map();
    for (const st of data.stopTimes) {
      if (!stopTimesByTrip.has(st.trip_id)) stopTimesByTrip.set(st.trip_id, []);
      stopTimesByTrip.get(st.trip_id).push({
        stop_id: st.stop_id,
        stop_sequence: st.stop_sequence,
        arrival_time: normalizeOvernightTime(st.arrival_time),
        departure_time: normalizeOvernightTime(st.departure_time)
      });
    }
    for (const sts of stopTimesByTrip.values()) {
      sts.sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence));
    }
    const relevantRoutes = [];
    for (const route of data.routes) {
      const routeTrips = data.trips.filter(t => t.route_id === route.route_id);
      // #127: 同一便で出発港→到着港の順に寄港する便だけに絞ってから件数制限する
      const orderedTrips = filterTripsByPortOrder(routeTrips, stopTimesByTrip, fromStop.stop_id, toStop.stop_id);
      if (orderedTrips.length > 0) {
        relevantRoutes.push({
          route,
          trips: orderedTrips
            .slice(0, 5)
            // #23/#9: 各tripに stop_times（発着時刻）を結合する。
            // 実GTFS由来なら時刻が入り、ハードコード由来なら空（時刻表なし）を明示する。
            .map(t => ({
              ...t,
              stop_times: (stopTimesByTrip.get(t.trip_id) || []).map(st => {
                const stopName = (data.stops.find(s => s.stop_id === st.stop_id) || {}).stop_name || st.stop_id;
                const portTrans = FERRY_PORT_NAMES[stopName] || {};
                return {
                  stop_sequence: st.stop_sequence,
                  stop_name: userLang === 'en' ? (portTrans.en || stopName) : userLang === 'zh' ? (portTrans.zh || stopName) : stopName,
                  arrival_time: st.arrival_time || null,
                  departure_time: st.departure_time || null
                };
              }),
              has_timetable: (stopTimesByTrip.get(t.trip_id) || []).some(st => st.arrival_time || st.departure_time)
            }))
        });
      }
    }

    const fromTrans = FERRY_PORT_NAMES[fromStop.stop_name] || {};
    const toTrans = FERRY_PORT_NAMES[toStop.stop_name] || {};
    const displayFrom = userLang === 'en' ? (fromTrans.en || fromStop.stop_name) : userLang === 'zh' ? (fromTrans.zh || fromStop.stop_name) : fromStop.stop_name;
    const displayTo = userLang === 'en' ? (toTrans.en || toStop.stop_name) : userLang === 'zh' ? (toTrans.zh || toStop.stop_name) : toStop.stop_name;

    // 航路名・データソースの言語化（route_short_name / route_long_name / _source を userLang に合わせる）
    const sourceLabel = (src) => {
      const isHardcoded = String(src).includes('ハードコード');
      if (src.includes('東京クルーズ')) return userLang === 'en' ? `Tokyo Cruise (Water Bus)${isHardcoded ? ' (hardcoded)' : ''}` : userLang === 'zh' ? `东京游览船（水上巴士）${isHardcoded ? '（内置数据）' : ''}` : src;
      if (src.includes('東海汽船')) return userLang === 'en' ? `Tokai Kisen${isHardcoded ? ' (hardcoded)' : ''}` : userLang === 'zh' ? `东海汽船${isHardcoded ? '（内置数据）' : ''}` : src;
      return src;
    };
    // 🔴 v2.58.1: trip_headsign（行先表示）を多言語化する。
    // 実 GTFS（東海汽船）が取れるようになったため、trip_headsign に
    // 「父島」「八丈島～父島」「式根島～新島～利島～大島～」等の日本語が
    // そのまま応答に含まれるようになった（en/zh 応答で日本語残存＝多言語回帰）。
    // 行先は「港名～港名」の並びなので、FERRY_PORT_NAMES の英中名で
    // 港名を置換し、残った日本語（約束記号・記号）は除去する。
    const localizeHeadsign = (text) => {
      if (!text || userLang === 'ja') return text;
      const raw = String(text);
      // 港名の入れ子構造（'東京・竹芝' の '竹芝' など）で二重置換が起きないよう、
      // 出現する港名を最長一致で1回だけ置換する。
      const entries = Object.entries(FERRY_PORT_NAMES)
        .filter(([, t]) => t && (t.en || t.zh) && t.en !== undefined && t.zh !== undefined)
        .sort((a, b) => b[0].length - a[0].length);
      let out = '';
      let rest = raw;
      while (rest.length) {
        // 現在位置から始まる最も長い港名を探す
        let matched = null;
        for (const [ja, t] of entries) {
          if (!rest.startsWith(ja)) continue;
          const label = userLang === 'en' ? t.en : t.zh;
          if (!label) continue;
          matched = { ja, label };
          break;  // 長さ降順なので最初のヒットが最長
        }
        if (matched) {
          out += matched.label;
          rest = rest.slice(matched.ja.length);
        } else {
          out += rest[0];
          rest = rest.slice(1);
        }
      }
      // 港名として置換できたかを判定（zh は日中同字の「浅草」「下田」等も有効な港名として保持する）
      const hasPort = entries.some(([ja, t]) => {
        const label = userLang === 'en' ? t.en : t.zh;
        if (!label) return false;
        return userLang === 'zh' ? out.includes(label) : (label !== ja && out.includes(label));
      });
      if (!hasPort) {
        return userLang === 'en' ? 'Ferry service' : '轮渡航线';
      }
      // 残った日本語（かな・未登録の地名）は除去
      out = out.replace(/[぀-ヿ]+/g, '').replace(/[～~]\s*/g, ' ~ ').replace(/\s{2,}/g, ' ').trim();
      return out || (userLang === 'en' ? 'Ferry service' : '轮渡航线');
    };
    const localizeRoutes = (routes) => routes.map(entry => ({
      ...entry,
      route: {
        ...entry.route,
        // 🔴 v2.58.3: 実GTFSの route_short_name は空文字のことがあり（東海汽船）。
        //   そのまま出力すると日本語利用者に「航路名：」が空欄の行が返っていた（実測）。
        //   → route_long_name → 「 출발港 → 到着港」の順でフォールバックする。
        route_short_name: userLang === 'ja'
          ? (entry.route.route_short_name || entry.route.route_long_name || `${displayFrom} → ${displayTo}`)
          : `${displayFrom} → ${displayTo}`,
        route_long_name: userLang === 'ja'
          ? (entry.route.route_long_name || entry.route.route_short_name || `${displayFrom} – ${displayTo}`)
          : `${displayFrom} – ${displayTo}`,
        _source: sourceLabel(entry.route._source || '')
      },
      trips: (entry.trips || []).map(t => ({
        ...t,
        trip_headsign: localizeHeadsign(t.trip_headsign),
        _source: sourceLabel(t._source || '')
      }))
    }));

    // #23: 航路全体の時刻表有無を集計（すべてのtripが時刻なしなら「時刻表なし」を明示）
    const anyTimetable = relevantRoutes.some(entry => (entry.trips || []).some(t => t.has_timetable));
    const timetableStatus = anyTimetable
      ? (userLang === 'en' ? 'available' : userLang === 'zh' ? 'available' : 'あり')
      : (userLang === 'en' ? 'no_timetable' : userLang === 'zh' ? 'no_timetable' : 'なし');
    const noTimetableMsg = userLang === 'en'
      ? 'No departure times are available in the data (ODPT static GTFS is discontinued). Please check the official website for current schedules.'
      : userLang === 'zh'
        ? '数据中没有发船时刻（ODPT静态GTFS已停止提供）。请通过官方网站确认最新时刻表。'
        : '発着時刻のデータがありません（ODPT静的GTFSは廃止済み）。最新の時刻表は公式サイトでご確認ください。';

    const waterBusPortPatterns = ['浅草','お台場海浜公園','お台場','豊洲','日の出桟橋','日の出','浜離宮'];
    const isWaterBus = waterBusPortPatterns.some(p =>
      fromStop.stop_name.includes(p) || toStop.stop_name.includes(p));
    const operatorName = userLang === 'en' ? (isWaterBus ? "Tokyo Cruise (Water Bus)" : "Tokai Kisen") :
                         userLang === 'zh' ? (isWaterBus ? "东京游览船（水上巴士）" : "东海汽船") :
                         (isWaterBus ? "東京クルーズ" : "東海汽船");

    if (relevantRoutes.length === 0) {
      const msg = userLang === 'en' ? "No matching ferry/waterbus routes found for the requested ports." :
                  userLang === 'zh' ? "未找到该港口间匹配的轮渡/水上巴士班次。" :
                  "該当航路なし";
      return jsonResponse({
        // 🔴 v2.58.11: 航路 0 件は SUCCESS ではなく NO_DATA（空結果の語彙統一）。
        status: "NO_DATA",
        detected_language: userLang,
        from_port: displayFrom,
        to_port: displayTo,
        message: msg,
        operator: operatorName,
        official_website: isWaterBus ? 'https://www.suijobus.co.jp/' : 'https://www.tokaikisen.co.jp/',
        timetable_status: timetableStatus,
        timetable_message: anyTimetable ? undefined : noTimetableMsg,
        all_ports: data.stops.map(s => s.stop_name),
        maritime_safety_status: {
          tsunami_warning_active: false,
          source: tsunamiSafety.source,
          updated_at: tsunamiSafety.updated_at || undefined,
          unavailable: !tsunamiSafety.available || undefined,
          official_tsunami_info_url: JMA_OFFICIAL_LINKS.tsunami
        },
        ai_transit_advice: aiAdvice,
        test_mode: testAdv.testMode,
        simulated_failure_type: testAdv.failureType || undefined
      });
    }

    return jsonResponse({
      status: "SUCCESS",
      detected_language: userLang,
      from_port: displayFrom,
      to_port: displayTo,
      routes: localizeRoutes(relevantRoutes),
      total_routes: relevantRoutes.length,
      operator: operatorName,
      official_website: isWaterBus ? 'https://www.suijobus.co.jp/' : 'https://www.tokaikisen.co.jp/',
      timetable_status: timetableStatus,
      timetable_message: anyTimetable ? undefined : noTimetableMsg,
      maritime_safety_status: {
        tsunami_warning_active: false,
        source: tsunamiSafety.source,
        updated_at: tsunamiSafety.updated_at || undefined,
        unavailable: !tsunamiSafety.available || undefined,
        official_tsunami_info_url: JMA_OFFICIAL_LINKS.tsunami
      },
      ai_transit_advice: aiAdvice,
      test_mode: testAdv.testMode,
      simulated_failure_type: testAdv.failureType || undefined
    });
  } catch (error) {
    if (isAbortError(error, signal)) return cancelledResponse(userLang);
    const errMsg = redactApiSecrets(error.message || String(error));
    if (errMsg.includes('Circuit Breaker') || errMsg.includes('CIRCUIT_OPEN')) {
      return jsonResponse(buildErrorResponse('CIRCUIT_BREAKER_OPEN', 'ODPT APIが利用できません（サーキットブレイカー作動中）。キャッシュが期限切れの場合は時間をおいてお試しください。', { userLang, breakerName: odptBreaker.name, breakerState: odptBreaker.state }));
    }
    // 🔴 #95: 内部エラー（実装バグ）はネットワーク起因の一時障害と誤診断しない（#91 方針との整合）。
    if (isInternalError(error)) {
      return jsonResponse(buildErrorResponse('UNKNOWN_ERROR', errMsg, { userLang, from: fromPort, to: toPort, internal: true }));
    }
    return jsonResponse(buildErrorResponse(
      error.code === 'ECONNABORTED' ? 'API_TIMEOUT' : 'NETWORK_ERROR',
      'フェリー検索中にエラー: ' + errMsg, { userLang, from: fromPort, to: toPort, api: 'Ferry GTFS' }
    ));
  }
}
