// node:sqlite GTFS リレーショナル / FTS5 / 空間インデックス回帰テスト（完全オフライン決定的）
// 実行: node tests/gtfs-sqlite.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import AdmZip from 'adm-zip';
import axios from 'axios';
import { cache } from '../src/config.mjs';
import { fetchGsiEmergencyShelters } from '../src/advice/earthquake.mjs';
import { isSqliteAvailable } from '../src/lib/sqlite-store.mjs';
import { sha256Hex, GtfsSqliteIndex, getGtfsSqliteIndex } from '../src/lib/gtfs-sqlite.mjs';
import { parseToeiGtfsRecords, buildToeiGtfsStationTimetable, getToeiGtfsStationTimetable } from '../src/lib/toei-gtfs-timetable.mjs';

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

console.log('=== gtfs-sqlite tests ===');

const activeSqlite = isSqliteAvailable();

await test('sha256Hex は決定的な 64 桁 hex を返す', () => {
  const h1 = sha256Hex(Buffer.from('hello-gtfs'));
  const h2 = sha256Hex(Buffer.from('hello-gtfs'));
  const h3 = sha256Hex(Buffer.from('other-gtfs'));
  assert.equal(h1.length, 64);
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
});

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokyo-gtfs-sqlite-'));
try {
  if (!activeSqlite) {
    await test('SQLite 非対応/無効時は GtfsSqliteIndex が安全に無効モードへ縮退する', () => {
      const idx = new GtfsSqliteIndex({ dbPath: path.join(tmpDir, 'off-gtfs.sqlite') });
      assert.equal(idx.enabled, false);
      assert.equal(idx.getBusFeedRecords('bus:TestBus'), null);
      assert.deepEqual(idx.searchStops('渋谷'), []);
      assert.deepEqual(idx.getRoutesForStop('表参道'), []);
      assert.deepEqual(idx.findNearbyStops(35.658, 139.701, 1000), []);
      assert.deepEqual(idx.queryToeiTrainTimetable('浅草'), { hit: false, lines: null });
      idx.close();
      assert.equal(getGtfsSqliteIndex().enabled, false);
    });
  } else {
    const sampleBusData = {
      feedId: 'bus:TestBus',
      sourceUrl: 'https://example.com/TestBus.zip',
      zipSha256: sha256Hex(Buffer.from('zip-v1')),
      stops: [
        { stop_id: 's1', stop_name: '新宿駅西口', stop_lat: 35.6909, stop_lon: 139.6995 },
        { stop_id: 's2', stop_name: '表参道交差点', stop_lat: 35.6652, stop_lon: 139.7123 },
        { stop_id: 's3', stop_name: '渋谷駅前', stop_lat: 35.6580, stop_lon: 139.7016 },
        { stop_id: 's4', stop_name: '渋谷', stop_lat: 35.6585, stop_lon: 139.7013 },
        { stop_id: 's5', stop_name: '横浜駅東口', stop_lat: 35.4662, stop_lon: 139.6223 },
        { stop_id: 's6', stop_name: '東京-駅:1*', stop_lat: null, stop_lon: undefined },
      ],
      routes: [
        { route_id: 'r1', short_name: '宿51', long_name: '新宿〜渋谷', origin_stop: '新宿駅西口', dest_stop: '渋谷駅前' },
      ],
      routeStops: [
        { route_id: 'r1', stop_sequence: 1, stop_id: 's1', stop_name: '新宿駅西口' },
        { route_id: 'r1', stop_sequence: 2, stop_id: 's2', stop_name: '表参道交差点' },
        { route_id: 'r1', stop_sequence: 3, stop_id: 's3', stop_name: '渋谷駅前' },
      ],
      records: [
        { 'odpt:note': '新宿駅西口', _operatorId: 'TestBus', _searchKeys: ['新宿駅西口'], _displayNote: '新宿駅西口' },
        { 'odpt:note': '新宿駅西口 → 渋谷駅前', _operatorId: 'TestBus', _searchKeys: ['宿51', '新宿駅西口 → 渋谷駅前'], _displayNote: '新宿駅西口 → 渋谷駅前' },
      ],
      meta: { label: 'テストバス' },
    };

    await test('バス GTFS フィードを永続化し別インスタンス（再起動相当）から読める', () => {
      const dbPath = path.join(tmpDir, 'bus-persist.sqlite');
      const now = 1_700_000_000_000;
      const idx1 = new GtfsSqliteIndex({ dbPath });
      assert.equal(idx1.enabled, true);
      assert.equal(idx1.indexBusFeed({ ...sampleBusData, ttlMs: 3600000, staleTtlMs: 10_000_000, now }), true);
      idx1.close();

      const idx2 = new GtfsSqliteIndex({ dbPath });
      const meta = idx2.getFeedMeta('bus:TestBus');
      assert.ok(meta);
      assert.equal(meta.stop_count, 6);
      assert.equal(meta.route_count, 1);

      const hit = idx2.getBusFeedRecords('bus:TestBus', { now: now + 1000 });
      assert.ok(hit);
      assert.equal(hit.stale, false);
      assert.equal(hit.records.length, 2);
      assert.equal(hit.records[0]['odpt:note'], '新宿駅西口');

      // 期限切れ後は allowStale=false で null、allowStale=true で stale=true
      assert.equal(idx2.getBusFeedRecords('bus:TestBus', { now: now + 4_000_000 }), null);
      const stale = idx2.getBusFeedRecords('bus:TestBus', { allowStale: true, now: now + 4_000_000 });
      assert.ok(stale);
      assert.equal(stale.stale, true);
      assert.equal(stale.records.length, 2);
      assert.equal(idx2.getBusFeedRecords('bus:TestBus', { allowStale: true, now: now + 11_000_000 }), null);
      idx2.close();
    });

    await test('touchFeedIfHashMatches は同一 SHA-256 で TTL を延長し不一致で false を返す', () => {
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      const now = 1_700_000_000_000;
      idx.indexBusFeed({ ...sampleBusData, ttlMs: 1000, staleTtlMs: 5000, now });
      assert.equal(idx.getBusFeedRecords('bus:TestBus', { now: now + 2000 }), null);
      assert.equal(idx.touchFeedIfHashMatches('bus:TestBus', sha256Hex(Buffer.from('zip-v2')), 10000, { now: now + 2000 }), false);
      assert.equal(idx.touchFeedIfHashMatches('bus:TestBus', sampleBusData.zipSha256, 10000, { now: now + 2000 }), true);
      const refreshed = idx.getBusFeedRecords('bus:TestBus', { now: now + 3000 });
      assert.ok(refreshed);
      assert.equal(refreshed.stale, false);
      idx.close();
    });

    await test('searchStops は 3文字以上 trigram・2文字 LIKE・FTS5 特殊文字を安全に処理する', () => {
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      idx.indexBusFeed(sampleBusData);

      const tri = idx.searchStops('新宿駅西口');
      assert.ok(tri.some((s) => s.stop_name === '新宿駅西口'));

      const two = idx.searchStops('渋谷');
      assert.equal(two[0].stop_name, '渋谷');
      assert.ok(two.some((s) => s.stop_name === '渋谷駅前'));

      const special = idx.searchStops('東京-駅:1*');
      assert.ok(special.some((s) => s.stop_name === '東京-駅:1*'));
      assert.deepEqual(idx.searchStops(''), []);
      idx.close();
    });

    await test('getRoutesForStop は起終点だけでなく途中停留所から系統を引ける', () => {
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      idx.indexBusFeed(sampleBusData);
      const routes = idx.getRoutesForStop('表参道交差点');
      assert.equal(routes.length, 1);
      assert.equal(routes[0].short_name, '宿51');
      assert.equal(routes[0].origin_stop, '新宿駅西口');
      assert.equal(routes[0].dest_stop, '渋谷駅前');
      assert.equal(routes[0].stop_sequence, 2);
      idx.close();
    });

    await test('findNearbyStops は半径内の停留所を距離昇順で返し範囲外を除外する', () => {
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      idx.indexBusFeed(sampleBusData);
      const near = idx.findNearbyStops(35.6580, 139.7016, 1500);
      assert.ok(near.length >= 2);
      assert.equal(near[0].stop_name, '渋谷駅前');
      assert.equal(near[0].distance_m, 0);
      assert.equal(near.some((s) => s.stop_name === '横浜駅東口'), false);
      assert.ok(near.every((s, i, a) => i === 0 || a[i - 1].distance_m <= s.distance_m));
      idx.close();
    });

    await test('再インデックス失敗時はトランザクションがロールバックされ既存データが残る', () => {
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      idx.indexBusFeed(sampleBusData);
      // Duplicate primary key in routes forces SQLite constraint error mid-transaction
      const ok = idx.indexBusFeed({
        ...sampleBusData,
        zipSha256: sha256Hex(Buffer.from('broken')),
        routes: [
          { route_id: 'dup', short_name: 'A', long_name: 'A' },
          { route_id: 'dup', short_name: 'B', long_name: 'B' },
        ],
      });
      assert.equal(ok, false);
      assert.equal(idx.getFeedMeta('bus:TestBus').zip_sha256, sampleBusData.zipSha256);
      assert.equal(idx.getBusFeedRecords('bus:TestBus').records.length, 2);
      idx.close();
    });

    await test('Toei Train GTFS の SQLite 検索結果が buildToeiGtfsStationTimetable と完全一致する（#129）', () => {
      const parsed = parseToeiGtfsRecords({
        stops: [
          ['stop_id', 'stop_name'],
          ['S1', '浅草'],
          ['S2', '蔵前'],
        ],
        routes: [
          ['route_id', 'route_long_name'],
          ['R1', '都営浅草線'],
        ],
        trips: [
          ['route_id', 'trip_id', 'trip_headsign', 'service_id'],
          ['R1', 'T_WD', '西馬込', 'SVC_WD'],
          ['R1', 'T_WE', '羽田空港', 'SVC_WE'],
        ],
        stopTimes: [
          ['trip_id', 'departure_time', 'stop_id'],
          ['T_WD', '08:15:00', 'S1'],
          ['T_WD', '08:05:00', 'S1'],
          ['T_WE', '09:30:00', 'S1'],
        ],
        calendar: [
          ['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'],
          ['SVC_WD', '1', '1', '1', '1', '1', '0', '0', '20260101', '20261231'],
          ['SVC_WE', '0', '0', '0', '0', '0', '1', '1', '20260101', '20261231'],
        ],
        calendarDates: [
          ['service_id', 'date', 'exception_type'],
          ['SVC_WD', '20261228', '2'], // 月曜だが平日運休
          ['SVC_WE', '20261228', '1'], // 月曜だが土休日追加運行
        ],
      });

      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      const now = 1_700_000_000_000;
      assert.equal(idx.indexToeiTrainGtfs({
        sourceUrl: 'https://example.com/Toei-Train-GTFS.zip',
        zipSha256: sha256Hex(Buffer.from('toei-v1')),
        parsed,
        ttlMs: 1000,
        staleTtlMs: 10000,
        now,
      }), true);

      const cases = [
        { date: '2026-12-29' }, // 火曜 → 平日
        { date: '2026-12-27' }, // 日曜 → 土休日
        { date: '2026-12-28' }, // 例外日 → 土休日
        { date: '2026-12-29', calendar: 'SaturdayHoliday' },
        { date: '2026-12-27', calendar: 'Weekday' },
        { date: '2027-01-10' }, // 有効期間外 → null
      ];
      for (const opt of cases) {
        const expected = buildToeiGtfsStationTimetable(parsed, '浅草', opt);
        const actual = idx.queryToeiTrainTimetable('浅草', { ...opt, now: now + 100 });
        assert.equal(actual.hit, true);
        assert.equal(actual.stale, false);
        assert.deepEqual(actual.lines, expected, `mismatch for ${JSON.stringify(opt)}`);
      }

      // 期限切れ → hit: false; allowStale: true → hit: true, stale: true
      assert.deepEqual(idx.queryToeiTrainTimetable('浅草', { date: '2026-12-29', now: now + 2000 }), { hit: false, lines: null });
      const stale = idx.queryToeiTrainTimetable('浅草', { date: '2026-12-29', allowStale: true, now: now + 2000 });
      assert.equal(stale.hit, true);
      assert.equal(stale.stale, true);
      assert.deepEqual(stale.lines, buildToeiGtfsStationTimetable(parsed, '浅草', { date: '2026-12-29' }));

      // calendar メタデータ無しは #129 方針で null
      const parsedNoCal = parseToeiGtfsRecords({
        stops: [['stop_id', 'stop_name'], ['S1', '浅草']],
        routes: [['route_id', 'route_long_name'], ['R1', '都営浅草線']],
        trips: [['route_id', 'trip_id', 'trip_headsign', 'service_id'], ['R1', 'T1', '西馬込', 'SVC']],
        stopTimes: [['trip_id', 'departure_time', 'stop_id'], ['T1', '08:00:00', 'S1']],
      });
      idx.indexToeiTrainGtfs({
        feedId: 'train:ToeiNoCal',
        sourceUrl: 'https://example.com/nocal.zip',
        zipSha256: sha256Hex(Buffer.from('nocal')),
        parsed: parsedNoCal,
        ttlMs: 60000,
        now,
      });
      const noCalRes = idx.queryToeiTrainTimetable('浅草', { feedId: 'train:ToeiNoCal', date: '2026-12-29', now: now + 10 });
      assert.deepEqual(noCalRes, { hit: true, stale: false, lines: null });
      idx.close();
    });

    await test('sweepExpiredFeeds は stale_until 経過フィードを全テーブルから削除する', () => {
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      const now = 1_700_000_000_000;
      idx.indexBusFeed({ ...sampleBusData, ttlMs: 1000, staleTtlMs: 2000, now });
      assert.equal(idx.sweepExpiredFeeds(now + 1500), 0);
      assert.equal(idx.sweepExpiredFeeds(now + 2500), 1);
      assert.equal(idx.getFeedMeta('bus:TestBus'), null);
      assert.deepEqual(idx.searchStops('新宿駅西口'), []);
      assert.deepEqual(idx.getRoutesForStop('表参道交差点'), []);
      idx.close();
    });

    await test('gtfs-bus-worker.mjs は Worker スレッド上で SQLite へ途中停留所・座標・レコードを永続化する', async () => {
      const zip = new AdmZip();
      zip.addFile('stops.txt', Buffer.from(
        'stop_id,stop_name,stop_lat,stop_lon\n'
        + 's1,新宿駅西口,35.6909,139.6995\n'
        + 's2,代々木公園交差点,35.6710,139.6940\n'
        + 's3,渋谷駅前,35.6580,139.7016\n',
        'utf8',
      ));
      zip.addFile('routes.txt', Buffer.from(
        'route_id,route_short_name,route_long_name\n'
        + 'r1,宿51,新宿駅西口〜渋谷駅前\n',
        'utf8',
      ));
      zip.addFile('trips.txt', Buffer.from(
        'route_id,trip_id,service_id\n'
        + 'r1,t1,wk\n',
        'utf8',
      ));
      zip.addFile('stop_times.txt', Buffer.from(
        'trip_id,stop_id,stop_sequence,departure_time\n'
        + 't1,s1,1,08:00:00\n'
        + 't1,s2,2,08:12:00\n'
        + 't1,s3,3,08:25:00\n',
        'utf8',
      ));
      const zipBuf = zip.toBuffer();
      const zipSha256 = sha256Hex(zipBuf);
      const dbPath = path.join(tmpDir, 'worker-bus.sqlite');

      const msg = await new Promise((resolve, reject) => {
        const worker = new Worker(new URL('../src/lib/gtfs-bus-worker.mjs', import.meta.url), {
          workerData: {
            zipBuf,
            src: {
              operatorId: 'WorkerBus',
              label: 'ワーカーバス',
              labelEn: 'Worker Bus',
              labelZh: 'Worker巴士',
              website: 'https://example.com',
              name: 'ワーカーバス',
              url: 'https://example.com/worker.zip',
            },
            dbPath,
            feedId: 'bus:WorkerBus',
            zipSha256,
            ttlMs: 3600000,
          },
        });
        worker.once('message', (m) => { worker.terminate(); resolve(m); });
        worker.once('error', (e) => { worker.terminate(); reject(e); });
      });

      assert.equal(msg.error, undefined);
      assert.equal(msg.indexedInWorker, true);
      assert.ok(Array.isArray(msg.records) && msg.records.length === 4);

      const reader = new GtfsSqliteIndex({ dbPath });
      const rec = reader.getBusFeedRecords('bus:WorkerBus');
      assert.ok(rec && rec.records.length === 4);
      const routes = reader.getRoutesForStop('代々木公園交差点');
      assert.equal(routes.length, 1);
      assert.equal(routes[0].short_name, '宿51');
      assert.equal(routes[0].origin_stop, '新宿駅西口');
      assert.equal(routes[0].dest_stop, '渋谷駅前');
      assert.equal(routes[0].stop_sequence, 2);
      const near = reader.findNearbyStops(35.6710, 139.6940, 200);
      assert.equal(near.length, 1);
      assert.equal(near[0].stop_name, '代々木公園交差点');
      assert.ok(reader.searchStops('代々木公園').some((s) => s.stop_name === '代々木公園交差点'));
      reader.close();
    });

    await test('getToeiGtfsStationTimetable は SQLite fresh ヒットおよび通信失敗時の stale フォールバックを行う', async () => {
      const dbPath = path.join(tmpDir, 'toei-handler.sqlite');
      const idx = new GtfsSqliteIndex({ dbPath });
      const parsed = parseToeiGtfsRecords({
        stops: [['stop_id', 'stop_name'], ['S1', '浅草']],
        routes: [['route_id', 'route_long_name'], ['R1', '都営浅草線']],
        trips: [['route_id', 'trip_id', 'trip_headsign', 'service_id'], ['R1', 'T1', '西馬込', 'SVC_WD']],
        stopTimes: [['trip_id', 'departure_time', 'stop_id'], ['T1', '08:10:00', 'S1']],
        calendar: [['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'], ['SVC_WD', '1', '1', '1', '1', '1', '0', '0', '20260101', '20261231']],
      });
      const pastNow = Date.now() - 10_000;
      idx.indexToeiTrainGtfs({
        sourceUrl: 'https://example.com/Toei-Train-GTFS.zip',
        zipSha256: sha256Hex(Buffer.from('toei-fresh')),
        parsed,
        ttlMs: 60_000,
        staleTtlMs: 300_000,
        now: pastNow,
      });

      const origGet = axios.get;
      let calls = 0;
      axios.get = async () => { calls++; throw new Error('OFFLINE'); };
      try {
        // Fresh hit: HTTP 0 回
        const fresh = await getToeiGtfsStationTimetable('浅草', { date: '2026-12-29', gtfsIndex: idx });
        assert.equal(calls, 0);
        assert.deepEqual(fresh, [{ railway: '都営浅草線', destination: '西馬込', departure_time: '08:10' }]);

        // Expired → offline fallback returns stale
        idx.indexToeiTrainGtfs({
          sourceUrl: 'https://example.com/Toei-Train-GTFS.zip',
          zipSha256: sha256Hex(Buffer.from('toei-expired')),
          parsed,
          ttlMs: 1_000,
          staleTtlMs: 300_000,
          now: Date.now() - 60_000,
        });
        const stale = await getToeiGtfsStationTimetable('浅草', { date: '2026-12-29', gtfsIndex: idx });
        assert.deepEqual(stale, [{ railway: '都営浅草線', destination: '西馬込', departure_time: '08:10' }]);
      } finally {
        axios.get = origGet;
        idx.close();
      }
    });

    await test('fetchGsiEmergencyShelters は期限切れ＋通信障害時に SQLite の stale 避難所データを返す', async () => {
      cache._store.clear();
      const key = `${cache.gsiEmergencyShelters.key}:13103`;
      const pastNow = Date.now() - 10_000;
      cache._sqlite.set(
        key,
        { available: true, source_url: 'https://example.com/13103.geojson', features: [{ type: 'Feature' }] },
        1_000,
        { staleTtlMs: 300_000, now: pastNow },
      );

      const origGet = axios.get;
      axios.get = async () => { throw new Error('NETWORK_DOWN'); };
      try {
        const res = await fetchGsiEmergencyShelters('13103');
        assert.equal(res.available, true);
        assert.equal(res.stale, true);
        assert.ok(res.cached_at);
        assert.equal(res.features.length, 1);
      } finally {
        axios.get = origGet;
        cache._store.clear();
      }
    });
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`=== gtfs-sqlite tests: ${pass} pass / ${fail} fail ===`);
if (fail > 0) process.exit(1);
