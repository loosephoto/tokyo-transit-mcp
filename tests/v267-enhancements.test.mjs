// SQLite拡張・高速化・携帯位置情報・6事業者運行情報・乗り換え運賃/概算運賃 回帰テスト（完全オフライン決定的）
// 実行: node tests/v267-enhancements.test.mjs
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, odptBreaker, jmaBreaker } from '../src/config.mjs';
import { PERSISTABLE_PREFIXES, shouldPersistCacheKey } from '../src/lib/kv-cache-sqlite.mjs';
import { isSqliteAvailable } from '../src/lib/sqlite-store.mjs';
import { GtfsSqliteIndex } from '../src/lib/gtfs-sqlite.mjs';
import { parseUserLocation, formatLocationPrivacyNote, haversineM } from '../src/lib/geo.mjs';
import { fetchBusStopStationLinks } from '../src/handlers/bus-fetch.mjs';
import { buildTrainNameGraph, buildTransferGraph } from '../src/handlers/bus-graph.mjs';
import { searchBus } from '../src/handlers/bus.mjs';
import { findShortestPath } from '../src/handlers/route-graph.mjs';
import { rankNearby, rankBikePorts, buildStationGeoMap } from '../src/handlers/nearby-format.mjs';
import { getWeather } from '../src/advice/weather.mjs';
import { getTimetable } from '../src/handlers/timetable.mjs';
import {
  classifyStatus,
  parseTokyuStatus,
  parseKeioStatus,
  parseKeiseiStatus,
  parseTokyoMonorailStatus,
  parseYurikamomeStatus,
  parseMinatomiraiStatus,
  resolveDirectOperatorLineNames,
  fetchDirectOperatorDisruptions,
  getRunningStatus,
} from '../src/handlers/running-status.mjs';
import {
  groupRouteByOperator,
  estimateOperatorLegFare,
  computeTransferDiscounts,
} from '../src/data/fare-tables.mjs';
import { searchFare } from '../src/handlers/fare.mjs';
import { buildEarthquakeSafetyResponse } from '../src/advice/earthquake.mjs';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name} — ${err?.stack || err?.message || err}`);
  }
}

console.log('=== v2.67 enhancements regression tests ===');

// --------------------------------------------------
// 1. SQLite 拡張 & 高速化
// --------------------------------------------------
await test('PERSISTABLE_PREFIXES に bus_stop_station_links が含まれ、リアルタイム・座標は除外のまま', () => {
  assert.ok(PERSISTABLE_PREFIXES.has('bus_stop_station_links'));
  assert.equal(shouldPersistCacheKey('bus_stop_station_links:500', 600000), true);
  assert.equal(shouldPersistCacheKey('running_status_op:tokyu', 60000), false);
  assert.equal(shouldPersistCacheKey('bike_share', 30000), false);
  assert.equal(shouldPersistCacheKey('user_loc:35.68,139.76', 600000), false);
});

if (isSqliteAvailable()) {
  await test('GtfsSqliteIndex: odpt_train_timetable の索引化・検索・期限切れ・clear', () => {
    const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
    const now = 1_700_000_000_000;
    const records = [
      {
        'odpt:train': 'odpt.Train:TokyoMetro.Ginza.A101',
        'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
        'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.Asakusa',
        'odpt:destinationStation': ['odpt.Station:TokyoMetro.Ginza.Asakusa'],
        'odpt:trainTimetableObject': [
          { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Ginza.Shibuya', 'odpt:departureTime': '08:00' },
          { 'odpt:arrivalStation': 'odpt.Station:TokyoMetro.Ginza.Ginza', 'odpt:arrivalTime': '08:15', 'odpt:departureStation': 'odpt.Station:TokyoMetro.Ginza.Ginza', 'odpt:departureTime': '08:16' },
        ],
      },
    ];
    assert.equal(idx.indexOdptTimetable('odpt.Railway:TokyoMetro.Ginza', 'Weekday', records, { ttlMs: 1000, staleTtlMs: 5000, now }), true);
    assert.equal(idx.indexOdptTimetable('odpt.Railway:TokyoMetro.Ginza', 'Weekday', [], { ttlMs: 1000, now }), false);

    const hit = idx.queryOdptTimetable(['odpt.Railway:TokyoMetro.Ginza'], 'Weekday', ['ginza'], { now: now + 500 });
    assert.equal(hit.hit, true);
    assert.equal(hit.stale, false);
    assert.equal(hit.rows.length, 1);
    assert.equal(hit.rows[0].departure_time, '08:16');
    assert.equal(hit.rows[0].arrival_time, '08:15');

    const miss = idx.queryOdptTimetable(['odpt.Railway:TokyoMetro.Ginza'], 'Weekday', ['ginza'], { now: now + 2000 });
    assert.equal(miss.hit, false);
    const stale = idx.queryOdptTimetable(['odpt.Railway:TokyoMetro.Ginza'], 'Weekday', ['ginza'], { allowStale: true, now: now + 2000 });
    assert.equal(stale.hit, true);
    assert.equal(stale.stale, true);

    assert.equal(idx.sweepExpiredFeeds(now + 6000), 1);
    const afterSweep = idx.queryOdptTimetable(['odpt.Railway:TokyoMetro.Ginza'], 'Weekday', ['ginza'], { allowStale: true, now: now + 6000 });
    assert.equal(afterSweep.hit, false);

    idx.indexOdptTimetable('odpt.Railway:TokyoMetro.Ginza', 'Weekday', records, { ttlMs: 60000, now });
    idx.clear();
    assert.equal(idx.queryOdptTimetable(['odpt.Railway:TokyoMetro.Ginza'], 'Weekday', ['ginza'], { now }).hit, false);
    idx.close();
  });
}

await test('fetchBusStopStationLinks 空間グリッド最適化が全探索と完全一致する', async () => {
  cache._store.clear();
  const busGeo = {
    '渋谷駅前': { lat: 35.6580, lon: 139.7016, operator: 'Toei' },
    '横浜駅東口': { lat: 35.4662, lon: 139.6223, operator: 'YokohamaMunicipal' },
    '離れバス停': { lat: 35.8000, lon: 139.8000, operator: 'Toei' },
  };
  const stGeo = {
    '渋谷': { lat: 35.6585, lon: 139.7013 },
    '横浜': { lat: 35.4658, lon: 139.6221 },
    '東京': { lat: 35.6812, lon: 139.7671 },
  };
  cache.set(cache.busStopGeo.key, busGeo, 60000);
  const links = await fetchBusStopStationLinks(500, undefined, stGeo);
  // 全探索で期待値を算出
  const expected = {};
  for (const [bName, b] of Object.entries(busGeo)) {
    let best = null, bestD = Infinity;
    for (const [sName, s] of Object.entries(stGeo)) {
      const d = haversineM(b.lat, b.lon, s.lat, s.lon);
      if (d < bestD) { bestD = d; best = sName; }
    }
    if (best && bestD <= 500) expected[bName] = best;
  }
  assert.deepEqual(links, expected);
  cache._store.clear();
});

await test('buildTrainNameGraph のキャッシュ汚染防止・buildTransferGraph WeakMap・高速経路探索・BBox フィルタ', () => {
  const g1 = buildTrainNameGraph();
  g1.set('テスト仮想駅', new Set(['渋谷']));
  g1.get('渋谷').add('テスト仮想駅');
  const g2 = buildTrainNameGraph();
  assert.equal(g2.has('テスト仮想駅'), false);
  assert.equal(g2.get('渋谷').has('テスト仮想駅'), false);

  const patterns = [{ operator: 'Toei', patternId: 'P1', stops: [{ name: 'A' }, { name: 'B' }] }];
  const tg1 = buildTransferGraph(patterns);
  const tg2 = buildTransferGraph(patterns);
  assert.equal(tg1, tg2);

  const r = findShortestPath('渋谷', '新宿');
  assert.ok(r && r.path.length >= 2 && r.path[0] === '渋谷' && r.path.at(-1) === '新宿');

  const stMap = buildStationGeoMap(null);
  assert.equal(stMap, buildStationGeoMap({}));
  const near = rankNearby(35.6580, 139.7016, stMap, 1000, 3);
  assert.ok(near.length >= 1 && near[0].name === '渋谷');

  const bikes = rankBikePorts(35.6580, 139.7016, {
    stations: [
      { station_id: '1', network: 'docomo-cycle-tokyo', name: '近ポート', lat: 35.6582, lon: 139.7017 },
      { station_id: '2', network: 'docomo-cycle-tokyo', name: '遠ポート', lat: 35.4660, lon: 139.6220 },
    ],
    statuses: {
      'docomo-cycle-tokyo:1': { is_renting: 1, num_bikes_available: 3, num_docks_available: 5 },
      'docomo-cycle-tokyo:2': { is_renting: 1, num_bikes_available: 3, num_docks_available: 5 },
    },
  }, 500, 5);
  assert.equal(bikes.length, 1);
  assert.equal(bikes[0].name, '近ポート');
});

// --------------------------------------------------
// 2. 携帯位置情報対応
// --------------------------------------------------
await test('parseUserLocation と formatLocationPrivacyNote', () => {
  assert.deepEqual(parseUserLocation({ lat: 35.6812, lon: 139.7671, accuracy_m: 30 }), { lat: 35.6812, lon: 139.7671, accuracy_m: 30 });
  assert.deepEqual(parseUserLocation('35.6812, 139.7671'), { lat: 35.6812, lon: 139.7671 });
  assert.equal(parseUserLocation({ lat: 95, lon: 139 }), null);
  assert.equal(parseUserLocation('invalid'), null);
  assert.ok(formatLocationPrivacyNote('ja').includes('小数点以下5桁'));
  assert.ok(formatLocationPrivacyNote('en').includes('5 decimal places'));
  assert.ok(formatLocationPrivacyNote('zh').includes('小数点后5位'));
});

await test('getWeather: user_location のみで予報区・自治体を自動解決', async () => {
  cache._store.clear();
  jmaBreaker.onSuccess();
  const mockForecast = [{
    timeSeries: [
      { areas: [{ area: { code: '130010', name: '東京地方' }, weathers: ['晴れ'], winds: ['南の風'], waves: ['0.5メートル'] }] },
      { areas: [{ area: { name: '東京' }, temps: ['10', '18'] }] },
    ],
  }];
  const res = await getWeather({ user_location: { lat: 35.6580, lon: 139.7016 }, language: 'ja' }, { _jmaForecast: mockForecast });
  const sc = res.structuredContent;
  assert.equal(sc.status, 'SUCCESS');
  assert.equal(sc.area_code, '130000');
  assert.ok(sc.area.includes('現在地'));
  assert.ok(sc.resolved_from_location?.nearest_station);
  assert.ok(sc.privacy_note);

  const sea = await getWeather({ user_location: { lat: 0, lon: 0 }, language: 'en' });
  assert.equal(sea.structuredContent.status, 'ERROR');
  assert.equal(sea.structuredContent.error_type, 'INVALID_INPUT');
  cache._store.clear();
});

await test('getTimetable: user_location + after="now" で徒歩分を加算して絞り込み', async () => {
  cache._store.clear();
  odptBreaker.onSuccess();
  cache.set(`${cache.trainTimetable.key}:railways`, ['odpt.Railway:Toei.Oedo'], 60000);
  const gtfsIdx = new GtfsSqliteIndex({ dbPath: ':memory:' });
  // 渋谷駅（35.6580, 139.7016）付近の座標で 08:00 JST 時点 → 徒歩分加算後の時刻でフィルタ
  const nowUtc = Date.parse('2026-12-28T23:00:00Z'); // 2026-12-29 08:00 JST
  const mockTt = [
    {
      'odpt:railway': 'odpt.Railway:TokyoMetro.Ginza',
      'odpt:calendar': 'odpt.Calendar:Weekday',
      'odpt:train': 'T1',
      'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
      'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.Asakusa',
      'odpt:destinationStation': ['odpt.Station:TokyoMetro.Ginza.Asakusa'],
      'odpt:trainTimetableObject': [
        { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Ginza.Shibuya', 'odpt:departureTime': '07:50' },
      ],
    },
    {
      'odpt:railway': 'odpt.Railway:TokyoMetro.Ginza',
      'odpt:calendar': 'odpt.Calendar:Weekday',
      'odpt:train': 'T2',
      'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
      'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.Asakusa',
      'odpt:destinationStation': ['odpt.Station:TokyoMetro.Ginza.Asakusa'],
      'odpt:trainTimetableObject': [
        { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Ginza.Shibuya', 'odpt:departureTime': '08:15' },
      ],
    },
  ];
  const mergedGinzaKey = `${cache.trainTimetable.key}:merged:odpt.Railway:TokyoMetro.Ginza`;
  cache.set(mergedGinzaKey, { merged: mockTt, truncated: false }, 60000);
  cache.set(`${cache.trainTimetable.key}:railways`, ['odpt.Railway:TokyoMetro.Ginza'], 60000);
  // getStationRomanToJa のオフライン解決用マップ（shibuya -> 渋谷）を事前投入
  cache.set(cache.stationRomanToJa.key, { shibuya: '渋谷', asakusa: '浅草' }, 60000);
  const res2 = await getTimetable(
    { user_location: { lat: 35.6580, lon: 139.7016 }, railway: '銀座線', date: '2026-12-29', calendar: 'Weekday', after: 'now', language: 'ja' },
    { _now: nowUtc }
  );
  gtfsIdx.close();
  const sc2 = res2.structuredContent;
  assert.equal(sc2.status, 'SUCCESS', JSON.stringify(sc2));
  assert.ok(sc2.resolved_from_location?.station);
  assert.ok(sc2.after && /^\d{2}:\d{2}$/.test(sc2.after));
  assert.ok(sc2.privacy_note);
  cache._store.clear();
});

await test('getRunningStatus: user_location で周辺事業者のみ取得', async () => {
  cache._store.clear();
  // キャッシュに主要駅（渋谷）周辺事業者を投入しオフラインで実行
  const now = Date.now();
  const sampleNormal = (line) => ({ lines: [{ line, status: 'normal', status_text: '平常運転' }], updated: '2027-01-01 12:00' });
  for (const [op, line] of [['jreast', '山手線'], ['tokyometro', '銀座線'], ['tokyu', '東横線'], ['keio', '井の頭線']]) {
    cache.set(`running_status_op:${op}`, sampleNormal(line), 60000);
  }
  const origGet = axios.get;
  axios.get = async () => { throw new Error('should not hit network in offline test'); };
  try {
    const res = await getRunningStatus({ user_location: { lat: 35.6580, lon: 139.7016 }, radius_m: 600, language: 'ja' });
    const sc = res.structuredContent;
    assert.equal(sc.status, 'SUCCESS');
    assert.ok(sc.nearby_context);
    assert.ok(sc.nearby_context.operators.length >= 1);
    assert.ok(sc.nearby_context.operators.length < 18); // 全18社ではなく周辺に絞り込まれていること
    assert.ok(sc.privacy_note);
    assert.ok(now > 0);
  } finally {
    axios.get = origGet;
    cache._store.clear();
  }
});

await test('searchBus: user_location から最寄りバス停を自動解決', async () => {
  cache._store.clear();
  odptBreaker.onSuccess();
  const mockBusGeo = {
    'テスト渋谷駅前': { lat: 35.6581, lon: 139.7017, operator: 'Toei' },
    '遠方停留所': { lat: 35.5000, lon: 139.6000, operator: 'Toei' },
  };
  cache.set(cache.busData.key, {
    merged: [{ 'odpt:note': 'テスト渋谷駅前', 'odpt:busroute': 'Toei:T01', 'odpt:busNumber': '都01', _operatorId: 'Toei', _operatorLabel: { label: '都営バス', labelEn: 'Toei Bus', labelZh: '都营巴士' }, _searchKeys: ['テスト渋谷駅前'], _displayNote: 'テスト渋谷駅前' }],
    okCount: 1, failCount: 0, hcCount: 0,
  }, 60000);
  cache.set(cache.busPoleTimetable.key, [], 60000);
  const res = await searchBus({ user_location: { lat: 35.6580, lon: 139.7016 }, language: 'ja' }, { _busStopGeo: async () => mockBusGeo });
  const sc = res.structuredContent;
  assert.equal(sc.status, 'SUCCESS');
  assert.equal(sc.busstop, 'テスト渋谷駅前');
  assert.ok(sc.nearest_bus_stop_walk?.directions_url);
  assert.ok(sc.privacy_note);
  cache._store.clear();
});

await test('buildEarthquakeSafetyResponse: userLocation が渡されても生座標は露出しない', async () => {
  const res = await buildEarthquakeSafetyResponse('ground', 'ja', {
    from: '渋谷',
    to: '新宿',
    userLocation: { lat: 35.6580, lon: 139.7016 },
  });
  const sc = res.structuredContent;
  assert.equal(sc.status, 'EMERGENCY_MODE_ACTIVE');
  assert.equal(sc.userLocation, undefined);
  assert.equal(sc.ground_emergency_shelters?.mock, true);
});

// --------------------------------------------------
// 3. 運行状況 6 事業者パーサ & classifyStatus 修正
// --------------------------------------------------
await test('classifyStatus: 再開後に遅れ継続中の文面を delay と判定する', () => {
  assert.equal(classifyStatus('運転再開 ゆりかもめは、強風の影響で、運転を見合わせていましたが、運転を再開し遅れがでています。'), 'delay');
  assert.equal(classifyStatus('運転再開しました。平常通り運転しています。'), 'normal');
});

await test('fetchDirectOperatorDisruptions: TOKYO_TRANSIT_OFFLINE_NO_NET=1 時は通信せず空配列を返す', async () => {
  const prev = process.env.TOKYO_TRANSIT_OFFLINE_NO_NET;
  process.env.TOKYO_TRANSIT_OFFLINE_NO_NET = '1';
  const origGet = axios.get;
  let called = 0;
  axios.get = async () => { called++; throw new Error('should not call network'); };
  try {
    const res = await fetchDirectOperatorDisruptions();
    assert.deepEqual(res, []);
    assert.equal(called, 0);
  } finally {
    axios.get = origGet;
    if (prev === undefined) delete process.env.TOKYO_TRANSIT_OFFLINE_NO_NET;
    else process.env.TOKYO_TRANSIT_OFFLINE_NO_NET = prev;
  }
});

await test('6事業者の運行状況パーサ（平常・遅延・運休）と路線名マッピング', () => {
  // 東急
  const tokyu = parseTokyuStatus({
    kousin_jikoku: '2027年01月01日 15時45分　現在',
    unten_ty: '東横線は、平常通り運転しています。',
    unten_dt: '田園都市線は、車両確認の影響により、上り線で遅れと一部列車に運休が発生しています。',
    furikae_dt: '振替輸送実施中',
    unten_om: '大井町線は、一部列車に運休が発生しています。',
  });
  assert.equal(tokyu.lines.find((l) => l.line === '東横線').status, 'normal');
  assert.equal(tokyu.lines.find((l) => l.line === '田園都市線').status, 'partial');
  assert.equal(tokyu.lines.find((l) => l.line === '田園都市線').detail, '振替輸送実施中');
  assert.deepEqual(resolveDirectOperatorLineNames('tokyu', '東横線'), ['東急東横線']);

  // 京王
  const keio = parseKeioStatus('<div class="c-bg-box unko_txt"><p class="c-text__normal status">京王線・井の頭線は平常通り運転しています。<br></p></div>');
  assert.equal(keio.lines[0].status, 'normal');
  assert.deepEqual(resolveDirectOperatorLineNames('keio', '京王線・井の頭線', '井の頭線で遅延'), ['京王井の頭線']);

  // 京成
  const keisei = parseKeiseiStatus(`<article id='time'><span class='ja'>【 2027/01/01 15:46 現在 】</span></article><article id='info_dif'><div class='ja'><dl><dt>京成線　平常運行</dt><dd>現在、京成線は平常どおり運行しています。</dd></dl></div></article>`);
  assert.equal(keisei.lines[0].status, 'normal');
  assert.equal(keisei.updated, '2027/01/01 15:46 現在');
  assert.deepEqual(resolveDirectOperatorLineNames('keisei', '京成線', '押上線で運転見合わせ'), ['京成押上線']);

  // 東京モノレール
  const tm = parseTokyoMonorailStatus('<DIAINFO><INFO TIME="202701010400"><NTEXT>現在、平常通り運転しています。</NTEXT></INFO></DIAINFO>');
  assert.equal(tm.lines[0].status, 'normal');
  assert.equal(tm.updated, '2027-01-01 04:00');
  assert.deepEqual(resolveDirectOperatorLineNames('tokyomonorail', '東京モノレール'), ['東京モノレール']);

  // ゆりかもめ（実測文面）
  const yuri = parseYurikamomeStatus('<aside><h2 class="info_title">運転再開</h2><p class="info_update">2027年1月1日14時51分 配信</p><p class="info_text">ゆりかもめは、強風の影響で、運転を見合わせていましたが、運転を再開し遅れがでています。<br />※現在振替輸送実施中です。</p></aside>');
  assert.equal(yuri.lines[0].status, 'delay');
  assert.deepEqual(resolveDirectOperatorLineNames('yurikamome', 'ゆりかもめ'), ['ゆりかもめ']);

  // みなとみらい線
  const mm = parseMinatomiraiStatus('<dd id="nowService"><div class="normal"><div class="inner"><div class="info"><div><a>みなとみらい線は、平常通り運転しています。</a></div></div></div></div></dd>');
  assert.equal(mm.lines[0].status, 'normal');
  assert.deepEqual(resolveDirectOperatorLineNames('minatomirai', 'みなとみらい線'), ['みなとみらい線']);
});

// --------------------------------------------------
// 4. 乗り換え運賃合算・乗継割引・概算運賃表
// --------------------------------------------------
await test('fare-tables: 事業者別グルーピング・距離制概算・メトロ都営乗継割引', () => {
  const legs = groupRouteByOperator([
    { line: '東京メトロ銀座線', from: '渋谷', to: '表参道', stations: ['渋谷', '表参道'] },
    { line: '東京メトロ半蔵門線', from: '表参道', to: '青山一丁目', stations: ['表参道', '青山一丁目'] },
    { line: '都営大江戸線', from: '青山一丁目', to: '都庁前', stations: ['青山一丁目', '六本木', '新宿', '都庁前'] },
  ]);
  assert.equal(legs.length, 2);
  assert.equal(legs[0].operator, 'TokyoMetro');
  assert.equal(legs[1].operator, 'Toei');
  const disc = computeTransferDiscounts(legs);
  assert.equal(disc.adult, 70);
  assert.equal(disc.child, 40);

  const jrEst = estimateOperatorLegFare('JR-East', 'JR山手線', ['渋谷', '原宿', '代々木', '新宿']);
  assert.ok(jrEst && jrEst.ticket > 0 && jrEst.ic > 0);
  const tramDisc = computeTransferDiscounts([
    { operator: 'TokyoMetro', lines: ['東京メトロ銀座線'] },
    { operator: 'Toei', lines: ['都電荒川線'] },
  ]);
  assert.equal(tramDisc.adult, 0);
});

await test('searchFare: メトロ＋都営の ODPT 合算＋70円乗継割引・JR の NO_DATA + estimated_fare・user_location', async () => {
  cache._store.clear();
  odptBreaker.onSuccess();
  const origGet = axios.get;
  axios.get = async (url, cfg) => {
    if (url.includes('odpt:Station')) {
      const title = cfg.params['dc:title'];
      if (title === '表参道') return { data: [{ 'owl:sameAs': 'odpt.Station:TokyoMetro.Ginza.Omotesando', 'odpt:operator': 'odpt.Operator:TokyoMetro', 'dc:title': '表参道' }] };
      if (title === '青山一丁目') return { data: [
        { 'owl:sameAs': 'odpt.Station:TokyoMetro.Ginza.AoyamaItchome', 'odpt:operator': 'odpt.Operator:TokyoMetro', 'dc:title': '青山一丁目' },
        { 'owl:sameAs': 'odpt.Station:Toei.Oedo.AoyamaItchome', 'odpt:operator': 'odpt.Operator:Toei', 'dc:title': '青山一丁目' },
      ] };
      if (title === '都庁前') return { data: [{ 'owl:sameAs': 'odpt.Station:Toei.Oedo.Tochomae', 'odpt:operator': 'odpt.Operator:Toei', 'dc:title': '都庁前' }] };
      return { data: [] };
    }
    const fromId = cfg.params['odpt:fromStation'];
    if (fromId === 'odpt.Station:TokyoMetro.Ginza.Omotesando') {
      return { data: [{ 'odpt:operator': 'odpt.Operator:TokyoMetro', 'odpt:fromStation': fromId, 'odpt:toStation': 'odpt.Station:TokyoMetro.Ginza.AoyamaItchome', 'odpt:ticketFare': 180, 'odpt:icCardFare': 178, 'odpt:childTicketFare': 90, 'odpt:childIcCardFare': 89 }] };
    }
    if (fromId === 'odpt.Station:Toei.Oedo.AoyamaItchome') {
      return { data: [{ 'odpt:operator': 'odpt.Operator:Toei', 'odpt:fromStation': fromId, 'odpt:toStation': 'odpt.Station:Toei.Oedo.Tochomae', 'odpt:ticketFare': 220, 'odpt:icCardFare': 220, 'odpt:childTicketFare': 110, 'odpt:childIcCardFare': 110 }] };
    }
    return { data: [] };
  };
  try {
    // 1) メトロ＋都営の乗り継ぎ合算（180+220-70 = 330 / IC 178+220-70 = 328）
    const mt = (await searchFare({ from: '表参道', to: '都庁前', language: 'ja' })).structuredContent;
    assert.equal(mt.status, 'SUCCESS');
    assert.equal(mt.transfer_route, true);
    assert.equal(mt.fare.ticket, 330);
    assert.equal(mt.fare.ic, 328);
    assert.equal(mt.transfer_discount.adult, 70);
    assert.equal(mt.legs.length, 2);

    // 2) JR東日本（非ODPT）: 既存契約の NO_DATA + fare:null を維持しつつ estimated_fare を付与
    const jr = (await searchFare({ from: '渋谷', to: '新宿', language: 'ja' })).structuredContent;
    assert.equal(jr.status, 'NO_DATA');
    assert.equal(jr.fare, null);
    assert.ok(jr.estimated_fare?.is_estimate);
    assert.ok(jr.estimated_fare.ticket > 0);
    assert.ok(jr.estimated_fare.disclaimer);

    // 3) user_location 指定で最寄り駅を出発駅に自動解決
    const locFare = (await searchFare({ user_location: { lat: 35.6580, lon: 139.7016 }, to: '新宿', language: 'ja' })).structuredContent;
    assert.equal(locFare.status, 'NO_DATA');
    assert.ok(locFare.resolved_from_location?.station);
    assert.ok(locFare.privacy_note);
  } finally {
    axios.get = origGet;
    cache._store.clear();
    odptBreaker.onSuccess();
  }
});

console.log(`\n=== v2.67 enhancements regression tests: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
