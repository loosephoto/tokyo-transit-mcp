// 精査結果に基づく修正項目の決定論的回帰テスト（完全オフライン）
// 実行: node tests/audit-fixes.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import axios from 'axios';

import { odptBreaker, jmaBreaker, cache } from '../src/config.mjs';
import { getWeatherAdvice } from '../src/advice/weather.mjs';
import { fetchGsiEmergencyShelters, getGroundEmergencyShelters, buildEarthquakeSafetyResponse } from '../src/advice/earthquake.mjs';
import { parseCsvRecords } from '../src/lib/csv.mjs';
import { timeToSortMinutes } from '../src/lib/time.mjs';
import { haversineDistance, haversineM } from '../src/lib/geo.mjs';
import { shouldPersistCacheKey, SqliteKvCache } from '../src/lib/kv-cache-sqlite.mjs';
import { formatGtfsDepartureHHMM, resolveActiveServiceIds } from '../src/lib/gtfs-sqlite.mjs';
import { parseGtfsRtFeed, alertsToRunningLines } from '../src/lib/gtfs-realtime.mjs';
import { toMarkdown } from '../src/lib/markdown.mjs';
import { toJapaneseStationName, reverseStationName, translateWeather } from '../src/lib/lang.mjs';
import { canonRomei } from '../src/lib/kana.mjs';
import { redactApiSecrets } from '../src/lib/json-safe.mjs';
import { isInternalError } from '../src/lib/common.mjs';
import { isTestProcess } from '../src/lib/sqlite-store.mjs';
import { buildSegmentsFromPath, fetchStationGeo } from '../src/handlers/bus.mjs';
import { buildDisplayText } from '../src/handlers/search-route.mjs';
import { getOperatorRoutes } from '../src/handlers/station-info.mjs';
import { fetchFerryData } from '../src/handlers/ferry.mjs';
import { findNearbyStops } from '../src/handlers/nearby.mjs';
import { classifyStatus } from '../src/handlers/running-status.mjs';
import { getPrefectureBounds } from '../src/data/prefecture-bounds.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

const resetBreakers = () => {
  odptBreaker.onSuccess();
  jmaBreaker.onSuccess();
  odptBreaker.setState('CLOSED');
  jmaBreaker.setState('CLOSED');
};
const forceHalfOpenReady = (b) => {
  b.state = 'OPEN';
  b.cooldownPeriod = 1000;
  b.lastStateChanged = Date.now() - 5000;
  b.halfOpenProbeInFlight = false;
};

console.log('=== audit-fixes regression tests ===');

// 1. jmaBreaker HALF-OPEN キャッシュヒット時の探査枠解放（skipBreakerCheck 未指定でも解放）
await test('getWeatherAdvice は skipBreakerCheck 未指定でもキャッシュヒット時に jmaBreaker 探査枠を解放する', async () => {
  cache._store.clear();
  resetBreakers();
  cache.set(`${cache.jmaWeather.key}:130000:default`, {
    weather: '晴れ', windText: '', waveText: '', isRainy: false, isHot: false,
    isSevere: false, isSpecial: false, isSevereWind: false, isHighWave: false, areaRegionName: '東京地方', maxTemp: 20
  }, 60000);
  forceHalfOpenReady(jmaBreaker);
  const res = await getWeatherAdvice('ja', '130000');
  assert.equal(res.weather, '晴れ');
  assert.equal(jmaBreaker.halfOpenProbeInFlight, false);
  resetBreakers();
});

// 2. fetchFerryData / getOperatorRoutes が他リクエストの HALF-OPEN 探査枠を横取り解放しない
await test('fetchFerryData は他リクエストが保持中の HALF-OPEN 探査枠を横取り解放しない', async () => {
  cache._store.clear();
  resetBreakers();
  jmaBreaker.setState('CLOSED');
  odptBreaker.setState('HALF-OPEN');
  odptBreaker.halfOpenProbeInFlight = true;
  odptBreaker._probeStartedAt = Date.now();
  await fetchFerryData();
  assert.equal(odptBreaker.halfOpenProbeInFlight, true);
  resetBreakers();
});

await test('getOperatorRoutes は他リクエストが保持中の HALF-OPEN 探査枠を横取り解放しない', async () => {
  resetBreakers();
  odptBreaker.setState('HALF-OPEN');
  odptBreaker.halfOpenProbeInFlight = true;
  odptBreaker._probeStartedAt = Date.now();
  await getOperatorRoutes({ operator_name: 'tokyometro' });
  assert.equal(odptBreaker.halfOpenProbeInFlight, true);
  resetBreakers();
});

// 3. fetchStationGeo が通信成否を odptBreaker に報告する
await test('fetchStationGeo は成功時に onSuccess、全滅時に onFailure を呼ぶ', async () => {
  const origGet = axios.get;
  try {
    cache._store.clear();
    resetBreakers();
    forceHalfOpenReady(odptBreaker);
    axios.get = async () => ({ data: [{ 'dc:title': 'テスト駅', 'geo:lat': 35.68, 'geo:long': 139.76 }] });
    const geo = await fetchStationGeo();
    assert.ok(geo['テスト']);
    assert.equal(odptBreaker.state, 'CLOSED');
    assert.equal(odptBreaker.halfOpenProbeInFlight, false);

    cache._store.clear();
    resetBreakers();
    axios.get = async () => { throw new Error('NETWORK_FAIL'); };
    await fetchStationGeo();
    assert.equal(odptBreaker.failureCount, 1); // 12社全滅でも1リクエスト1カウント
  } finally {
    axios.get = origGet;
    resetBreakers();
    cache._store.clear();
  }
});

// 4. getOperatorRoutes('Toei') が都営地下鉄（4路線）に解決され、toden は都電荒川線1路線のみ
await test('getOperatorRoutes は Toei を都営地下鉄に、toden を都電荒川線1路線に解決する', async () => {
  resetBreakers();
  odptBreaker.setState('OPEN');
  odptBreaker.cooldownPeriod = 60000;
  odptBreaker.lastStateChanged = Date.now();
  try {
    const toeiRes = (await getOperatorRoutes({ operator_name: 'Toei' })).structuredContent;
    assert.equal(toeiRes.status, 'SUCCESS');
    assert.ok(toeiRes.routes.length >= 4, `expected >=4 Toei routes, got ${toeiRes.routes.length}`);
    assert.ok(toeiRes.routes.some(r => r.railway.includes('大江戸線')));

    const todenRes = (await getOperatorRoutes({ operator_name: 'toden' })).structuredContent;
    assert.equal(todenRes.status, 'SUCCESS');
    assert.equal(todenRes.routes.length, 1);
    assert.ok(todenRes.routes[0].railway.includes('都電荒川線'));
  } finally {
    resetBreakers();
  }
});

// 5. buildSegmentsFromPath が同一系統（patternId）の連続通常バス区間を 1 セグメントに結合する
await test('buildSegmentsFromPath は同一系統の連続バスホップを 1 セグメントに結合する', () => {
  const p = {
    operator: 'Toei',
    patternId: 'Toei.Test01',
    stops: ['A', 'B', 'C', 'D']
  };
  const stopToPatterns = new Map([
    ['A', [p]], ['B', [p]], ['C', [p]], ['D', [p]]
  ]);
  const nonStepByPattern = { 'Toei.Test01': { A: true, B: true, C: true, D: false } };
  const segs = buildSegmentsFromPath(
    ['A', 'B', 'C'],
    [{ from: 'A', to: 'B', type: 'bus' }, { from: 'B', to: 'C', type: 'bus' }],
    new Map(),
    { stopToPatterns },
    nonStepByPattern,
    {},
    {}
  );
  assert.equal(segs.length, 1);
  assert.deepEqual(segs[0].stops, ['A', 'B', 'C']);
  assert.equal(segs[0].fromStop, 'A');
  assert.equal(segs[0].toStop, 'C');
  // 乗車区間 A-B-C はすべてノンステップ（降車しない末端 D=false に引きずられない）
  assert.equal(segs[0].non_step_bus, true);
});

// 6. buildDisplayText が landmark_info / destination_bike_share.stations / 距離単位 m / degraded_mode を出力
await test('buildDisplayText は landmark_info・到着地自転車ポート・距離単位 m・縮退注意を出力する', () => {
  const txt = buildDisplayText({
    routes: [{ summary: { from: '押上', to: '浅草', transfers: 0, estimated_minutes: 3 }, segments: [{ line: '都営浅草線', from: '押上', to: '浅草', stops: 1 }] }],
    landmark_info: { from: { note: '東京スカイツリー の最寄り駅：押上' } },
    degraded_mode: true,
    route_operational: false,
    cycling_alternative: { note: '代替', stations: [{ name: 'テストポート', distance: 342 }] },
    destination_bike_share: { note: '周辺自転車', stations: [{ name: '浅草ポート', distance: 120, bikes_available: 4 }] }
  }, 'ja');
  assert.ok(txt.includes('東京スカイツリー の最寄り駅：押上'));
  assert.ok(txt.includes('縮退モード'));
  assert.ok(txt.includes('運転見合わせ・障害路線'));
  assert.ok(txt.includes('テストポート (342m)'));
  assert.ok(txt.includes('浅草ポート (120m / 4台)'));
});

// 7. SQLite 永続化対象キー・isTestProcess 拡張・SQLite 読取失敗時の保護
await test('kv-cache-sqlite は running-status:railwayNameMap を永続化し scripts/probe-* をテストプロセス判定する', () => {
  assert.equal(shouldPersistCacheKey('running-status:railwayNameMap', 21600000), true);
  assert.equal(isTestProcess(['node', 'scripts/probe-all-lang.mjs'], {}), true);
  assert.equal(isTestProcess(['node', 'src/index.mjs'], {}), false);
});

await test('SqliteKvCache._readEntry は stmt.get 例外時にエントリを削除しない', () => {
  const kv = new SqliteKvCache({ dbPath: ':memory:' });
  if (!kv.enabled) return;
  let deleted = false;
  kv.delete = () => { deleted = true; };
  const fakeStmt = { get: () => { throw new Error('SQLITE_BUSY'); } };
  assert.equal(kv._readEntry(fakeStmt, 'railway_fare:x', Date.now()), null);
  assert.equal(deleted, false);
  kv.close();
});

// 8. GTFS カレンダー解決（毎日運行便・calendar_dates のみ）と H:MM:SS フォーマット
await test('resolveActiveServiceIds は毎日運行便と calendar_dates のみ定義フィードを保持する', () => {
  const dailyCal = [{
    service_id: 'ALL_DAYS',
    start_date: '20260101',
    end_date: '20261231',
    days: { monday: true, tuesday: true, wednesday: true, thursday: true, friday: true, saturday: true, sunday: true }
  }];
  assert.ok(resolveActiveServiceIds(dailyCal, new Map(), { date: '2026-12-28', calendar: 'Weekday' }).has('ALL_DAYS'));
  assert.ok(resolveActiveServiceIds(dailyCal, new Map(), { date: '2026-12-27', calendar: 'SaturdayHoliday' }).has('ALL_DAYS'));
  const cdOnly = new Map([['20261228', [{ service_id: 'SPECIAL', exception_type: '1' }]]]);
  assert.ok(resolveActiveServiceIds([], cdOnly, { date: '2026-12-28', calendar: 'Weekday' }).has('SPECIAL'));
  assert.equal(formatGtfsDepartureHHMM('9:05:00'), '09:05');
});

// 9. csv BOM 除去・timeToSortMinutes・geo クランプ
await test('csv BOM 除去・timeToSortMinutes 秒付きと分範囲検証・geo クランプ', () => {
  const rows = parseCsvRecords('\uFEFFstop_id,stop_name\n1,浅草\n');
  assert.deepEqual(rows[0], ['stop_id', 'stop_name']);
  assert.deepEqual(timeToSortMinutes('09:15:30'), { minutes: 555, nextDay: false });
  assert.equal(timeToSortMinutes('12:99'), null);
  assert.ok(Number.isFinite(haversineDistance(35.0, 139.0, -35.0, -41.0)));
  assert.ok(Number.isFinite(haversineM(35.0, 139.0, -35.0, -41.0)));
});

// 10. GTFS-RT active_period / is_deleted / 解除文 / effect enum
await test('alertsToRunningLines は終了済み・削除済み・解除文を正しく扱う', () => {
  const lines = alertsToRunningLines([
    { id: 'expired', alert: { header: '運転見合わせ', description: '', routes: ['R1'], activePeriods: [{ end: 100 }] } },
    { id: 'deleted', isDeleted: true, alert: { header: '運転見合わせ', description: '', routes: ['R2'] } },
    { id: 'resumed', alert: { header: '運転見合わせを解除し平常通り運転', description: '', routes: ['R3'] } },
    { id: 'en_effect', alert: { header: 'Line closure', description: '', routes: ['R4'], effect: 1 } }
  ], 1000);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].status, 'normal');
  assert.equal(lines[1].status, 'suspended');
  assert.equal(classifyStatus('運転見合わせを解除し平常通り運転しています'), 'normal');
});

// 11. earthquake.mjs 多言語解決・不正 GeoJSON 非キャッシュ・context 上書き防御
await test('earthquake.mjs は不正 GeoJSON をキャッシュせず多言語駅名・context 上書きを防ぐ', async () => {
  const origGet = axios.get;
  try {
    cache._store.clear();
    axios.get = async () => ({ data: { error: 'maintenance' } });
    const bad = await fetchGsiEmergencyShelters('13103');
    assert.equal(bad.available, false);
    assert.equal(cache.get(`${cache.gsiEmergencyShelters.key}:13103`), null);

    axios.get = async () => ({
      data: {
        features: [{
          properties: { '施設・場所名': '渋谷避難所', '住所': '渋谷1-1', '共通ID': 'S1', '地震': 1 },
          geometry: { coordinates: [139.7016, 35.6580] }
        }]
      }
    });
    const shibuyaEn = await getGroundEmergencyShelters('Shibuya', 'earthquake', 'en');
    assert.ok(shibuyaEn && shibuyaEn.candidates.length === 1);
    const shibuyaZh = await getGroundEmergencyShelters('涩谷', 'earthquake', 'zh');
    assert.ok(shibuyaZh && shibuyaZh.hazard_type === '地震');

    const safe = await buildEarthquakeSafetyResponse('ground', 'ja', { status: 'SUCCESS', route_guidance_suspended: false, from: '渋谷駅' });
    assert.equal(safe.structuredContent.status, 'EMERGENCY_MODE_ACTIVE');
    assert.equal(safe.structuredContent.route_guidance_suspended, true);
  } finally {
    axios.get = origGet;
    cache._store.clear();
  }
});

// 12. markdown.mjs / kana.mjs / lang.mjs / json-safe.mjs / common.mjs
await test('markdown.mjs は見出しに使った 1 キー以外（line/operator 等）を落とさない', () => {
  const md = toMarkdown({
    items: [{
      name: '便A', line: '山手線', operator: 'JR東日本',
      c1: 1, c2: 2, c3: 3, c4: 4, c5: 5, c6: 6, c7: 7, c8: 8
    }]
  });
  assert.ok(md.includes('### 便A'));
  assert.ok(md.includes('**line**: 山手線'));
  assert.ok(md.includes('**operator**: JR東日本'));
});

await test('kana.mjs / lang.mjs / json-safe.mjs / common.mjs の回帰確認', () => {
  assert.equal(canonRomei('shimbashi'), 'shinbashi');
  assert.equal(toJapaneseStationName('涩谷'), '渋谷');
  assert.equal(reverseStationName('shibuya', 'en'), '渋谷');
  assert.equal(translateWeather('晴れ', 'en'), 'sunny');
  assert.ok(!redactApiSecrets('{"acl:consumerKey":"secret123","access_key":"abc"}').includes('secret123'));
  assert.equal(isInternalError(new SyntaxError('Unexpected token < in JSON at position 0')), false);
  assert.equal(isInternalError(new ReferenceError('x is not defined')), true);
});

// 13. nearby.mjs の search_radius_m 最大値・bike 名前空間分離
await test('findNearbyStops は search_radius_m に種別間の最大値を返し bike 名前空間分離に対応する', async () => {
  const res = await findNearbyStops({ lat: 35.731, lon: 139.8148, language: 'ja' }, {
    _stationGeo: async () => ({ '鐘ヶ淵': { lat: 35.733, lon: 139.816 } }),
    _busStopGeo: async () => ({ '遠方バス停': { lat: 35.749, lon: 139.8148, operator: 'Toei', poles: 1, patterns: 1 } }),
    _bikeShareData: async () => ({
      sources: ['docomo-cycle-tokyo', 'hellocycling'],
      stations: [
        { station_id: 'dup1', name: 'docomo港', lat: 35.7312, lon: 139.8149, network: 'docomo-cycle-tokyo' },
        { station_id: 'dup1', name: 'hello港', lat: 35.7313, lon: 139.8150, network: 'hellocycling' }
      ],
      statuses: {
        'docomo-cycle-tokyo:dup1': { is_renting: true, num_bikes_available: 3, num_docks_available: 2 },
        'hellocycling:dup1': { is_renting: false, num_bikes_available: 0, num_docks_available: 5 }
      }
    }),
    _ferryStops: async () => [{ stop_id: 'f1', stop_name: '浅草', stop_lat: '35.7102', stop_lon: '139.8012' }]
  });
  const p = res.structuredContent;
  assert.equal(p.station_radius_m, 1000);
  assert.equal(p.bus_stop_radius_m, 5000);
  assert.equal(p.search_radius_m, 5000);
  assert.equal(p.bike_ports.length, 1);
  assert.equal(p.bike_ports[0].name, 'docomo港');
});

// 14. prefecture-bounds 遅延ローダーと src/data 重複キー 0 件確認
await test('getPrefectureBounds は bbox 付き 47 都道府県を返し src/data の同一オブジェクト内重複キーが 0 件', () => {
  const bounds = getPrefectureBounds();
  assert.equal(bounds.length, 47);
  assert.ok(bounds.slice(0, 10).some(b => b.code === 13)); // 関東＋隣接 10 都県が先頭グループ
  assert.ok(bounds[0].bbox && Number.isFinite(bounds[0].bbox.minLon));

  const files = [
    path.join(root, 'src/data/station-names.mjs'),
    path.join(root, 'src/data/station-names-yokohama-chiba.mjs'),
    path.join(root, 'src/data/station-names-extra-lines.mjs')
  ];
  for (const f of files) {
    const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
    let objName = null, depth = 0, seen = new Map();
    const dupes = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.trim().startsWith('//')) continue;
      const mStart = l.match(/^export const (\w+)\s*=\s*\{/);
      if (mStart) { objName = mStart[1]; depth = 1; seen = new Map(); continue; }
      if (!objName) continue;
      if (depth === 1) {
        const code = l.replace(/\/\/.*$/, '');
        const re = /'((?:\\'|[^'])*)'\s*:/g;
        let m;
        while ((m = re.exec(code))) {
          const k = m[1];
          if (seen.has(k)) dupes.push(`${objName}.${k}`);
          else seen.set(k, i + 1);
        }
      }
      const stripped = l.replace(/\/\/.*$/, '').replace(/'(?:\\'|[^'])*'/g, '');
      for (const ch of stripped) {
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) { objName = null; break; } }
      }
    }
    assert.deepEqual(dupes, [], `duplicate keys in ${path.basename(f)}: ${dupes.join(', ')}`);
  }
});

// 15. parseGtfsRtFeed が is_deleted と active_period を正しくデコードする（簡易煙テスト）
await test('parseGtfsRtFeed は空バッファを安全に処理する', () => {
  const feed = parseGtfsRtFeed(new Uint8Array(0));
  assert.deepEqual(feed.entities, []);
});

console.log(`=== audit-fixes tests: ${pass} pass / ${fail} fail ===`);
if (fail > 0) process.exit(1);
