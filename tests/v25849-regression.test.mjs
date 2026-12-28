// v2.58.48 精査で検出した重大・中・低の不都合の回帰テスト
// 実行: node tests/v25849-regression.test.mjs
import assert from 'node:assert/strict';
import { cache, odptBreaker, jmaBreaker } from '../src/config.mjs';
import { getWeather, getWeatherAdvice, resolveJmaArea, stationToJmaArea } from '../src/advice/weather.mjs';
import { checkSevereWaterWeather, normalizeFerryPortName } from '../src/handlers/ferry.mjs';
import { getTimetable } from '../src/handlers/timetable.mjs';
import { parseToeiGtfsRecords } from '../src/lib/toei-gtfs-timetable.mjs';
import { GtfsSqliteIndex, resolveActiveServiceIds } from '../src/lib/gtfs-sqlite.mjs';
import { alertsToRunningLines } from '../src/lib/gtfs-realtime.mjs';
import { normalizeStationName, resolveStation, resolveStationQueryName, STATION_TO_LINES } from '../src/handlers/route-graph.mjs';
import { searchRoute } from '../src/handlers/search-route.mjs';
import { getOperatorRoutes } from '../src/handlers/station-info.mjs';
import { getRunningStatus } from '../src/handlers/running-status.mjs';
import { buildStationGeoMap } from '../src/handlers/nearby-format.mjs';
import { findNearbyStops } from '../src/handlers/nearby.mjs';
import { COMMUNITY_BUS_ROUTES, COMMUNITY_BUS_NAME_MAP, BUSSTOP_ROMAN_TO_JA } from '../src/data/bus-routes.mjs';
import { getMunicipalityDisplayName } from '../src/data/municipality-names.mjs';
import { CULTURAL_CATEGORY_NAMES } from '../src/data/landmarks.mjs';
import { RAILWAY_LINES } from '../src/data/railway-lines.mjs';
import { detectLanguage, toJapaneseStationName, getCommunityBusStopDisplayName, translateWeather } from '../src/lib/lang.mjs';
import { parseTestMode, extractStationsFromNaturalLanguage } from '../src/advice/transit-advice.mjs';
import { redactApiSecrets } from '../src/lib/json-safe.mjs';
import { kanaToStationCandidates } from '../src/lib/kana.mjs';
import { kanaToRomaji } from '../src/lib/kana-romaji.mjs';
import { isHolidayScheduleDate } from '../src/lib/jp-holidays.mjs';
import { toMarkdown } from '../src/lib/markdown.mjs';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}: ${err?.message || err}`);
    failed++;
  }
}

console.log('=== v2.58.48 精査修正 回帰テスト ===');

await test('CircuitBreaker: 429予算超過・キャンセル・cause内401で誤OPENしない', () => {
  odptBreaker.onSuccess();
  const budgetErr = Object.assign(new Error('budget'), { code: 'RATE_LIMIT_BUDGET_EXCEEDED', cause: { response: { status: 429 } } });
  const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const cancelErr = Object.assign(new Error('canceled'), { name: 'CanceledError', code: 'ERR_CANCELED' });
  const wrapped401 = Object.assign(new Error('wrapped'), { cause: { response: { status: 401 } } });
  for (let i = 0; i < 4; i++) {
    odptBreaker.onFailure(budgetErr);
    odptBreaker.onFailure(abortErr);
    odptBreaker.onFailure(cancelErr);
    odptBreaker.onFailure(wrapped401);
  }
  assert.equal(odptBreaker.state, 'CLOSED');
  assert.equal(odptBreaker.failureCount, 0);
});

await test('getWeatherAdvice: OPEN時でも新鮮キャッシュを返却し、skipBreakerCheckでは探査枠を奪わない', async () => {
  cache._store.clear();
  const cacheKey = `${cache.jmaWeather.key}:130000:default`;
  cache.set(cacheKey, { weather: '晴れ', windText: '', waveText: '', isRainy: false, isHot: false }, 60000);
  jmaBreaker.state = 'OPEN';
  jmaBreaker.lastStateChanged = Date.now();
  jmaBreaker.cooldownPeriod = 120000;
  try {
    const res = await getWeatherAdvice('ja', '130000', null);
    assert.equal(res.weather, '晴れ');
    // HALF-OPEN 探査枠の保護
    jmaBreaker.state = 'HALF-OPEN';
    jmaBreaker.halfOpenProbeInFlight = true;
    await getWeatherAdvice('ja', '130000', null, { skipBreakerCheck: true });
    assert.equal(jmaBreaker.halfOpenProbeInFlight, true);
  } finally {
    jmaBreaker.onSuccess();
    cache._store.clear();
  }
});

await test('resolveJmaArea / getWeather: 47都道府県英中・鳥取/島根・Shibuya Station・横浜站・横浜大さん橋を解決', async () => {
  assert.equal(resolveJmaArea('Osaka'), '270000');
  assert.equal(resolveJmaArea('Fukui'), '180000');
  assert.equal(resolveJmaArea('Saitama'), '110000');
  assert.equal(resolveJmaArea('群马'), '100000');
  assert.equal(resolveJmaArea('鳥取'), '310000');
  assert.equal(resolveJmaArea('島根'), '320000');
  assert.equal(resolveJmaArea('Shibuya Station'), '130000');
  assert.equal(resolveJmaArea('横浜站'), '140000');
  assert.equal(stationToJmaArea('横浜・大さん橋'), '140000');
  assert.equal(toJapaneseStationName('Shibuya Station'), '渋谷');
  assert.equal(toJapaneseStationName('横浜站'), '横浜');
  const mockForecast = [{
    timeSeries: [
      { areas: [{ area: { code: '130010', name: '東京地方' }, weathers: ['くもり　夜遅く　雨か雪'], winds: ['南の風　２３　のち　やや強く'], waves: ['１．５メートル　うねりを伴う'] }] },
      { areas: [{ area: { name: '東京' }, temps: ['12', '15'] }] }
    ]
  }];
  const w = await getWeather({ area_name: '上野', language: 'en' }, { _jmaForecast: mockForecast });
  const sc = w.structuredContent;
  assert.equal(sc.status, 'SUCCESS');
  assert.equal(sc.area, 'Ueno (Taito)');
  assert.ok(sc.weather.includes('rain or snow'), sc.weather);
  assert.ok(!/[０-９．]/.test(sc.wind + sc.wave), `${sc.wind} / ${sc.wave}`);
});

await test('checkSevereWaterWeather: HALF-OPEN 2港チェックでも高波4mを検知する', async () => {
  cache._store.clear();
  cache.set(`${cache.jmaWeather.key}:130000:default`, { weather: '晴れ', windText: '南の風', waveText: '0.5メートル', isRainy: false, isHot: false, isSevereWind: false, isHighWave: false }, 60000);
  cache.set(`${cache.jmaWeather.key}:130000:130020`, { weather: 'くもり', windText: '非常に強い風', waveText: '4メートル', isRainy: false, isHot: false, isSevereWind: true, isHighWave: true }, 60000);
  jmaBreaker.state = 'OPEN';
  jmaBreaker.lastStateChanged = Date.now() - 200000;
  jmaBreaker.cooldownPeriod = 1000;
  try {
    const res = await checkSevereWaterWeather('東京・竹芝', '大島', 'ja');
    assert.equal(res.available, true);
    assert.equal(res.isHighWave, true);
  } finally {
    jmaBreaker.onSuccess();
    cache._store.clear();
  }
});

await test('getTimetable: 都営GTFSフォールバックで after 指定と 24:xx 正規化が機能する', async () => {
  cache._store.clear();
  // CI（ODPT_API_KEY=''・外部通信なし）でも 0 HTTP リクエストで都営 GTFS フォールバック経路へ入るようキャッシュを事前投入
  cache.set(`${cache.trainTimetable.key}:railways`, ['odpt.Railway:Toei.Oedo'], 60000);
  cache.set(`${cache.trainTimetable.key}:merged:odpt.Railway:Toei.Oedo`, { merged: [], truncated: false }, 60000);
  const gtfsData = parseToeiGtfsRecords({
    stops: [['stop_id', 'stop_name'], ['S1', '都営テスト']],
    routes: [['route_id', 'route_long_name'], ['R1', '都営大江戸線']],
    trips: [['trip_id', 'route_id', 'service_id', 'trip_headsign'], ['T1', 'R1', 'WK', '光が丘']],
    stopTimes: [
      ['trip_id', 'stop_id', 'departure_time'],
      ['T1', 'S1', '08:10:00'],
      ['T1', 'S1', '10:15:00'],
      ['T1', 'S1', '24:15:00'],
    ],
    calendar: [['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'], ['WK', '1', '1', '1', '1', '1', '0', '0', '20260101', '20271231']],
    calendarDates: []
  });
  try {
    const res = await getTimetable(
      { station_name: '都営テスト', railway: '都営大江戸線', calendar: 'Weekday', date: '2026-12-28', after: '09:00', language: 'ja' },
      { _toeiGtfsData: gtfsData }
    );
    const sc = res.structuredContent;
    assert.equal(sc.status, 'SUCCESS');
    assert.equal(sc.total, 2);
    assert.deepEqual(sc.timetable.map(r => r.departure_time), ['10:15', '00:15']);
  } finally {
    cache._store.clear();
  }
});

await test('GtfsSqliteIndex & resolveActiveServiceIds: 空ZIP拒否・stale期限検査・特例日除外', () => {
  const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
  if (idx.enabled) {
    assert.equal(idx.indexBusFeed({ feedId: 'bus:Empty', zipSha256: 'abc', stops: [], records: [] }), false);
    const now = Date.now();
    assert.equal(idx.indexBusFeed({
      feedId: 'bus:Exp', zipSha256: 'def',
      stops: [{ stop_id: '1', stop_name: '期限切れ停留所', stop_lat: 35.68, stop_lon: 139.76 }],
      routes: [{ route_id: 'R1', short_name: 'R1', long_name: 'R1', origin_stop: 'A', dest_stop: 'B' }],
      routeStops: [{ route_id: 'R1', stop_sequence: 1, stop_id: '1', stop_name: '期限切れ停留所' }],
      records: [{ stop: '期限切れ停留所' }],
      ttlMs: 1000, staleTtlMs: 2000, now
    }), true);
    assert.equal(idx.findNearbyStops(35.68, 139.76, 500, { now: now + 5000 }).length, 0);
    assert.equal(idx.searchStops('期限切れ', { now: now + 5000 }).length, 0);
    assert.equal(idx.getRoutesForStop('期限切れ停留所', { now: now + 5000 }).length, 0);
    idx.close();
  }
  const cal = [{ service_id: 'WK', start_date: '20260101', end_date: '20271231', days: { monday: true, tuesday: true, wednesday: true, thursday: true, friday: true, saturday: false, sunday: false } }];
  const cd = new Map([['20261230', [{ service_id: 'WK', exception_type: '2' }, { service_id: 'YEAR_END', exception_type: '1' }]]]);
  assert.equal(resolveActiveServiceIds(cal, cd, { date: '2026-12-30', calendar: 'Weekday' }).has('WK'), false);
  const cdOnly = new Map([['20261216', [{ service_id: 'WK_ONLY', exception_type: '1' }]]]);
  assert.equal(resolveActiveServiceIds([], cdOnly, { date: '2026-12-16', calendar: 'SaturdayHoliday' }).size, 0);
});

await test('alertsToRunningLines: 未開始の未来計画運休予告を除外する', () => {
  const nowSec = 1_800_000_000;
  const lines = alertsToRunningLines([{
    alert: {
      routes: ['odpt.Railway:TokyoMetro.Ginza'],
      header: '計画工事に伴う終日運転見合わせのお知らせ',
      activePeriods: [{ start: nowSec + 86400, end: nowSec + 172800 }]
    }
  }], nowSec);
  assert.equal(lines.length, 0);
});

await test('駅名解決: バス停分離・主要英中駅・霞ケ関曖昧・かな曖昧再入力・括弧付き駅名', async () => {
  assert.equal(normalizeStationName('Ginza Station'), '銀座');
  assert.equal(normalizeStationName('Shibuya Station'), '渋谷');
  assert.equal(normalizeStationName('藏前站'), '蔵前');
  assert.equal(normalizeStationName('しぶや駅'), '渋谷');
  assert.equal(normalizeStationName('Shibuya'), '渋谷');
  assert.equal(normalizeStationName('涩谷'), '渋谷');
  assert.equal(normalizeStationName('Shirokanedai'), '白金台');
  assert.equal(normalizeStationName('Hikifune'), '曳舟');
  assert.equal(normalizeStationName('Yokosuka'), '横須賀');
  assert.equal(normalizeStationName('国际展示场'), '国際展示場');
  assert.equal(resolveStation('霞ケ関').station, '霞ケ関');
  assert.equal(resolveStation('霞ヶ関').ambiguous, true);
  assert.equal(resolveStation('Kasumigaseki').ambiguous, true);
  assert.equal(resolveStation('霞关').ambiguous, true);
  const q = resolveStationQueryName('小川町（都営新宿線）');
  assert.equal(q.stationName, '小川町');
  assert.equal(q.lineHint, '都営新宿線');
  for (const lang of ['ja', 'en', 'zh']) {
    const r1 = await searchRoute({ from: 'おがわまち', to: '新宿', language: lang });
    const cand0 = r1.structuredContent?.disambiguation?.candidates?.[0];
    assert.ok(cand0 && (cand0.includes('（') || cand0.includes('(')), `${lang}: ${cand0}`);
    const r2 = resolveStation(cand0);
    assert.equal(r2.station, '小川町', `${lang} 再入力失敗: ${cand0}`);
  }
});

await test('データ整合: 松が谷ワープ削除・BUSSTOP_ROMAN_TO_JA・自治体誤認・近隣駅マップ・フェリー中国語5港', () => {
  const megurin = COMMUNITY_BUS_ROUTES.find(c => c.bus === 'めぐりん');
  assert.equal(megurin.stations['松が谷'], undefined);
  assert.equal(BUSSTOP_ROMAN_TO_JA.NakamachidaiStation, '仲町台駅');
  assert.equal(BUSSTOP_ROMAN_TO_JA.CenterMinamiStation, 'センター南駅');
  assert.equal(BUSSTOP_ROMAN_TO_JA.IdogayaStation, '井土ヶ谷駅');
  assert.equal(BUSSTOP_ROMAN_TO_JA.Fujidana, '藤棚');
  assert.equal(getMunicipalityDisplayName('あきる野市', 'zh'), '秋留野市');
  assert.equal(COMMUNITY_BUS_NAME_MAP.zh['ちぃばす'], '港区循环巴士');
  assert.equal(COMMUNITY_BUS_NAME_MAP.zh['くにっこ'], '国立市巴士');
  const geo = buildStationGeoMap({});
  assert.equal(geo['大島（伊豆大島）'], undefined);
  assert.equal(geo['日の出桟橋'], undefined);
  assert.equal(geo['父島'], undefined);
  assert.equal(normalizeFerryPortName('久里滨'), '久里浜');
  assert.equal(normalizeFerryPortName('馆山'), '館山');
  assert.equal(normalizeFerryPortName('热海'), '熱海');
  assert.equal(normalizeFerryPortName('伊东'), '伊東');
  assert.equal(normalizeFerryPortName('稻取'), '稲取');
  assert.ok(CULTURAL_CATEGORY_NAMES['文化施設']?.en);
});

await test('言語判定・多言語・ハンドラ・セキュリティ・祝日・Markdown 細部硬化', async () => {
  for (const s of ['横滨', '新宿站', '冲绳', '群马', '千叶']) {
    assert.equal(detectLanguage(s), 'zh', `${s} should be zh`);
  }
  // 全日本語鉄道駅名で zh 誤判定が 0 件であること
  const falseZh = [];
  for (const stations of Object.values(RAILWAY_LINES)) {
    for (const st of stations) {
      if (detectLanguage(st) !== 'ja') falseZh.push(st);
    }
  }
  assert.deepEqual(falseZh, [], `日本語駅名の誤判定: ${falseZh.slice(0, 5).join(', ')}`);

  assert.equal(getCommunityBusStopDisplayName('新宿駅西口', 'en'), 'Shinjuku Station West Exit');
  assert.equal(getCommunityBusStopDisplayName('田町駅西口', 'en'), 'Tamachi Sta. West Exit');
  const opBus = await getOperatorRoutes({ operator_name: 'toei_bus', language: 'ja' });
  assert.equal(opBus.structuredContent.status, 'ERROR');
  assert.equal(opBus.structuredContent.error_type, 'INVALID_INPUT');
  const rsUnknown = await getRunningStatus({ operator: 'nonexistent_op', language: 'ja' });
  assert.equal(rsUnknown.structuredContent.status, 'ERROR');
  assert.equal(rsUnknown.isError, true);
  const rsYuri = await getRunningStatus({ operator: 'yurikamome', language: 'ja' });
  assert.equal(rsYuri.structuredContent.operators[0].error, 'unsupported_operator');
  assert.ok(rsYuri.structuredContent.operators[0].url);

  const ac = new AbortController();
  ac.abort();
  const nbAbort = await findNearbyStops({ lat: 35.68, lon: 139.76 }, { signal: ac.signal });
  assert.equal(nbAbort.structuredContent.status, 'CANCELLED');

  const pt = parseTestMode({ from: 'Shin-Yokohama', to: 'Shibuya', test: 'typhoon' });
  assert.equal(pt.from, 'Shin-Yokohama');
  assert.equal(pt.to, 'Shibuya');
  const nl = extractStationsFromNaturalLanguage('はらじゅくからかまくらまで');
  assert.deepEqual(nl, { from: 'はらじゅく', to: 'かまくら' });

  const red = redactApiSecrets('Authorization: Bearer ab+cd/ef==~1234567890');
  assert.equal(red, 'Authorization: Bearer [REDACTED]');

  assert.ok(kanaToStationCandidates('しぶや駅前')?.includes('渋谷'));
  assert.ok(kanaToStationCandidates('ｼﾌﾞﾔ')?.includes('渋谷'));
  assert.ok(kanaToRomaji('ヴィーナスフォート').startsWith('vi'));

  assert.equal(isHolidayScheduleDate('2019-05-01'), true);
  assert.equal(isHolidayScheduleDate('2019-04-30'), true);
  assert.equal(isHolidayScheduleDate('2019-05-02'), true);
  assert.equal(isHolidayScheduleDate('2019-10-22'), true);

  const mdPipe = toMarkdown({ status: 'SUCCESS', items: [{ a: 1, b: 'A', c: 'ok' }, { a: 2, b: 'B', c: [{ note: 'x|y' }] }] });
  assert.ok(mdPipe.includes('x\\|y'), mdPipe);
  const mdNoData = toMarkdown({ status: 'NO_DATA', message: '1行目\n2行目' });
  assert.ok(mdNoData.includes('> status: NO_DATA · 1行目 2行目'), mdNoData);
});

console.log(`\n=== v2.58.48 精査修正 回帰テスト: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
