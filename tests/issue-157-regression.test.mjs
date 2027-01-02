/**
 * 回帰テスト: Issue #157（火災・浸水の避難候補共通化と非地震・非津波複合災害の優先順位統一）
 * - 火災・浸水（単独・地震/津波を含まない組み合わせ）でも地震・津波と同じ構造で避難候補を返す
 * - 優先順位: 火災 > 浸水 > 台風（火災と台風→火災、浸水と台風→浸水、火災と浸水→火災）
 * - 台風単独は屋内待機設計と整合させ、避難候補を出さない
 * - 実データ GSI フラグ（大規模な火事 / 洪水）の絞り込み
 * - 多言語（EN/ZH）での火災・浸水複合災害
 * 外部通信は axios.get モックで完全遮断する（オフライン決定的）。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, jmaBreaker, odptBreaker } from '../src/config.mjs';
import { getGroundEmergencyShelters } from '../src/advice/earthquake.mjs';
import { searchRoute } from '../src/handlers/search-route.mjs';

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

console.log('=== issue #157 regression tests ===');

try {
  // 1. 火災・浸水の単独および地震・津波を含まない組み合わせマトリクス
  const cases = [
    { token: '火災', expectType: 'fire', expectField: '大規模な火事', expectDetail: '火災', expectNotDetail: '台風接近', expectImmediate: '煙を吸わないよう', expectCompound: null },
    { token: '浸水', expectType: 'flood', expectField: '洪水', expectDetail: '浸水', expectNotDetail: '台風接近', expectImmediate: '地下街', expectCompound: null },
    { token: '豪雨', expectType: 'flood', expectField: '洪水', expectDetail: '大雨', expectNotDetail: '台風接近', expectImmediate: '地下街', expectCompound: null },
    { token: '火災と台風', expectType: 'fire', expectField: '大規模な火事', expectDetail: '火災', expectNotDetail: '台風接近', expectImmediate: '煙を吸わないよう', expectCompound: ['fire', 'typhoon'] },
    { token: '台風と火災', expectType: 'fire', expectField: '大規模な火事', expectDetail: '火災', expectNotDetail: '台風接近', expectImmediate: '煙を吸わないよう', expectCompound: ['fire', 'typhoon'] },
    { token: '浸水と台風', expectType: 'flood', expectField: '洪水', expectDetail: '浸水', expectNotDetail: '台風接近', expectImmediate: '地下街', expectCompound: ['flood', 'typhoon'] },
    { token: '台風と浸水', expectType: 'flood', expectField: '洪水', expectDetail: '浸水', expectNotDetail: '台風接近', expectImmediate: '地下街', expectCompound: ['flood', 'typhoon'] },
    { token: '火災と浸水', expectType: 'fire', expectField: '大規模な火事', expectDetail: '火災', expectNotDetail: '駅周辺浸水', expectImmediate: '煙を吸わないよう', expectCompound: ['fire', 'flood'] },
    { token: '浸水と火災', expectType: 'fire', expectField: '大規模な火事', expectDetail: '火災', expectNotDetail: '駅周辺浸水', expectImmediate: '煙を吸わないよう', expectCompound: ['fire', 'flood'] },
  ];

  await test('search_route: 火災・浸水（単独・複合）で優先順位統一と避難候補3件を返す', async () => {
    for (const c of cases) {
      resetState();
      const res = await searchRoute(
        { from: '東向島', to: `東京 -test ${c.token}`, language: 'ja' },
        { _directOperatorDisruptions: [] }
      );
      const sc = res.structuredContent;
      const txt = res.content?.[0]?.text || '';
      assert.equal(httpCalls.length, 0, `${c.token}: 外部通信 0 件`);
      assert.equal(sc.status, 'EMERGENCY_MODE_ACTIVE', `${c.token}: EMERGENCY_MODE_ACTIVE`);
      assert.equal(sc.emergency_type, c.expectType, `${c.token}: emergency_type`);
      assert.equal(sc.emergency_alert?.hazard_type, c.expectType, `${c.token}: emergency_alert.hazard_type`);
      assert.ok((sc.emergency_alert?.detail || '').includes(c.expectDetail), `${c.token}: detail に ${c.expectDetail}`);
      assert.ok(!(sc.emergency_alert?.detail || '').includes(c.expectNotDetail), `${c.token}: detail に ${c.expectNotDetail} を出さない`);
      assert.equal(sc.emergency_alert.structured_guidance[0].phase, 'immediate');
      assert.ok(sc.emergency_alert.structured_guidance[0].text.includes(c.expectImmediate), `${c.token}: immediate 文言`);
      if (c.expectCompound) {
        assert.deepEqual(sc.compound_hazards, c.expectCompound, `${c.token}: compound_hazards`);
      }
      const gs = sc.ground_emergency_shelters;
      assert.equal(gs?.data_available, true, `${c.token}: 避難候補あり`);
      assert.equal(gs?.mock, true, `${c.token}: mock: true`);
      assert.equal(gs?.hazard_field, c.expectField, `${c.token}: hazard_field`);
      assert.equal(gs?.candidates?.length, 3, `${c.token}: 模擬候補 3 件`);
      assert.ok(gs.candidates.every(x => x.opening_status === 'unknown' && Number.isFinite(x.walk_minutes) && x.bearing && x.map_url));
      assert.deepEqual(sc.mock_data, ['ground_emergency_shelters']);
      assert.equal(gs.map_features?.type, 'FeatureCollection');
      assert.equal(sc.presentation?.contains_mock_candidates, true);
      assert.ok(Array.isArray(sc.official_links) && sc.official_links.length >= 2);
      assert.ok(txt.includes('🏠 模擬避難場所候補'), `${c.token}: displayText に模擬候補見出し`);
      assert.ok(!txt.includes('[地図]('), `${c.token}: 模擬候補の displayText に実地図リンクを出さない`);
      assert.ok(txt.includes('（開設状況: 不明）'), `${c.token}: 開設状況不明の明示`);
      // 重災害の補助情報抑止が維持されること
      assert.equal(sc.community_bus_access, undefined);
      assert.equal(sc.auxiliary_info_suppressed?.reason, 'severe_disaster');
    }

    // #148 互換: 台風と浸水の simulated_failure_types 検出順は維持
    resetState();
    const rTf = await searchRoute({ from: '東向島', to: '東京 -test 台風と浸水', language: 'ja' }, { _directOperatorDisruptions: [] });
    assert.deepEqual(rTf.structuredContent.simulated_failure_types, ['typhoon', 'flood']);
    assert.ok(rTf.structuredContent.ai_transit_advice.startsWith('【留意】浸水の可能性'), '最優先災害の留意が先頭');
    assert.ok(rTf.structuredContent.ai_transit_advice.includes('荒天（大雨・強風）'), '併発災害の留意も併記');
  });

  // 2. 台風単独は屋内待機設計のため避難候補を出さない
  await test('search_route: 台風単独では避難候補を出さず屋内待機誘導を返す', async () => {
    const res = await searchRoute({ from: '東向島', to: '東京 -test 台風', language: 'ja' }, { _directOperatorDisruptions: [] });
    const sc = res.structuredContent;
    assert.equal(httpCalls.length, 0);
    assert.equal(sc.emergency_alert?.hazard_type, 'typhoon');
    assert.equal(sc.ground_emergency_shelters, undefined);
    assert.ok(sc.emergency_alert.structured_guidance[0].text.includes('安全な屋内で待機'));
  });

  // 3. 多言語（EN/ZH）での火災・浸水複合災害
  await test('search_route: EN/ZH の火災・浸水複合災害でも優先順位と模擬候補3件', async () => {
    const rEn = await searchRoute({ from: 'Higashi-Mukojima', to: 'Tokyo -test fire and typhoon', language: 'en' }, { _directOperatorDisruptions: [] });
    assert.equal(httpCalls.length, 0);
    assert.equal(rEn.structuredContent.emergency_type, 'fire');
    assert.equal(rEn.structuredContent.ground_emergency_shelters?.candidates?.length, 3);
    assert.ok(rEn.structuredContent.emergency_alert.structured_guidance[0].text.includes('Cover your mouth'));

    resetState();
    const rZh1 = await searchRoute({ from: '东向岛', to: '东京 -test 火灾和台风', language: 'zh' }, { _directOperatorDisruptions: [] });
    assert.equal(httpCalls.length, 0);
    assert.equal(rZh1.structuredContent.emergency_type, 'fire');
    assert.equal(rZh1.structuredContent.ground_emergency_shelters?.candidates?.length, 3);

    resetState();
    const rZh2 = await searchRoute({ from: '东向岛', to: '东京 -test 浸水和台风', language: 'zh' }, { _directOperatorDisruptions: [] });
    assert.equal(httpCalls.length, 0);
    assert.equal(rZh2.structuredContent.emergency_type, 'flood');
    assert.equal(rZh2.structuredContent.ground_emergency_shelters?.candidates?.length, 3);
  });

  // 4. 実データ GSI フラグ絞り込み（fire: 大規模な火事 / flood: 洪水）
  await test('getGroundEmergencyShelters: fire（大規模な火事）と flood（洪水）の GSI 実データ絞り込み', async () => {
    axios.get = async () => ({
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { '施設・場所名': '広域火災避難公園', '住所': '東京都渋谷区1-1', '共通ID': 'FIRE-1', '大規模な火事': '1', '洪水': '0' },
            geometry: { type: 'Point', coordinates: [139.705, 35.660] },
          },
          {
            type: 'Feature',
            properties: { '施設・場所名': '高台洪水避難学校', '住所': '東京都渋谷区2-1', '共通ID': 'FLD-1', '大規模な火事': '0', '洪水': '1' },
            geometry: { type: 'Point', coordinates: [139.706, 35.661] },
          },
        ],
      },
    });
    const rFire = await getGroundEmergencyShelters('渋谷', 'fire', 'ja');
    assert.equal(rFire.data_available, true);
    assert.equal(rFire.data_freshness, 'live');
    assert.equal(rFire.hazard_field, '大規模な火事');
    assert.equal(rFire.candidates.length, 1);
    assert.equal(rFire.candidates[0].name, '広域火災避難公園');
    assert.equal(rFire.candidates[0].opening_status, 'unknown');
    assert.ok(rFire.candidates[0].map_url && rFire.map_features.features.length === 1);

    const rFlood = await getGroundEmergencyShelters('渋谷', 'flood', 'ja');
    assert.equal(rFlood.data_available, true);
    assert.equal(rFlood.data_freshness, 'live', '地理院タイルは災害レイヤ別キャッシュ（fire: skhb06 / flood: skhb01）のため初回は live');
    assert.equal(rFlood.hazard_field, '洪水');
    assert.equal(rFlood.candidates.length, 1);
    assert.equal(rFlood.candidates[0].name, '高台洪水避難学校');

    const rFloodCached = await getGroundEmergencyShelters('渋谷', 'flood', 'ja');
    assert.equal(rFloodCached.data_freshness, 'cached', '同一レイヤの 2 回目は cached');
  });
} finally {
  axios.get = origGet;
  cache._store.clear();
  jmaBreaker.onSuccess();
  odptBreaker.onSuccess();
}

console.log(`\n=== issue #157 regression tests: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
