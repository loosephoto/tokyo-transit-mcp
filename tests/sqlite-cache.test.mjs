// node:sqlite ストア基盤・L1/L2 キャッシュ回帰テスト（完全オフライン決定的）
// 実行: node tests/sqlite-cache.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isSqliteDisabledByEnv,
  loadNodeSqlite,
  isSqliteAvailable,
  isTestProcess,
  resolveDefaultDbPath,
  toPlainRow,
  openSqliteDb,
} from '../src/lib/sqlite-store.mjs';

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
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`=== sqlite-store & L2 cache tests: ${pass} pass / ${fail} fail ===`);
if (fail > 0) process.exit(1);
