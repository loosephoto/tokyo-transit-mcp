/**
 * フライト検索ハンドラ（モノリス分割 Phase 4b-6）
 * 依存: config / data/misc（AIRPORT_*）/ lib / advice
 */
import { cache, odptBreaker, API_KEY, API_BASE_URL, FLIGHT_API_KEY, FLIGHT_API_BASE, retryOnRateLimit, DEFAULT_HTTP_HEADERS } from '../config.mjs';
import { AIRPORT_IATA, AIRPORT_WEATHER_AREA, IATA_TO_TERMINAL_STATION, DEFAULT_ACCESS_DESTINATIONS,
         ODPT_FLIGHT_STATUS_MAP, ODPT_AIRLINE_NAMES, ODPT_AIRLINE_IATA_MAP, MULTILINGUAL_ADVICE } from '../data/misc.mjs';
import { getParams, jsonResponse, buildErrorResponse, handleApiError, parseJsonResponse, redactApiSecrets, isAbortError, cancelledResponse } from '../lib/common.mjs';
import { validateFlightDate, getJstDateStr } from '../lib/time.mjs';
import { resolveLang, detectLanguage, getDisplayStationName, getLineDisplayName, getDisplayLineName, translateWeather } from '../lib/lang.mjs';
import { parseTestMode, buildTestAdvice, getTransitAdvice, detectFailureType } from '../advice/transit-advice.mjs';
import { isEarthquakeSimulation, buildEarthquakeSafetyResponse } from '../advice/earthquake.mjs';
import { getWeatherAdvice } from '../advice/weather.mjs';
import { computeRoutes } from './search-route.mjs';
import axios from 'axios';

const TIME_ONLY_RE = /^(\d{1,2}):(\d{2})/;
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;

function minutesOfDay(value) {
  const match = String(value).match(TIME_ONLY_RE);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** 日付付き ISO を「壁時計の分」に直す（タイムゾーン表記に依存せず差だけを見る） */
function wallClockMinutes(value) {
  const match = String(value).match(DATE_TIME_RE);
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5])) / 60000;
}

/**
 * 予定・実績時刻の差（分）を求める（🔴 v2.58.38 / #125）。
 *
 * ODPT のフライト情報は時刻（HH:MM）だけで運航日を持たない。そのため「00:05 予定・23:55 実績」は
 * 「前日の 10 分早着」と「同日の 1,430 分遅延」のどちらとも読める。時刻だけのデータで片方に決めつけず、
 * 通常解釈（±12 時間に丸める）を minutes に置き、ambiguous と両方の候補を添えて返す。
 * 日付付き ISO が両方そろっていれば（AviationStack）厳密に計算する。
 */
export function flightDelayDetail(scheduled, actual) {
  if (!scheduled || !actual) return { minutes: null, ambiguous: false, candidates: [], basis: 'missing' };
  const scheduledAbs = wallClockMinutes(scheduled);
  const actualAbs = wallClockMinutes(actual);
  if (scheduledAbs !== null && actualAbs !== null) {
    // +00:00 表記で現地時刻が入る API でも、壁時計の差は実態と一致する
    const minutes = actualAbs - scheduledAbs;
    return { minutes, ambiguous: false, candidates: [minutes], basis: 'datetime' };
  }
  const scheduledMinutes = minutesOfDay(scheduled);
  const actualMinutes = minutesOfDay(actual);
  if (scheduledMinutes === null || actualMinutes === null) return { minutes: null, ambiguous: false, candidates: [], basis: 'unparsed' };
  const raw = actualMinutes - scheduledMinutes;
  if (Math.abs(raw) <= 720) return { minutes: raw, ambiguous: false, candidates: [raw], basis: 'same-day' };
  // 日付跨ぎの解釈（例: 23:55 予定 → 00:05 実績 = 翌日 10 分遅れ）。同日の長時間遅延と区別できない。
  const rollover = raw > 0 ? raw - 1440 : raw + 1440;
  return { minutes: rollover, ambiguous: true, candidates: [rollover, raw].sort((a, b) => a - b), basis: 'rollover-or-long-delay' };
}

export function calculateFlightDelayMinutes(scheduled, actual) {
  return flightDelayDetail(scheduled, actual).minutes;
}

export function normalizeAirportIata(value) {
  const normalized = String(value || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(normalized) && ['HND', 'NRT', 'IBR'].includes(normalized) ? normalized : null;
}

export function normalizeAirportQuery(name) {
  if (!name) return name;
  return name.replace(/(第[1-3一二三]ターミナル|ターミナル|Terminal|航站楼|空港|Airport|机场)\s*$/i, '').trim();
}

export function odpIdSuffix(id, prefix) {
  if (!id) return null;
  const s = String(id);
  return s.startsWith(prefix) ? s.slice(prefix.length) : s;
}

export function normalizeOdpFlight(f, direction, userLang) {
  const isDep = direction === 'departure';
  const flightNumbers = f['odpt:flightNumber'];
  const flightIata = Array.isArray(flightNumbers) ? flightNumbers[0] : (flightNumbers || null);
  const opId = odpIdSuffix(f['odpt:operator'] || f['odpt:airline'], 'odpt.Operator:');
  const airlineDef = ODPT_AIRLINE_NAMES[opId] || null;
  const statusId = odpIdSuffix(f['odpt:flightStatus'], 'odpt.FlightStatus:');
  const statusDef = statusId ? (ODPT_FLIGHT_STATUS_MAP[statusId] || null) : null;
  // 着目側（到着なら到着側、出発なら出発側）
  const endAirportId = odpIdSuffix(isDep ? f['odpt:departureAirport'] : f['odpt:arrivalAirport'], 'odpt.Airport:');
  const otherAirportId = odpIdSuffix(isDep ? f['odpt:destinationAirport'] : f['odpt:originAirport'], 'odpt.Airport:');
  const terminalId = odpIdSuffix(isDep ? f['odpt:departureAirportTerminal'] : f['odpt:arrivalAirportTerminal'], 'odpt.AirportTerminal:');
  // ターミナル: HND.Terminal3 → 3 / Terminal1 → 1（既存の「羽田空港第Nターミナル」組み立てと整合）
  let terminal = null;
  if (terminalId) {
    const m = String(terminalId).match(/Terminal(\d+)/i);
    terminal = m ? m[1] : null;
  }
  const scheduled = isDep ? f['odpt:scheduledDepartureTime'] : f['odpt:scheduledArrivalTime'];
  const actual = isDep ? f['odpt:actualDepartureTime'] : f['odpt:actualArrivalTime'];
  const estimated = isDep ? f['odpt:estimatedDepartureTime'] : f['odpt:estimatedArrivalTime'];
  // 遅延 = 実績 − 予定（分）。運航日を持たないため日跨ぎと長時間遅延は区別できない（#125）
  const delay = flightDelayDetail(scheduled, actual);
  return {
    flight_iata: flightIata,
    airline: airlineDef ? airlineDef[userLang === 'en' ? 'en' : userLang === 'zh' ? 'zh' : 'ja'] : opId,
    status: statusId,
    status_text: statusDef ? statusDef[userLang === 'en' ? 'en' : userLang === 'zh' ? 'zh' : 'ja'] : statusId,
    terminal,
    gate: isDep ? f['odpt:departureGate'] : f['odpt:arrivalGate'],
    baggage: null, // ODPT 航空データには手荷物受取情報なし
    scheduled_time: scheduled,
    actual_time: actual,
    estimated_time: estimated,
    delay_minutes: delay.minutes,
    delay_minutes_ambiguous: delay.ambiguous || undefined,
    delay_candidates_minutes: delay.ambiguous ? delay.candidates : undefined,
    airport_name: endAirportId,
    airport_iata: endAirportId,
    other_airport_name: otherAirportId,
    other_airport_iata: otherAirportId
  };
}

/**
 * 航空会社コードを ODPT の事業者 ID へ変換する（🔴 v2.58.38 / #124）。
 *
 * 利用者が渡すのは IATA コード（NH / JL）だが、ODPT は `odpt.Operator:ANA` 形式を受ける。
 * 変換せずに連結すると 0 件になり、絞り込みが効いていないように見えていた。
 * ODPT のリアルタイム発着が持つのは ANA・JAL の 2 社のみ（実測）。未対応コードは null を返し、
 * 呼び出し側が「絞り込みを黙って解除しない」判断をする。
 */
export function resolveOdpAirlineOperator(code) {
  if (!code) return null;
  return ODPT_AIRLINE_IATA_MAP[String(code).trim().toUpperCase()] || null;
}

/** ODPT へのクエリを組み立てる（日付は ODPT が受け付けないため送らない。#123） */
export function buildOdpFlightQuery(params, apiKey) {
  const q = { 'acl:consumerKey': apiKey };
  if (params.flight_iata) q['odpt:flightNumber'] = String(params.flight_iata).toUpperCase();
  // #128: 便名と空港が併記された場合は両方をクエリに含め、別空港の便が混入・キャッシュ衝突するのを防ぐ
  if (params.arr_iata) q['odpt:arrivalAirport'] = `odpt.Airport:${params.arr_iata}`;
  else if (params.dep_iata) q['odpt:departureAirport'] = `odpt.Airport:${params.dep_iata}`;
  const operator = resolveOdpAirlineOperator(params.airline_iata);
  if (operator) q['odpt:operator'] = `odpt.Operator:${operator}`;
  return { q, operator };
}

/** #128: 指定された空港・方向（arrival/departure）に一致する便だけを残す防御フィルタ */
export function filterFlightsByAirport(rows, iata, direction = 'arrival') {
  if (!Array.isArray(rows) || !iata) return rows;
  const target = String(iata).toUpperCase();
  const isDep = direction === 'departure';
  return rows.filter((f) => {
    if (!f || typeof f !== 'object') return false;
    if (typeof f['@type'] === 'string' && f['@type'].startsWith('odpt:FlightInformation')) {
      const raw = isDep ? f['odpt:departureAirport'] : f['odpt:arrivalAirport'];
      const code = odpIdSuffix(raw, 'odpt.Airport:');
      return (code || '').toUpperCase() === target;
    }
    const code = isDep ? f.departure?.iata : f.arrival?.iata;
    return String(code || '').toUpperCase() === target;
  });
}

export async function fetchFlightsOdp(params, signal = null) {
  if (!API_KEY) return null;
  const isDep = params.direction === 'departure';
  const type = isDep ? 'odpt:FlightInformationDeparture' : 'odpt:FlightInformationArrival';
  const { q } = buildOdpFlightQuery(params, API_KEY);
  // キャッシュキーに API キー（acl:consumerKey）を含めない
  const keyParams = { ...q };
  delete keyParams['acl:consumerKey'];
  const cacheKey = `${cache.flightData.key}:odp:${type}?${new URLSearchParams(keyParams).toString()}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  if (!odptBreaker.canExecute()) {
    const err = new Error('ODPT API is currently unavailable (circuit breaker OPEN)');
    err.code = 'CIRCUIT_BREAKER_OPEN';
    throw err;
  }
  try {
    // 🔴 v2.58.7: 429（レート制限）は指数バックオフでリトライする。
    const res = await retryOnRateLimit(
      () => axios.get(`${API_BASE_URL}/${type}`, { params: q, timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal }),
      { label: `flight/${type}`, signal }
    );
    const parsed = parseJsonResponse(res.data);
    const data = Array.isArray(parsed) ? parsed : [];
    odptBreaker.onSuccess();
    cache.set(cacheKey, data, cache.flightData.ttl);
    return data;
  } catch (err) {
    if (!(signal?.aborted || err?.name === 'AbortError' || err?.name === 'CanceledError')) {
      odptBreaker.onFailure(err);
    }
    console.warn('ODPT flight error:', redactApiSecrets(err.message));
    throw err;
  }
}

export async function fetchFlights(params, signal = null) {
  if (!FLIGHT_API_KEY) return null;
  const buildQuery = (p, includeKey = true) => {
    const init = includeKey
      ? { access_key: FLIGHT_API_KEY, limit: String(p.limit || 20) }
      : { limit: String(p.limit || 20) };
    const qs = new URLSearchParams(init);
    if (p.flight_iata) qs.set('flight_iata', p.flight_iata);
    if (p.arr_iata) qs.set('arr_iata', p.arr_iata);
    else if (p.dep_iata) qs.set('dep_iata', p.dep_iata);
    if (p.flight_status) qs.set('flight_status', p.flight_status);
    if (p.flight_date) qs.set('flight_date', p.flight_date);
    if (p.airline_iata) qs.set('airline_iata', p.airline_iata);
    return qs.toString();
  };
  const url = `${FLIGHT_API_BASE}/flights?${buildQuery(params, true)}`;
  // キャッシュキーに API キー（access_key）を含めない
  const cacheKey = `${cache.flightData.key}:av:${buildQuery(params, false)}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const hasRestrictedParams = !!(params.flight_status || params.flight_date || params.airline_iata);
  // 🔴 v2.58.38 / #123: 日付を指定したら、返ってきた便がその日付のものだけであることを確認する。
  //   free プランでは flight_date が無視される（当日分が返る）ため、素通しすると別日を指定日として返してしまう。
  const withinDate = (rows) => filterFlightsByDate(rows, params.flight_date);
  const call = async (u) => {
    // 🔴 v2.58.16: キャンセルで HTTP を中断する
    const opts = { timeout: 12000, signal };
    const res = await axios.get(u, { ...opts, headers: DEFAULT_HTTP_HEADERS });
    const parsed = parseJsonResponse(res.data);
    // AviationStack はエラー時 { error: { ... } } を返す（無効キー・パラメータ制限等）
    if (parsed && parsed.error) {
      throw new Error(redactApiSecrets(parsed.error.message || parsed.error.type));
    }
    return parsed && Array.isArray(parsed.data) ? parsed.data : [];
  };
  try {
    const data = withinDate(await call(url));
    cache.set(cacheKey, data, cache.flightData.ttl);
    return data;
  } catch (err) {
    console.warn('AviationStack error:', redactApiSecrets(err.message));
    // 制限パラメータ（flight_status / flight_date / airline_iata）またはプラン制限（HTTP 403等）で
    // 失敗した場合は、必須パラメータ（空港/便名/limit）のみで再試行する。
    if ((params.flight_iata || params.arr_iata || params.dep_iata) && (hasRestrictedParams || err.response)) {
      try {
        const retryParams = { flight_iata: params.flight_iata, arr_iata: params.arr_iata, dep_iata: params.dep_iata, limit: params.limit || 20 };
        let data = withinDate(await call(`${FLIGHT_API_BASE}/flights?${buildQuery(retryParams)}`));
        // 🔴 v2.58.41: 再試行は制限パラメータを外して取得するため、元の条件（航空会社・状況）で再フィルタする。
        //   従来は未フィルタの結果を airline_iata 付きキーへキャッシュし、別航空会社の便を返していた。
        if (params.airline_iata) data = data.filter(f => (f.airline?.iata || '').toUpperCase() === String(params.airline_iata).toUpperCase());
        if (params.flight_status) data = data.filter(f => (f.flight_status || '').toLowerCase() === String(params.flight_status).toLowerCase());
        cache.set(cacheKey, data, cache.flightData.ttl);
        return data;
      } catch (e2) {
        console.warn('AviationStack retry error:', redactApiSecrets(e2.message));
        throw e2;
      }
    }
    throw err;
  }
}

/**
 * 指定日以外の便を落とす（🔴 v2.58.38 / #123）。
 * 日付を持たない応答は「その日の便である」と確認できないため採用しない。
 */
export function filterFlightsByDate(rows, flightDate) {
  if (!Array.isArray(rows)) return [];
  if (!flightDate) return rows;
  return rows.filter((f) => f && String(f.flight_date || '') === String(flightDate));
}

export function normalizeFlight(f, direction, userLang) {
  // ODPT形式（odpt:FlightInformationDeparture / Arrival）: プライマリデータソース
  if (f && f['@type'] && String(f['@type']).startsWith('odpt:FlightInformation')) {
    return normalizeOdpFlight(f, direction, userLang);
  }
  const dep = f.departure || {};
  const arr = f.arrival || {};
  const end = direction === 'departure' ? dep : arr; // 着目側（到着なら到着側、出発なら出発側）
  // AviationStack は end.delay（分）を持つ。無い場合は日付付き時刻から厳密に求める（#125）
  const delay = typeof end.delay === 'number'
    ? { minutes: end.delay, ambiguous: false, candidates: [end.delay] }
    : flightDelayDetail(end.scheduled, end.actual);
  // AviationStack は空港の現地時刻（例: 07:35 JST）を「+00:00」表記で返すため、
  // Date→Asia/Tokyo 変換（+9h）すると時刻がずれる。ISO文字列の時刻部分（HH:MM）をそのまま表示する。
  const fmt = (iso) => (iso && iso.length >= 16) ? iso.slice(11, 16) : (iso || null);
  const statusMap = { scheduled: '予定通り', active: '運航中', landed: '到着済', cancelled: '欠航', diverted: 'ダイバート', incident: 'トラブル' };
  const statusMapEn = { scheduled: 'On schedule', active: 'In flight', landed: 'Landed', cancelled: 'Cancelled', diverted: 'Diverted', incident: 'Incident' };
  const statusMapZh = { scheduled: '准点', active: '飞行中', landed: '已到达', cancelled: '取消', diverted: '备降', incident: '异常' };
  const statusText = userLang === 'en' ? (statusMapEn[f.flight_status] || f.flight_status)
    : userLang === 'zh' ? (statusMapZh[f.flight_status] || f.flight_status)
    : (statusMap[f.flight_status] || f.flight_status);
  // 他端（出発側なら到着空港、到着側なら出発空港）
  const other = direction === 'departure' ? arr : dep;
  return {
    flight_iata: f.flight?.iata || f.flight_iata || null,
    airline: f.airline?.name || null,
    status: f.flight_status,
    status_text: statusText,
    terminal: end.terminal || null,
    gate: end.gate || null,
    baggage: end.baggage || null,
    scheduled_time: fmt(end.scheduled),
    actual_time: fmt(end.actual),
    estimated_time: fmt(end.estimated),
    delay_minutes: delay.minutes,
    delay_minutes_ambiguous: delay.ambiguous || undefined,
    delay_candidates_minutes: delay.ambiguous ? delay.candidates : undefined,
    airport_name: end.airport || null,
    airport_iata: end.iata || null,
    other_airport_name: other.airport || null,
    other_airport_iata: other.iata || null
  };
}

export async function searchFlight(args, ctx = {}) {
  const signal = ctx?.signal || null;
  const airportRaw = args?.airport || args?.airport_name || '';
  const flightNumber = args?.flight_number || args?.flight_iata || '';
  const direction = (args?.direction === 'departure') ? 'departure' : 'arrival';
  const flightDate = args?.flight_date || null;
  const airlineIata = args?.airline || null;
  const destination = args?.destination || null; // 到着時の連携先（例: 東京駅）
  // IATA 3文字コード（HND/NRT）や便名単体（NH001）だけで英語扱いせず、destination 等の自然文を優先する
  const isIataOnly = /^[A-Za-z]{3}$/.test(String(airportRaw).trim());
  const detectedFromAirport = airportRaw && !isIataOnly ? detectLanguage(airportRaw) : null;
  const detectedFromDest = destination ? detectLanguage(destination) : null;
  const userLang = resolveLang(args)
    || (detectedFromDest && detectedFromDest !== 'ja' ? detectedFromDest : null)
    || detectedFromAirport
    || (detectedFromDest || null)
    || (airportRaw ? detectLanguage(airportRaw) : null)
    || (flightNumber ? detectLanguage(flightNumber) : null)
    || 'ja';
  if (isAbortError(null, signal)) return cancelledResponse(userLang);
  const parsedTest = parseTestMode({ from: airportRaw, to: destination || '', '-test': args['-test'], test: args.test, test_mode: args.test_mode });
  const airportClean = (parsedTest.from ?? airportRaw).trim();
  const testAdv = buildTestAdvice(parsedTest.simulatedFailure, userLang);

  const label = (ja, en, zh) => userLang === 'en' ? en : userLang === 'zh' ? zh : ja;

  try {
    // 🔴 #95: 地震・津波などの災害系（disaster）の -test は空港アクセス経路・フライト情報を
    // 提示せず、地上交通と同様に安全確保を優先する。
    // （従来は search_flight だけ地震シミュレーションを無視して通常応答を返していた。
    //   さらに #96 で津波も含む disaster 系（type:'disaster'）全般を対象に拡張。
    //   羽田空港は埋立地で津波リスクが高く、警報時にフライト一覧を返すのは誤解を招くため）
    // #156: 複合災害でも優先順位（津波＞地震＞台風）に従い最優先災害を返す
    const flightHazard = testAdv.primaryDisasterHazard;
    if (flightHazard === 'tsunami' || flightHazard === 'earthquake') {
      return await buildEarthquakeSafetyResponse('ground', userLang, {
        from: airportClean || airportRaw,
        to: destination || '',
        hazardType: flightHazard,
        simulated_failure_type: parsedTest.simulatedFailure,
        ...(testAdv.compoundHazards.length > 1 ? { compound_hazards: testAdv.compoundHazards } : {}),
      });
    }
    // 入力検証: 空港名または便名のいずれか必須
    if (!airportClean && !flightNumber) {
      return jsonResponse(buildErrorResponse('INVALID_INPUT',
        label('空港名または便名を指定してください。', 'Specify an airport name or flight number.', '请指定机场名或航班号。'),
        { userLang }));
    }
    // 空港 IATA を解決（両モードで共有・-test 分離後の空港名を使用）
    const airportQuery = normalizeAirportQuery(airportClean);
    const iata = AIRPORT_IATA[airportQuery] || normalizeAirportIata(airportQuery);
    if (airportClean && !iata && !flightNumber) {
      return jsonResponse(buildErrorResponse('INVALID_INPUT',
        label('対応していない空港コードまたは空港名です。', 'Unsupported airport code or airport name.', '不支持的机场代码或机场名称。'),
        { userLang }));
    }
    if (!validateFlightDate(flightDate)) {
      return jsonResponse(buildErrorResponse('INVALID_INPUT',
        label('flight_date は YYYY-MM-DD 形式で指定してください。', 'flight_date must use YYYY-MM-DD format.', 'flight_date 必须使用 YYYY-MM-DD 格式。'),
        { userLang }));
    }
    // 到着時の留意メモ（天候連動・3か国語）
    // -test 障害シミュレーション指定時は障害アドバイスを優先
    let aiAdvice = testAdv.aiAdvice || null;
    const weatherArea = iata ? (AIRPORT_WEATHER_AREA[iata] || '130000') : '130000';
    if (!aiAdvice) {
      try {
        const wa = await getWeatherAdvice(userLang, weatherArea, null, { signal });
        aiAdvice = wa.advice || null;
      } catch (e) {
        if (isAbortError(e, signal)) throw e;
        aiAdvice = null;
      }
    }
    // フライト取得（プライマリ: ODPT / フォールバック: AviationStack）
    // ODPT（ANA/JAL リアルタイム発着・基本ライセンス）を優先し、取得できない場合のみ
    // AviationStack（FLIGHT_API_KEY 設定時）にフォールバックする。
    // 🔴 v2.58.38 / #123: ODPT は「いま運航中の便」だけで運航日の指定を受け付けない。
    //   そのため当日分だけ ODPT を引き、別日の指定は AviationStack（日付指定可）に回す。
    const jstToday = getJstDateStr();
    const requestedDate = flightDate || jstToday;
    const dateIsToday = requestedDate === jstToday;
    const odpAirline = resolveOdpAirlineOperator(airlineIata);
    const odpCoversAirline = !airlineIata || !!odpAirline;
    const fetchOdp = ctx?._flightsOdp || fetchFlightsOdp;
    const fetchAviation = ctx?._flightsAviation || fetchFlights;
    const odpAvailable = !!API_KEY || !!ctx?._flightsOdp;
    let flights = null;
    let flightApiError = null;
    let dataSource = null;
    const flightParams = { limit: 20, direction };
    if (flightNumber) flightParams.flight_iata = flightNumber.toUpperCase();
    // #128: 便名と空港を併記したときは空港条件も保持する
    if (iata) flightParams[direction === 'arrival' ? 'arr_iata' : 'dep_iata'] = iata;
    if (!flightParams.flight_iata && !flightParams.arr_iata && !flightParams.dep_iata) {
      return jsonResponse(buildErrorResponse('INVALID_INPUT',
        label('空港名または便名を指定してください。', 'Specify an airport name or flight number.', '请指定机场名或航班号。'),
        { userLang }));
    }
    if (flightDate) flightParams.flight_date = flightDate;
    if (airlineIata) flightParams.airline_iata = airlineIata.toUpperCase();
    // ODPT を先に試す（当日分のみ・航空会社が ODPT の対象内のときだけ）
    if (odpAvailable && dateIsToday && odpCoversAirline) {
      try {
        flights = await fetchOdp(flightParams, signal);
        if (iata && Array.isArray(flights)) flights = filterFlightsByAirport(flights, iata, direction);
        if (flights && flights.length) dataSource = 'odpt';
      } catch (error) {
        if (signal?.aborted) throw error; // キャンセルは API エラー扱いせず外へ抜ける
        flightApiError = error;
      }
    }
    // ODPT で取得できない場合のみ AviationStack にフォールバック（テスト注入フック ctx._flightsAviation も許可）
    if ((!flights || flights.length === 0) && (FLIGHT_API_KEY || ctx?._flightsAviation)) {
      try {
        flights = await fetchAviation(flightParams, signal);
        // フォールバックの AviationStack が正常応答した場合は前段 ODPT のエラーをクリアする
        flightApiError = null;
        if (iata && Array.isArray(flights)) flights = filterFlightsByAirport(flights, iata, direction);
        if (flights && flights.length) dataSource = 'aviationstack';
      } catch (error) {
        if (signal?.aborted) throw error; // キャンセルは API エラー扱いせず外へ抜ける
        flightApiError = error;
      }
    }

    // 指定日・航空会社をどう扱ったかを明示する（該当しないときは 1 行も出さない）
    const flightNotices = [];
    if (!dateIsToday) {
      flightNotices.push(FLIGHT_API_KEY
        ? label(
          `指定日 ${requestedDate} の便を AviationStack の日付指定で検索しました（ODPT のリアルタイム発着は当日分のみ）。`,
          `Flights for ${requestedDate} were queried from AviationStack by date (ODPT realtime data covers the current day only).`,
          `${requestedDate} 的航班通过 AviationStack 按日期查询（ODPT 实时数据仅覆盖当日）。`)
        : label(
          `指定日 ${requestedDate} の便は取得できません。ODPT のリアルタイム発着は当日分のみで、FLIGHT_API_KEY 未設定のため別日のデータソースがありません（当日の便をこの日付の結果として返すことはしません）。`,
          `Flights for ${requestedDate} are unavailable: ODPT realtime data covers the current day only and FLIGHT_API_KEY is not set (current-day flights are not returned as that date).`,
          `无法获取 ${requestedDate} 的航班：ODPT 实时数据仅覆盖当日，且未配置 FLIGHT_API_KEY（不会把当日航班作为该日期结果返回）。`));
    }
    if (airlineIata && !odpCoversAirline) {
      flightNotices.push(FLIGHT_API_KEY
        ? label(
          `ODPT のリアルタイム発着は ANA(NH)・JAL(JL) のみです。${flightParams.airline_iata} は AviationStack で検索しました。`,
          `ODPT realtime data covers ANA (NH) and JAL (JL) only; ${flightParams.airline_iata} was queried from AviationStack.`,
          `ODPT 实时数据仅覆盖 ANA(NH) 与 JAL(JL)；${flightParams.airline_iata} 已通过 AviationStack 查询。`)
        : label(
          `ODPT のリアルタイム発着は ANA(NH)・JAL(JL) のみのため、${flightParams.airline_iata} の便は取得できません。`,
          `ODPT realtime data covers ANA (NH) and JAL (JL) only, so ${flightParams.airline_iata} flights are unavailable.`,
          `ODPT 实时数据仅覆盖 ANA(NH) 与 JAL(JL)，无法获取 ${flightParams.airline_iata} 的航班。`));
    }
    if (flightNotices.length) aiAdvice = [aiAdvice, ...flightNotices].filter(Boolean).join('\n\n');
    // 返した便がどの日付・どのデータソースのものか（ODPT は当日分のみ）
    const appliedDate = dataSource === 'odpt' ? jstToday : (dataSource === 'aviationstack' ? requestedDate : null);

    // API障害と、APIが正常に空結果を返した場合を区別する。
    if ((!flights || flights.length === 0) && flightApiError && (API_KEY || FLIGHT_API_KEY)) {
      // handleApiError は jsonResponse（isError:true 付き）を返す。二重ラップを避けるため
      // ここで再度 jsonResponse で包まない（#101）。包むと isError が失われる。
      return handleApiError(flightApiError, { userLang, api: 'flight' });
    }

    // キーなし / データなし → graceful degradation: 空港アクセス経路のみ
    if (!flights || flights.length === 0) {
      const stationName = iata ? (IATA_TO_TERMINAL_STATION[iata] || airportRaw) : airportRaw;
      const accessRoutes = [];
      // destination 指定時はそれのみ、なければ到着時は主要アクセス駅を複数表示
      const destList = destination ? [destination]
        : (direction === 'arrival' && iata && DEFAULT_ACCESS_DESTINATIONS[iata]) ? DEFAULT_ACCESS_DESTINATIONS[iata]
        : [];
      for (const dest of destList) {
        const rr = computeRoutes(stationName, dest);
        if (rr && rr.routes) {
          const route = rr.routes[0];
          accessRoutes.push({
            from: getDisplayStationName(stationName, userLang), to: getDisplayStationName(dest, userLang),
            transfers: route.summary.transfers,
            estimated_minutes: route.summary.estimated_minutes,
            main_line: getDisplayLineName(route.summary.main_line, userLang),
            segments: route.segments.map(s => s.walk ? {
              // 近接異名駅（連絡駅）間の徒歩連絡セグメント
              line: userLang === 'en' ? '🚶 Walk transfer' : userLang === 'zh' ? '🚶 步行换乘' : '🚶 徒歩連絡',
              from: getDisplayStationName(s.from, userLang),
              to: getDisplayStationName(s.to, userLang),
              stops: s.stops,
              walk_minutes: s.minutes
            } : {
              line: getDisplayLineName(s.line, userLang),
              from: getDisplayStationName(s.from, userLang),
              to: getDisplayStationName(s.to, userLang),
              stops: s.stops
            })
          });
        }
      }
      // 便名のみ指定で空港が特定できない場合の案内
      const isFlightNumberOnly = !airportRaw && !!flightNumber;
      const flightApiOn = !!(API_KEY || FLIGHT_API_KEY);
      const note = isFlightNumberOnly
        ? (flightApiOn
          ? label('指定された便は当日のデータに見つかりませんでした（JAL/ANA のリアルタイムデータは当日分のみ取得可能です）。',
                  'No flights found for the specified flight number (JAL/ANA realtime data covers current-day flights only).',
                  '未找到指定航班（JAL/ANA 实时数据仅支持当日航班）。')
          : label('便名検索には API キーの設定が必要です（到着空港を特定できません）。',
                  'Flight number search requires an API key (cannot determine arrival airport).',
                  '按航班号查询需要配置 API 密钥（无法确定到达机场）。'))
        : (flightApiOn
          ? label('フライトが見つかりませんでした。', 'No flights found.', '未找到航班。')
          : label('フライト時刻は設定されていません（APIキー未設定）。空港へのアクセス経路のみ表示します。',
                  'Flight times are unavailable (API key not set). Showing airport access route only.',
                  '航班时刻未设置（未配置API密钥）。仅显示机场接驳路线。'));
      return jsonResponse({
        status: 'SUCCESS',
        mode: 'graceful_degradation',
        detected_language: userLang,
        message: flightNotices.length ? flightNotices.join(' ') : note,
        // 🔴 v2.58.41: 便名のみ指定時の airport 表示を応答言語に合わせる（従来は日本語固定だった）。
        airport: isFlightNumberOnly ? (userLang === 'en' ? `Flight: ${flightNumber}` : userLang === 'zh' ? `航班: ${flightNumber}` : `便名: ${flightNumber}`) : (airportRaw || flightNumber),
        direction,
        ai_transit_advice: aiAdvice,
        access_route: accessRoutes.length === 1 ? accessRoutes[0] : null,
        access_routes: accessRoutes.length > 1 ? accessRoutes : undefined,
        flight_api_configured: !!(API_KEY || FLIGHT_API_KEY),
        flight_date_requested: flightDate || null,
        flight_date_applied: appliedDate,
        data_source: dataSource,
        test_mode: testAdv.testMode,
        simulated_failure_type: testAdv.failureType || undefined
      });
    }

    // 正規化
    const normalized = flights.map(f => normalizeFlight(f, direction, userLang)).filter(Boolean);

    // 到着時の連携: 最も関連性の高いフライト（最初の1件）から空港→目的地ルート
    const accessRoutes = [];
    if (direction === 'arrival' && normalized.length > 0) {
      const top = normalized[0];
      const stationName = top.terminal
        ? (top.airport_iata === 'HND' ? `羽田空港第${top.terminal}ターミナル` : top.airport_iata === 'NRT' ? (top.terminal === '1' ? '成田空港' : '空港第2ビル') : (IATA_TO_TERMINAL_STATION[top.airport_iata] || top.airport_name))
        : (IATA_TO_TERMINAL_STATION[top.airport_iata] || top.airport_name);
      const destList = destination ? [destination]
        : (top.airport_iata && DEFAULT_ACCESS_DESTINATIONS[top.airport_iata]) ? DEFAULT_ACCESS_DESTINATIONS[top.airport_iata]
        : [];
      for (const dest of destList) {
        const rr = computeRoutes(stationName, dest);
        if (rr && rr.routes) {
          const route = rr.routes[0];
          accessRoutes.push({
            from: getDisplayStationName(stationName, userLang), to: getDisplayStationName(dest, userLang),
            transfers: route.summary.transfers,
            estimated_minutes: route.summary.estimated_minutes,
            main_line: getDisplayLineName(route.summary.main_line, userLang),
            segments: route.segments.map(s => s.walk ? {
              line: userLang === 'en' ? '🚶 Walk transfer' : userLang === 'zh' ? '🚶 步行换乘' : '🚶 徒歩連絡',
              from: getDisplayStationName(s.from, userLang),
              to: getDisplayStationName(s.to, userLang),
              stops: s.stops,
              walk_minutes: s.minutes
            } : {
              line: getDisplayLineName(s.line, userLang),
              from: getDisplayStationName(s.from, userLang),
              to: getDisplayStationName(s.to, userLang),
              stops: s.stops
            })
          });
        }
      }
    }

    return jsonResponse({
      status: 'SUCCESS',
      mode: 'flight_info',
      detected_language: userLang,
      airport: airportRaw || flightNumber,
      direction,
      ai_transit_advice: aiAdvice,
      flight_count: normalized.length,
      flights: normalized.slice(0, 20),
      access_route: accessRoutes.length === 1 ? accessRoutes[0] : null,
      access_routes: accessRoutes.length > 1 ? accessRoutes : undefined,
      flight_api_configured: !!(API_KEY || FLIGHT_API_KEY),
      flight_date_requested: flightDate || null,
      flight_date_applied: appliedDate,
      data_source: dataSource,
      test_mode: testAdv.testMode,
      simulated_failure_type: testAdv.failureType || undefined
    });
  } catch (error) {
    // 🔴 v2.58.16: キャンセル（AbortSignal）で中断された場合は API エラーにせず CANCELLED を返す
    if (isAbortError(error, signal)) {
      return cancelledResponse(userLang);
    }
    return handleApiError(error, { userLang });
  }
}
