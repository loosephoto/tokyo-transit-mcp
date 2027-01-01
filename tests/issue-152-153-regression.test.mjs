/**
 * 回帰テスト: #152 / #153
 * - #152: SQLite 時刻表索引（odpt_train_timetable）経由の復元で東京メトロ単独駅（上野・南千住等）が
 *         NO_DATA にならないこと、stationIdTail が '.' / ':' 双方に対応すること、
 *         train_id 未設定の複数列車が 1 行に結合されないこと
 * - #153: GTFS ディスクキャッシュ（.cache/gtfs）がテストプロセス / TOKYO_TRANSIT_OFFLINE_NO_NET=1 で
 *         既定無効化され、TOKYO_TRANSIT_GTFS_CACHE_DIR で差し替え・無効化できること
 * 外部通信は axios.get モックで完全遮断する（オフライン決定的）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import axios from 'axios';
import { cache, odptBreaker } from '../src/config.mjs';
import { isSqliteAvailable } from '../src/lib/sqlite-store.mjs';
import { GtfsSqliteIndex, sha256Hex } from '../src/lib/gtfs-sqlite.mjs';
import {
  resolveDiskCacheDir,
  clearGtfsZipMemCache,
  fetchGtfsZipBuffer,
} from '../src/lib/gtfs.mjs';
import { parseToeiGtfsRecords, getToeiGtfsStationTimetable } from '../src/lib/toei-gtfs-timetable.mjs';
import {
  stationIdTail,
  stationRecordMatches,
  getTimetable,
} from '../src/handlers/timetable.mjs';

const origGet = axios.get;
const origCacheDirEnv = process.env.TOKYO_TRANSIT_GTFS_CACHE_DIR;
const origOfflineEnv = process.env.TOKYO_TRANSIT_OFFLINE_NO_NET;
let httpCalls = [];

function blockNetwork() {
  httpCalls = [];
  axios.get = async (url) => {
    httpCalls.push(String(url));
    throw new Error(`OFFLINE: ${url}`);
  };
}

function restoreEnv() {
  if (origCacheDirEnv === undefined) delete process.env.TOKYO_TRANSIT_GTFS_CACHE_DIR;
  else process.env.TOKYO_TRANSIT_GTFS_CACHE_DIR = origCacheDirEnv;
  if (origOfflineEnv === undefined) delete process.env.TOKYO_TRANSIT_OFFLINE_NO_NET;
  else process.env.TOKYO_TRANSIT_OFFLINE_NO_NET = origOfflineEnv;
}

function resetState() {
  cache._store.clear();
  odptBreaker.onSuccess();
  clearGtfsZipMemCache();
  restoreEnv();
  blockNetwork();
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    resetState();
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name} — ${err?.stack || err?.message || err}`);
  }
}

console.log('=== issue #152 / #153 regression tests ===');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokyo-issue-152-153-'));

try {
  // --------------------------------------------------
  // #152: stationIdTail / stationRecordMatches / SQLite 時刻表復元
  // --------------------------------------------------
  await test('#152: stationIdTail と stationRecordMatches が "." / ":" 両形式に対応する', () => {
    assert.equal(stationIdTail('odpt.Station:TokyoMetro.Ginza.Ueno'), 'Ueno');
    assert.equal(stationIdTail('odpt.Station:ueno'), 'ueno');
    assert.equal(stationIdTail(''), '');
    assert.equal(
      stationRecordMatches(
        {
          'odpt:destinationStation': ['odpt.Station:shibuya'],
          'odpt:trainTimetableObject': [
            { 'odpt:departureStation': 'odpt.Station:ueno', 'odpt:departureTime': '08:10' },
          ],
        },
        '上野',
        { ueno: '上野', shibuya: '渋谷' }
      ),
      true
    );
  });

  if (isSqliteAvailable()) {
    await test('#152: SQLite 索引ヒット経由で東京メトロ単独駅（上野）の時刻表が返る', async () => {
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      try {
        const now = Date.now();
        idx.indexOdptTimetable(
          'odpt.Railway:TokyoMetro.Ginza',
          'Weekday',
          [
            {
              'odpt:train': 'odpt.Train:TokyoMetro.Ginza.G0750',
              'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
              'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.Shibuya',
              'odpt:destinationStation': ['odpt.Station:TokyoMetro.Ginza.Shibuya'],
              'odpt:trainTimetableObject': [
                { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Ginza.Ueno', 'odpt:departureTime': '07:50' },
              ],
            },
            {
              'odpt:train': 'odpt.Train:TokyoMetro.Ginza.G0810',
              'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
              'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.Shibuya',
              'odpt:destinationStation': ['odpt.Station:TokyoMetro.Ginza.Shibuya'],
              'odpt:trainTimetableObject': [
                { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Ginza.Ueno', 'odpt:departureTime': '08:10' },
              ],
            },
          ],
          { ttlMs: 60_000, now }
        );
        idx.indexOdptTimetable(
          'odpt.Railway:TokyoMetro.Hibiya',
          'Weekday',
          [
            {
              'odpt:train': 'odpt.Train:TokyoMetro.Hibiya.H0820',
              'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
              'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.Nakameguro',
              'odpt:destinationStation': ['odpt.Station:TokyoMetro.Hibiya.Nakameguro'],
              'odpt:trainTimetableObject': [
                { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Hibiya.Ueno', 'odpt:departureTime': '08:20' },
              ],
            },
          ],
          { ttlMs: 60_000, now }
        );
        cache.set(cache.stationRomanToJa.key, { ueno: '上野', shibuya: '渋谷', nakameguro: '中目黒' }, 60_000);

        const res = await getTimetable(
          { station_name: '上野', date: '2027-01-04', after: '08:00', language: 'ja' },
          { _gtfsIndex: idx }
        );
        const sc = res.structuredContent;
        assert.equal(httpCalls.length, 0, 'SQLite 索引ヒットで外部通信 0 回');
        assert.equal(sc.status, 'SUCCESS', JSON.stringify(sc));
        assert.equal(sc.station, '上野');
        assert.equal(sc.total, 2, '07:50 は除外され 08:10・08:20 の 2 件が返る');
        const times = sc.timetable.map(r => r.departure_time).sort();
        assert.deepEqual(times, ['08:10', '08:20']);
        const dests = new Set(sc.timetable.map(r => r.destination));
        assert.ok(dests.has('渋谷') && dests.has('中目黒'), `行先復元の不一致: ${[...dests].join(', ')}`);
      } finally {
        idx.close();
      }
    });

    await test('#152: SQLite 索引ヒット経由の #151 フォールバック（鐘ヶ淵→南千住）が時刻表を返す', async () => {
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      try {
        const now = Date.now();
        idx.indexOdptTimetable(
          'odpt.Railway:TokyoMetro.Hibiya',
          'Weekday',
          [
            {
              'odpt:train': 'odpt.Train:TokyoMetro.Hibiya.H0830',
              'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
              'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.Nakameguro',
              'odpt:destinationStation': ['odpt.Station:TokyoMetro.Hibiya.Nakameguro'],
              'odpt:trainTimetableObject': [
                { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Hibiya.Minamisenju', 'odpt:departureTime': '08:30' },
              ],
            },
          ],
          { ttlMs: 60_000, now }
        );
        idx.indexOdptTimetable(
          'odpt.Railway:MIR.TsukubaExpress',
          'Weekday',
          [
            {
              'odpt:train': 'odpt.Train:MIR.TsukubaExpress.TX0840',
              'odpt:trainType': 'odpt.TrainType:MIR.Local',
              'odpt:railDirection': 'odpt.RailDirection:MIR.Akihabara',
              'odpt:destinationStation': ['odpt.Station:MIR.TsukubaExpress.Akihabara'],
              'odpt:trainTimetableObject': [
                { 'odpt:departureStation': 'odpt.Station:MIR.TsukubaExpress.Minamisenju', 'odpt:departureTime': '08:40' },
              ],
            },
          ],
          { ttlMs: 60_000, now }
        );
        cache.set(cache.stationRomanToJa.key, { minamisenju: '南千住', nakameguro: '中目黒', akihabara: '秋葉原' }, 60_000);

        const res = await getTimetable(
          { user_location: { lat: 35.73374, lon: 139.82052 }, date: '2027-01-04', after: '08:00', language: 'ja' },
          { _gtfsIndex: idx }
        );
        const sc = res.structuredContent;
        assert.equal(httpCalls.length, 0);
        assert.equal(sc.status, 'SUCCESS', JSON.stringify(sc));
        assert.equal(sc.station, '南千住');
        assert.equal(sc.total, 2);
        assert.equal(sc.nearest_uncovered_station.station, '鐘ヶ淵');
      } finally {
        idx.close();
      }
    });

    await test('#152: odpt:train 未設定の複数列車が SQLite 復元で 1 行に結合されない', async () => {
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      try {
        const now = Date.now();
        idx.indexOdptTimetable(
          'odpt.Railway:TokyoMetro.Ginza',
          'Weekday',
          [
            {
              'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
              'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.Shibuya',
              'odpt:destinationStation': ['odpt.Station:TokyoMetro.Ginza.Shibuya'],
              'odpt:trainTimetableObject': [
                { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Ginza.Ueno', 'odpt:departureTime': '08:05' },
              ],
            },
            {
              'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
              'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.Shibuya',
              'odpt:destinationStation': ['odpt.Station:TokyoMetro.Ginza.Shibuya'],
              'odpt:trainTimetableObject': [
                { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Ginza.Ueno', 'odpt:departureTime': '08:12' },
              ],
            },
          ],
          { ttlMs: 60_000, now }
        );
        cache.set(`${cache.trainTimetable.key}:railways`, ['odpt.Railway:TokyoMetro.Ginza'], 60_000);
        cache.set(cache.stationRomanToJa.key, { ueno: '上野', shibuya: '渋谷' }, 60_000);

        const res = await getTimetable(
          { station_name: '上野', railway: '銀座線', date: '2027-01-04', after: '08:00', language: 'ja' },
          { _gtfsIndex: idx }
        );
        const sc = res.structuredContent;
        assert.equal(httpCalls.length, 0);
        assert.equal(sc.status, 'SUCCESS', JSON.stringify(sc));
        assert.equal(sc.total, 2);
        assert.deepEqual(sc.timetable.map(r => r.departure_time), ['08:05', '08:12']);
      } finally {
        idx.close();
      }
    });
  }

  // --------------------------------------------------
  // #153: GTFS ディスクキャッシュの隔離と環境変数制御
  // --------------------------------------------------
  await test('#153: resolveDiskCacheDir の優先順位', () => {
    const prodDir = resolveDiskCacheDir({ env: {}, argv: ['node', 'src/index.mjs'] });
    assert.ok(prodDir && prodDir.endsWith(path.join('.cache', 'gtfs')), `unexpected prodDir: ${prodDir}`);

    assert.equal(
      resolveDiskCacheDir({ env: { TOKYO_TRANSIT_OFFLINE_NO_NET: '1' }, argv: ['node', 'src/index.mjs'] }),
      null
    );
    assert.equal(
      resolveDiskCacheDir({ env: {}, argv: ['node', 'tests/gtfs-sqlite.test.mjs'] }),
      null
    );
    assert.equal(
      resolveDiskCacheDir({ env: { NODE_ENV: 'test' }, argv: ['node', 'src/index.mjs'] }),
      null
    );
    assert.equal(
      resolveDiskCacheDir({
        env: { TOKYO_TRANSIT_GTFS_CACHE_DIR: tmpDir, TOKYO_TRANSIT_OFFLINE_NO_NET: '1' },
        argv: ['node', 'tests/gtfs-sqlite.test.mjs'],
      }),
      path.resolve(tmpDir)
    );
    assert.equal(
      resolveDiskCacheDir({
        env: { TOKYO_TRANSIT_GTFS_CACHE_DIR: 'off' },
        argv: ['node', 'src/index.mjs'],
      }),
      null
    );
  });

  await test('#153: fetchGtfsZipBuffer はテスト隔離時にディスクキャッシュを読まず off/未設定で隔離される', async () => {
    const zip = new AdmZip();
    zip.addFile('stops.txt', Buffer.from('stop_id,stop_name\ns1,テスト停留所\n', 'utf8'));
    const zipBuf = zip.toBuffer();
    const src = { url: 'https://example.com/issue-153-isolation.zip', noDate: true };
    const cacheDir = path.join(tmpDir, 'gtfs-disk');

    // 明示ディレクトリ指定時のみ書き込み・再読込が可能
    process.env.TOKYO_TRANSIT_GTFS_CACHE_DIR = cacheDir;
    axios.get = async () => ({ data: zipBuf });
    const written = await fetchGtfsZipBuffer(src, 5000);
    assert.equal(Buffer.compare(written, zipBuf), 0);
    assert.ok(fs.existsSync(cacheDir) && fs.readdirSync(cacheDir).some(f => f.endsWith('.zip')));

    clearGtfsZipMemCache();
    blockNetwork();
    const hit = await fetchGtfsZipBuffer(src, 5000);
    assert.equal(httpCalls.length, 0, '明示指定ディレクトリからはディスクヒットする');
    assert.equal(Buffer.compare(hit, zipBuf), 0);

    // テストプロセス既定（TOKYO_TRANSIT_GTFS_CACHE_DIR 未設定）→ ディスクキャッシュを読まず axios.get へ到達
    delete process.env.TOKYO_TRANSIT_GTFS_CACHE_DIR;
    clearGtfsZipMemCache();
    blockNetwork();
    await assert.rejects(() => fetchGtfsZipBuffer(src, 5000), /OFFLINE/);
    assert.equal(httpCalls.length, 1);

    // 'off' 指定 → 同様にディスクキャッシュを読まず axios.get へ到達
    process.env.TOKYO_TRANSIT_GTFS_CACHE_DIR = 'off';
    clearGtfsZipMemCache();
    blockNetwork();
    await assert.rejects(() => fetchGtfsZipBuffer(src, 5000), /OFFLINE/);
    assert.equal(httpCalls.length, 1);
  });

  if (isSqliteAvailable()) {
    await test('#153: getToeiGtfsStationTimetable は隔離状態で期限切れ時に確実に SQLite stale データを返す', async () => {
      delete process.env.TOKYO_TRANSIT_GTFS_CACHE_DIR;
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      try {
        const parsed = parseToeiGtfsRecords({
          stops: [['stop_id', 'stop_name'], ['S1', '浅草']],
          routes: [['route_id', 'route_long_name'], ['R1', '都営浅草線']],
          trips: [['route_id', 'trip_id', 'trip_headsign', 'service_id'], ['R1', 'T1', '西馬込', 'SVC_WD']],
          stopTimes: [['trip_id', 'departure_time', 'stop_id'], ['T1', '08:10:00', 'S1']],
          calendar: [['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'], ['SVC_WD', '1', '1', '1', '1', '1', '0', '0', '20260101', '20261231']],
        });
        idx.indexToeiTrainGtfs({
          sourceUrl: 'https://example.com/Toei-Train-GTFS.zip',
          zipSha256: sha256Hex(Buffer.from('toei-stale-153')),
          parsed,
          ttlMs: 1_000,
          staleTtlMs: 300_000,
          now: Date.now() - 60_000,
        });
        const stale = await getToeiGtfsStationTimetable('浅草', { date: '2026-12-29', gtfsIndex: idx });
        assert.deepEqual(stale, [{ railway: '都営浅草線', destination: '西馬込', departure_time: '08:10' }]);
        assert.equal(httpCalls.length, 1, 'ディスクキャッシュを迂回し OFFLINE エラーを受けて stale へ縮退する');
      } finally {
        idx.close();
      }
    });
  }
} finally {
  axios.get = origGet;
  clearGtfsZipMemCache();
  restoreEnv();
  cache._store.clear();
  odptBreaker.onSuccess();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\n=== issue #152 / #153 regression tests: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
