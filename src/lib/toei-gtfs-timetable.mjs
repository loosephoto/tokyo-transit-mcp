/**
 * 都営鉄道GTFSから駅時刻表を構築する（レジリエンス用フォールバック）。
 * ODPT `odpt:TrainTimetable` が障害時にも都営（浅草線・大江戸線・三田線・新宿線・
 * 都電荒川線・日暮里舎人ライナー）の時刻表をGTFSから提供する。
 * 依存: adm-zip / lib/csv / lib/gtfs（fetchGtfsZipBuffer）
 */
import { fetchGtfsZipBuffer } from './gtfs.mjs';
import { parseCsvRecords } from './csv.mjs';
import { getJstDateStr, validateFlightDate } from './time.mjs';
import { getGtfsSqliteIndex, sha256Hex } from './gtfs-sqlite.mjs';

const TOEI_TRAIN_GTFS_URL = 'https://api.odpt.org/api/v4/files/Toei/data/Toei-Train-GTFS.zip';
const TOEI_GTFS_TTL = 6 * 60 * 60 * 1000; // 6時間キャッシュ

let cache = { data: null, ts: 0 };

const DAY_COLUMNS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function col(header, name) { return header.indexOf(name); }

/**
 * GTFS の CSV レコード群から検索用構造体を組み立てる（単体テスト可能）。
 */
export function parseToeiGtfsRecords({ stops = [], routes = [], trips = [], stopTimes = [], calendar = [], calendarDates = [] }) {
  // 路線名（routes.txt の route_long_name）
  const routeNames = {};
  if (routes.length > 1) {
    const routesH = routes[0];
    const ciRid = col(routesH, 'route_id');
    const ciRlong = col(routesH, 'route_long_name');
    for (const r of routes.slice(1)) {
      if (r[ciRid]) routeNames[r[ciRid]] = r[ciRlong] || r[ciRid];
    }
  }

  // trips: trip_id -> { route_id, headsign, service_id }
  const tripInfo = {};
  if (trips.length > 1) {
    const tripsH = trips[0];
    const ciRoute = col(tripsH, 'route_id');
    const ciTrip = col(tripsH, 'trip_id');
    const ciHead = col(tripsH, 'trip_headsign');
    const ciSvc = col(tripsH, 'service_id');
    for (const t of trips.slice(1)) {
      if (!t[ciTrip]) continue;
      tripInfo[t[ciTrip]] = {
        route_id: t[ciRoute] || '',
        headsign: t[ciHead] || '',
        service_id: ciSvc >= 0 ? (t[ciSvc] || '') : ''
      };
    }
  }

  // stops: stop_id -> name / name -> stop_id[]
  const stopNameToIds = {};
  const stopIdToName = {};
  if (stops.length > 1) {
    const stopsH = stops[0];
    const ciSid = col(stopsH, 'stop_id');
    const ciSname = col(stopsH, 'stop_name');
    for (const s of stops.slice(1)) {
      const id = s[ciSid], name = s[ciSname];
      if (!id || !name) continue;
      stopIdToName[id] = name;
      const key = name.replace(/\s+/g, '');
      (stopNameToIds[key] = stopNameToIds[key] || []).push(id);
    }
  }

  // stop_times: stop_id -> [{trip_id, departure}]
  const stopTimesByStop = {};
  if (stopTimes.length > 1) {
    const stH = stopTimes[0];
    const ciStTrip = col(stH, 'trip_id');
    const ciStDep = col(stH, 'departure_time');
    const ciStStop = col(stH, 'stop_id');
    for (const r of stopTimes.slice(1)) {
      const stopId = r[ciStStop], dep = r[ciStDep], tripId = r[ciStTrip];
      if (!stopId || !dep) continue;
      (stopTimesByStop[stopId] = stopTimesByStop[stopId] || []).push({ trip_id: tripId, departure: dep });
    }
  }

  // calendar.txt: service_id の曜日別・有効期間定義（#129）
  const calendarRows = [];
  if (calendar.length > 1) {
    const calH = calendar[0];
    const ciSvc = col(calH, 'service_id');
    const ciStart = col(calH, 'start_date');
    const ciEnd = col(calH, 'end_date');
    const dayIdx = DAY_COLUMNS.map(d => col(calH, d));
    for (const r of calendar.slice(1)) {
      const sid = ciSvc >= 0 ? r[ciSvc] : '';
      if (!sid) continue;
      const days = {};
      DAY_COLUMNS.forEach((d, idx) => { days[d] = dayIdx[idx] >= 0 && String(r[dayIdx[idx]]).trim() === '1'; });
      calendarRows.push({
        service_id: sid,
        days,
        start_date: ciStart >= 0 ? String(r[ciStart] || '').trim() : '',
        end_date: ciEnd >= 0 ? String(r[ciEnd] || '').trim() : ''
      });
    }
  }

  // calendar_dates.txt: 例外日（1=追加運行, 2=運休除外）（#129）
  const calendarDatesMap = new Map();
  if (calendarDates.length > 1) {
    const cdH = calendarDates[0];
    const ciSvc = col(cdH, 'service_id');
    const ciDate = col(cdH, 'date');
    const ciExc = col(cdH, 'exception_type');
    for (const r of calendarDates.slice(1)) {
      const sid = ciSvc >= 0 ? String(r[ciSvc] || '').trim() : '';
      const dt = ciDate >= 0 ? String(r[ciDate] || '').trim() : '';
      const exc = ciExc >= 0 ? String(r[ciExc] || '').trim() : '';
      if (!sid || !dt || (exc !== '1' && exc !== '2')) continue;
      if (!calendarDatesMap.has(dt)) calendarDatesMap.set(dt, []);
      calendarDatesMap.get(dt).push({ service_id: sid, exception_type: exc });
    }
  }

  return { routeNames, tripInfo, stopNameToIds, stopIdToName, stopTimesByStop, calendar: calendarRows, calendarDates: calendarDatesMap };
}

/**
 * #129: 指定日・カレンダー種別で有効な GTFS service_id の集合を返す。
 * 指定日に有効か確認できない場合は空 Set を返し、確定ダイヤとして誤表示しない。
 */
export function resolveActiveGtfsServiceIds(calendarRows = [], calendarDatesMap = new Map(), options = {}) {
  const active = new Set();
  const dateStr = options?.date || getJstDateStr();
  if (!dateStr || !validateFlightDate(dateStr)) return active;
  const compact = dateStr.replace(/-/g, '');
  const hasScheduleMeta = (calendarRows && calendarRows.length > 0) || (calendarDatesMap && calendarDatesMap.size > 0);
  if (!hasScheduleMeta) return active;

  const explicitCalendar = options?.calendar || null;
  if (explicitCalendar === 'Weekday' || explicitCalendar === 'SaturdayHoliday') {
    for (const row of (calendarRows || [])) {
      if (row.start_date && compact < row.start_date) continue;
      if (row.end_date && compact > row.end_date) continue;
      const isWd = row.days.monday || row.days.tuesday || row.days.wednesday || row.days.thursday || row.days.friday;
      const isWe = row.days.saturday || row.days.sunday;
      if (explicitCalendar === 'Weekday' && isWd && !isWe) active.add(row.service_id);
      if (explicitCalendar === 'SaturdayHoliday' && isWe && !isWd) active.add(row.service_id);
    }
    return active;
  }

  const dayKey = DAY_COLUMNS[new Date(`${dateStr}T12:00:00Z`).getUTCDay()];
  for (const row of (calendarRows || [])) {
    if (row.start_date && compact < row.start_date) continue;
    if (row.end_date && compact > row.end_date) continue;
    if (row.days[dayKey]) active.add(row.service_id);
  }
  const exceptions = calendarDatesMap instanceof Map ? (calendarDatesMap.get(compact) || []) : [];
  for (const ex of exceptions) {
    if (ex.exception_type === '1') active.add(ex.service_id);
    else if (ex.exception_type === '2') active.delete(ex.service_id);
  }
  return active;
}

async function loadToeiTrainGtfs() {
  if (cache.data && Date.now() - cache.ts < TOEI_GTFS_TTL) return cache.data;
  const { data } = await fetchAndParseToeiTrainZip();
  cache = { data, ts: Date.now() };
  return data;
}

/**
 * 読み込み済み GTFS 構造体から指定駅・指定日の都営鉄道時刻表を構築する（単体テスト可能）。
 */
export function buildToeiGtfsStationTimetable(g, stationName, options = {}) {
  const key = String(stationName || '').replace(/\s+/g, '');
  if (!key || !g) return null;
  const stopIds = g.stopNameToIds?.[key];
  if (!stopIds || !stopIds.length) return null;

  const activeServiceIds = resolveActiveGtfsServiceIds(g.calendar, g.calendarDates, options);
  if (!activeServiceIds.size) return null;

  // stop_id ごとの発車時刻（有効 service_id の trip のみ）を収集し、路線×行先でグループ化
  const byGroup = {};
  for (const stopId of stopIds) {
    for (const { trip_id, departure } of (g.stopTimesByStop[stopId] || [])) {
      const info = g.tripInfo[trip_id];
      if (!info || !info.service_id || !activeServiceIds.has(info.service_id)) continue;
      const routeName = g.routeNames[info.route_id] || info.route_id;
      const dest = info.headsign || '';
      const gk = `${routeName}|${dest}`;
      if (!byGroup[gk]) byGroup[gk] = { railway: routeName, destination: dest, times: [] };
      byGroup[gk].times.push(departure.slice(0, 5)); // "HH:MM:SS" -> "HH:MM"
    }
  }

  const lines = Object.values(byGroup)
    .map(l => ({ railway: l.railway, destination: l.destination, departure_time: [...new Set(l.times)].sort().join(', ') }))
    .sort((a, b) => a.railway.localeCompare(b.railway, 'ja') || a.destination.localeCompare(b.destination, 'ja'));
  return lines.length ? lines : null;
}

function parseToeiZipBuffer(zipBuf, AdmZip) {
  const zip = new AdmZip(Buffer.from(zipBuf));
  const readCsv = (name) => {
    const entry = zip.getEntry(name);
    return entry ? parseCsvRecords(entry.getData().toString('utf-8')) : [];
  };
  return parseToeiGtfsRecords({
    stops: readCsv('stops.txt'),
    routes: readCsv('routes.txt'),
    trips: readCsv('trips.txt'),
    stopTimes: readCsv('stop_times.txt'),
    calendar: readCsv('calendar.txt'),
    calendarDates: readCsv('calendar_dates.txt')
  });
}

async function fetchAndParseToeiTrainZip() {
  const AdmZip = (await import('adm-zip')).default;
  const zipBuf = await fetchGtfsZipBuffer({ url: TOEI_TRAIN_GTFS_URL, noDate: true }, 30000);
  return { zipBuf, data: parseToeiZipBuffer(zipBuf, AdmZip) };
}

/**
 * 指定駅の都営鉄道時刻表（GTFSベース）を返す。該当なし・有効ダイヤ未確定は null。
 * @returns {{ railway, destination, departure_time }[]} | null
 */
export async function getToeiGtfsStationTimetable(stationName, options = {}) {
  const key = String(stationName || '').replace(/\s+/g, '');
  if (!key) return null;
  if (options?.gtfsData) {
    try {
      return buildToeiGtfsStationTimetable(options.gtfsData, stationName, options);
    } catch (_) {
      return null;
    }
  }
  const gtfsIdx = options?.gtfsIndex || getGtfsSqliteIndex();
  if (gtfsIdx && gtfsIdx.enabled) {
    const queryOpts = {
      feedId: options?.feedId || 'train:Toei',
      date: options?.date,
      calendar: options?.calendar,
    };
    const hit = gtfsIdx.queryToeiTrainTimetable(stationName, queryOpts);
    if (hit.hit) return hit.lines;
    try {
      const zipBuf = await fetchGtfsZipBuffer({ url: TOEI_TRAIN_GTFS_URL, noDate: true }, 30000);
      const zipSha256 = sha256Hex(zipBuf);
      if (gtfsIdx.touchFeedIfHashMatches(queryOpts.feedId, zipSha256, TOEI_GTFS_TTL)) {
        const refreshed = gtfsIdx.queryToeiTrainTimetable(stationName, queryOpts);
        if (refreshed.hit) return refreshed.lines;
      }
      const AdmZip = (await import('adm-zip')).default;
      const parsed = parseToeiZipBuffer(zipBuf, AdmZip);
      const indexed = gtfsIdx.indexToeiTrainGtfs({
        feedId: queryOpts.feedId,
        sourceUrl: TOEI_TRAIN_GTFS_URL,
        zipSha256,
        parsed,
        ttlMs: TOEI_GTFS_TTL,
      });
      if (indexed) {
        return gtfsIdx.queryToeiTrainTimetable(stationName, queryOpts).lines;
      }
      // Fallback if indexing failed: return directly from parsed object without holding permanently in RAM
      return buildToeiGtfsStationTimetable(parsed, stationName, options);
    } catch (_) {
      const stale = gtfsIdx.queryToeiTrainTimetable(stationName, { ...queryOpts, allowStale: true });
      return stale.hit ? stale.lines : null;
    }
  }
  try {
    const g = await loadToeiTrainGtfs();
    return buildToeiGtfsStationTimetable(g, stationName, options);
  } catch (_) {
    return null; // GTFS取得・パース失敗時はフォールバックなし（従来通り NO_DATA）
  }
}
