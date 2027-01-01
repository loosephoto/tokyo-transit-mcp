/**
 * 時刻表ハンドラ（モノリス分割 Phase 4b-4）
 * 依存: config / data/misc / data/railway-lines / lib / advice
 */
import { cache, odptBreaker, API_BASE_URL, API_KEY, retryOnRateLimit, DEFAULT_HTTP_HEADERS } from '../config.mjs';
import { OPERATOR_MAP } from '../data/misc.mjs';
import { RAILWAY_NAME_MAP, ODPT_RAILWAY_NAME_MAP } from '../data/station-names.mjs';
import { RAILWAY_LINES } from '../data/railway-lines.mjs';
import { getParams, jsonResponse, buildErrorResponse, handleApiError, isInternalError, parseJsonResponse, isAbortError, cancelledResponse } from '../lib/common.mjs';
import { normalizeOvernightTime, timeToSortMinutes, getJstDateStr, validateFlightDate } from '../lib/time.mjs';
import { isHolidayScheduleDate } from '../lib/jp-holidays.mjs';
import { resolveLang, detectLanguage, getDisplayStationName, getDisplayLineName, translateTrainInfoDetail } from '../lib/lang.mjs';
import { normalizeStationName, getStationRomanToJa } from './search-route.mjs';
import { resolveStationQueryName } from './route-graph.mjs';
import { getToeiGtfsStationTimetable } from '../lib/toei-gtfs-timetable.mjs';
import { formatLocationPrivacyNote, parseUserLocation, evaluateLocationQuality, roundCoord, directionsUrl } from '../lib/geo.mjs';
import { buildStationGeoMap, rankNearby, walkMinutes, linesForStation } from './nearby-format.mjs';
import { getGtfsSqliteIndex } from '../lib/gtfs-sqlite.mjs';
import { STATION_TO_LINES } from './route-graph.mjs';
import { parseTestMode, buildTestAdvice, getTransitAdvice, detectFailureType } from '../advice/transit-advice.mjs';
import { isEarthquakeSimulation, buildEarthquakeSafetyResponse } from '../advice/earthquake.mjs';
import axios from 'axios';

export function resolveTimetableCalendar(arg, dateStr) {
  if (arg) {
    const a = String(arg).toLowerCase();
    if (a.includes('week') || a.includes('平日') || a === 'wd') return 'Weekday';
    if (a.includes('saturday') || a.includes('holiday') || a.includes('土') || a.includes('休') || a === 'sh') return 'SaturdayHoliday';
  }
  // 🔴 v2.50.1: 曜日は JST 基準で判定する。
  // 祝日・振替休日・国民の休日・年末年始（12/30〜1/3）も SaturdayHoliday として扱う。
  const effectiveDate = (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) ? dateStr : getJstDateStr();
  return isHolidayScheduleDate(effectiveDate) ? 'SaturdayHoliday' : 'Weekday';
}

/**
 * `after` 引数（HH:MM）をソート用分数（00:00〜03:59 は深夜帯 1440〜1679 分扱い）に変換する。
 * 不正な形式・範囲外の場合は null を返す。
 */
export function parseAfterMinutes(afterStr) {
  const m = String(afterStr ?? '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 27 || min < 0 || min > 59) return null;
  const effectiveHour = h < 4 ? h + 24 : h;
  return effectiveHour * 60 + min;
}

/**
 * 都営 GTFS フォールバックの方面別行（departure_time がカンマ連結文字列）を
 * 1便1要素へ展開し、after フィルタと深夜帯 24:xx 正規化を適用する。
 */
function expandToeiGtfsRows(rows, afterMinutes = null) {
  const expanded = [];
  for (const row of (rows || [])) {
    const parts = String(row.departure_time || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const rawTime of parts) {
      const mins = parseAfterMinutes(rawTime);
      if (afterMinutes !== null && (mins === null || mins < afterMinutes)) continue;
      expanded.push({
        railway: row.railway,
        destination: row.destination,
        departure_time: normalizeOvernightTime(rawTime),
        _sortMin: mins ?? Number.MAX_SAFE_INTEGER,
      });
    }
  }
  expanded.sort((a, b) => a._sortMin - b._sortMin || String(a.railway || '').localeCompare(String(b.railway || ''), 'ja'));
  return expanded;
}

/**
 * 方面ごとにグループ化された配列からラウンドロビン方式で均等に上限件数まで抽出する。
 * 1方面が 20 件枠を独占する問題を防ぎつつ、各グループ内の時刻順を維持する。
 */
export function selectBalancedTimetable(grouped, limit = 20) {
  const keys = Object.keys(grouped || {}).sort();
  if (!keys.length || limit <= 0) return [];
  const queues = keys.map(k => grouped[k] || []);
  const out = [];
  let idx = 0;
  while (out.length < limit) {
    let added = false;
    for (const q of queues) {
      if (idx < q.length) {
        out.push(q[idx]);
        added = true;
        if (out.length >= limit) break;
      }
    }
    if (!added) break;
    idx++;
  }
  return out;
}

export function stationIdTail(stationId) {
  if (!stationId) return '';
  return String(stationId).split(/[.:]/).pop() || '';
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
// user_location の最寄り駅が ODPT 時刻表対象外の場合に、次点対象駅へ自動フォールバックする徒歩圏内上限（m）
export const TIMETABLE_FALLBACK_WALK_RADIUS_M = 2000;
const TIMETABLE_NEARBY_SEARCH_RADIUS_M = 5000;
const TIMETABLE_NEARBY_COVERED_LIMIT = 5;
const ALL_TIMETABLE_RAILWAY_IDS = Object.keys(ODPT_RAILWAY_NAME_MAP)
  .filter(sid => TIMETABLE_OPERATORS.includes(sid.split('.')[0]))
  .map(sid => `odpt.Railway:${sid}`);

// 駅名 → ODPT 時刻表対象路線 ID 配列の逆引き索引（モジュール読み込み時に 1 回だけ構築）
const STATION_TO_TIMETABLE_RAILWAYS = (() => {
  const nameToOdptIds = new Map();
  for (const [shortId, jaName] of Object.entries(ODPT_RAILWAY_NAME_MAP)) {
    const op = shortId.split('.')[0];
    if (!TIMETABLE_OPERATORS.includes(op)) continue;
    const fullId = `odpt.Railway:${shortId}`;
    let list = nameToOdptIds.get(jaName);
    if (!list) {
      list = [];
      nameToOdptIds.set(jaName, list);
    }
    if (!list.includes(fullId)) list.push(fullId);
  }
  const map = new Map();
  for (const [stName, entries] of Object.entries(STATION_TO_LINES)) {
    const ids = new Set();
    for (const e of entries) {
      const matched = nameToOdptIds.get(e.line);
      if (matched) {
        for (const id of matched) ids.add(id);
      }
    }
    map.set(stName, [...ids]);
  }
  return map;
})();

function formatJstHHMM(nowMs, addMinutes = 0) {
  const d = new Date(nowMs + addMinutes * 60_000 + 9 * 3_600_000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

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
  const userLocation = parseUserLocation(args?.user_location);
  let rawStation = args.station_name || '';
  const initialLang = resolveLang(args) || (rawStation ? detectLanguage(rawStation) : 'ja') || 'ja';
  if (isAbortError(null, signal)) return cancelledResponse(initialLang);

  let resolvedFromLocation = undefined;
  let locationQuality = undefined;
  let privacyNote = undefined;
  let nearestUncoveredStation = undefined;
  let nearbyCoveredStations = undefined;
  let fallbackNotice = undefined;
  let uncoveredWithoutWalkableFallback = false;
  let originWalkMin = 0;

  if (!String(rawStation || '').trim() && userLocation) {
    const nearbyStations = rankNearby(userLocation.lat, userLocation.lon, buildStationGeoMap(null), TIMETABLE_NEARBY_SEARCH_RADIUS_M, 100);
    const nearest = nearbyStations[0] || null;
    if (!nearest) {
      const msg = initialLang === 'en'
        ? 'No railway stations found within 5 km of your location.'
        : initialLang === 'zh'
          ? '您所在位置半径5公里内未找到铁路车站。'
          : '現在地から半径5km以内に鉄道駅が見つかりませんでした。';
      return jsonResponse({ status: 'NO_DATA', detected_language: initialLang, message: msg, privacy_note: formatLocationPrivacyNote(initialLang) });
    }
    const roundedUserLoc = { lat: roundCoord(userLocation.lat, 5), lon: roundCoord(userLocation.lon, 5) };
    const roundedNearestLoc = { lat: roundCoord(nearest.lat, 5), lon: roundCoord(nearest.lon, 5) };
    const nearestWalk = walkMinutes(nearest.distance_m);
    const nearestDisp = getDisplayStationName(nearest.name, initialLang);
    const requestedRailwayIds = args.railway ? matchTimetableRailwayIds(args.railway, ALL_TIMETABLE_RAILWAY_IDS) : null;
    const railwayExplicitlyUncovered = Boolean(args.railway && requestedRailwayIds.length === 0);
    const getCoveredIds = (stName) => {
      const ids = STATION_TO_TIMETABLE_RAILWAYS.get(stName) || [];
      if (requestedRailwayIds && requestedRailwayIds.length > 0) {
        return ids.filter(id => requestedRailwayIds.includes(id));
      }
      return ids;
    };

    locationQuality = evaluateLocationQuality(userLocation, { lang: initialLang }) || undefined;
    privacyNote = formatLocationPrivacyNote(initialLang);

    if (railwayExplicitlyUncovered || getCoveredIds(nearest.name).length > 0) {
      rawStation = nearest.name;
      originWalkMin = nearestWalk;
      resolvedFromLocation = {
        station: nearestDisp,
        distance_m: nearest.distance_m,
        walk_minutes: originWalkMin,
        directions_url: directionsUrl(roundedUserLoc, roundedNearestLoc),
      };
    } else {
      // 最寄り駅が ODPT 時刻表対象外: 対象外の明示・代替リンクを維持しつつ徒歩圏内の次点対象駅へフォールバックする
      const nearestLines = linesForStation(nearest.name).map(l => getDisplayLineName(l, initialLang));
      const nearestFallbackUrl = `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(nearest.name)}`;
      const nearestUncoveredMsg = initialLang === 'en'
        ? `No timetable data found for ${nearestDisp} in ODPT (JR East and most private railways are not covered).`
        : initialLang === 'zh'
          ? `ODPT中未找到 ${nearestDisp} 的时程表数据（JR东日本及大部分私铁不在覆盖范围内）。`
          : `${nearestDisp} の時刻表データはODPTにありません（JR東日本・大部分の私鉄は対象外）。`;
      nearestUncoveredStation = {
        station: nearestDisp,
        distance_m: nearest.distance_m,
        walk_minutes: nearestWalk,
        ...(nearestLines.length ? { railways: nearestLines.join(' / ') } : {}),
        status: 'NO_DATA',
        reason: 'not_covered_by_odpt',
        message: nearestUncoveredMsg,
        fallback_url: nearestFallbackUrl,
        directions_url: directionsUrl(roundedUserLoc, roundedNearestLoc),
      };

      const nearbyCovered = nearbyStations.filter(st => getCoveredIds(st.name).length > 0);
      nearbyCoveredStations = nearbyCovered.slice(0, TIMETABLE_NEARBY_COVERED_LIMIT).map((st) => {
        const coveredLines = getCoveredIds(st.name)
          .map(id => ODPT_RAILWAY_NAME_MAP[String(id).replace(/^odpt\.Railway:/, '')])
          .filter(Boolean)
          .map(jaName => getDisplayLineName(jaName, initialLang));
        return {
          station: getDisplayStationName(st.name, initialLang),
          distance_m: st.distance_m,
          walk_minutes: walkMinutes(st.distance_m),
          railways: [...new Set(coveredLines)].join(' / '),
          directions_url: directionsUrl(roundedUserLoc, { lat: roundCoord(st.lat, 5), lon: roundCoord(st.lon, 5) }),
        };
      });

      const walkableFallback = nearbyCovered.find(st => st.distance_m <= TIMETABLE_FALLBACK_WALK_RADIUS_M) || null;
      if (walkableFallback) {
        const targetDisp = getDisplayStationName(walkableFallback.name, initialLang);
        const targetWalk = walkMinutes(walkableFallback.distance_m);
        rawStation = walkableFallback.name;
        originWalkMin = targetWalk;
        resolvedFromLocation = {
          station: targetDisp,
          distance_m: walkableFallback.distance_m,
          walk_minutes: targetWalk,
          directions_url: directionsUrl(roundedUserLoc, { lat: roundCoord(walkableFallback.lat, 5), lon: roundCoord(walkableFallback.lon, 5) }),
          fallback_from_uncovered_nearest: true,
        };
        fallbackNotice = initialLang === 'en'
          ? `Your nearest station ${nearestDisp} (${nearest.distance_m} m, approx. ${nearestWalk} min walk) is not covered by ODPT timetables. Showing the nearest covered station within walking range: ${targetDisp} (${walkableFallback.distance_m} m, approx. ${targetWalk} min walk). Check the fallback link for ${nearestDisp}'s timetable.`
          : initialLang === 'zh'
            ? `最近车站 ${nearestDisp}（${nearest.distance_m}米，步行约${nearestWalk}分钟）不在 ODPT 时刻表覆盖范围内。已切换至步行范围内最近的覆盖车站：${targetDisp}（${walkableFallback.distance_m}米，步行约${targetWalk}分钟）。${nearestDisp} 的时刻表请通过备用链接查看。`
            : `最寄り駅の${nearestDisp}（${nearest.distance_m}m・徒歩約${nearestWalk}分）はODPT時刻表の対象外です。徒歩圏内（${TIMETABLE_FALLBACK_WALK_RADIUS_M / 1000}km以内）で最寄りの対象駅「${targetDisp}」（${walkableFallback.distance_m}m・徒歩約${targetWalk}分）の時刻表を表示します。${nearestDisp}の時刻表は代替リンクで確認できます。`;
      } else {
        rawStation = nearest.name;
        originWalkMin = nearestWalk;
        resolvedFromLocation = {
          station: nearestDisp,
          distance_m: nearest.distance_m,
          walk_minutes: nearestWalk,
          directions_url: nearestUncoveredStation.directions_url,
        };
        uncoveredWithoutWalkableFallback = true;
      }
    }
  }

  const { stationName, lineHint } = resolveStationQueryName(rawStation);
  const railwayFilter = args.railway || lineHint || null;
  // #82: calendar（Weekday / SaturdayHoliday）引数と検索日（YYYY-MM-DD）を追加。
  // 未指定時は当日の曜日で自動判定。
  const calendarArg = args.calendar || null;
  const userLang = resolveLang(args) || detectLanguage(rawStation) || 'ja';
  if (isAbortError(null, signal)) return cancelledResponse(userLang);
  if (!rawStation || !String(rawStation).trim()) {
    const msg = userLang === 'en' ? 'Please specify a station name or user_location.' : userLang === 'zh' ? '请指定车站名称或 user_location。' : '駅名または現在地（user_location）を指定してください。';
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
  const rawAfterInput = args.after !== undefined && args.after !== null ? String(args.after).trim() : '';
  const nowMs = ctx?._now instanceof Date ? ctx._now.getTime() : (Number.isFinite(ctx?._now) ? Number(ctx._now) : Date.now());
  const rawAfter = /^now$/i.test(rawAfterInput) ? formatJstHHMM(nowMs, originWalkMin) : rawAfterInput;
  const afterMinutes = rawAfter ? parseAfterMinutes(rawAfter) : null;
  if (rawAfter && afterMinutes === null) {
    const msg = userLang === 'en'
      ? `Invalid time "${rawAfterInput}". Please specify HH:MM (e.g. "08:30") or "now".`
      : userLang === 'zh'
        ? `无效时间「${rawAfterInput}」。请使用 HH:MM 格式指定（例如「08:30」）或 "now"。`
        : `無効な時刻です（${rawAfterInput}）。HH:MM 形式（例: 08:30）または "now" を指定してください。`;
    return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang, after: rawAfterInput }));
  }
  const locFields = resolvedFromLocation ? {
    resolved_from_location: resolvedFromLocation,
    location_quality: locationQuality,
    privacy_note: privacyNote,
    ...(nearestUncoveredStation ? { nearest_uncovered_station: nearestUncoveredStation } : {}),
    ...(nearbyCoveredStations !== undefined ? { nearby_covered_stations: nearbyCoveredStations } : {}),
    ...(fallbackNotice ? { fallback_notice: fallbackNotice } : {}),
  } : {};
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
        return jsonResponse({ status: 'NO_DATA', detected_language: userLang, station: getDisplayStationName(stationName, userLang), railway: getDisplayLineName(railwayFilter, userLang), calendar: targetCalendar, total: 0, message: msg0, data_source: 'ODPT TrainTimetable (not covered)', fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}`, ...locFields });
      }
    }
    // 絞り込んだ取得結果は全量マージのキャッシュと混ぜない（不完全なスナップショットで
    // 全量キャッシュを汚さないため、フィルタ解決済み路線ID集合ベースのキーにする）。
    // さらに railway 未指定時でも、駅が STATION_TO_LINES に実在すれば所属する ODPT 時刻表対象路線のみに絞り込み、
    // 全21路線（42リクエスト・約58MB）の無駄な取得を回避する。
    const stationScopedRailways = !fetchRailways
      ? (STATION_TO_TIMETABLE_RAILWAYS.has(rawStation)
        ? STATION_TO_TIMETABLE_RAILWAYS.get(rawStation)
        : (STATION_TO_TIMETABLE_RAILWAYS.has(stationName) ? STATION_TO_TIMETABLE_RAILWAYS.get(stationName) : null))
      : null;
    // 既知の非ODPT駅（STATION_TO_TIMETABLE_RAILWAYS に空配列で登録済み）は全量取得せずに即 NO_DATA を返す。
    // 未登録名（stationScopedRailways === null）は既存の都営GTFSフォールバック等のため通常経路へ流す。
    if (!fetchRailways && stationScopedRailways !== null && stationScopedRailways.length === 0) {
      releaseIfNoFetch();
      const disp = getDisplayStationName(stationName, userLang);
      let noDataMsg = userLang === 'en'
        ? `No timetable data found for ${disp} in ODPT (JR East and most private railways are not covered).`
        : userLang === 'zh'
          ? `ODPT中未找到 ${disp} 的时程表数据（JR东日本及大部分私铁不在覆盖范围内）。`
          : `${disp} の時刻表データはODPTにありません（JR東日本・大部分の私鉄は対象外）。`;
      if (nearbyCoveredStations?.length > 0) {
        const best = nearbyCoveredStations[0];
        noDataMsg += userLang === 'en'
          ? ` Nearest covered station is ${best.station} (${best.distance_m} m, approx. ${best.walk_minutes} min walk), which exceeds the ${TIMETABLE_FALLBACK_WALK_RADIUS_M / 1000} km auto-fallback range; see nearby_covered_stations to choose one.`
          : userLang === 'zh'
            ? ` 最近的覆盖车站为 ${best.station}（${best.distance_m}米，步行约${best.walk_minutes}分钟），超出 ${TIMETABLE_FALLBACK_WALK_RADIUS_M / 1000} 公里自动切换范围；请参阅 nearby_covered_stations 选择。`
            : ` 最寄りの対象駅は${best.station}（${best.distance_m}m・徒歩約${best.walk_minutes}分）で、自動フォールバック範囲（${TIMETABLE_FALLBACK_WALK_RADIUS_M / 1000}km以内）外です。nearby_covered_stations の候補から選び直せます。`;
      } else if (uncoveredWithoutWalkableFallback) {
        noDataMsg += userLang === 'en'
          ? ` No ODPT-covered stations were found within ${TIMETABLE_NEARBY_SEARCH_RADIUS_M / 1000} km.`
          : userLang === 'zh'
            ? ` 半径 ${TIMETABLE_NEARBY_SEARCH_RADIUS_M / 1000} 公里内未找到 ODPT 覆盖的车站。`
            : ` 半径${TIMETABLE_NEARBY_SEARCH_RADIUS_M / 1000}km以内にODPT時刻表対象の駅は見つかりませんでした。`;
      }
      return jsonResponse({
        status: 'NO_DATA',
        detected_language: userLang,
        station: disp,
        calendar: targetCalendar,
        service_date: serviceDate || getJstDateStr(),
        after: rawAfter || undefined,
        total: 0,
        message: noDataMsg,
        data_source: 'ODPT TrainTimetable (not covered)',
        fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}`,
        ...locFields,
      });
    }
    const effectiveScopedRailways = fetchRailways || (stationScopedRailways && stationScopedRailways.length > 0 ? stationScopedRailways : null);
    const mergedKey = effectiveScopedRailways
      ? `${cache.trainTimetable.key}:merged:${effectiveScopedRailways.slice().sort().join(',')}`
      : `${cache.trainTimetable.key}:merged`;
    const cached = cache.get(mergedKey);
    const gtfsIdx = ctx?._gtfsIndex || getGtfsSqliteIndex();
    const romanToJa = await getStationRomanToJa();
    // 括弧付き同名駅（例: 浅草（つくばエクスプレス））は ODPT 駅ID照合時に基本駅名へ正規化する
    const matchStationName = stationName.replace(/[（(][^）)]+[）)]$/, '').trim() || stationName;
    const candidateTails = (() => {
      const s = new Set([String(matchStationName || '').toLowerCase()]);
      const lowerName = String(matchStationName || '').toLowerCase();
      for (const [tail, ja] of Object.entries(romanToJa)) {
        if (String(ja || '').toLowerCase() === lowerName) s.add(tail.toLowerCase());
      }
      return [...s].filter(Boolean);
    })();
    let allTimetables;
    let truncated = false;
    let partial = false;
    let missingSources = 0;
    if (cached && !cached.truncated) { allTimetables = cached.merged; truncated = false; releaseIfNoFetch(); }
    else {
      // L1 ミス時: 対象路線が絞り込まれており SQLite 索引に全路線ヒットしていれば 50MB 超 JSON をパースせず即復元する
      const targetRailways = effectiveScopedRailways || await getTimetableRailways(signal);
      let sqlHit = null;
      if (gtfsIdx && gtfsIdx.enabled && targetRailways.length > 0 && candidateTails.length > 0) {
        const qRes = gtfsIdx.queryOdptTimetable(targetRailways, targetCalendar, candidateTails);
        if (qRes.hit) {
          sqlHit = qRes;
        }
      }
      if (sqlHit) {
        const byTrain = new Map();
        for (let idx = 0; idx < sqlHit.rows.length; idx++) {
          const r = sqlHit.rows[idx];
          const rwKey = String(r.railway_id || '').replace(/^odpt\.Railway:/, '');
          const toStationId = (tail) => (rwKey ? `odpt.Station:${rwKey}.${tail}` : `odpt.Station:${tail}`);
          // train_id が空の複数列車が 1 件に結合されないよう行番号でフォールバックする
          const trainKey = r.train_id || `row:${idx}`;
          const k = `${r.railway_id}|${r.calendar}|${trainKey}|${r.direction}`;
          let rec = byTrain.get(k);
          if (!rec) {
            rec = {
              'odpt:railway': r.railway_id,
              'odpt:calendar': `odpt.Calendar:${r.calendar}`,
              'odpt:train': r.train_id || undefined,
              'odpt:trainType': r.train_type || undefined,
              'odpt:railDirection': r.direction || undefined,
              'odpt:destinationStation': r.destination_tail ? [toStationId(r.destination_tail)] : [],
              'odpt:trainTimetableObject': [],
            };
            byTrain.set(k, rec);
          }
          rec['odpt:trainTimetableObject'].push({
            ...(r.departure_time ? { 'odpt:departureStation': toStationId(r.station_tail), 'odpt:departureTime': r.departure_time } : {}),
            ...(r.arrival_time ? { 'odpt:arrivalStation': toStationId(r.station_tail), 'odpt:arrivalTime': r.arrival_time } : {}),
          });
        }
        allTimetables = [...byTrain.values()];
        truncated = false;
        releaseIfNoFetch();
      } else {
        const railways = targetRailways;
        // 各路線 × 2 calendar を取得（1000件上限回避のため calendar を明示指定）。
        // 🔴 v2.58.11: 従来は Promise.allSettled の無制限並列でセマフォもリトライも迂回していた。
        //   retryOnRateLimit 配下（同時 3・最小間隔 120ms・総予算 20 秒）に置く。
        const reqMeta = railways.flatMap(rw =>
          ['odpt.Calendar:Weekday', 'odpt.Calendar:SaturdayHoliday'].map(cal => ({ rw, cal, calTail: cal.split(':').pop() }))
        );
        const responses = await Promise.allSettled(reqMeta.map(({ rw, cal }) =>
          retryOnRateLimit(() => axios.get(`${API_BASE_URL}/odpt:TrainTimetable`, { params: getParams(null, { 'odpt:railway': rw, 'odpt:calendar': cal }), timeout: 20000, headers: DEFAULT_HTTP_HEADERS, signal }), { label: `odpt:TrainTimetable ${String(rw).split(/[.:]/).pop()}`, signal })
        ));
        const fulfilledArrays = [];
        responses.forEach((r, idx) => {
          if (r.status !== 'fulfilled') return;
          const parsed = parseJsonResponse(r.value.data);
          if (!Array.isArray(parsed)) return;
          fulfilledArrays.push(parsed);
          // 1000件未満で完全に取得できた路線×カレンダーを SQLite へ永続索引化
          if (gtfsIdx && gtfsIdx.enabled && parsed.length > 0 && parsed.length < 1000) {
            gtfsIdx.indexOdptTimetable(reqMeta[idx].rw, reqMeta[idx].calTail, parsed, { ttlMs: cache.trainTimetable.ttl });
          }
        });
        // 🔴 全路線の取得に失敗した場合は成功扱いにせず、空データもキャッシュしない
        //（空の時刻表を1時間キャッシュすると、障害復旧後もNO_DATAを返し続けるため）。
        if (railways.length > 0 && fulfilledArrays.length === 0) {
          const firstRejected = responses.find(r => r.status === 'rejected');
          throw (firstRejected?.reason || new Error('All ODPT train timetable requests failed'));
        }
        // 🔴 #83: 1000件ちょうど（または超過）のレスポンスは切り捨ての可能性があるため
        // truncated フラグを立て、完全なデータとして SUCCESS を返さない。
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
    }

    // レコードが指定駅を通るか判定（純関数 stationRecordMatches 参照）。
    // 日本語駅名とローマ字IDの両対応（例: 新宿 ⇔ ...Shinjuku）
    const recordMatchesStation = (t) => stationRecordMatches(t, matchStationName, romanToJa);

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
        const atDep = depTail && stationIdMatchesStation(depTail, matchStationName, romanToJa);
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
      if (afterMinutes !== null) {
        const depMin = firstDepartureMinutes(t);
        if (depMin === Number.MAX_SAFE_INTEGER || depMin < afterMinutes) continue;
      }
      const k = directionKey(t);
      if (!grouped[k]) grouped[k] = [];
      grouped[k].push(t);
    }
    for (const k of Object.keys(grouped)) {
      grouped[k].sort((a, b) => firstDepartureMinutes(a) - firstDepartureMinutes(b));
    }
    const sortedMatched = Object.keys(grouped).sort().flatMap(k => grouped[k]);
    const balancedMatched = selectBalancedTimetable(grouped, 20);

    // 指定駅での発着時刻を trainTimetableObject から抽出
    // #82: 24時超表記は翌日フラグ付きソートキー（sortMinutes）と表示時刻を分離
    const extractTimes = (t) => {
      const times = [];
      for (const obj of (t['odpt:trainTimetableObject'] || [])) {
        const depId = obj['odpt:departureStation'] || '';
        const arrId = obj['odpt:arrivalStation'] || '';
        const depTail = stationIdTail(depId).toLowerCase();
        const arrTail = stationIdTail(arrId).toLowerCase();
        const atDep = depTail && stationIdMatchesStation(depTail, matchStationName, romanToJa);
        const atArr = arrTail && stationIdMatchesStation(arrTail, matchStationName, romanToJa);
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
        'SemiExpress': { ja: '準急', en: 'Semi Express', zh: '准急' },
        'CommuterRapid': { ja: '通勤快速', en: 'Commuter Rapid', zh: '通勤快速' },
        'CommuterExpress': { ja: '通勤急行', en: 'Commuter Express', zh: '通勤急行' },
        'CommuterLimitedExpress': { ja: '通勤特急', en: 'Commuter Limited Express', zh: '通勤特快' },
        'CommuterSemiExpress': { ja: '通勤準急', en: 'Commuter Semi Express', zh: '通勤准急' },
        'SemiLimitedExpress': { ja: '準特急', en: 'Semi Limited Express', zh: '准特快' },
        'RapidExpress': { ja: '快速急行', en: 'Rapid Express', zh: '快速急行' },
        'SectionExpress': { ja: '区間急行', en: 'Section Express', zh: '区间急行' },
        'SectionSemiExpress': { ja: '区間準急', en: 'Section Semi Express', zh: '区间准急' },
        'SectionRapid': { ja: '区間快速', en: 'Section Rapid', zh: '区间快速' },
        'SpecialRapid': { ja: '特別快速', en: 'Special Rapid', zh: '特别快速' },
        'AccessExpress': { ja: 'アクセス特急', en: 'Access Express', zh: '机场快特' },
        'AirportRapid': { ja: 'エアポート快速', en: 'Airport Rapid', zh: '机场快速' },
        'F-Liner': { ja: 'Fライナー', en: 'F-Liner', zh: 'F-Liner' },
        'S-TRAIN': { ja: 'S-TRAIN', en: 'S-TRAIN', zh: 'S-TRAIN' }
      };
      return map[raw]?.[lang] || raw;
    };

    const resolveRomanStationTail = (rawTail) => {
      if (!rawTail) return '';
      const lower = String(rawTail).toLowerCase();
      const norm = lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
      return romanToJa[lower] || (norm ? romanToJa[norm] : '') || '';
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
        'Southbound': { ja: '南行', en: 'Southbound', zh: '南行' },
        'InnerLoop': { ja: '内回り', en: 'Inner Loop', zh: '内环' },
        'OuterLoop': { ja: '外回り', en: 'Outer Loop', zh: '外环' }
      };
      if (map[raw]?.[lang]) return map[raw][lang];
      // 駅名ベースの方面（例: odpt.RailDirection:TokyoMetro.Asakusa）を日本語駅名→多言語表示へ変換
      const jaName = resolveRomanStationTail(raw);
      if (jaName) return getDisplayStationName(jaName, lang);
      return raw;
    };

    const buildRow = (t) => {
      const times = extractTimes(t);
      const departures = times.filter(x => x.kind === 'departure');
      const arrivals = times.filter(x => x.kind === 'arrival');
      const destId = Array.isArray(t['odpt:destinationStation']) ? (t['odpt:destinationStation'][0] || '') : (t['odpt:destinationStation'] || '');
      const destTail = stationIdTail(destId);
      // 辞書未登録かつ小文字 ASCII のままなら先頭・区切り後を大文字化して可読性を保つ
      const destFallback = /^[a-z][a-z0-9\-_]*$/.test(destTail)
        ? destTail.replace(/(?:^|[-_])([a-z])/g, (_, c) => c.toUpperCase())
        : destTail;
      const destJa = destTail ? (resolveRomanStationTail(destTail) || destFallback) : destId;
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
      if (filtered.length > 0) {
        const filteredGrouped = {};
        for (const t of filtered) {
          const k = directionKey(t);
          if (!filteredGrouped[k]) filteredGrouped[k] = [];
          filteredGrouped[k].push(t);
        }
        const filteredBalanced = selectBalancedTimetable(filteredGrouped, 20);
        return jsonResponse({ status: "SUCCESS", detected_language: userLang, station: displayStation, railway: getDisplayLineName(railwayFilter, userLang), calendar: targetCalendar, service_date: serviceDate || getJstDateStr(), after: rawAfter || undefined, truncated: truncated || undefined, partial: partial || undefined, missing_sources: partial ? missingSources : undefined, total: filtered.length, timetable: filteredBalanced.map(buildRow), data_source: "ODPT TrainTimetable (路線×calendar別取得)", fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}`, ...locFields });
      }
      // 都営路線フィルタ指定で ODPT 側が 0 件の場合も都営 GTFS フォールバックを試行する
      const gtfsTTFiltered = await getToeiGtfsStationTimetable(stationName, {
        date: serviceDate || getJstDateStr(),
        calendar: calendarArg ? targetCalendar : null,
        gtfsData: ctx?._toeiGtfsData,
        signal
      });
      if (gtfsTTFiltered) {
        const rfNorm = String(railwayFilter).replace(/[\s・]/g, '').replace(/線$/, '');
        const lineMatched = gtfsTTFiltered.filter(l => {
          const ln = String(l.railway || '').replace(/[\s・]/g, '').replace(/線$/, '');
          return Boolean(ln && rfNorm && (ln.includes(rfNorm) || rfNorm.includes(ln)));
        });
        const matchedGtfs = expandToeiGtfsRows(lineMatched, afterMinutes);
        if (matchedGtfs.length > 0) {
          const gtfsGrouped = {};
          for (const l of matchedGtfs) {
            const k = `${l.railway || ''}:${l.destination || ''}`;
            if (!gtfsGrouped[k]) gtfsGrouped[k] = [];
            gtfsGrouped[k].push(l);
          }
          const gtfsBalanced = selectBalancedTimetable(gtfsGrouped, 20);
          return jsonResponse({
            status: "SUCCESS", detected_language: userLang, station: displayStation,
            railway: getDisplayLineName(railwayFilter, userLang), calendar: targetCalendar,
            service_date: serviceDate || getJstDateStr(), after: rawAfter || undefined, total: matchedGtfs.length,
            timetable: gtfsBalanced.map((l) => ({
              railway: getDisplayLineName(l.railway, userLang),
              destination: getDisplayStationName(l.destination, userLang),
              departure_time: l.departure_time,
              calendar: targetCalendar
            })),
            data_source: "Toei Train GTFS (fallback)",
            fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}`,
            ...locFields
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
      return jsonResponse({ status: "NO_DATA", detected_language: userLang, station: displayStation, railway: getDisplayLineName(railwayFilter, userLang), calendar: targetCalendar, service_date: serviceDate || getJstDateStr(), total: 0, message: noRailwayMsg, data_source: "ODPT TrainTimetable", fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}`, ...locFields });
    }
    if (sortedMatched.length === 0) {
      // 🔴 v2.45.0: ODPT が都営駅の時刻表を持たない場合、都営鉄道GTFSをフォールバックとして使用する。
      // #129: 指定日（または JST 当日）と calendar 指定を渡して有効な service_id の便だけに絞る。
      const gtfsTT = await getToeiGtfsStationTimetable(stationName, {
        date: serviceDate || getJstDateStr(),
        calendar: calendarArg ? targetCalendar : null,
        gtfsData: ctx?._toeiGtfsData,
        signal
      });
      if (gtfsTT) {
        const gtfsFiltered = expandToeiGtfsRows(gtfsTT, afterMinutes);
        if (gtfsFiltered.length > 0) {
          const gtfsGrouped = {};
          for (const l of gtfsFiltered) {
            const k = `${l.railway || ''}:${l.destination || ''}`;
            if (!gtfsGrouped[k]) gtfsGrouped[k] = [];
            gtfsGrouped[k].push(l);
          }
          const gtfsBalanced = selectBalancedTimetable(gtfsGrouped, 20);
          return jsonResponse({
            status: "SUCCESS", detected_language: userLang, station: displayStation, calendar: targetCalendar,
            service_date: serviceDate || getJstDateStr(), after: rawAfter || undefined,
            total: gtfsFiltered.length,
            timetable: gtfsBalanced.map((l) => ({
              railway: getDisplayLineName(l.railway, userLang),
              destination: getDisplayStationName(l.destination, userLang),
              departure_time: l.departure_time,
              calendar: targetCalendar
            })),
            data_source: "Toei Train GTFS (fallback)",
            fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}`,
            ...locFields
          });
        }
      }
      const noDataMsg = userLang === 'en'
        ? `No timetable data found for ${displayStation} in ODPT (JR East and most private railways are not covered).`
        : userLang === 'zh'
          ? `ODPT中未找到 ${displayStation} 的时程表数据（JR东日本及大部分私铁不在覆盖范围内）。`
          : `${displayStation} の時刻表データはODPTにありません（JR東日本・大部分の私鉄は対象外）。`;
      return jsonResponse({ status: "NO_DATA", detected_language: userLang, station: displayStation, calendar: targetCalendar, service_date: serviceDate || getJstDateStr(), after: rawAfter || undefined, total: 0, message: noDataMsg, data_source: "ODPT TrainTimetable", fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}`, ...locFields });
    }
    return jsonResponse({ status: "SUCCESS", detected_language: userLang, station: displayStation, calendar: targetCalendar, service_date: serviceDate || getJstDateStr(), after: rawAfter || undefined, truncated: truncated || undefined, partial: partial || undefined, missing_sources: partial ? missingSources : undefined, total: sortedMatched.length, timetable: balancedMatched.map(buildRow), data_source: "ODPT TrainTimetable (路線×calendar別取得)", fallback_url: `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(stationName)}`, ...locFields });
  } catch (error) {
    // 🔴 v2.58.16: キャンセル（AbortSignal）で中断された場合は API エラーにせず CANCELLED を返す
    if (isAbortError(error, signal)) {
      releaseIfNoFetch();
      return cancelledResponse(userLang);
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
