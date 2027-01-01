/**
 * L2 persistent KV cache backed by Node.js built-in `node:sqlite`.
 *
 * Leaf module: imports ONLY `./sqlite-store.mjs`. Never calls console.log.
 * Only explicitly allowlisted semi-static cache prefixes are persisted; realtime
 * feeds (bike_share, flight_data, jma_tsunami), degraded short-TTL snapshots,
 * and arbitrary keys (such as user coordinates) are strictly excluded.
 */
import { openSqliteDb, toPlainRow } from './sqlite-store.mjs';

const SCHEMA_VERSION = 1;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024; // 64 MB
const DEFAULT_SWEEP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const DAY_MS = 86_400_000;
const MAX_STALE_TTL_MS = 7 * DAY_MS;

export const PERSISTABLE_PREFIXES = new Set([
  'railway_fare',
  'station_roman_to_ja',
  'train_timetable',
  'bus_timetable',
  'bus_graph',
  'bus_stop_geo',
  'bus_stop_station_links',
  'station_geo',
  'bus_pole_timetable',
  'ferry_gtfs',
  'gsi_emergency_shelters',
  'jma_weather',
  'running_status:railway_names',
  'running-status:railwayNameMap',
  'bus_data',
]);

export const EXCLUDED_PREFIXES = new Set([
  'bike_share',
  'flight_data',
  'jma_tsunami',
]);

function matchesPrefix(key, prefix) {
  return key === prefix || key.startsWith(`${prefix}:`);
}

export function shouldPersistCacheKey(key, ttlMs) {
  if (typeof key !== 'string' || !key) return false;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return false;
  for (const excluded of EXCLUDED_PREFIXES) {
    if (matchesPrefix(key, excluded)) return false;
  }
  if (matchesPrefix(key, 'bus_data')) {
    // Never persist short-TTL degraded snapshots (e.g., 5s breaker-OPEN fallback).
    return ttlMs >= 60_000;
  }
  for (const allowed of PERSISTABLE_PREFIXES) {
    if (matchesPrefix(key, allowed)) return true;
  }
  return false;
}

function initKvSchema(db, { reset }) {
  if (reset) {
    db.exec('DROP TABLE IF EXISTS kv_cache;');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS kv_cache (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      fetched_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      stale_until INTEGER NOT NULL,
      byte_size INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_kv_cache_stale_until ON kv_cache(stale_until);
    CREATE INDEX IF NOT EXISTS idx_kv_cache_fetched_at ON kv_cache(fetched_at);
  `);
}

export class SqliteKvCache {
  constructor({
    dbPath,
    maxBytes = DEFAULT_MAX_BYTES,
    sweepIntervalMs = DEFAULT_SWEEP_INTERVAL_MS,
    env = process.env,
  } = {}) {
    this.maxBytes = maxBytes;
    this.sweepIntervalMs = sweepIntervalMs;
    this._writeCount = 0;
    this._lastSweepAt = Date.now();
    this._handle = openSqliteDb(dbPath, {
      schemaVersion: SCHEMA_VERSION,
      initSchema: initKvSchema,
      label: 'kv-cache',
      env,
    });
    if (this._handle) {
      try {
        this._stmtGet = this._handle.db.prepare(
          'SELECT value, fetched_at, expires_at FROM kv_cache WHERE key = ? AND expires_at > ?'
        );
        this._stmtGetStale = this._handle.db.prepare(
          'SELECT value, fetched_at, expires_at FROM kv_cache WHERE key = ? AND stale_until > ?'
        );
        this._stmtUpsert = this._handle.db.prepare(`
          INSERT INTO kv_cache (key, value, fetched_at, expires_at, stale_until, byte_size)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET
            value = excluded.value,
            fetched_at = excluded.fetched_at,
            expires_at = excluded.expires_at,
            stale_until = excluded.stale_until,
            byte_size = excluded.byte_size
        `);
        this._stmtDelete = this._handle.db.prepare('DELETE FROM kv_cache WHERE key = ?');
        this._stmtClear = this._handle.db.prepare('DELETE FROM kv_cache');
        this._stmtDeleteExpired = this._handle.db.prepare('DELETE FROM kv_cache WHERE stale_until <= ?');
        this._stmtTotalBytes = this._handle.db.prepare('SELECT COALESCE(SUM(byte_size), 0) AS total FROM kv_cache');
        this._stmtOldest = this._handle.db.prepare(
          'SELECT key, byte_size FROM kv_cache ORDER BY fetched_at ASC, key ASC LIMIT 200'
        );
        this._stmtStats = this._handle.db.prepare(`
          SELECT
            COUNT(*) AS entries,
            COALESCE(SUM(CASE WHEN expires_at > ? THEN 1 ELSE 0 END), 0) AS fresh_entries,
            COALESCE(SUM(CASE WHEN expires_at <= ? AND stale_until > ? THEN 1 ELSE 0 END), 0) AS stale_entries,
            COALESCE(SUM(byte_size), 0) AS total_bytes
          FROM kv_cache
        `);
      } catch (err) {
        console.warn(`[kv-cache] Failed to prepare SQLite statements (${err?.message || err}); disabling L2 cache`);
        this.close();
      }
    }
  }

  get enabled() {
    return this._handle !== null;
  }

  get filePath() {
    return this._handle ? this._handle.filePath : null;
  }

  _readEntry(stmt, key, now) {
    if (!this._handle || !stmt) return null;
    let row;
    try {
      row = toPlainRow(stmt.get(key, now));
    } catch (err) {
      // SQLITE_BUSY 等の一時的 DB エラーでは有効なキャッシュエントリを削除しない
      console.warn(`[kv-cache] SQLite read failed (${err?.message || err})`);
      return null;
    }
    if (!row) return null;
    try {
      const data = JSON.parse(row.value);
      return {
        data,
        fetchedAt: Number(row.fetched_at),
        expiresAt: Number(row.expires_at),
      };
    } catch {
      this.delete(key);
      return null;
    }
  }

  get(key, now = Date.now()) {
    return this._readEntry(this._stmtGet, key, now);
  }

  getStale(key, now = Date.now()) {
    const entry = this._readEntry(this._stmtGetStale, key, now);
    if (!entry) return null;
    return {
      ...entry,
      ageMs: Math.max(0, now - entry.fetchedAt),
      stale: true,
    };
  }

  set(key, data, ttlMs, { staleTtlMs, now = Date.now() } = {}) {
    if (!this._handle || !shouldPersistCacheKey(key, ttlMs)) return false;
    let serialized;
    try {
      serialized = JSON.stringify(data);
    } catch {
      return false;
    }
    if (serialized === undefined) return false;
    const byteSize = Buffer.byteLength(serialized, 'utf8');
    if (byteSize > this.maxBytes) return false;

    const effectiveStaleTtl = Number.isFinite(staleTtlMs) && staleTtlMs >= ttlMs
      ? staleTtlMs
      : Math.min(MAX_STALE_TTL_MS, Math.max(ttlMs * 6, DAY_MS));
    const expiresAt = now + ttlMs;
    const staleUntil = now + effectiveStaleTtl;

    try {
      this._stmtUpsert.run(key, serialized, now, expiresAt, staleUntil, byteSize);
      this._writeCount++;
      if (this._writeCount % 50 === 0 || now - this._lastSweepAt >= this.sweepIntervalMs) {
        this.sweep(now);
      }
      return true;
    } catch (err) {
      console.warn(`[kv-cache] SQLite write failed (${err?.message || err})`);
      return false;
    }
  }

  delete(key) {
    if (!this._handle) return;
    try {
      this._stmtDelete.run(key);
    } catch {
      /* non-fatal */
    }
  }

  clear() {
    if (!this._handle) return;
    try {
      this._stmtClear.run();
    } catch {
      /* non-fatal */
    }
  }

  sweep(now = Date.now()) {
    if (!this._handle) return { expiredRemoved: 0, evictedForSize: 0 };
    this._lastSweepAt = now;
    let expiredRemoved = 0;
    let evictedForSize = 0;
    try {
      const delRes = this._stmtDeleteExpired.run(now);
      expiredRemoved = Number(delRes?.changes ?? 0);

      let totalBytes = Number(this._stmtTotalBytes.get()?.total ?? 0);
      if (totalBytes > this.maxBytes) {
        const target = Math.floor(this.maxBytes * 0.85);
        let guard = 0;
        while (totalBytes > target && guard < 100) {
          guard++;
          const oldest = this._stmtOldest.all();
          if (!oldest.length) break;
          let progressed = false;
          for (const raw of oldest) {
            const row = toPlainRow(raw);
            if (!row) continue;
            this._stmtDelete.run(row.key);
            totalBytes -= Number(row.byte_size ?? 0);
            evictedForSize++;
            progressed = true;
            if (totalBytes <= target) break;
          }
          if (!progressed) break;
        }
      }

      if (!this._handle.isMemory && (expiredRemoved > 0 || evictedForSize > 0)) {
        try { this._handle.db.exec('PRAGMA incremental_vacuum(64);'); } catch { /* ignore */ }
      }
    } catch (err) {
      console.warn(`[kv-cache] SQLite sweep failed (${err?.message || err})`);
    }
    return { expiredRemoved, evictedForSize };
  }

  stats(now = Date.now()) {
    if (!this._handle) {
      return { enabled: false, entries: 0, freshEntries: 0, staleEntries: 0, totalBytes: 0 };
    }
    try {
      const row = toPlainRow(this._stmtStats.get(now, now, now));
      return {
        enabled: true,
        entries: Number(row?.entries ?? 0),
        freshEntries: Number(row?.fresh_entries ?? 0),
        staleEntries: Number(row?.stale_entries ?? 0),
        totalBytes: Number(row?.total_bytes ?? 0),
      };
    } catch {
      return { enabled: true, entries: 0, freshEntries: 0, staleEntries: 0, totalBytes: 0 };
    }
  }

  close() {
    if (!this._handle) return;
    const h = this._handle;
    this._handle = null;
    this._stmtGet = null;
    this._stmtGetStale = null;
    this._stmtUpsert = null;
    this._stmtDelete = null;
    this._stmtClear = null;
    this._stmtDeleteExpired = null;
    this._stmtTotalBytes = null;
    this._stmtOldest = null;
    this._stmtStats = null;
    h.close();
  }
}
