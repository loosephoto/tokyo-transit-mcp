/**
 * Optional, self-healing, multi-process-safe `node:sqlite` loader & opener.
 *
 * Leaf module: imports ONLY Node.js built-ins so config.mjs / lib/* can import it
 * without circular dependencies. Never calls console.log because this module may
 * load before config.mjs redirects console.log away from MCP stdio stdout.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const DISABLE_VALUES = new Set(['off', '0', 'false']);
const CORRUPT_ERROR_RE = /corrupt|not a database|malformed|SQLITE_CORRUPT|SQLITE_NOTADB/i;
const DEFAULT_CACHE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.cache');

let _sqliteCached = false;
let _sqliteModule = null;

export function isSqliteDisabledByEnv(env = process.env) {
  const raw = env?.TOKYO_TRANSIT_SQLITE_CACHE;
  if (typeof raw !== 'string') return false;
  return DISABLE_VALUES.has(raw.trim().toLowerCase());
}

export function loadNodeSqlite() {
  if (_sqliteCached) return _sqliteModule;
  _sqliteCached = true;
  try {
    const req = createRequire(import.meta.url);
    const mod = req('node:sqlite');
    const DatabaseSync = mod?.DatabaseSync || mod?.Database || null;
    _sqliteModule = typeof DatabaseSync === 'function' ? { DatabaseSync } : null;
  } catch {
    _sqliteModule = null;
  }
  return _sqliteModule;
}

export function isSqliteAvailable(env = process.env) {
  return !isSqliteDisabledByEnv(env) && loadNodeSqlite() !== null;
}

export function isTestProcess(argv = process.argv, env = process.env) {
  if (env?.NODE_ENV === 'test') return true;
  const entry = String(argv?.[1] || '');
  return /(?:^|[/\\])tests[/\\][^/\\]+\.test\.mjs$/.test(entry)
    || /(?:^|[/\\])scripts[/\\](?:probe|test|check|audit)-[^/\\]+\.mjs$/.test(entry);
}

export function resolveDefaultDbPath(filename, envVar, { env = process.env, argv = process.argv } = {}) {
  if (isSqliteDisabledByEnv(env)) return null;
  const override = env?.[envVar];
  if (typeof override === 'string' && override.trim() !== '') {
    const trimmed = override.trim();
    if (DISABLE_VALUES.has(trimmed.toLowerCase())) return null;
    return trimmed;
  }
  if (isTestProcess(argv, env)) return ':memory:';
  return path.join(DEFAULT_CACHE_DIR, filename);
}

export function toPlainRow(row) {
  if (!row) return null;
  return { ...row };
}

function unlinkDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(`${dbPath}${suffix}`);
    } catch {
      /* missing or concurrently replaced */
    }
  }
}

function initializeHandle(DatabaseSync, dbPath, { schemaVersion, initSchema }) {
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  try {
    if (isMemory) {
      db.exec('PRAGMA temp_store = MEMORY;');
    } else {
      db.exec(
        'PRAGMA journal_mode = WAL;'
        + 'PRAGMA synchronous = NORMAL;'
        + 'PRAGMA busy_timeout = 5000;'
        + 'PRAGMA auto_vacuum = INCREMENTAL;'
        + 'PRAGMA temp_store = MEMORY;'
      );
    }
    const verRow = db.prepare('PRAGMA user_version').get();
    const currentVersion = Number(verRow?.user_version ?? 0);
    if (currentVersion !== schemaVersion) {
      db.exec('BEGIN IMMEDIATE;');
      try {
        if (typeof initSchema === 'function') {
          initSchema(db, { reset: currentVersion !== 0, previousVersion: currentVersion });
        }
        db.exec(`PRAGMA user_version = ${Number(schemaVersion)};`);
        db.exec('COMMIT;');
      } catch (err) {
        try { db.exec('ROLLBACK;'); } catch { /* ignore rollback error */ }
        throw err;
      }
    } else if (typeof initSchema === 'function') {
      initSchema(db, { reset: false, previousVersion: currentVersion });
    }
    let closed = false;
    return {
      db,
      filePath: dbPath,
      isMemory,
      close() {
        if (closed) return;
        closed = true;
        try { db.close(); } catch { /* ignore close error */ }
      },
    };
  } catch (err) {
    try { db.close(); } catch { /* ignore close error */ }
    throw err;
  }
}

export function openSqliteDb(dbPath, { schemaVersion = 1, initSchema, label = 'sqlite', env = process.env } = {}) {
  if (!dbPath || !isSqliteAvailable(env)) return null;
  const sqlite = loadNodeSqlite();
  if (!sqlite) return null;
  const { DatabaseSync } = sqlite;
  const isMemory = dbPath === ':memory:';

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return initializeHandle(DatabaseSync, dbPath, { schemaVersion, initSchema });
    } catch (err) {
      const msg = `${err?.code || ''} ${err?.message || err}`;
      if (!isMemory && attempt === 0 && CORRUPT_ERROR_RE.test(msg)) {
        console.warn(`[${label}] SQLite database corrupted (${err?.message || err}); recreating ${dbPath}`);
        unlinkDbFiles(dbPath);
        continue;
      }
      console.warn(`[${label}] SQLite unavailable (${err?.message || err}); falling back without persistence`);
      return null;
    }
  }
  return null;
}
