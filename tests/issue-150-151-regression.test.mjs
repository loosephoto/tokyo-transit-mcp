/**
 * 回帰テスト: #150 / #151
 * - #150: `-test 地震` で自治体コード未解決地点でも模擬避難場所候補（simulation_mock）を返すこと、
 *         実データ取得時の location_not_covered 維持、生座標非露出
 * - #151: `get_timetable` で `user_location` 最寄り駅が ODPT 時刻表対象外の場合に、
 *         対象外の明示・代替リンクを維持しつつ徒歩圏内の次点対象駅へフォールバックすること、
 *         徒歩圏外・5km内対象なし・対象駅最寄り・対象外路線明示指定の各ケース
 * 外部通信は axios.get モックで完全遮断する（オフライン決定的）。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, jmaBreaker, odptBreaker } from '../src/config.mjs';
import { searchRoute } from '../src/handlers/search-route.mjs';
import { getGroundEmergencyShelters } from '../src/advice/earthquake.mjs';
import { EVACUATION_DATASET_META } from '../src/data/evacuation-shelters.mjs';
import { getTimetable, TIMETABLE_FALLBACK_WALK_RADIUS_M } from '../src/handlers/timetable.mjs';

const origGet = axios.get;
let httpCalls = [];

function blockNetwork() {
  httpCalls = [];
  axios.get = async (url) => {
    httpCalls.push(String(url));
    throw new Error(`offline in test: ${url}`);
  };
}

function resetState() {
  cache._store.clear();
  jmaBreaker.state = 'OPEN';
  jmaBreaker.cooldownPeriod = 300000;
  jmaBreaker.lastStateChanged = Date.now();
  odptBreaker.onSuccess();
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

console.log('=== issue #150 / #151 regression tests ===');

try {
  // --------------------------------------------------
  // #150: -test 地震 の自治体コード未解決地点モック候補
  // --------------------------------------------------
  await test('#150: 東向島 -test 地震 (ja) で模擬候補3件と mock_data を返す', async () => {
    const r = await searchRoute({ from: '東向島 -test 地震', to: '上野', language: 'ja' }, { _directOperatorDisruptions: [] });
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.equal(httpCalls.length, 0, '外部リクエスト 0 件');
    assert.equal(sc.status, 'EMERGENCY_MODE_ACTIVE');
    assert.equal(sc.external_api_called, false);
    assert.deepEqual(sc.mock_data, ['ground_emergency_shelters']);
    const gs = sc.ground_emergency_shelters;
    assert.equal(gs.data_available, true);
    assert.equal(gs.mock, true);
    assert.equal(gs.reason, 'simulation_mock');
    assert.equal(gs.municipality_code, null);
    assert.equal(gs.municipality, '東向島');
    assert.equal(gs.candidates.length, 3);
    assert.deepEqual(gs.candidates.map(c => c.distance_m), [300, 650, 1100]);
    assert.ok(gs.candidates.every(c => c.mock === true));
    assert.ok(gs.candidates.every(c => c.name.includes('模擬')));
    assert.ok(gs.candidates.every(c => c.address === '東向島（模擬）'));
    assert.ok(gs.candidates.every(c => Number.isFinite(c.latitude) && Number.isFinite(c.longitude)));
    assert.ok(txt.includes('🧪'), '冒頭に模擬明示');
    assert.ok(txt.includes('🏠 模擬避難場所候補'), '模擬候補見出し');
    assert.ok(txt.includes('【模擬】模擬避難場所A'), '模擬候補名');
    assert.ok(txt.includes('実際の指定緊急避難場所ではありません'), '免責文');
    assert.ok(txt.includes('[指定緊急避難場所を検索'), '検索リンク');
  });

  await test('#150: 東向島 -test 地震 (en/zh) でローカライズされた模擬候補を返す', async () => {
    const rEn = await searchRoute({ from: '東向島 -test 地震', to: '上野', language: 'en' }, { _directOperatorDisruptions: [] });
    const scEn = rEn.structuredContent;
    assert.equal(httpCalls.length, 0);
    assert.equal(scEn.ground_emergency_shelters.mock, true);
    assert.equal(scEn.ground_emergency_shelters.reason, 'simulation_mock');
    assert.equal(scEn.ground_emergency_shelters.candidates.length, 3);
    assert.ok(scEn.ground_emergency_shelters.candidates[0].name.includes('[Mock]'));
    assert.ok(scEn.ground_emergency_shelters.disclaimer.includes('mock data'));
    assert.deepEqual(scEn.mock_data, ['ground_emergency_shelters']);

    resetState();
    const rZh = await searchRoute({ from: '東向島 -test 地震', to: '上野', language: 'zh' }, { _directOperatorDisruptions: [] });
    const scZh = rZh.structuredContent;
    assert.equal(httpCalls.length, 0);
    assert.equal(scZh.ground_emergency_shelters.mock, true);
    assert.equal(scZh.ground_emergency_shelters.reason, 'simulation_mock');
    assert.equal(scZh.ground_emergency_shelters.candidates.length, 3);
    assert.ok(scZh.ground_emergency_shelters.candidates[0].name.includes('【模拟】'));
    assert.ok(scZh.ground_emergency_shelters.disclaimer.includes('虚构数据'));
    assert.deepEqual(scZh.mock_data, ['ground_emergency_shelters']);
  });

  await test('#150: 座標未登録の未知地点でも例外にならず模擬候補3件を返す', async () => {
    const r = await searchRoute({ from: '架空駅XYZ -test 地震', to: '上野', language: 'ja' }, { _directOperatorDisruptions: [] });
    const sc = r.structuredContent;
    assert.equal(httpCalls.length, 0);
    assert.equal(sc.status, 'EMERGENCY_MODE_ACTIVE');
    assert.deepEqual(sc.mock_data, ['ground_emergency_shelters']);
    const gs = sc.ground_emergency_shelters;
    assert.equal(gs.data_available, true);
    assert.equal(gs.mock, true);
    assert.equal(gs.reason, 'simulation_mock');
    assert.equal(gs.candidates.length, 3);
    assert.ok(gs.candidates.every(c => c.latitude === undefined && c.longitude === undefined));
  });

  await test('#150: from_location 指定時でも生座標を本文・構造化出力に露出しない', async () => {
    const r = await searchRoute(
      { from_location: { lat: 35.7243341, lon: 139.8193077 }, to: '上野 -test 地震', language: 'ja' },
      { _directOperatorDisruptions: [] }
    );
    const sc = r.structuredContent;
    const rawJson = JSON.stringify(sc);
    const txt = r.content?.[0]?.text || '';
    assert.equal(httpCalls.length, 0);
    assert.equal(sc.userLocation, undefined);
    assert.equal(sc.ground_emergency_shelters?.mock, true);
    assert.equal(sc.ground_emergency_shelters?.reason, 'simulation_mock');
    assert.deepEqual(sc.mock_data, ['ground_emergency_shelters']);
    assert.ok(!rawJson.includes('35.7243341'), '構造化出力に生の緯度が含まれない');
    assert.ok(!rawJson.includes('139.8193077'), '構造化出力に生の経度が含まれない');
    assert.ok(!txt.includes('35.7243341'), '本文に生の緯度が含まれない');
    assert.ok(!txt.includes('139.8193077'), '本文に生の経度が含まれない');
  });

  await test('#150: 実データ取得（非シミュレーション）はスナップショットフォールバック対応・無効化時は location_not_covered を維持', async () => {
    const rHigashiSnap = await getGroundEmergencyShelters('東向島', 'earthquake', 'ja');
    assert.equal(rHigashiSnap.data_available, true);
    assert.equal(rHigashiSnap.data_freshness, 'snapshot');
    assert.equal(rHigashiSnap.as_of, EVACUATION_DATASET_META.retrieved_date);
    assert.ok(rHigashiSnap.candidates.length > 0);

    const rHigashi = await getGroundEmergencyShelters('東向島', 'earthquake', 'ja', { disableOfflineFallback: true });
    assert.equal(rHigashi.data_available, false);
    assert.equal(rHigashi.reason, 'location_not_covered');
    assert.ok(rHigashi.note.includes('対象外'));

    const rUnknown = await getGroundEmergencyShelters('存在しない地点XYZ', 'earthquake', 'ja');
    assert.equal(rUnknown.data_available, false);
    assert.equal(rUnknown.reason, 'location_not_covered');
    assert.ok(rUnknown.note.includes('対象外'));
  });

  // --------------------------------------------------
  // #151: get_timetable user_location 対象外最寄り駅のフォールバック
  // --------------------------------------------------
  const minamisenjuMockTt = [
    {
      'odpt:railway': 'odpt.Railway:TokyoMetro.Hibiya',
      'odpt:calendar': 'odpt.Calendar:Weekday',
      'odpt:train': 'H1',
      'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
      'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.Nakameguro',
      'odpt:destinationStation': ['odpt.Station:TokyoMetro.Hibiya.Nakameguro'],
      'odpt:trainTimetableObject': [
        { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Hibiya.Minamisenju', 'odpt:departureTime': '08:15' },
      ],
    },
    {
      'odpt:railway': 'odpt.Railway:TokyoMetro.Hibiya',
      'odpt:calendar': 'odpt.Calendar:Weekday',
      'odpt:train': 'H2',
      'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
      'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.Nakameguro',
      'odpt:destinationStation': ['odpt.Station:TokyoMetro.Hibiya.Nakameguro'],
      'odpt:trainTimetableObject': [
        { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Hibiya.Minamisenju', 'odpt:departureTime': '08:30' },
      ],
    },
  ];
  const minamisenjuMergedKey = `${cache.trainTimetable.key}:merged:odpt.Railway:MIR.TsukubaExpress,odpt.Railway:TokyoMetro.Hibiya`;
  const fixedNowUtc = Date.parse('2026-12-28T23:00:00Z'); // 2026-12-29 08:00 JST

  function seedMinamisenjuCache() {
    cache.set(`${cache.trainTimetable.key}:railways`, ['odpt.Railway:TokyoMetro.Hibiya', 'odpt.Railway:MIR.TsukubaExpress'], 60000);
    cache.set(minamisenjuMergedKey, { merged: minamisenjuMockTt, truncated: false }, 60000);
    cache.set(cache.stationRomanToJa.key, { minamisenju: '南千住', nakameguro: '中目黒' }, 60000);
  }

  await test('#151: 鐘ヶ淵座標 + after="now" (ja) で南千住へフォールバックし徒歩24分を加味する', async () => {
    seedMinamisenjuCache();
    const res = await getTimetable(
      { user_location: { lat: 35.73374, lon: 139.82052 }, date: '2026-12-29', calendar: 'Weekday', after: 'now', language: 'ja' },
      { _now: fixedNowUtc }
    );
    const sc = res.structuredContent;
    assert.equal(httpCalls.length, 0, 'キャッシュ済みで外部通信 0 件');
    assert.equal(sc.status, 'SUCCESS', JSON.stringify(sc));
    assert.equal(sc.station, '南千住');
    assert.equal(sc.after, '08:24', '08:00 + 南千住まで徒歩24分');
    assert.equal(sc.total, 1, '08:15 発が除外され 08:30 発のみ残る');
    assert.equal(sc.timetable[0].departure_time, '08:30');
    assert.equal(sc.resolved_from_location.station, '南千住');
    assert.equal(sc.resolved_from_location.walk_minutes, 24);
    assert.equal(sc.resolved_from_location.fallback_from_uncovered_nearest, true);
    assert.ok(sc.resolved_from_location.directions_url.includes('origin=35.73374,139.82052'));
    assert.equal(sc.nearest_uncovered_station.station, '鐘ヶ淵');
    assert.equal(sc.nearest_uncovered_station.status, 'NO_DATA');
    assert.equal(sc.nearest_uncovered_station.reason, 'not_covered_by_odpt');
    assert.ok(sc.nearest_uncovered_station.fallback_url.includes(encodeURIComponent('鐘ヶ淵')));
    assert.ok(Array.isArray(sc.nearby_covered_stations) && sc.nearby_covered_stations.length >= 2);
    assert.equal(sc.nearby_covered_stations[0].station, '南千住');
    assert.ok(sc.nearby_covered_stations.some(s => s.station === '北千住'));
    for (const st of sc.nearby_covered_stations) {
      assert.ok(st.station && Number.isFinite(st.distance_m) && Number.isFinite(st.walk_minutes) && st.railways && st.directions_url);
    }
    assert.ok(sc.fallback_notice.includes('鐘ヶ淵') && sc.fallback_notice.includes('南千住'));
    assert.ok(sc.privacy_note);
  });

  await test('#151: 鐘ヶ淵座標フォールバック (en/zh) の多言語出力', async () => {
    seedMinamisenjuCache();
    const resEn = await getTimetable(
      { user_location: { lat: 35.73374, lon: 139.82052 }, date: '2026-12-29', calendar: 'Weekday', after: 'now', language: 'en' },
      { _now: fixedNowUtc }
    );
    const scEn = resEn.structuredContent;
    assert.equal(scEn.status, 'SUCCESS');
    assert.equal(scEn.nearest_uncovered_station.reason, 'not_covered_by_odpt');
    assert.ok(scEn.fallback_notice.includes('not covered by ODPT'));
    assert.ok(scEn.nearby_covered_stations.length >= 1);

    resetState();
    seedMinamisenjuCache();
    const resZh = await getTimetable(
      { user_location: { lat: 35.73374, lon: 139.82052 }, date: '2026-12-29', calendar: 'Weekday', after: 'now', language: 'zh' },
      { _now: fixedNowUtc }
    );
    const scZh = resZh.structuredContent;
    assert.equal(scZh.status, 'SUCCESS');
    assert.equal(scZh.nearest_uncovered_station.reason, 'not_covered_by_odpt');
    assert.ok(scZh.fallback_notice.includes('不在 ODPT 时刻表覆盖范围内'));
    assert.ok(scZh.nearby_covered_stations.length >= 1);
  });

  await test('#151: 徒歩圏外（吉祥寺→荻窪 3572m）では自動切替せず NO_DATA + 候補提示', async () => {
    assert.ok(TIMETABLE_FALLBACK_WALK_RADIUS_M === 2000);
    const res = await getTimetable(
      { user_location: { lat: 35.7031389, lon: 139.5802187 }, date: '2026-12-29', calendar: 'Weekday', language: 'ja' },
      { _now: fixedNowUtc }
    );
    const sc = res.structuredContent;
    assert.equal(httpCalls.length, 0, '既知非ODPT駅は外部通信 0 件で即 NO_DATA');
    assert.equal(sc.status, 'NO_DATA');
    assert.equal(sc.station, '吉祥寺');
    assert.equal(sc.nearest_uncovered_station.station, '吉祥寺');
    assert.ok(sc.nearest_uncovered_station.fallback_url);
    assert.ok(sc.fallback_url);
    assert.ok(sc.nearby_covered_stations.some(s => s.station === '荻窪'));
    assert.equal(sc.fallback_notice, undefined);
    assert.ok(sc.message.includes('nearby_covered_stations'));
  });

  await test('#151: 5km 以内に対象駅なし（町田）では NO_DATA + nearby_covered_stations: []', async () => {
    const res = await getTimetable(
      { user_location: { lat: 35.5440456, lon: 139.4451253 }, date: '2026-12-29', calendar: 'Weekday', language: 'ja' },
      { _now: fixedNowUtc }
    );
    const sc = res.structuredContent;
    assert.equal(httpCalls.length, 0);
    assert.equal(sc.status, 'NO_DATA');
    assert.equal(sc.station, '町田');
    assert.equal(sc.nearest_uncovered_station.station, '町田');
    assert.deepEqual(sc.nearby_covered_stations, []);
    assert.ok(sc.message.includes('5km以内'));
  });

  await test('#151: 最寄り駅が対象駅（渋谷）ではフォールバック関連フィールドを付与しない', async () => {
    const mockGinza = [
      {
        'odpt:railway': 'odpt.Railway:TokyoMetro.Ginza',
        'odpt:calendar': 'odpt.Calendar:Weekday',
        'odpt:train': 'G1',
        'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
        'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.Asakusa',
        'odpt:destinationStation': ['odpt.Station:TokyoMetro.Ginza.Asakusa'],
        'odpt:trainTimetableObject': [
          { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Ginza.Shibuya', 'odpt:departureTime': '08:10' },
        ],
      },
    ];
    cache.set(`${cache.trainTimetable.key}:railways`, ['odpt.Railway:TokyoMetro.Ginza'], 60000);
    cache.set(`${cache.trainTimetable.key}:merged:odpt.Railway:TokyoMetro.Ginza`, { merged: mockGinza, truncated: false }, 60000);
    cache.set(cache.stationRomanToJa.key, { shibuya: '渋谷', asakusa: '浅草' }, 60000);
    const res = await getTimetable(
      { user_location: { lat: 35.6580, lon: 139.7016 }, railway: '銀座線', date: '2026-12-29', calendar: 'Weekday', language: 'ja' },
      { _now: fixedNowUtc }
    );
    const sc = res.structuredContent;
    assert.equal(httpCalls.length, 0);
    assert.equal(sc.status, 'SUCCESS');
    assert.equal(sc.nearest_uncovered_station, undefined);
    assert.equal(sc.nearby_covered_stations, undefined);
    assert.equal(sc.fallback_notice, undefined);
    assert.equal(sc.resolved_from_location.fallback_from_uncovered_nearest, undefined);
  });

  await test('#151: 鐘ヶ淵座標 + 対象外路線（東武伊勢崎線）明示指定では他駅へフォールバックしない', async () => {
    cache.set(`${cache.trainTimetable.key}:railways`, ['odpt.Railway:TokyoMetro.Hibiya'], 60000);
    const res = await getTimetable(
      { user_location: { lat: 35.73374, lon: 139.82052 }, railway: '東武伊勢崎線', date: '2026-12-29', calendar: 'Weekday', language: 'ja' },
      { _now: fixedNowUtc }
    );
    const sc = res.structuredContent;
    assert.equal(httpCalls.length, 0);
    assert.equal(sc.status, 'NO_DATA');
    assert.equal(sc.station, '鐘ヶ淵');
    assert.equal(sc.resolved_from_location.station, '鐘ヶ淵');
    assert.equal(sc.nearest_uncovered_station, undefined);
    assert.ok(sc.privacy_note);
  });
} finally {
  axios.get = origGet;
  cache._store.clear();
  jmaBreaker.onSuccess();
  odptBreaker.onSuccess();
}

console.log(`\n=== issue #150 / #151 regression tests: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
