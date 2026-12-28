/**
 * 時刻表ハンドラ（モノリス分割 Phase 4b-4）
 * 依存: config / data/misc / data/railway-lines / lib / advice
 */
import { cache, odptBreaker, API_BASE_URL, API_KEY, retryOnRateLimit, DEFAULT_HTTP_HEADERS } from '../config.mjs';
import { OPERATOR_MAP } from '../data/misc.mjs';
import { RAILWAY_NAME_MAP, ODPT_RAILWAY_NAME_MAP } from '../data/station-names.mjs';
import { RAILWAY_LINES } from '../data/railway-lines.mjs';
import { getParams, jsonResponse, buildErrorResponse, handleApiError, isInternalError, parseJsonResponse } from '../lib/common.mjs';
import { normalizeOvernightTime, timeToSortMinutes, getJstDateStr, getJstDay, validateFlightDate } from '../lib/time.mjs';
import { resolveLang, detectLanguage, getDisplayStationName, getDisplayLineName, translateTrainInfoDetail } from '../lib/lang.mjs';
import { normalizeStationName, getStationRomanToJa } from './search-route.mjs';
import { getToeiGtfsStationTimetable } from '../lib/toei-gtfs-timetable.mjs';
import { parseTestMode, buildTestAdvice, getTransitAdvice, detectFailureType } from '../advice/transit-advice.mjs';
import { isEarthquakeSimulation, buildEarthquakeSafetyResponse } from '../advice/earthquake.mjs';
import axios from 'axios';

export function resolveTimetableCalendar(arg, dateStr) {
  if (arg) {
    const a = String(arg).toLowerCase();
    if (a.includes('week') || a.includes('平日') || a === 'wd') return 'Weekday';
    if (a.includes('saturday') || a.includes('holiday') || a.includes('土') || a.includes('休') || a === 'sh') return 'SaturdayHoliday';
  }
  // 🔴 v2.50.1: 曜日は JST 基準で判定する（従来は new Date().getDay() のローカル/環境依存）。
  // dateStr（YYYY-MM-DD）指定時はその日付の曜日、未指定時は JST の今日。
  const day = (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr))
    ? new Date(`${dateStr}T12:00:00Z`).getUTCDay()
    : getJstDay();
  return (day === 0 || day === 6) ? 'SaturdayHoliday' : 'Weekday';
}

export function stationIdTail(stationId) {
  if (!stationId) return '';
  return String(stationId).split('.').pop() || '';
}

// #131: ODPT_RAILWAY_NAME_MAP（出力時の日本語表示名・英中表示名・ODPT ID）から
// railway フィルタ入力を安全に ODPT 路線 ID 集合へ解決する逆引き索引。
const EXACT_RAILWAY_INDEX = (() => {
  const idx = new Map();
  const add = (key, shortId) => {
    const k = String(key || '').trim().toLowerCase();
    if (!k) return;
    if (!idx.has(k)) idx.set(k, new Set());
    idx.get(k).add(shortId);
  };
  for (const [shortId, jaName] of Object.entries(ODPT_RAILWAY_NAME_MAP)) {
    add(shortId, shortId);
    add(`odpt.Railway:${shortId}`, shortId);
    const tail = shortId.split('.').pop();
    if (tail) add(tail, shortId);
    add(jaName, shortId);
    const jaNoLine = jaName.replace(/線$/, '');
    if (jaNoLine !== jaName) add(jaNoLine, shortId);
    const enName = getDisplayLineName(jaName, 'en');
    if (enName) add(enName, shortId);
    const zhName = getDisplayLineName(jaName, 'zh');
    if (zhName) add(zhName, shortId);
  }
  return idx;
})();

/**
 * #131: railway フィルタ文字列を、対象路線一覧（allRailways）のうち該当する ODPT 路線 ID 配列に絞る。
 * - 出力時の正式名（例: 「横浜市営地下鉄ブルーライン」「丸ノ内線支線」）、英中表示名、別名（「メトロ銀座線」「G線」）をすべて解決する。
 * - 支線（MarunouchiBranch / 丸ノ内線支線）を指定したときに本線（Marunouchi）が混ざらないよう完全一致を優先し、逆包含判定は行わない。
 */
export function matchTimetableRailwayIds(railwayFilter, allRailways) {
  const raw = String(railwayFilter || '').trim();
  if (!raw || !Array.isArray(allRailways) || !allRailways.length) return [];

  const lookupMap = (s) => {
    if (!s) return null;
    if (RAILWAY_NAME_MAP[s]) return RAILWAY_NAME_MAP[s];
    const noLine = s.replace(/[線线]$/, '');
    if (noLine !== s && RAILWAY_NAME_MAP[noLine]) return RAILWAY_NAME_MAP[noLine];
    return null;
  };

  // 最大2段の別名解決（例: 'G線' → '東京メトロ銀座線' → 'ginza'）
  const m1 = lookupMap(raw);
  const m2 = m1 ? lookupMap(m1) : null;
  const rawNoLine = raw.replace(/[線线]$/, '');
  const candidates = [...new Set([raw, rawNoLine, m1, m1?.replace(/[線线]$/, ''), m2].filter(Boolean))];

  // 1) 出力辞書（日・英・中・ODPT ID・末尾キー）との完全一致を最優先
  for (const cand of candidates) {
    const shortIds = EXACT_RAILWAY_INDEX.get(cand.toLowerCase());
    if (shortIds && shortIds.size) {
      const matched = allRailways.filter(id => shortIds.has(String(id).replace(/^odpt\.Railway:/, '')));
      if (matched.length) return matched;
    }
  }

  // 2) ODPT_RAILWAY_NAME_MAP 未登録路線の shortId / 末尾キー完全一致
  for (const cand of candidates) {
    const cl = cand.toLowerCase();
    const matched = allRailways.filter((id) => {
      const shortId = String(id).replace(/^odpt\.Railway:/, '').toLowerCase();
      const tail = shortId.split('.').pop() || shortId;
      return shortId === cl || tail === cl || String(id).toLowerCase() === cl;
    });
    if (matched.length) return matched;
  }

  // 3) フォールバック: 順方向の部分一致のみ（逆包含 key.includes(rKey) は支線→本線誤爆の原因になるため禁止）
  for (const cand of candidates) {
    const cl = cand.toLowerCase();
    if (cl.length < 2) continue;
    const matched = allRailways.filter((id) => {
      const shortId = String(id).replace(/^odpt\.Railway:/, '');
      const tail = (shortId.split('.').pop() || shortId).toLowerCase();
      const jaName = ODPT_RAILWAY_NAME_MAP[shortId] || '';
      return tail.includes(cl) || (jaName && jaName.toLowerCase().includes(cl));
    });
    if (matched.length) return matched;
  }

  return [];
}

// 🔴 v2.50.1: 駅ID（ローマ字末尾）と日本語駅名の「完全一致」判定。
// 従来は tail.startsWith / jaName.includes を使っていたため、
// 「上野」クエリに上野広小路・上野御徒町（上野駅を通らない列車）が混入し、
// マッチ件数が異常に膨らんでいた（実測1628件。接頭辞衝突ペアは路線図内に132組）。
// 曖昧さを排除し、完全一致のみをマッチとする。
export function stationIdMatchesStation(tailLower, stationName, romanToJa = {}) {
  const stationLower = String(stationName || '').toLowerCase();
  const tail = String(tailLower || '').toLowerCase();
  if (!tail || !stationLower) return false;
  // ローマ字ID末尾との完全一致（例: ueno === ueno）
  if (tail === stationLower) return true;
  // ローマ字 → 日本語名変換後の完全一致（例: uenohirokoji → 上野広小路 ≠ 上野）
  const jaName = romanToJa[tail];
  if (jaName && String(jaName).toLowerCase() === stationLower) return true;
  return false;
}

// レコードが指定駅を経由するか（origin/destination/途中駅の発着いずれかに完全一致）。
export function stationRecordMatches(record, stationName, romanToJa = {}) {
  const ids = [];
  for (const key of ['odpt:originStation', 'odpt:destinationStation']) {
    const v = record?.[key];
    if (Array.isArray(v)) ids.push(...v);
    else if (v) ids.push(v);
  }
  for (const obj of (record?.['odpt:trainTimetableObject'] || [])) {
    if (obj['odpt:departureStation']) ids.push(obj['odpt:departureStation']);
    if (obj['odpt:arrivalStation']) ids.push(obj['odpt:arrivalStation']);
  }
  return ids.some(id => stationIdMatchesStation(stationIdTail(id), stationName, romanToJa));
}

export const TIMETABLE_OPERATORS = ['TokyoMetro', 'Toei', 'YokohamaMunicipal', 'TWR', 'MIR', 'TamaMonorail'];

export async function getTimetableRailways(signal = null) {
  // 🔴 #94: モジュール変数の無期限保持をやめ、cache（TTL付き）に一本化。
  // 障害中に取得した古い路線リストを復旧後も返し続ける問題を防ぐ。
  const cacheKey = `${cache.trainTimetable.key}:railways`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  try {
    // 🔴 v2.58.16: キャンセル（AbortSignal）で HTTP 自体を中断する
    const res = await retryOnRateLimit(
      () => axios.get(`${API_BASE_URL}/odpt:Railway`, { params: getParams(), timeout: 20000, headers: DEFAULT_HTTP_HEADERS, signal }),
      { label: 'timetable/odpt:Railway', signal }
    );
    const parsed = parseJsonResponse(res.data);
    const lines = (Array.isArray(parsed) ? parsed : [])
      .filter(r => {
        const op = r['odpt:operator'] || '';
        return TIMETABLE_OPERATORS.some(o => op.endsWith(`.${o}`) || op.endsWith(`:${o}`));
      })
      .map(r => r['owl:sameAs'] || r['@id'])
      .filter(Boolean);
    if (lines.length > 0) {
      cache.set(cacheKey, lines, cache.trainTimetable.ttl);
      odptBreaker.onSuccess();
    }
    return lines;
  } catch (error) {
    // 🔴 #95: 二重カウント防止 — このヘルパーでは onFailure を呼ばず、getTimetable の
    // 単一の catch（L291）でブレーカーに通知する。呼び出し元が失敗を1回だけ数えられるようにする。
    throw error;
  }
}

export async function getTimetable(args, ctx = {}) {
  const signal = ctx?.signal || null;
  const rawStation = args.station_name || '';
  const stationName = normalizeStationName(rawStation);
  const railwayFilter = args.railway || null;
  // #82: calendar（Weekday / SaturdayHoliday）引数と検索日（YYYY-MM-DD）を追加。
  // 未指定時は当日の曜日で自動判定。
  const calendarArg = args.calendar || null;
  const userLang = resolveLang(args) || detectLanguage(rawStation) || 'ja';
  if (!rawStation || !String(rawStation).trim()) {
    const msg = userLang === 'en' ? 'Please specify a station name.' : userLang === 'zh' ? '请指定车站名称。' : '駅名を指定してください。';
    return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang }));
  }
  // #133: date 指定時は外部通信より前に実在する日付（YYYY-MM-DD）かを検証する
  const rawDate = args.date !== undefined && args.date !== null ? String(args.date).trim() : '';
  if (rawDate && !validateFlightDate(rawDate)) {
    const msg = userLang === 'en'
      ? `Invalid date "${rawDate}". Please specify an existing calendar date in YYYY-MM-DD format.`
      : userLang === 'zh'
        ? `无效日期「${rawDate}」。请使用 YYYY-MM-DD 格式指定实际存在的日期。`
        : `無効な日付です（${rawDate}）。実在する日付を YYYY-MM-DD 形式で指定してください。`;
    return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang, date: rawDate }));
  }
  const serviceDate = rawDate || null;
  const targetCalendar = resolveTimetableCalendar(calendarArg, serviceDate || undefined);
  if (!odptBreaker.canExecute()) return jsonResponse(buildErrorResponse('CIRCUIT_BREAKER_OPEN', 'ODPT API利用不可。', { userLang }));
  // 🔴 v2.58.40: ここで HALF-OPEN 探査枠を取得済み。通信せずに終わる早期 return やキャンセルでは枠を解放する。
  const releaseIfNoFetch = () => odptBreaker.releaseHalfOpenProbe();
  let fetchedUpstream = false;
  try {
    // #83: 路線単位 × calendar 別に分割取得してマージする。
    // 無フィルタの路線単位取得は ODPT の1000件上限に達する路線があり（例: 銀座線）、
    // 平日・土休日を跨いだ切り捨てが発生していた。calendar を指定すると
    // Weekday 658 + SaturdayHoliday 560 = 1,218件のように上限を回避して全件取得できる。
    // キャッシュはマージ結果で保持（キーに calendar 非依存の全件マージを入れる）。
    // 🔴 v2.58.11: railway フィルタを「取得」にも効かせる。従来は全 21 路線 × 2 calendar
    //   = 42 本を無条件に取得しており（実測 45req / 57.8MB / 2.5s）、JR を指定しても
    //   55MB を捨てて NO_DATA を返していた。ODPT 対象外の路線名なら取得せず即 NO_DATA。
    let fetchRailways = null;
    let matchedRailwayIdSet = null;
    if (railwayFilter) {
      const allRailways = await getTimetableRailways(signal);
      fetchRailways = matchTimetableRailwayIds(railwayFilter, allRailways);
      matchedRailwayIdSet = new Set(fetchRailways);
      if (!fetchRailways.length) {
        const coverage0 = userLang === 'en'
          ? ' (ODPT train timetables cover Tokyo Metro, Toei, Yokohama City, TWR, MIR and Tama Monorail only; JR and most private railways are not covered.)'
          : userLang === 'zh'
            ? '（ODPT 时刻表仅覆盖东京地铁、都营、横滨市营、TWR、MIR 及多摩单轨电车；JR 及大部分私铁不在覆盖范围内。）'
            : '（ODPTの時刻表は東京メトロ・都営・横浜市営・TWR・MIR・多摩モノレールのみ。JR及び大部分の私鉄は対象外です。）';
        const msg0 = userLang === 'en'
          ? `No timetable data for railway "${railwayFilter}" at ${getDisplayStationName(stationName, userLang)} (${targetCalendar}).${coverage0}`
          : userLang === 'zh'
            ? `在${getDisplayStationName(stationName, userLang)}未找到路线「${railwayFilter}」的时程表（${targetCalendar}）。${coverage0}`
            : `${getDisplayStationName(stationName, userLang)}の「${railwayFilter}」の時刻表はODPTの対象外です（${targetCalendar}）。${coverage0}`;
        releaseIfNoFetch();
        return jsonResponse({ status: 'NO_DATA', detected_language: userLang, station: getDisplayStationName(stationName, userLang), railway: getDisplayLineName(railwayFilter, userLang), calendar: targetCalendar, total: 0, message: msg0, data_source: 'ODPT TrainTimetable (not covered)', fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}` });
      }
    }
    // 絞り込んだ取得結果は全量マージのキャッシュと混ぜない（不完全なスナップショットで
    // 全量キャッシュを汚さないため、フィルタ解決済み路線ID集合ベースのキーにする）。
    const mergedKey = fetchRailways
      ? `${cache.trainTimetable.key}:merged:${fetchRailways.slice().sort().join(',')}`
      : `${cache.trainTimetable.key}:merged`;
    const cached = cache.get(mergedKey);
    let allTimetables;
    let truncated = false;
    let partial = false;
    let missingSources = 0;
    if (cached && !cached.truncated) { allTimetables = cached.merged; truncated = false; releaseIfNoFetch(); }
    else {
      const railways = fetchRailways || await getTimetableRailways(signal);
      // 各路線 × 2 calendar を取得（1000件上限回避のため calendar を明示指定）。
      // 🔴 v2.58.11: 従来は Promise.allSettled の無制限並列でセマフォもリトライも迂回していた。
      //   retryOnRateLimit 配下（同時 3・最小間隔 120ms・総予算 20 秒）に置く。
      const responses = await Promise.allSettled(railways.flatMap(rw =>
        ['odpt.Calendar:Weekday', 'odpt.Calendar:SaturdayHoliday'].map(cal =>
          retryOnRateLimit(() => axios.get(`${API_BASE_URL}/odpt:TrainTimetable`, { params: getParams(null, { 'odpt:railway': rw, 'odpt:calendar': cal }), timeout: 20000, headers: DEFAULT_HTTP_HEADERS, signal }), { label: `odpt:TrainTimetable ${String(rw).split(/[.:]/).pop()}`, signal })
        )
      ));
      const fulfilled = responses.filter(r => r.status === 'fulfilled' && Array.isArray(parseJsonResponse(r.value.data)));
      // 🔴 全路線の取得に失敗した場合は成功扱いにせず、空データもキャッシュしない
      //（空の時刻表を1時間キャッシュすると、障害復旧後もNO_DATAを返し続けるため）。
      if (railways.length > 0 && fulfilled.length === 0) {
        const firstRejected = responses.find(r => r.status === 'rejected');
        throw (firstRejected?.reason || new Error('All ODPT train timetable requests failed'));
      }
      // 🔴 #83: 1000件ちょうど（または超過）のレスポンスは切り捨ての可能性があるため
      // truncated フラグを立て、完全なデータとして SUCCESS を返さない。
      const fulfilledArrays = fulfilled.map(r => parseJsonResponse(r.value.data));
      truncated = fulfilledArrays.some(arr => arr.length >= 1000);
      // 🔴 v2.58.11: 一部でも落ちた取得結果は「部分スナップショット」。従来は
      //   fulfilled.length === 0 のときしか捨てていなかったため、25% 欠けたデータが
      //   1 時間「正常」として返り続けた（実測: 8 件中 2 件 429 でも 2 回目は 0 req）。
      missingSources = responses.length - fulfilledArrays.length;
      partial = missingSources > 0;
      allTimetables = fulfilledArrays.flat();
      fetchedUpstream = true;
      odptBreaker.onSuccess();
      if (!truncated && !partial) cache.set(mergedKey, { merged: allTimetables, truncated }, cache.trainTimetable.ttl);
    }

    // ローマ字駅ID → 日本語駅名 の逆引き（駅フィルタ用）
    const romanToJa = await getStationRomanToJa();

    // レコードが指定駅を通るか判定（純関数 stationRecordMatches 参照）。
    // 日本語駅名とローマ字IDの両対応（例: 新宿 ⇔ ...Shinjuku）
    const recordMatchesStation = (t) => stationRecordMatches(t, stationName, romanToJa);

    // #82: 対象 calendar のみに絞り込む（平日検索に土休日列車を混入させない）
    const matched = allTimetables.filter(t => {
      // odpt:calendar は "odpt.Calendar:Weekday" 形式（. と : の両方で区切る）
      const cal = t['odpt:calendar'] || '';
      const calTail = cal.split(/[.:]/).pop() || cal;
      return recordMatchesStation(t) && calTail === targetCalendar;
    });

    // #82: 方面（odpt:railDirection）ごとにグループ化し、各グループ内を
    // 指定駅での出発時刻（24時超は翌日扱い）で昇順ソートしてから表示する。
    // 列車レコードは全駅の trainTimetableObject を持つため、行のソートキーは
    // extractTimes で得た最初の departure 時刻を使う。
    const firstDepartureMinutes = (t) => {
      for (const obj of (t['odpt:trainTimetableObject'] || [])) {
        const depId = obj['odpt:departureStation'] || '';
        const depTail = stationIdTail(depId).toLowerCase();
        const atDep = depTail && stationIdMatchesStation(depTail, stationName, romanToJa);
        if (atDep && obj['odpt:departureTime']) {
          const sm = timeToSortMinutes(obj['odpt:departureTime']);
          if (sm) return sm.minutes;
        }
      }
      return Number.MAX_SAFE_INTEGER;
    };
    const directionKey = (t) => {
      const d = t['odpt:railDirection'] || '';
      return (d.split(/[.:]/).pop() || d).toLowerCase();
    };
    const grouped = {};
    for (const t of matched) {
      const k = directionKey(t);
      if (!grouped[k]) grouped[k] = [];
      grouped[k].push(t);
    }
    const sortedMatched = Object.keys(grouped)
      .sort()
      .flatMap(k => grouped[k].sort((a, b) => firstDepartureMinutes(a) - firstDepartureMinutes(b)));

    // 指定駅での発着時刻を trainTimetableObject から抽出
    // #82: 24時超表記は翌日フラグ付きソートキー（sortMinutes）と表示時刻を分離
    const extractTimes = (t) => {
      const times = [];
      for (const obj of (t['odpt:trainTimetableObject'] || [])) {
        const depId = obj['odpt:departureStation'] || '';
        const arrId = obj['odpt:arrivalStation'] || '';
        const depTail = stationIdTail(depId).toLowerCase();
        const arrTail = stationIdTail(arrId).toLowerCase();
        const atDep = depTail && stationIdMatchesStation(depTail, stationName, romanToJa);
        const atArr = arrTail && stationIdMatchesStation(arrTail, stationName, romanToJa);
        if (atDep && obj['odpt:departureTime']) {
          const raw = obj['odpt:departureTime'];
          times.push({ kind: 'departure', time: normalizeOvernightTime(raw), sort: timeToSortMinutes(raw), nextDay: (timeToSortMinutes(raw)?.nextDay) || false });
        }
        if (atArr && obj['odpt:arrivalTime']) {
          const raw = obj['odpt:arrivalTime'];
          times.push({ kind: 'arrival', time: normalizeOvernightTime(raw), sort: timeToSortMinutes(raw), nextDay: (timeToSortMinutes(raw)?.nextDay) || false });
        }
      }
      return times;
    };

    const translateTrainType = (typeUri, lang) => {
      if (!typeUri) return undefined;
      const raw = String(typeUri).split(/[.:]/).pop() || '';
      const map = {
        'Local': { ja: '各駅停車', en: 'Local', zh: '各站停车' },
        'Rapid': { ja: '快速', en: 'Rapid', zh: '快速' },
        'Express': { ja: '急行', en: 'Express', zh: '急行' },
        'LimitedExpress': { ja: '特急', en: 'Limited Express', zh: '特快' },
        'SemiExpress': { ja: '準急', en: 'Semi Express', zh: '准急' }
      };
      return map[raw]?.[lang] || raw;
    };

    const translateRailDirection = (dirUri, lang) => {
      if (!dirUri) return undefined;
      const raw = String(dirUri).split(/[.:]/).pop() || '';
      const map = {
        'Inbound': { ja: '上り', en: 'Inbound', zh: '上行' },
        'Outbound': { ja: '下り', en: 'Outbound', zh: '下行' },
        'Eastbound': { ja: '東行', en: 'Eastbound', zh: '东行' },
        'Westbound': { ja: '西行', en: 'Westbound', zh: '西行' },
        'Northbound': { ja: '北行', en: 'Northbound', zh: '北行' },
        'Southbound': { ja: '南行', en: 'Southbound', zh: '南行' }
      };
      return map[raw]?.[lang] || raw;
    };

    const buildRow = (t) => {
      const times = extractTimes(t);
      const departures = times.filter(x => x.kind === 'departure');
      const arrivals = times.filter(x => x.kind === 'arrival');
      const destId = Array.isArray(t['odpt:destinationStation']) ? (t['odpt:destinationStation'][0] || '') : (t['odpt:destinationStation'] || '');
      const destTail = stationIdTail(destId);
      const destJa = destTail ? (romanToJa[destTail.toLowerCase()] || destTail) : destId;
      const destDisplay = getDisplayStationName(destJa, userLang);

      const rwRaw = t['odpt:railway'] || '';
      const rwKey = rwRaw.replace(/^odpt\.Railway:/, '');
      const rwJapanese = ODPT_RAILWAY_NAME_MAP[rwKey] || rwKey;
      const rwDisplay = getDisplayLineName(rwJapanese, userLang);

      // #82: 方面（railDirection）別に分離して表示。departure / arrival それぞれ昇順ソート
      const sortByTime = (arr) => [...arr].sort((a, b) => (a.sort?.minutes ?? 0) - (b.sort?.minutes ?? 0));
      const depSorted = sortByTime(departures);
      const arrSorted = sortByTime(arrivals);
      return {
        railway: rwDisplay,
        train: t['odpt:train'],
        destination: destDisplay,
        type: translateTrainType(t['odpt:trainType'], userLang),
        direction: translateRailDirection(t['odpt:railDirection'], userLang),
        calendar: targetCalendar, // #82: 応答に calendar を含める
        departure_time: depSorted.length ? depSorted.map(x => x.time).join(', ') : null,
        departure_next_day: depSorted.some(x => x.nextDay) || undefined, // #82: 24時超は翌日扱い
        arrival_time: arrSorted.length ? arrSorted.map(x => x.time).join(', ') : null,
        arrival_next_day: arrSorted.some(x => x.nextDay) || undefined
      };
    };

    const displayStation = getDisplayStationName(stationName, userLang);

    if (railwayFilter) {
      // #131: 取得時と同一の路線解決ロジックで絞り込み（支線指定時に本線が混入するのを防ぐ）
      const filtered = matchedRailwayIdSet
        ? sortedMatched.filter(t => matchedRailwayIdSet.has(t['odpt:railway']))
        : (() => {
            const avail = [...new Set(sortedMatched.map(t => t['odpt:railway']).filter(Boolean))];
            const allowed = new Set(matchTimetableRailwayIds(railwayFilter, avail));
            return sortedMatched.filter(t => allowed.has(t['odpt:railway']));
          })();
      if (filtered.length > 0) return jsonResponse({ status: "SUCCESS", detected_language: userLang, station: displayStation, railway: getDisplayLineName(railwayFilter, userLang), calendar: targetCalendar, service_date: serviceDate || getJstDateStr(), truncated: truncated || undefined, partial: partial || undefined, missing_sources: partial ? missingSources : undefined, total: filtered.length, timetable: filtered.slice(0, 20).map(buildRow), data_source: "ODPT TrainTimetable (路線×calendar別取得)", fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}` });
      // 都営路線フィルタ指定で ODPT 側が 0 件の場合も都営 GTFS フォールバックを試行する
      const gtfsTTFiltered = await getToeiGtfsStationTimetable(stationName, {
        date: serviceDate || getJstDateStr(),
        calendar: calendarArg ? targetCalendar : null,
        gtfsData: ctx?._toeiGtfsData
      });
      if (gtfsTTFiltered) {
        const rfNorm = String(railwayFilter).replace(/[\s・]/g, '').replace(/線$/, '');
        const matchedGtfs = gtfsTTFiltered.filter(l => {
          const ln = String(l.railway || '').replace(/[\s・]/g, '').replace(/線$/, '');
          return ln && rfNorm && (ln.includes(rfNorm) || rfNorm.includes(ln));
        });
        if (matchedGtfs.length > 0) {
          return jsonResponse({
            status: "SUCCESS", detected_language: userLang, station: displayStation,
            railway: getDisplayLineName(railwayFilter, userLang), calendar: targetCalendar,
            service_date: serviceDate || getJstDateStr(), total: matchedGtfs.length,
            timetable: matchedGtfs.slice(0, 20).map((l) => ({
              railway: getDisplayLineName(l.railway, userLang),
              destination: getDisplayStationName(l.destination, userLang),
              departure_time: l.departure_time,
              calendar: targetCalendar
            })),
            data_source: "Toei Train GTFS (fallback)",
            fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}`
          });
        }
      }
      // フィルタ結果が 0 件なら「該当路線のデータなし」を明確に返す（誤って全件を返さない）
      // 🔴 JR・大部分の私鉄は ODPT 時刻表の対象外であることを明示する
      const coverageNote = userLang === 'en'
        ? ' (ODPT train timetables cover Tokyo Metro, Toei, Yokohama City, TWR, MIR and Tama Monorail only; JR and most private railways are not covered.)'
        : userLang === 'zh'
          ? '（ODPT 时刻表仅覆盖东京地铁、都营、横滨市营、TWR、MIR 及多摩单轨电车；JR 及大部分私铁不在覆盖范围内。）'
          : '（ODPTの時刻表は東京メトロ・都営・横浜市営・TWR・MIR・多摩モノレールのみ。JR及び大部分の私鉄は対象外です。）';
      const noRailwayMsg = userLang === 'en'
        ? `No timetable found for railway "${getDisplayLineName(railwayFilter, userLang)}" at ${displayStation} (${targetCalendar}).${coverageNote}`
        : userLang === 'zh'
          ? `在${displayStation}未找到路线「${getDisplayLineName(railwayFilter, userLang)}」的时程表（${targetCalendar}）。${coverageNote}`
          : `${displayStation}の「${railwayFilter}」の時刻表は見つかりませんでした（${targetCalendar}）。${coverageNote}`;
      return jsonResponse({ status: "NO_DATA", detected_language: userLang, station: displayStation, railway: getDisplayLineName(railwayFilter, userLang), calendar: targetCalendar, service_date: serviceDate || getJstDateStr(), total: 0, message: noRailwayMsg, data_source: "ODPT TrainTimetable", fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}` });
    }
    if (sortedMatched.length === 0) {
      // 🔴 v2.45.0: ODPT が都営駅の時刻表を持たない場合、都営鉄道GTFSをフォールバックとして使用する。
      // #129: 指定日（または JST 当日）と calendar 指定を渡して有効な service_id の便だけに絞る。
      const gtfsTT = await getToeiGtfsStationTimetable(stationName, {
        date: serviceDate || getJstDateStr(),
        calendar: calendarArg ? targetCalendar : null,
        gtfsData: ctx?._toeiGtfsData
      });
      if (gtfsTT) {
        return jsonResponse({
          status: "SUCCESS", detected_language: userLang, station: displayStation, calendar: targetCalendar,
          service_date: serviceDate || getJstDateStr(),
          total: gtfsTT.length,
          timetable: gtfsTT.slice(0, 20).map((l) => ({
            railway: getDisplayLineName(l.railway, userLang),
            destination: getDisplayStationName(l.destination, userLang),
            departure_time: l.departure_time,
            calendar: targetCalendar
          })),
          data_source: "Toei Train GTFS (fallback)",
          fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}`
        });
      }
      const noDataMsg = userLang === 'en'
        ? `No timetable data found for ${displayStation} in ODPT (JR East and most private railways are not covered).`
        : userLang === 'zh'
          ? `ODPT中未找到 ${displayStation} 的时程表数据（JR东日本及大部分私铁不在覆盖范围内）。`
          : `${displayStation} の時刻表データはODPTにありません（JR東日本・大部分の私鉄は対象外）。`;
      return jsonResponse({ status: "NO_DATA", detected_language: userLang, station: displayStation, calendar: targetCalendar, service_date: serviceDate || getJstDateStr(), total: 0, message: noDataMsg, data_source: "ODPT TrainTimetable", fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}` });
    }
    return jsonResponse({ status: "SUCCESS", detected_language: userLang, station: displayStation, calendar: targetCalendar, service_date: serviceDate || getJstDateStr(), truncated: truncated || undefined, partial: partial || undefined, missing_sources: partial ? missingSources : undefined, total: sortedMatched.length, timetable: sortedMatched.slice(0, 20).map(buildRow), data_source: "ODPT TrainTimetable (路線×calendar別取得)", fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}` });
  } catch (error) {
    // 🔴 v2.58.16: キャンセル（AbortSignal）で中断された場合は API エラーにせず CANCELLED を返す
    if (signal?.aborted || error?.name === 'CanceledError' || error?.name === 'AbortError') {
      releaseIfNoFetch();
      return jsonResponse({ status: 'CANCELLED', cancelled: true, message: 'Request cancelled.' }, { isError: true });
    }
    // 🔴 #95: 内部エラー（実装バグ）はブレーカー失敗として数えない（#91 方針との整合）。
    // 外部 API 障害のみ onFailure でカウントする。ヘルパー（getTimetableRailways）側で
    // onFailure を呼ばないようにしたため、ここで1回だけカウントされる（二重カウント防止）。
    if (!isInternalError(error)) {
      odptBreaker.onFailure(error);
      fetchedUpstream = true;
    }
    return handleApiError(error, { userLang });
  } finally {
    if (!fetchedUpstream && odptBreaker.state === 'HALF-OPEN') {
      releaseIfNoFetch();
    }
  }
}
