/**
 * 回帰テスト: Issue #156（同時多発型障害の優先順位統一と津波避難候補の共通化）
 * - 単独・2種・3種（入力順入れ替え含む）の優先順位: 津波 > 火災 > 地震 > 浸水 > 台風
 * - 津波単独および津波を含む複合災害でも地震時と同じ構造で避難場所候補を返すこと
 * - 実データ経路（test_mode: false）での GSI 津波避難候補取得
 * - search_ferry / search_flight / search_bus での複合災害優先順位一貫性
 * - 多言語（EN/ZH）での複合災害優先順位と非地震・非津波複合災害（台風と浸水 / 台風と火災）
 * 外部通信は axios.get モックで完全遮断する（オフライン決定的）。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, jmaBreaker, odptBreaker } from '../src/config.mjs';
import {
  DISASTER_HAZARD_PRIORITY,
  rankDisasterHazards,
  selectPrimaryDisasterHazard,
  detectFailureTypes,
  buildTestAdvice,
} from '../src/advice/transit-advice.mjs';
import { buildEarthquakeSafetyResponse } from '../src/advice/earthquake.mjs';
import { searchRoute } from '../src/handlers/search-route.mjs';
import { searchFerry } from '../src/handlers/ferry.mjs';
import { searchFlight } from '../src/handlers/flight.mjs';
import { searchBus } from '../src/handlers/bus.mjs';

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

console.log('=== issue #156 regression tests ===');

try {
  // 1. 優先順位ヘルパー単体検証
  await test('DISASTER_HAZARD_PRIORITY と rank/select ヘルパー', async () => {
    assert.deepEqual(DISASTER_HAZARD_PRIORITY, ['tsunami', 'fire', 'earthquake', 'flood', 'typhoon']);
    assert.deepEqual(rankDisasterHazards(detectFailureTypes('台風と津波', 'ja')), ['tsunami', 'typhoon']);
    assert.equal(selectPrimaryDisasterHazard(detectFailureTypes('台風と津波', 'ja')), 'tsunami');
    assert.deepEqual(rankDisasterHazards(detectFailureTypes('台風と地震と津波', 'ja')), ['tsunami', 'earthquake', 'typhoon']);
    assert.equal(selectPrimaryDisasterHazard(detectFailureTypes('台風と火災', 'ja')), 'fire');
    assert.equal(selectPrimaryDisasterHazard(detectFailureTypes('台風と浸水', 'ja')), 'flood');
    const ta = buildTestAdvice('津波と台風', 'ja');
    assert.equal(ta.primaryDisasterHazard, 'tsunami');
    assert.deepEqual(ta.compoundHazards, ['tsunami', 'typhoon']);
  });

  // 2. Issue #156 組み合わせマトリクス（from: 東向島, to: 東京 -test 〜, language: ja）
  const matrixCases = [
    { token: '地震', expectType: 'earthquake', expectField: '地震', expectImmediate: '揺れが収まるまで', expectCompound: null },
    { token: '津波', expectType: 'tsunami', expectField: '津波', expectImmediate: '直ちに沿岸', expectCompound: null },
    { token: '地震と津波', expectType: 'tsunami', expectField: '津波', expectImmediate: '直ちに沿岸', expectCompound: ['tsunami', 'earthquake'] },
    { token: '津波と地震', expectType: 'tsunami', expectField: '津波', expectImmediate: '直ちに沿岸', expectCompound: ['tsunami', 'earthquake'] },
    { token: '地震と台風と津波', expectType: 'tsunami', expectField: '津波', expectImmediate: '直ちに沿岸', expectCompound: ['tsunami', 'earthquake', 'typhoon'] },
    { token: '台風と津波と地震', expectType: 'tsunami', expectField: '津波', expectImmediate: '直ちに沿岸', expectCompound: ['tsunami', 'earthquake', 'typhoon'] },
    { token: '台風と地震', expectType: 'earthquake', expectField: '地震', expectImmediate: '揺れが収まるまで', expectCompound: ['earthquake', 'typhoon'] },
    { token: '地震と台風', expectType: 'earthquake', expectField: '地震', expectImmediate: '揺れが収まるまで', expectCompound: ['earthquake', 'typhoon'] },
    { token: '津波と台風', expectType: 'tsunami', expectField: '津波', expectImmediate: '直ちに沿岸', expectCompound: ['tsunami', 'typhoon'] },
    { token: '台風と津波', expectType: 'tsunami', expectField: '津波', expectImmediate: '直ちに沿岸', expectCompound: ['tsunami', 'typhoon'] },
  ];

  await test('search_route: 地震/津波/台風の単独・2種・3種マトリクスで優先順位と避難候補が一貫する', async () => {
    for (const c of matrixCases) {
      resetState();
      const res = await searchRoute(
        { from: '東向島', to: `東京 -test ${c.token}`, language: 'ja' },
        { _directOperatorDisruptions: [] }
      );
      const sc = res.structuredContent;
      const txt = res.content?.[0]?.text || '';
      assert.equal(httpCalls.length, 0, `${c.token}: 外部通信 0 件`);
      assert.equal(sc.status, 'EMERGENCY_MODE_ACTIVE', `${c.token}: EMERGENCY_MODE_ACTIVE`);
      assert.equal(sc.emergency_type, c.expectType, `${c.token}: emergency_type=${c.expectType}`);
      assert.equal(sc.route_guidance_suspended, true, `${c.token}: route_guidance_suspended`);
      assert.equal(sc.transport_safety.structured_guidance[0].phase, 'immediate', `${c.token}: immediate が先頭`);
      assert.ok(sc.transport_safety.structured_guidance[0].text.includes(c.expectImmediate), `${c.token}: immediate 文言`);
      if (c.expectType === 'tsunami') {
        assert.ok(!sc.transport_safety.structured_guidance[0].text.includes('安全な屋内で待機'), `${c.token}: 津波で屋内待機を出さない`);
      }
      if (c.expectCompound) {
        assert.deepEqual(sc.compound_hazards, c.expectCompound, `${c.token}: compound_hazards`);
      }
      const gs = sc.ground_emergency_shelters;
      assert.equal(gs?.data_available, true, `${c.token}: 避難候補あり`);
      assert.equal(gs?.mock, true, `${c.token}: mock: true`);
      assert.equal(gs?.hazard_field, c.expectField, `${c.token}: hazard_field=${c.expectField}`);
      assert.equal(gs?.candidates?.length, 3, `${c.token}: 模擬候補 3 件`);
      assert.ok(gs.candidates.every(x => x.opening_status === 'unknown' && Number.isFinite(x.walk_minutes) && x.bearing && x.map_url));
      assert.equal(gs.map_features?.type, 'FeatureCollection');
      assert.ok(Array.isArray(sc.official_links) && sc.official_links.length >= 2);
      assert.ok(txt.includes('1. 今すぐすること') && txt.includes(c.expectImmediate), `${c.token}: displayText 先頭誘導`);
    }

    // 台風単独は従来どおり emergency_alert.hazard_type = 'typhoon' で屋内待機
    resetState();
    const rTy = await searchRoute({ from: '東向島', to: '東京 -test 台風', language: 'ja' }, { _directOperatorDisruptions: [] });
    assert.equal(rTy.structuredContent.emergency_alert?.hazard_type, 'typhoon');
    assert.ok(rTy.structuredContent.emergency_alert.structured_guidance[0].text.includes('安全な屋内で待機'));
  });

  // 3. 多言語（EN/ZH）での複合災害優先順位
  await test('search_route: EN/ZH 複合災害（typhoon and tsunami / 台风和海啸）でも津波が最優先', async () => {
    const rEn = await searchRoute({ from: 'Higashi-Mukojima', to: 'Tokyo -test typhoon and tsunami', language: 'en' }, { _directOperatorDisruptions: [] });
    assert.equal(httpCalls.length, 0);
    assert.equal(rEn.structuredContent.emergency_type, 'tsunami');
    assert.equal(rEn.structuredContent.ground_emergency_shelters?.candidates?.length, 3);
    assert.ok(rEn.structuredContent.transport_safety.structured_guidance[0].text.includes('higher ground'));

    resetState();
    const rZh = await searchRoute({ from: '东向岛', to: '东京 -test 台风和海啸', language: 'zh' }, { _directOperatorDisruptions: [] });
    assert.equal(httpCalls.length, 0);
    assert.equal(rZh.structuredContent.emergency_type, 'tsunami');
    assert.equal(rZh.structuredContent.ground_emergency_shelters?.candidates?.length, 3);
    assert.ok(rZh.structuredContent.transport_safety.structured_guidance[0].text.includes('高处'));
  });

  // 4. 地震・津波を含まない複合災害の優先順位（台風と浸水 / 台風と火災）
  await test('search_route: 台風と浸水は flood、台風と火災は fire が emergency_alert.hazard_type になる', async () => {
    const rFlood = await searchRoute({ from: '東向島', to: '東京 -test 台風と浸水', language: 'ja' }, { _directOperatorDisruptions: [] });
    assert.deepEqual(rFlood.structuredContent.simulated_failure_types, ['typhoon', 'flood'], '#148 互換の検出順を維持');
    assert.equal(rFlood.structuredContent.emergency_alert?.hazard_type, 'flood');
    assert.ok(rFlood.structuredContent.emergency_alert.structured_guidance[0].text.includes('地下街'));

    resetState();
    const rFire = await searchRoute({ from: '東向島', to: '東京 -test 台風と火災', language: 'ja' }, { _directOperatorDisruptions: [] });
    assert.equal(rFire.structuredContent.emergency_alert?.hazard_type, 'fire');
    assert.ok(rFire.structuredContent.emergency_alert.structured_guidance[0].text.includes('煙を吸わないよう'));
  });

  // 5. 実データ経路（test_mode: false）での津波避難候補取得
  await test('buildEarthquakeSafetyResponse: test_mode: false で実データ GSI 津波候補を同一構造で返す', async () => {
    axios.get = async () => ({
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { '施設・場所名': '竹芝津波避難ビル', '住所': '東京都港区海岸1-1', '共通ID': 'TSU-1', '津波': '1', '地震': '0' },
            geometry: { type: 'Point', coordinates: [139.761, 35.654] },
          },
          {
            type: 'Feature',
            properties: { '施設・場所名': '地震のみ施設', '住所': '東京都港区1-2', '共通ID': 'EQ-1', '津波': '0', '地震': '1' },
            geometry: { type: 'Point', coordinates: [139.760, 35.655] },
          },
        ],
      },
    });
    const res = await buildEarthquakeSafetyResponse('ground', 'ja', { from: '竹芝', hazardType: 'tsunami', test_mode: false });
    const sc = res.structuredContent;
    assert.equal(sc.test_mode, false);
    assert.equal(sc.external_api_called, true);
    assert.equal(sc.emergency_type, 'tsunami');
    assert.deepEqual(sc.mock_data, []);
    const gs = sc.ground_emergency_shelters;
    assert.equal(gs.data_available, true);
    assert.equal(gs.data_freshness, 'live');
    assert.equal(gs.mock, undefined);
    assert.equal(gs.candidates.length, 1, '津波=1 のみ抽出');
    assert.equal(gs.candidates[0].name, '竹芝津波避難ビル');
    assert.equal(gs.candidates[0].opening_status, 'unknown');
    assert.ok(gs.candidates[0].map_url && gs.map_features.features.length === 1);
  });

  // 6. 他ツール（ferry / flight / bus）の複合災害優先順位一貫性
  await test('ferry / flight / bus: 複合災害でも津波が最優先され模擬候補が返る', async () => {
    const fRes1 = await searchFerry({ from_port: '浅草', to_port: '浜離宮', '-test': '台風と津波', language: 'ja' });
    assert.equal(httpCalls.length, 0);
    assert.equal(fRes1.structuredContent.emergency_type, 'tsunami');
    assert.equal(fRes1.structuredContent.tsunami_emergency_shelter?.mock, true);
    assert.deepEqual(fRes1.structuredContent.compound_hazards, ['tsunami', 'typhoon']);

    resetState();
    const fRes2 = await searchFerry({ from_port: '浅草', to_port: '浜離宮', '-test': '地震と津波', language: 'ja' });
    assert.equal(httpCalls.length, 0);
    assert.equal(fRes2.structuredContent.emergency_type, 'tsunami');
    assert.deepEqual(fRes2.structuredContent.compound_hazards, ['tsunami', 'earthquake']);

    resetState();
    const flRes = await searchFlight({ airport: '羽田空港', '-test': '台風と津波', language: 'ja' });
    assert.equal(httpCalls.length, 0);
    assert.equal(flRes.structuredContent.emergency_type, 'tsunami');
    assert.equal(flRes.structuredContent.ground_emergency_shelters?.candidates?.length, 3);
    assert.deepEqual(flRes.structuredContent.compound_hazards, ['tsunami', 'typhoon']);

    resetState();
    const bRes1 = await searchBus({ from: '渋谷', to: '六本木', '-test': '津波と台風', language: 'ja' });
    assert.equal(httpCalls.length, 0);
    assert.equal(bRes1.structuredContent.emergency_type, 'tsunami');
    assert.equal(bRes1.structuredContent.ground_emergency_shelters?.candidates?.length, 3);
    assert.deepEqual(bRes1.structuredContent.compound_hazards, ['tsunami', 'typhoon']);

    resetState();
    const bRes2 = await searchBus({ busstop_name: '渋谷駅前', '-test': '台風と津波', language: 'ja' });
    assert.equal(httpCalls.length, 0);
    assert.equal(bRes2.structuredContent.emergency_type, 'tsunami');
    assert.equal(bRes2.structuredContent.ground_emergency_shelters?.candidates?.length, 3);
  });
} finally {
  axios.get = origGet;
  cache._store.clear();
  jmaBreaker.onSuccess();
  odptBreaker.onSuccess();
}

console.log(`\n=== issue #156 regression tests: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
