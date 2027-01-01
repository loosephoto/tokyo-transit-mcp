/**
 * Indexed relational + FTS5 (trigram) + coordinate-indexed GTFS store
 * backed by Node.js built-in `node:sqlite`.
 *
 * Leaf-ish module: imports ONLY Node built-ins, `./sqlite-store.mjs`, and `./time.mjs`
 * (no `config.mjs` cycle). Never calls `console.log`.
 */
import crypto from 'node:crypto';
import { openSqliteDb, resolveDefaultDbPath, toPlainRow } from './sqlite-store.mjs';
import { getJstDateStr, validateFlightDate } from './time.mjs';
import { isHolidayScheduleDate } from './jp-holidays.mjs';
import { haversineM } from './geo.mjs';

const SCHEMA_VERSION = 2;
const DAY_MS = 86_400_000;
const MAX_STALE_TTL_MS = 7 * DAY_MS;
const DAY_COLUMNS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function normStopName(name) {
  return String(name ?? '').replace(/\s+/g, '');
}

function finiteOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function strOrEmpty(v) {
  if (v === null || v === undefined) return '';
  return String(v);
}

function escapeFtsPhrase(query) {
  return `"${String(query).replace(/"/g, '""')}"`;
}

function escapeLike(str) {
  return String(str).replace(/[\\%_]/g, '\\$&');
}

export function formatGtfsDepartureHHMM(dep) {
  const m = String(dep ?? '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return String(dep ?? '').slice(0, 5);
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

function departureSortKey(hhmm) {
  const m = String(hhmm).match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return Number.MAX_SAFE_INTEGER;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

export function resolveActiveServiceIds(calendarRows, calendarDatesMap, options = {}) {
  const active = new Set();
  const dateStr = options?.date || getJstDateStr();
  if (!dateStr || !validateFlightDate(dateStr)) return active;
  const compact = dateStr.replace(/-/g, '');
  const hasCalendar = Array.isArray(calendarRows) && calendarRows.length > 0;
  const hasCalendarDates = calendarDatesMap instanceof Map && calendarDatesMap.size > 0;
  if (!hasCalendar && !hasCalendarDates) return active;

  const explicitCalendar = options?.calendar || null;
  if (explicitCalendar === 'Weekday' || explicitCalendar === 'SaturdayHoliday') {
    for (const row of (calendarRows || [])) {
      if (row.start_date && compact < row.start_date) continue;
      if (row.end_date && compact > row.end_date) continue;
      const isWd = Boolean(row.days.monday || row.days.tuesday || row.days.wednesday || row.days.thursday || row.days.friday);
      const isWe = Boolean(row.days.saturday || row.days.sunday);
      // 毎日運行便（isWd && isWe）も両カレンダーに含める
      if (explicitCalendar === 'Weekday' && isWd) active.add(row.service_id);
      if (explicitCalendar === 'SaturdayHoliday' && isWe) active.add(row.service_id);
    }
    const exceptions = hasCalendarDates ? (calendarDatesMap.get(compact) || []) : [];
    const dateIsHoliday = isHolidayScheduleDate(dateStr);
    const dateMatchesExplicit = (explicitCalendar === 'SaturdayHoliday' && dateIsHoliday)
      || (explicitCalendar === 'Weekday' && !dateIsHoliday);
    if (hasCalendar) {
      // calendar.txt がある場合も、指定日の calendar_dates.txt 運休除外（exception_type=2）を反映する
      for (const ex of exceptions) {
        if (ex.exception_type === '2') active.delete(ex.service_id);
        else if (ex.exception_type === '1' && dateMatchesExplicit) active.add(ex.service_id);
      }
    } else if (hasCalendarDates && dateMatchesExplicit) {
      // calendar_dates.txt 単独フィードでは要求カレンダー種別と指定日の種別が一致するときのみ採用する
      for (const ex of exceptions) {
        if (ex.exception_type === '1') active.add(ex.service_id);
      }
    }
    return active;
  }

  const dayKey = DAY_COLUMNS[new Date(`${dateStr}T12:00:00Z`).getUTCDay()];
  for (const row of (calendarRows || [])) {
    if (row.start_date && compact < row.start_date) continue;
    if (row.end_date && compact > row.end_date) continue;
    if (row.days[dayKey]) active.add(row.service_id);
  }
  const exceptions = hasCalendarDates ? (calendarDatesMap.get(compact) || []) : [];
  for (const ex of exceptions) {
    if (ex.exception_type === '1') active.add(ex.service_id);
    else if (ex.exception_type === '2') active.delete(ex.service_id);
  }
  return active;
}

function initGtfsSchema(db, { reset }) {
  if (reset) {
    db.exec(`
      DROP TABLE IF EXISTS odpt_train_timetable;
      DROP TABLE IF EXISTS odpt_timetable_meta;
      DROP TABLE IF EXISTS gtfs_stops_fts;
      DROP TABLE IF EXISTS gtfs_calendar_dates;
      DROP TABLE IF EXISTS gtfs_calendar;
      DROP TABLE IF EXISTS gtfs_stop_times;
      DROP TABLE IF EXISTS gtfs_trips;
      DROP TABLE IF EXISTS gtfs_bus_records;
      DROP TABLE IF EXISTS gtfs_route_stops;
      DROP TABLE IF EXISTS gtfs_routes;
      DROP TABLE IF EXISTS gtfs_stops;
      DROP TABLE IF EXISTS gtfs_feeds;
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS gtfs_feeds (
      feed_id TEXT PRIMARY KEY,
      feed_type TEXT NOT NULL,
      source_url TEXT NOT NULL,
      zip_sha256 TEXT NOT NULL,
      fetched_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      stale_until INTEGER NOT NULL,
      stop_count INTEGER NOT NULL DEFAULT 0,
      route_count INTEGER NOT NULL DEFAULT 0,
      meta_json TEXT
    );
    CREATE TABLE IF NOT EXISTS gtfs_stops (
      feed_id TEXT NOT NULL,
      stop_id TEXT NOT NULL,
      stop_name TEXT NOT NULL,
      norm_name TEXT NOT NULL,
      stop_lat REAL,
      stop_lon REAL,
      PRIMARY KEY (feed_id, stop_id)
    );
    CREATE INDEX IF NOT EXISTS idx_gtfs_stops_feed_norm ON gtfs_stops(feed_id, norm_name);
    CREATE INDEX IF NOT EXISTS idx_gtfs_stops_coords
      ON gtfs_stops(stop_lat, stop_lon)
      WHERE stop_lat IS NOT NULL AND stop_lon IS NOT NULL;

    CREATE TABLE IF NOT EXISTS gtfs_routes (
      feed_id TEXT NOT NULL,
      route_id TEXT NOT NULL,
      short_name TEXT NOT NULL,
      long_name TEXT NOT NULL,
      origin_stop TEXT NOT NULL DEFAULT '',
      dest_stop TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (feed_id, route_id)
    );
    CREATE TABLE IF NOT EXISTS gtfs_route_stops (
      feed_id TEXT NOT NULL,
      route_id TEXT NOT NULL,
      stop_sequence INTEGER NOT NULL,
      stop_id TEXT NOT NULL,
      stop_name TEXT NOT NULL,
      PRIMARY KEY (feed_id, route_id, stop_sequence)
    );
    CREATE INDEX IF NOT EXISTS idx_gtfs_route_stops_name ON gtfs_route_stops(stop_name);

    CREATE TABLE IF NOT EXISTS gtfs_bus_records (
      feed_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      record_json TEXT NOT NULL,
      PRIMARY KEY (feed_id, seq)
    );
    CREATE TABLE IF NOT EXISTS gtfs_trips (
      feed_id TEXT NOT NULL,
      trip_id TEXT NOT NULL,
      route_id TEXT NOT NULL,
      service_id TEXT NOT NULL DEFAULT '',
      headsign TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (feed_id, trip_id)
    );
    CREATE TABLE IF NOT EXISTS gtfs_stop_times (
      feed_id TEXT NOT NULL,
      stop_id TEXT NOT NULL,
      trip_id TEXT NOT NULL,
      departure_time TEXT NOT NULL DEFAULT '',
      stop_sequence INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_gtfs_st_feed_stop ON gtfs_stop_times(feed_id, stop_id);

    CREATE TABLE IF NOT EXISTS gtfs_calendar (
      feed_id TEXT NOT NULL,
      service_id TEXT NOT NULL,
      sunday INTEGER NOT NULL,
      monday INTEGER NOT NULL,
      tuesday INTEGER NOT NULL,
      wednesday INTEGER NOT NULL,
      thursday INTEGER NOT NULL,
      friday INTEGER NOT NULL,
      saturday INTEGER NOT NULL,
      start_date TEXT NOT NULL DEFAULT '',
      end_date TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (feed_id, service_id)
    );
    CREATE TABLE IF NOT EXISTS gtfs_calendar_dates (
      feed_id TEXT NOT NULL,
      date TEXT NOT NULL,
      service_id TEXT NOT NULL,
      exception_type TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_gtfs_cal_dates ON gtfs_calendar_dates(feed_id, date);

    CREATE VIRTUAL TABLE IF NOT EXISTS gtfs_stops_fts USING fts5(
      feed_id UNINDEXED,
      stop_id UNINDEXED,
      stop_name,
      tokenize='trigram'
    );

    CREATE TABLE IF NOT EXISTS odpt_timetable_meta (
      railway_id TEXT NOT NULL,
      calendar TEXT NOT NULL,
      fetched_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      stale_until INTEGER NOT NULL,
      train_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (railway_id, calendar)
    );
    CREATE INDEX IF NOT EXISTS idx_odpt_tt_meta_stale ON odpt_timetable_meta(stale_until);
    CREATE TABLE IF NOT EXISTS odpt_train_timetable (
      railway_id TEXT NOT NULL,
      calendar TEXT NOT NULL,
      station_tail TEXT NOT NULL,
      train_id TEXT NOT NULL DEFAULT '',
      train_type TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL DEFAULT '',
      destination_tail TEXT NOT NULL DEFAULT '',
      departure_time TEXT NOT NULL DEFAULT '',
      arrival_time TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_odpt_tt_lookup ON odpt_train_timetable(railway_id, calendar, station_tail);
  `);
}

function deleteFeedRows(db, feedId) {
  db.prepare('DELETE FROM gtfs_stops_fts WHERE feed_id = ?').run(feedId);
  db.prepare('DELETE FROM gtfs_calendar_dates WHERE feed_id = ?').run(feedId);
  db.prepare('DELETE FROM gtfs_calendar WHERE feed_id = ?').run(feedId);
  db.prepare('DELETE FROM gtfs_stop_times WHERE feed_id = ?').run(feedId);
  db.prepare('DELETE FROM gtfs_trips WHERE feed_id = ?').run(feedId);
  db.prepare('DELETE FROM gtfs_bus_records WHERE feed_id = ?').run(feedId);
  db.prepare('DELETE FROM gtfs_route_stops WHERE feed_id = ?').run(feedId);
  db.prepare('DELETE FROM gtfs_routes WHERE feed_id = ?').run(feedId);
  db.prepare('DELETE FROM gtfs_stops WHERE feed_id = ?').run(feedId);
  db.prepare('DELETE FROM gtfs_feeds WHERE feed_id = ?').run(feedId);
}

export class GtfsSqliteIndex {
  constructor({ dbPath, env = process.env } = {}) {
    this._handle = openSqliteDb(dbPath, {
      schemaVersion: SCHEMA_VERSION,
      initSchema: initGtfsSchema,
      label: 'gtfs-index',
      env,
    });
    this._stmtCache = new Map();
  }

  _stmt(sql) {
    let s = this._stmtCache.get(sql);
    if (!s) {
      s = this._handle.db.prepare(sql);
      this._stmtCache.set(sql, s);
    }
    return s;
  }

  get enabled() {
    return this._handle !== null;
  }

  get filePath() {
    return this._handle ? this._handle.filePath : null;
  }

  getFeedMeta(feedId) {
    if (!this._handle || !feedId) return null;
    try {
      const row = this._stmt('SELECT * FROM gtfs_feeds WHERE feed_id = ?').get(feedId);
      return toPlainRow(row);
    } catch {
      return null;
    }
  }

  listBusFeedIds({ allowStale = true, now = Date.now() } = {}) {
    if (!this._handle) return [];
    try {
      const sql = allowStale
        ? "SELECT feed_id FROM gtfs_feeds WHERE feed_type = 'bus' AND stale_until > ? ORDER BY feed_id ASC"
        : "SELECT feed_id FROM gtfs_feeds WHERE feed_type = 'bus' AND expires_at > ? ORDER BY feed_id ASC";
      return this._stmt(sql).all(now).map((r) => r.feed_id);
    } catch {
      return [];
    }
  }

  touchFeedIfHashMatches(feedId, zipSha256, ttlMs, { staleTtlMs, now = Date.now() } = {}) {
    if (!this._handle || !feedId || !zipSha256) return false;
    try {
      const row = this._stmt(
        'SELECT zip_sha256 FROM gtfs_feeds WHERE feed_id = ?'
      ).get(feedId);
      if (!row || row.zip_sha256 !== zipSha256) return false;
      const effectiveStaleTtl = Number.isFinite(staleTtlMs) && staleTtlMs >= ttlMs
        ? staleTtlMs
        : Math.min(MAX_STALE_TTL_MS, Math.max(ttlMs * 24, DAY_MS));
      this._stmt(
        'UPDATE gtfs_feeds SET fetched_at = ?, expires_at = ?, stale_until = ? WHERE feed_id = ?'
      ).run(now, now + ttlMs, now + effectiveStaleTtl, feedId);
      return true;
    } catch {
      return false;
    }
  }

  indexBusFeed({
    feedId,
    sourceUrl = '',
    zipSha256,
    stops = [],
    routes = [],
    routeStops = [],
    records = [],
    meta = null,
    ttlMs = 3_600_000,
    staleTtlMs,
    now = Date.now(),
  } = {}) {
    if (!this._handle || !feedId || !zipSha256) return false;
    // 空・構造異常 ZIP（0 停留所かつ 0 レコード）は索引化せずエラー扱いとし「該当なし」固定化を防ぐ
    if (stops.length === 0 && records.length === 0) return false;
    const db = this._handle.db;
    const effectiveStaleTtl = Number.isFinite(staleTtlMs) && staleTtlMs >= ttlMs
      ? staleTtlMs
      : Math.min(MAX_STALE_TTL_MS, Math.max(ttlMs * 24, DAY_MS));
    const metaJson = meta === null || meta === undefined ? null : JSON.stringify(meta);

    db.exec('BEGIN IMMEDIATE;');
    try {
      deleteFeedRows(db, feedId);

      const insFeed = db.prepare(`
        INSERT INTO gtfs_feeds (feed_id, feed_type, source_url, zip_sha256, fetched_at, expires_at, stale_until, stop_count, route_count, meta_json)
        VALUES (?, 'bus', ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insFeed.run(
        feedId,
        strOrEmpty(sourceUrl),
        strOrEmpty(zipSha256),
        now,
        now + ttlMs,
        now + effectiveStaleTtl,
        stops.length,
        routes.length,
        metaJson,
      );

      const insStop = db.prepare(
        'INSERT INTO gtfs_stops (feed_id, stop_id, stop_name, norm_name, stop_lat, stop_lon) VALUES (?, ?, ?, ?, ?, ?)'
      );
      const insFts = db.prepare(
        'INSERT INTO gtfs_stops_fts (feed_id, stop_id, stop_name) VALUES (?, ?, ?)'
      );
      for (const s of stops) {
        const stopId = strOrEmpty(s.stop_id);
        const stopName = strOrEmpty(s.stop_name || stopId);
        if (!stopId) continue;
        insStop.run(feedId, stopId, stopName, normStopName(stopName), finiteOrNull(s.stop_lat), finiteOrNull(s.stop_lon));
        insFts.run(feedId, stopId, stopName);
      }

      const insRoute = db.prepare(
        'INSERT INTO gtfs_routes (feed_id, route_id, short_name, long_name, origin_stop, dest_stop) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const r of routes) {
        insRoute.run(
          feedId,
          strOrEmpty(r.route_id),
          strOrEmpty(r.short_name),
          strOrEmpty(r.long_name),
          strOrEmpty(r.origin_stop),
          strOrEmpty(r.dest_stop),
        );
      }

      const insRouteStop = db.prepare(
        'INSERT INTO gtfs_route_stops (feed_id, route_id, stop_sequence, stop_id, stop_name) VALUES (?, ?, ?, ?, ?)'
      );
      for (const rs of routeStops) {
        insRouteStop.run(
          feedId,
          strOrEmpty(rs.route_id),
          Number(rs.stop_sequence ?? 0),
          strOrEmpty(rs.stop_id),
          strOrEmpty(rs.stop_name),
        );
      }

      const insRec = db.prepare(
        'INSERT INTO gtfs_bus_records (feed_id, seq, record_json) VALUES (?, ?, ?)'
      );
      for (let i = 0; i < records.length; i++) {
        insRec.run(feedId, i, JSON.stringify(records[i]));
      }

      db.exec('COMMIT;');
      return true;
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
      console.warn(`[gtfs-index] Failed to index bus feed ${feedId} (${err?.message || err})`);
      return false;
    }
  }

  getBusFeedRecords(feedId, { allowStale = false, now = Date.now() } = {}) {
    if (!this._handle || !feedId) return null;
    try {
      const feed = this._stmt(
        'SELECT fetched_at, expires_at, stale_until, zip_sha256 FROM gtfs_feeds WHERE feed_id = ?'
      ).get(feedId);
      if (!feed) return null;
      const isFresh = Number(feed.expires_at) > now;
      const isUsableStale = allowStale && Number(feed.stale_until) > now;
      if (!isFresh && !isUsableStale) return null;

      const rows = this._stmt(
        'SELECT record_json FROM gtfs_bus_records WHERE feed_id = ? ORDER BY seq ASC'
      ).all(feedId);
      const records = [];
      for (const r of rows) {
        records.push(JSON.parse(r.record_json));
      }
      return {
        records,
        stale: !isFresh,
        fetchedAt: Number(feed.fetched_at),
        zipSha256: String(feed.zip_sha256),
      };
    } catch (err) {
      console.warn(`[gtfs-index] Failed to read bus feed ${feedId} (${err?.message || err})`);
      return null;
    }
  }

  searchStops(query, { feedPrefix = 'bus:', limit = 30, now = Date.now() } = {}) {
    if (!this._handle) return [];
    const trimmed = String(query ?? '').trim();
    if (!trimmed) return [];
    const likeFeed = `${escapeLike(feedPrefix)}%`;
    const maxRows = Math.max(1, Math.min(200, Number(limit) || 30));
    try {
      if (trimmed.length >= 3) {
        const rows = this._stmt(`
          SELECT s.feed_id, s.stop_id, s.stop_name, s.stop_lat, s.stop_lon
          FROM gtfs_stops_fts f
          JOIN gtfs_stops s ON s.feed_id = f.feed_id AND s.stop_id = f.stop_id
          JOIN gtfs_feeds fd ON fd.feed_id = s.feed_id
          WHERE gtfs_stops_fts MATCH ? AND s.feed_id LIKE ? ESCAPE '\\' AND fd.stale_until > ?
          ORDER BY CASE WHEN s.stop_name = ? THEN 0 WHEN s.stop_name LIKE ? ESCAPE '\\' THEN 1 ELSE 2 END,
                   LENGTH(s.stop_name) ASC
          LIMIT ?
        `).all(escapeFtsPhrase(trimmed), likeFeed, now, trimmed, `${escapeLike(trimmed)}%`, maxRows);
        return rows.map(toPlainRow);
      }
      const esc = escapeLike(trimmed);
      const rows = this._stmt(`
        SELECT s.feed_id, s.stop_id, s.stop_name, s.stop_lat, s.stop_lon
        FROM gtfs_stops s
        JOIN gtfs_feeds fd ON fd.feed_id = s.feed_id
        WHERE s.feed_id LIKE ? ESCAPE '\\' AND fd.stale_until > ? AND s.stop_name LIKE ? ESCAPE '\\'
        ORDER BY CASE WHEN s.stop_name = ? THEN 0 WHEN s.stop_name LIKE ? ESCAPE '\\' THEN 1 ELSE 2 END,
                 LENGTH(s.stop_name) ASC
        LIMIT ?
      `).all(likeFeed, now, `%${esc}%`, trimmed, `${esc}%`, maxRows);
      return rows.map(toPlainRow);
    } catch (err) {
      console.warn(`[gtfs-index] searchStops failed (${err?.message || err})`);
      return [];
    }
  }

  getRoutesForStop(stopName, { feedPrefix = 'bus:', limit = 30, now = Date.now() } = {}) {
    if (!this._handle) return [];
    const raw = String(stopName ?? '').trim();
    if (!raw) return [];
    const norm = normStopName(raw);
    const likeFeed = `${escapeLike(feedPrefix)}%`;
    const maxRows = Math.max(1, Math.min(200, Number(limit) || 30));
    try {
      const rows = this._stmt(`
        SELECT rs.feed_id, rs.route_id, r.short_name, r.long_name, r.origin_stop, r.dest_stop, rs.stop_sequence
        FROM gtfs_route_stops rs
        JOIN gtfs_routes r ON r.feed_id = rs.feed_id AND r.route_id = rs.route_id
        JOIN gtfs_feeds fd ON fd.feed_id = rs.feed_id
        WHERE rs.feed_id LIKE ? ESCAPE '\\' AND fd.stale_until > ?
          AND (rs.stop_name = ? OR REPLACE(REPLACE(rs.stop_name, ' ', ''), '　', '') = ?)
        ORDER BY rs.feed_id ASC, r.short_name ASC, rs.stop_sequence ASC
        LIMIT ?
      `).all(likeFeed, now, raw, norm, maxRows);
      return rows.map(toPlainRow);
    } catch (err) {
      console.warn(`[gtfs-index] getRoutesForStop failed (${err?.message || err})`);
      return [];
    }
  }

  findNearbyStops(lat, lon, radiusM = 1000, { feedPrefix = 'bus:', limit = 10, now = Date.now() } = {}) {
    if (!this._handle) return [];
    const latNum = Number(lat);
    const lonNum = Number(lon);
    const radNum = Number(radiusM);
    if (!Number.isFinite(latNum) || !Number.isFinite(lonNum) || !Number.isFinite(radNum) || radNum <= 0) {
      return [];
    }
    const dLat = radNum / 111_320;
    const dLon = radNum / (111_320 * Math.max(0.1, Math.cos((latNum * Math.PI) / 180)));
    const likeFeed = `${escapeLike(feedPrefix)}%`;
    const maxRows = Math.max(1, Math.min(200, Number(limit) || 10));
    try {
      const candidates = this._stmt(`
        SELECT s.feed_id, s.stop_id, s.stop_name, s.stop_lat, s.stop_lon
        FROM gtfs_stops s
        JOIN gtfs_feeds fd ON fd.feed_id = s.feed_id
        WHERE s.feed_id LIKE ? ESCAPE '\\' AND fd.stale_until > ?
          AND s.stop_lat BETWEEN ? AND ?
          AND s.stop_lon BETWEEN ? AND ?
      `).all(likeFeed, now, latNum - dLat, latNum + dLat, lonNum - dLon, lonNum + dLon);
      const scored = [];
      for (const raw of candidates) {
        const c = toPlainRow(raw);
        if (!c || c.stop_lat === null || c.stop_lon === null) continue;
        const d = haversineM(latNum, lonNum, Number(c.stop_lat), Number(c.stop_lon));
        if (d <= radNum) {
          scored.push({
            feed_id: c.feed_id,
            stop_id: c.stop_id,
            stop_name: c.stop_name,
            lat: Number(c.stop_lat),
            lon: Number(c.stop_lon),
            distance_m: Math.round(d),
          });
        }
      }
      scored.sort((a, b) => a.distance_m - b.distance_m);
      return scored.slice(0, maxRows);
    } catch (err) {
      console.warn(`[gtfs-index] findNearbyStops failed (${err?.message || err})`);
      return [];
    }
  }

  indexToeiTrainGtfs({
    feedId = 'train:Toei',
    sourceUrl = '',
    zipSha256,
    parsed,
    ttlMs = 6 * 3_600_000,
    staleTtlMs,
    now = Date.now(),
  } = {}) {
    if (!this._handle || !feedId || !zipSha256 || !parsed) return false;
    const db = this._handle.db;
    const effectiveStaleTtl = Number.isFinite(staleTtlMs) && staleTtlMs >= ttlMs
      ? staleTtlMs
      : Math.min(MAX_STALE_TTL_MS, Math.max(ttlMs * 8, DAY_MS));

    const routeEntries = Object.entries(parsed.routeNames || {});
    const stopEntries = Object.entries(parsed.stopIdToName || {});
    const tripEntries = Object.entries(parsed.tripInfo || {});
    const stopTimeEntries = Object.entries(parsed.stopTimesByStop || {});
    // 空・構造異常 ZIP は索引化しない（6時間「該当なし」固定化を防ぐ）
    if (stopEntries.length === 0 || stopTimeEntries.length === 0) return false;
    const calendarRows = parsed.calendar || [];
    const calendarDates = parsed.calendarDates instanceof Map ? parsed.calendarDates : new Map();

    db.exec('BEGIN IMMEDIATE;');
    try {
      deleteFeedRows(db, feedId);

      db.prepare(`
        INSERT INTO gtfs_feeds (feed_id, feed_type, source_url, zip_sha256, fetched_at, expires_at, stale_until, stop_count, route_count, meta_json)
        VALUES (?, 'train', ?, ?, ?, ?, ?, ?, ?, NULL)
      `).run(
        feedId,
        strOrEmpty(sourceUrl),
        strOrEmpty(zipSha256),
        now,
        now + ttlMs,
        now + effectiveStaleTtl,
        stopEntries.length,
        routeEntries.length,
      );

      const insStop = db.prepare(
        'INSERT INTO gtfs_stops (feed_id, stop_id, stop_name, norm_name, stop_lat, stop_lon) VALUES (?, ?, ?, ?, NULL, NULL)'
      );
      const insFts = db.prepare(
        'INSERT INTO gtfs_stops_fts (feed_id, stop_id, stop_name) VALUES (?, ?, ?)'
      );
      for (const [stopId, stopName] of stopEntries) {
        if (!stopId || !stopName) continue;
        insStop.run(feedId, stopId, stopName, normStopName(stopName));
        insFts.run(feedId, stopId, stopName);
      }

      const insRoute = db.prepare(
        'INSERT INTO gtfs_routes (feed_id, route_id, short_name, long_name, origin_stop, dest_stop) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const [routeId, routeName] of routeEntries) {
        insRoute.run(feedId, routeId, strOrEmpty(routeName), strOrEmpty(routeName), '', '');
      }

      const insTrip = db.prepare(
        'INSERT INTO gtfs_trips (feed_id, trip_id, route_id, service_id, headsign) VALUES (?, ?, ?, ?, ?)'
      );
      for (const [tripId, info] of tripEntries) {
        insTrip.run(
          feedId,
          tripId,
          strOrEmpty(info?.route_id),
          strOrEmpty(info?.service_id),
          strOrEmpty(info?.headsign),
        );
      }

      const insSt = db.prepare(
        'INSERT INTO gtfs_stop_times (feed_id, stop_id, trip_id, departure_time, stop_sequence) VALUES (?, ?, ?, ?, ?)'
      );
      for (const [stopId, times] of Object.entries(parsed.stopTimesByStop || {})) {
        for (let i = 0; i < (times || []).length; i++) {
          const t = times[i];
          if (!t?.departure) continue;
          insSt.run(feedId, stopId, strOrEmpty(t.trip_id), strOrEmpty(t.departure), i);
        }
      }

      const insCal = db.prepare(`
        INSERT INTO gtfs_calendar (
          feed_id, service_id, sunday, monday, tuesday, wednesday, thursday, friday, saturday, start_date, end_date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const row of calendarRows) {
        if (!row?.service_id) continue;
        const d = row.days || {};
        insCal.run(
          feedId,
          row.service_id,
          d.sunday ? 1 : 0,
          d.monday ? 1 : 0,
          d.tuesday ? 1 : 0,
          d.wednesday ? 1 : 0,
          d.thursday ? 1 : 0,
          d.friday ? 1 : 0,
          d.saturday ? 1 : 0,
          strOrEmpty(row.start_date),
          strOrEmpty(row.end_date),
        );
      }

      const insCalDate = db.prepare(
        'INSERT INTO gtfs_calendar_dates (feed_id, date, service_id, exception_type) VALUES (?, ?, ?, ?)'
      );
      for (const [dt, exList] of calendarDates.entries()) {
        for (const ex of exList || []) {
          insCalDate.run(feedId, strOrEmpty(dt), strOrEmpty(ex?.service_id), strOrEmpty(ex?.exception_type));
        }
      }

      db.exec('COMMIT;');
      return true;
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
      console.warn(`[gtfs-index] Failed to index train feed ${feedId} (${err?.message || err})`);
      return false;
    }
  }

  queryToeiTrainTimetable(stationName, { feedId = 'train:Toei', date, calendar, allowStale = false, now = Date.now() } = {}) {
    if (!this._handle) return { hit: false, lines: null };
    const key = normStopName(stationName);
    try {
      const feed = this._stmt(
        'SELECT expires_at, stale_until FROM gtfs_feeds WHERE feed_id = ?'
      ).get(feedId);
      if (!feed) return { hit: false, lines: null };
      const isFresh = Number(feed.expires_at) > now;
      const isUsableStale = allowStale && Number(feed.stale_until) > now;
      if (!isFresh && !isUsableStale) return { hit: false, lines: null };

      const stale = !isFresh;
      if (!key) return { hit: true, stale, lines: null };

      const stopCheck = this._stmt(
        'SELECT 1 AS found FROM gtfs_stops WHERE feed_id = ? AND norm_name = ? LIMIT 1'
      ).get(feedId, key);
      if (!stopCheck) return { hit: true, stale, lines: null };

      const calRowsRaw = this._stmt(
        'SELECT service_id, sunday, monday, tuesday, wednesday, thursday, friday, saturday, start_date, end_date FROM gtfs_calendar WHERE feed_id = ?'
      ).all(feedId);
      const calendarRows = calRowsRaw.map((raw) => {
        const r = toPlainRow(raw);
        return {
          service_id: r.service_id,
          start_date: r.start_date || '',
          end_date: r.end_date || '',
          days: {
            sunday: r.sunday === 1,
            monday: r.monday === 1,
            tuesday: r.tuesday === 1,
            wednesday: r.wednesday === 1,
            thursday: r.thursday === 1,
            friday: r.friday === 1,
            saturday: r.saturday === 1,
          },
        };
      });

      const cdRowsRaw = this._stmt(
        'SELECT date, service_id, exception_type FROM gtfs_calendar_dates WHERE feed_id = ?'
      ).all(feedId);
      const calendarDatesMap = new Map();
      for (const raw of cdRowsRaw) {
        const r = toPlainRow(raw);
        if (!calendarDatesMap.has(r.date)) calendarDatesMap.set(r.date, []);
        calendarDatesMap.get(r.date).push({ service_id: r.service_id, exception_type: r.exception_type });
      }

      const activeServiceIds = resolveActiveServiceIds(calendarRows, calendarDatesMap, { date, calendar });
      if (!activeServiceIds.size) return { hit: true, stale, lines: null };

      const rows = this._stmt(`
        SELECT st.departure_time, t.route_id, t.service_id, t.headsign, COALESCE(r.long_name, t.route_id) AS railway_name
        FROM gtfs_stops s
        JOIN gtfs_stop_times st ON st.feed_id = s.feed_id AND st.stop_id = s.stop_id
        JOIN gtfs_trips t ON t.feed_id = st.feed_id AND t.trip_id = st.trip_id
        LEFT JOIN gtfs_routes r ON r.feed_id = t.feed_id AND r.route_id = t.route_id
        WHERE s.feed_id = ? AND s.norm_name = ?
      `).all(feedId, key);

      const byGroup = {};
      for (const raw of rows) {
        const r = toPlainRow(raw);
        if (!r || !r.service_id || !activeServiceIds.has(r.service_id)) continue;
        const routeName = r.railway_name || r.route_id;
        const dest = r.headsign || '';
        const gk = `${routeName}|${dest}`;
        if (!byGroup[gk]) byGroup[gk] = { railway: routeName, destination: dest, times: [] };
        byGroup[gk].times.push(formatGtfsDepartureHHMM(r.departure_time));
      }

      const lines = Object.values(byGroup)
        .map((l) => ({
          railway: l.railway,
          destination: l.destination,
          departure_time: [...new Set(l.times)].sort((a, b) => departureSortKey(a) - departureSortKey(b) || a.localeCompare(b)).join(', '),
        }))
        .sort((a, b) => a.railway.localeCompare(b.railway, 'ja') || a.destination.localeCompare(b.destination, 'ja'));

      return { hit: true, stale, lines: lines.length ? lines : null };
    } catch (err) {
      console.warn(`[gtfs-index] queryToeiTrainTimetable failed (${err?.message || err})`);
      return { hit: false, lines: null };
    }
  }

  /**
   * ODPT `odpt:TrainTimetable` レコード群を駅（station_tail）単位に正規化して SQLite へ永続索引化する。
   * 次回検索時に 50MB 超の JSON を再パースせず、該当駅・路線・カレンダーの行のみを高速取得できる。
   */
  indexOdptTimetable(railwayId, calendar, records = [], { ttlMs = 3_600_000, staleTtlMs, now = Date.now() } = {}) {
    if (!this._handle || !railwayId || !calendar) return false;
    if (!Array.isArray(records) || records.length === 0) return false;
    const db = this._handle.db;
    const effectiveStaleTtl = Number.isFinite(staleTtlMs) && staleTtlMs >= ttlMs
      ? staleTtlMs
      : Math.min(MAX_STALE_TTL_MS, Math.max(ttlMs * 24, DAY_MS));
    const tailOf = (id) => String(id || '').split(/[.:]/).pop()?.toLowerCase() || '';

    db.exec('BEGIN IMMEDIATE;');
    try {
      this._stmt('DELETE FROM odpt_train_timetable WHERE railway_id = ? AND calendar = ?').run(railwayId, calendar);
      this._stmt('DELETE FROM odpt_timetable_meta WHERE railway_id = ? AND calendar = ?').run(railwayId, calendar);
      this._stmt(`
        INSERT INTO odpt_timetable_meta (railway_id, calendar, fetched_at, expires_at, stale_until, train_count)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(railwayId, calendar, now, now + ttlMs, now + effectiveStaleTtl, records.length);

      const ins = this._stmt(`
        INSERT INTO odpt_train_timetable (
          railway_id, calendar, station_tail, train_id, train_type, direction, destination_tail, departure_time, arrival_time
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const rec of records) {
        const trainId = strOrEmpty(rec?.['odpt:train'] || rec?.['owl:sameAs'] || rec?.['odpt:trainNumber']);
        const trainType = strOrEmpty(rec?.['odpt:trainType']);
        const direction = strOrEmpty(rec?.['odpt:railDirection']);
        const destRaw = Array.isArray(rec?.['odpt:destinationStation'])
          ? (rec['odpt:destinationStation'][0] || '')
          : (rec?.['odpt:destinationStation'] || '');
        const destTail = tailOf(destRaw);
        const objs = Array.isArray(rec?.['odpt:trainTimetableObject']) ? rec['odpt:trainTimetableObject'] : [];
        for (const obj of objs) {
          const depTail = tailOf(obj?.['odpt:departureStation']);
          const arrTail = tailOf(obj?.['odpt:arrivalStation']);
          const depTime = strOrEmpty(obj?.['odpt:departureTime']);
          const arrTime = strOrEmpty(obj?.['odpt:arrivalTime']);
          if (depTail && arrTail && depTail === arrTail) {
            ins.run(railwayId, calendar, depTail, trainId, trainType, direction, destTail, depTime, arrTime);
          } else {
            if (depTail && depTime) {
              ins.run(railwayId, calendar, depTail, trainId, trainType, direction, destTail, depTime, '');
            }
            if (arrTail && arrTime) {
              ins.run(railwayId, calendar, arrTail, trainId, trainType, direction, destTail, '', arrTime);
            }
          }
        }
      }
      db.exec('COMMIT;');
      return true;
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
      console.warn(`[gtfs-index] indexOdptTimetable failed for ${railwayId}/${calendar} (${err?.message || err})`);
      return false;
    }
  }

  /**
   * 永続索引化された ODPT 列車時刻表から、指定路線×カレンダー×駅末尾ID集合の発着行を取得する。
   * 全路線が鮮度有効（allowStale=true 時は stale_until 有効）なら hit: true を返す。
   */
  queryOdptTimetable(railwayIds, calendar, stationTails, { allowStale = false, now = Date.now() } = {}) {
    if (!this._handle || !Array.isArray(railwayIds) || !railwayIds.length || !calendar) {
      return { hit: false, stale: false, missingRailways: Array.isArray(railwayIds) ? railwayIds : [], rows: [] };
    }
    const tails = [...new Set((stationTails || []).map((t) => String(t || '').trim().toLowerCase()).filter(Boolean))];
    try {
      const missingRailways = [];
      const hitRailways = [];
      let anyStale = false;
      const metaStmt = this._stmt(
        'SELECT expires_at, stale_until FROM odpt_timetable_meta WHERE railway_id = ? AND calendar = ?'
      );
      for (const rw of railwayIds) {
        const meta = metaStmt.get(rw, calendar);
        if (!meta) {
          missingRailways.push(rw);
          continue;
        }
        const isFresh = Number(meta.expires_at) > now;
        const isUsableStale = allowStale && Number(meta.stale_until) > now;
        if (!isFresh && !isUsableStale) {
          missingRailways.push(rw);
          continue;
        }
        if (!isFresh) anyStale = true;
        hitRailways.push(rw);
      }
      if (!tails.length || !hitRailways.length) {
        return { hit: missingRailways.length === 0, stale: anyStale, missingRailways, rows: [] };
      }
      const rwPlaceholders = hitRailways.map(() => '?').join(', ');
      const tailPlaceholders = tails.map(() => '?').join(', ');
      const rawRows = this._stmt(`
        SELECT railway_id, calendar, station_tail, train_id, train_type, direction, destination_tail, departure_time, arrival_time
        FROM odpt_train_timetable
        WHERE railway_id IN (${rwPlaceholders})
          AND calendar = ?
          AND station_tail IN (${tailPlaceholders})
      `).all(...hitRailways, calendar, ...tails);
      return {
        hit: missingRailways.length === 0,
        stale: anyStale,
        missingRailways,
        rows: rawRows.map(toPlainRow),
      };
    } catch (err) {
      console.warn(`[gtfs-index] queryOdptTimetable failed (${err?.message || err})`);
      return { hit: false, stale: false, missingRailways: railwayIds, rows: [] };
    }
  }

  sweepExpiredFeeds(now = Date.now()) {
    if (!this._handle) return 0;
    const db = this._handle.db;
    let removed = 0;
    db.exec('BEGIN IMMEDIATE;');
    try {
      const expired = db.prepare('SELECT feed_id FROM gtfs_feeds WHERE stale_until <= ?').all(now);
      for (const row of expired) {
        deleteFeedRows(db, row.feed_id);
        removed++;
      }
      const expiredTt = db.prepare('SELECT railway_id, calendar FROM odpt_timetable_meta WHERE stale_until <= ?').all(now);
      const delTtRows = this._stmt('DELETE FROM odpt_train_timetable WHERE railway_id = ? AND calendar = ?');
      const delTtMeta = this._stmt('DELETE FROM odpt_timetable_meta WHERE railway_id = ? AND calendar = ?');
      for (const row of expiredTt) {
        delTtRows.run(row.railway_id, row.calendar);
        delTtMeta.run(row.railway_id, row.calendar);
        removed++;
      }
      db.exec('COMMIT;');
      if (removed > 0 && !this._handle.isMemory) {
        try { db.exec('PRAGMA incremental_vacuum(64);'); } catch { /* ignore */ }
      }
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
      console.warn(`[gtfs-index] sweepExpiredFeeds failed (${err?.message || err})`);
    }
    return removed;
  }

  clear() {
    if (!this._handle) return;
    const db = this._handle.db;
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(`
        DELETE FROM odpt_train_timetable;
        DELETE FROM odpt_timetable_meta;
        DELETE FROM gtfs_stops_fts;
        DELETE FROM gtfs_calendar_dates;
        DELETE FROM gtfs_calendar;
        DELETE FROM gtfs_stop_times;
        DELETE FROM gtfs_trips;
        DELETE FROM gtfs_bus_records;
        DELETE FROM gtfs_route_stops;
        DELETE FROM gtfs_routes;
        DELETE FROM gtfs_stops;
        DELETE FROM gtfs_feeds;
      `);
      db.exec('COMMIT;');
    } catch {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
    }
  }

  close() {
    if (!this._handle) return;
    const h = this._handle;
    this._handle = null;
    this._stmtCache.clear();
    h.close();
  }
}

let _singleton = null;
let _singletonPath = undefined;

export function getGtfsSqliteIndex() {
  const resolved = resolveDefaultDbPath('gtfs-index.sqlite', 'TOKYO_TRANSIT_GTFS_DB');
  if (_singleton && _singletonPath === resolved) return _singleton;
  if (_singleton) {
    _singleton.close();
    _singleton = null;
  }
  _singletonPath = resolved;
  _singleton = new GtfsSqliteIndex({ dbPath: resolved });
  if (_singleton.enabled && resolved && resolved !== ':memory:') {
    _singleton.sweepExpiredFeeds();
  }
  return _singleton;
}
