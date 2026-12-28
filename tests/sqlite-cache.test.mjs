// node:sqlite ストア基盤・L1/L2 キャッシュ回帰テスト（完全オフライン決定的）
// 実行: node tests/sqlite-cache.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isSqliteDisabledByEnv,
  loadNodeSqlite,
  isSqliteAvailable,
  isTestProcess,
  resolveDefaultDbPath,
  toPlainRow,
  openSqliteDb,
} from '../src/lib/sqlite-store.mjs';
import {
  PERSISTABLE_PREFIXES,
  EXCLUDED_PREFIXES,
  shouldPersistCacheKey,
  SqliteKvCache,
} from '../src/lib/kv-cache-sqlite.mjs';
import { cache } from '../src/config.mjs';

let pass = 0;
let fail = 0;

async function test(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    fail++;
    console.error(`  ✗ ${name} — ${err?.stack || err?.message || err}`);
  }
}

console.log('=== sqlite-store & L2 cache tests ===');

const runtimeHasSqlite = loadNodeSqlite() !== null;
const disabledByEnv = isSqliteDisabledByEnv(process.env);
const activeSqlite = runtimeHasSqlite && !disabledByEnv;

if (Number(process.versions.node.split('.')[0]) >= 23 || (Number(process.versions.node.split('.')[0]) === 22 && Number(process.versions.node.split('.')[1]) >= 13)) {
  await test('Node 22.13+ では node:sqlite がロード可能', () => {
    assert.equal(runtimeHasSqlite, true);
  });
}

await test('isSqliteDisabledByEnv は off/0/false を大小文字・空白無視で判定', () => {
  assert.equal(isSqliteDisabledByEnv({ TOKYO_TRANSIT_SQLITE_CACHE: 'off' }), true);
  assert.equal(isSqliteDisabledByEnv({ TOKYO_TRANSIT_SQLITE_CACHE: ' OFF ' }), true);
  assert.equal(isSqliteDisabledByEnv({ TOKYO_TRANSIT_SQLITE_CACHE: '0' }), true);
  assert.equal(isSqliteDisabledByEnv({ TOKYO_TRANSIT_SQLITE_CACHE: 'false' }), true);
  assert.equal(isSqliteDisabledByEnv({ TOKYO_TRANSIT_SQLITE_CACHE: 'on' }), false);
  assert.equal(isSqliteDisabledByEnv({}), false);
});

await test('isTestProcess と resolveDefaultDbPath の優先順位', () => {
  assert.equal(isTestProcess(['node', '/app/tests/foo.test.mjs'], {}), true);
  assert.equal(isTestProcess(['node', 'tests\\bar.test.mjs'], {}), true);
  assert.equal(isTestProcess(['node', '/app/src/index.mjs'], { NODE_ENV: 'test' }), true);
  assert.equal(isTestProcess(['node', '/app/src/index.mjs'], {}), false);

  assert.equal(
    resolveDefaultDbPath('transit-cache.sqlite', 'TOKYO_TRANSIT_CACHE_DB', {
      env: { TOKYO_TRANSIT_SQLITE_CACHE: 'off' },
      argv: ['node', '/app/src/index.mjs'],
    }),
    null,
  );
  assert.equal(
    resolveDefaultDbPath('transit-cache.sqlite', 'TOKYO_TRANSIT_CACHE_DB', {
      env: { TOKYO_TRANSIT_CACHE_DB: 'off' },
      argv: ['node', '/app/src/index.mjs'],
    }),
    null,
  );
  assert.equal(
    resolveDefaultDbPath('transit-cache.sqlite', 'TOKYO_TRANSIT_CACHE_DB', {
      env: { TOKYO_TRANSIT_CACHE_DB: ' /tmp/custom.sqlite ' },
      argv: ['node', '/app/tests/foo.test.mjs'],
    }),
    '/tmp/custom.sqlite',
  );
  assert.equal(
    resolveDefaultDbPath('transit-cache.sqlite', 'TOKYO_TRANSIT_CACHE_DB', {
      env: {},
      argv: ['node', '/app/tests/foo.test.mjs'],
    }),
    ':memory:',
  );
  const prodPath = resolveDefaultDbPath('transit-cache.sqlite', 'TOKYO_TRANSIT_CACHE_DB', {
    env: {},
    argv: ['node', '/app/src/index.mjs'],
  });
  assert.ok(prodPath && prodPath.endsWith(path.join('.cache', 'transit-cache.sqlite')), `unexpected prodPath: ${prodPath}`);
});

await test('toPlainRow は null-prototype 行を通常オブジェクトへ変換', () => {
  assert.equal(toPlainRow(null), null);
  assert.equal(toPlainRow(undefined), null);
  const raw = Object.create(null);
  raw.a = 1;
  raw.b = 'ok';
  const plain = toPlainRow(raw);
  assert.equal(Object.getPrototypeOf(plain), Object.prototype);
  assert.deepEqual(plain, { a: 1, b: 'ok' });
});

await test('isSqliteAvailable は環境変数無効化を尊重する', () => {
  assert.equal(isSqliteAvailable({ TOKYO_TRANSIT_SQLITE_CACHE: 'off' }), false);
  assert.equal(isSqliteAvailable({}), runtimeHasSqlite);
});

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokyo-sqlite-store-'));
try {
  if (!activeSqlite) {
    await test('SQLite 非対応/無効時は openSqliteDb が例外を投げず null を返す', () => {
      const handle = openSqliteDb(path.join(tmpDir, 'disabled.sqlite'), {
        schemaVersion: 1,
        initSchema: () => {},
        label: 'test-disabled',
      });
      assert.equal(handle, null);
    });
  } else {
    await test('openSqliteDb はファイル DB を WAL モードと指定 user_version で作成する', () => {
      const dbPath = path.join(tmpDir, 'nested', 'store.sqlite');
      const handle = openSqliteDb(dbPath, {
        schemaVersion: 1,
        label: 'test-wal',
        initSchema: (db) => {
          db.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
        },
      });
      assert.ok(handle);
      assert.equal(handle.isMemory, false);
      assert.equal(handle.filePath, dbPath);
      assert.equal(handle.db.prepare('PRAGMA journal_mode').get().journal_mode.toLowerCase(), 'wal');
      assert.equal(handle.db.prepare('PRAGMA user_version').get().user_version, 1);
      handle.db.prepare('INSERT INTO items (id, name) VALUES (?, ?)').run(1, '渋谷');
      assert.equal(handle.db.prepare('SELECT name FROM items WHERE id = ?').get(1).name, '渋谷');
      handle.close();
    });

    await test('schemaVersion 更新で reset=true が渡され user_version が更新される', () => {
      const dbPath = path.join(tmpDir, 'migrate.sqlite');
      const calls = [];
      const h1 = openSqliteDb(dbPath, {
        schemaVersion: 1,
        label: 'test-v1',
        initSchema: (db, info) => {
          calls.push(info);
          db.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, val TEXT)');
          db.prepare('INSERT OR REPLACE INTO items (id, val) VALUES (1, ?)').run('old');
        },
      });
      h1.close();

      const h2 = openSqliteDb(dbPath, {
        schemaVersion: 2,
        label: 'test-v2',
        initSchema: (db, info) => {
          calls.push(info);
          if (info.reset) db.exec('DROP TABLE IF EXISTS items');
          db.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, val TEXT)');
        },
      });
      assert.ok(h2);
      assert.equal(calls.length, 2);
      assert.deepEqual(calls[0], { reset: false, previousVersion: 0 });
      assert.deepEqual(calls[1], { reset: true, previousVersion: 1 });
      assert.equal(h2.db.prepare('PRAGMA user_version').get().user_version, 2);
      assert.equal(h2.db.prepare('SELECT COUNT(*) AS cnt FROM items').get().cnt, 0);
      h2.close();
    });

    await test('破損ファイルは自動削除・再生成して自己修復する', () => {
      const dbPath = path.join(tmpDir, 'corrupt.sqlite');
      fs.writeFileSync(dbPath, 'NOT A SQLITE FILE AT ALL - CORRUPT GARBAGE');
      const handle = openSqliteDb(dbPath, {
        schemaVersion: 1,
        label: 'test-corrupt',
        initSchema: (db) => {
          db.exec('CREATE TABLE IF NOT EXISTS ok (k TEXT PRIMARY KEY)');
        },
      });
      assert.ok(handle);
      handle.db.prepare('INSERT INTO ok (k) VALUES (?)').run('recovered');
      assert.equal(handle.db.prepare('SELECT k FROM ok WHERE k = ?').get('recovered').k, 'recovered');
      handle.close();
    });

    await test('書き込み不能な親パスでは例外を投げず null に縮退する', () => {
      const blocker = path.join(tmpDir, 'not-a-dir');
      fs.writeFileSync(blocker, 'file');
      const handle = openSqliteDb(path.join(blocker, 'sub.sqlite'), {
        schemaVersion: 1,
        label: 'test-unwritable',
        initSchema: () => {},
      });
      assert.equal(handle, null);
    });
  }

  // --- kv-cache-sqlite.mjs allowlist / privacy / realtime exclusions ---
  await test('shouldPersistCacheKey は準静的キーのみ許可しリアルタイム・劣化・位置情報を除外する', () => {
    assert.ok(PERSISTABLE_PREFIXES.has('railway_fare'));
    assert.ok(EXCLUDED_PREFIXES.has('bike_share'));
    assert.ok(EXCLUDED_PREFIXES.has('flight_data'));
    assert.ok(EXCLUDED_PREFIXES.has('jma_tsunami'));

    assert.equal(shouldPersistCacheKey('railway_fare:station:渋谷', 86400000), true);
    assert.equal(shouldPersistCacheKey('bus_graph', 600000), true);
    assert.equal(shouldPersistCacheKey('bus_pole_timetable', 600000), true);
    assert.equal(shouldPersistCacheKey('gsi_emergency_shelters:13103', 21600000), true);
    assert.equal(shouldPersistCacheKey('running_status:railway_names', 21600000), true);
    assert.equal(shouldPersistCacheKey('jma_weather:130000:default', 600000), true);
    assert.equal(shouldPersistCacheKey('bus_data', 600000), true);

    assert.equal(shouldPersistCacheKey('bus_data', 5000), false);
    assert.equal(shouldPersistCacheKey('bike_share', 30000), false);
    assert.equal(shouldPersistCacheKey('flight_data:odp:https://x', 60000), false);
    assert.equal(shouldPersistCacheKey('jma_tsunami', 300000), false);
    assert.equal(shouldPersistCacheKey('user_loc:35.68,139.76', 600000), false);
    assert.equal(shouldPersistCacheKey('railway_fare:bad', 0), false);
    assert.equal(shouldPersistCacheKey('', 60000), false);
  });

  if (!activeSqlite) {
    await test('SQLite 非対応/無効時は SqliteKvCache がメモリフォールバック互換で動作する', () => {
      const kv = new SqliteKvCache({ dbPath: path.join(tmpDir, 'off-kv.sqlite') });
      assert.equal(kv.enabled, false);
      assert.equal(kv.set('railway_fare:渋谷', { fare: 200 }, 60000), false);
      assert.equal(kv.get('railway_fare:渋谷'), null);
      assert.equal(kv.getStale('railway_fare:渋谷'), null);
      cache.set('railway_fare:fallback_mem', { ok: true }, 60000);
      assert.deepEqual(cache.get('railway_fare:fallback_mem'), { ok: true });
      cache._store.clear();
      assert.equal(cache.get('railway_fare:fallback_mem'), null);
      kv.close();
    });
  } else {
    await test('SqliteKvCache は再オープンをまたいで許可キーを永続化し除外キーを保存しない', () => {
      const dbPath = path.join(tmpDir, 'kv-persist.sqlite');
      const now = 1_700_000_000_000;
      const kv1 = new SqliteKvCache({ dbPath });
      assert.equal(kv1.enabled, true);
      assert.equal(kv1.set('railway_fare:byfrom:Tokyo', [{ ic: 198 }], 86400000, { now }), true);
      assert.equal(kv1.set('bus_graph', { patterns: [1, 2] }, 600000, { now }), true);
      assert.equal(kv1.set('gsi_emergency_shelters:13103', { available: true }, 21600000, { now }), true);
      assert.equal(kv1.set('bus_data', { okCount: 3 }, 600000, { now }), true);

      assert.equal(kv1.set('bike_share', { stations: [] }, 30000, { now }), false);
      assert.equal(kv1.set('flight_data:x', { data: [] }, 60000, { now }), false);
      assert.equal(kv1.set('jma_tsunami', { alert: false }, 300000, { now }), false);
      assert.equal(kv1.set('bus_data', { degraded: true }, 5000, { now }), false);
      assert.equal(kv1.set('user_loc:35.68,139.76', { lat: 35.68 }, 600000, { now }), false);
      kv1.close();

      const kv2 = new SqliteKvCache({ dbPath });
      assert.deepEqual(kv2.get('railway_fare:byfrom:Tokyo', now + 1000)?.data, [{ ic: 198 }]);
      assert.deepEqual(kv2.get('bus_graph', now + 1000)?.data, { patterns: [1, 2] });
      assert.deepEqual(kv2.get('gsi_emergency_shelters:13103', now + 1000)?.data, { available: true });
      assert.deepEqual(kv2.get('bus_data', now + 1000)?.data, { okCount: 3 });
      assert.equal(kv2.get('bike_share', now + 1000), null);
      assert.equal(kv2.get('flight_data:x', now + 1000), null);
      assert.equal(kv2.get('jma_tsunami', now + 1000), null);
      assert.equal(kv2.get('user_loc:35.68,139.76', now + 1000), null);
      assert.equal(kv2.stats(now + 1000).entries, 4);
      kv2.close();
    });

    await test('fresh → expired(stale可) → stale期限切れ のライフサイクル', () => {
      const kv = new SqliteKvCache({ dbPath: ':memory:' });
      const now = 1_700_000_000_000;
      kv.set('gsi_emergency_shelters:13101', { available: true, features: [1] }, 1000, { staleTtlMs: 5000, now });

      assert.deepEqual(kv.get('gsi_emergency_shelters:13101', now + 500)?.data, { available: true, features: [1] });
      assert.equal(kv.get('gsi_emergency_shelters:13101', now + 1500), null);
      const stale = kv.getStale('gsi_emergency_shelters:13101', now + 1500);
      assert.ok(stale);
      assert.equal(stale.stale, true);
      assert.equal(stale.ageMs, 1500);
      assert.deepEqual(stale.data, { available: true, features: [1] });
      assert.equal(kv.getStale('gsi_emergency_shelters:13101', now + 5500), null);
      kv.close();
    });

    await test('maxBytes 上限超過時は fetched_at が古い順に自動逐出される', () => {
      const kv = new SqliteKvCache({ dbPath: ':memory:', maxBytes: 600 });
      const now = 1_700_000_000_000;
      const payload = (tag) => ({ tag, pad: 'x'.repeat(220) });
      kv.set('railway_fare:old1', payload('old1'), 86400000, { now });
      kv.set('railway_fare:old2', payload('old2'), 86400000, { now: now + 10 });
      kv.set('railway_fare:new1', payload('new1'), 86400000, { now: now + 20 });
      const res = kv.sweep(now + 30);
      assert.ok(res.evictedForSize >= 1);
      assert.equal(kv.get('railway_fare:old1', now + 30), null);
      assert.equal(kv.get('railway_fare:new1', now + 30)?.data.tag, 'new1');
      kv.close();
    });

    await test('cache._store は Map 互換で clear() が L1/L2 両方を消し L1 LRU 逐出は L2 を消さない', () => {
      assert.equal(cache._store instanceof Map, true);
      assert.equal(cache.busPoleTimetable.key, 'bus_pole_timetable');
      cache._store.clear();
      cache.set('railway_fare:lru_keep', { fare: 180 }, 86400000);
      cache._store.deleteMemoryOnly('railway_fare:lru_keep');
      assert.equal(cache._store.has('railway_fare:lru_keep'), false);
      assert.deepEqual(cache.get('railway_fare:lru_keep'), { fare: 180 });
      assert.equal(cache._store.has('railway_fare:lru_keep'), true);

      cache._store.clear();
      assert.equal(cache._store.size, 0);
      assert.equal(cache._sqlite.stats().entries, 0);
      assert.equal(cache.get('railway_fare:lru_keep'), null);
    });

    await test('同一 WAL ファイルへの 2 インスタンス同時読み書きが競合せず成功する', () => {
      const dbPath = path.join(tmpDir, 'kv-wal-multi.sqlite');
      const a = new SqliteKvCache({ dbPath });
      const b = new SqliteKvCache({ dbPath });
      const now = Date.now();
      for (let i = 0; i < 20; i++) {
        assert.equal(a.set(`railway_fare:a:${i}`, { i }, 60000, { now }), true);
        assert.equal(b.set(`railway_fare:b:${i}`, { i }, 60000, { now }), true);
      }
      assert.equal(a.get('railway_fare:b:19')?.data.i, 19);
      assert.equal(b.get('railway_fare:a:19')?.data.i, 19);
      a.close();
      b.close();
    });
  }

  await test('config.mjs の import が MCP stdio の stdout を 1 バイトも汚さない', () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const dbPath = path.join(tmpDir, 'stdout-check.sqlite');
    const proc = spawnSync(
      process.execPath,
      ['-e', "import('./src/config.mjs').then(({ cache }) => { cache.set('railway_fare:p', { v: 1 }, 60000); cache.get('railway_fare:p'); });"],
      {
        cwd: repoRoot,
        env: { ...process.env, TOKYO_TRANSIT_CACHE_DB: dbPath, ODPT_API_KEY: '' },
        encoding: 'utf8',
      },
    );
    assert.equal(proc.status, 0, proc.stderr);
    assert.equal(proc.stdout, '', `unexpected stdout bytes: ${JSON.stringify(proc.stdout)}`);
  });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`=== sqlite-store & L2 cache tests: ${pass} pass / ${fail} fail ===`);
if (fail > 0) process.exit(1);
