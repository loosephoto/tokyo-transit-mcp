/**
 * 回帰テスト: #148（障害モード総点検）
 * - 本文冒頭のシミュレーション明示 / 範囲未指定と既定仮定の明示 / 運転継続種別の経路算出
 * - 重災害時の補助情報抑止 / 自転車代替の距離適否と注意 / 避難場所取得失敗の理由表示
 * - 未知種別・複合種別 / -test の外部API非依存 / 文言・深刻度
 * 外部通信は axios.get モックで遮断する（オフライン決定的）。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, jmaBreaker, odptBreaker } from '../src/config.mjs';
import { searchRoute } from '../src/handlers/search-route.mjs';
import { getGroundEmergencyShelters } from '../src/advice/earthquake.mjs';
import { EVACUATION_DATASET_META } from '../src/data/evacuation-shelters.mjs';
import { MULTILINGUAL_ADVICE, FAILURE_SEVERITY_BY_ADVICE_KEY } from '../src/data/misc.mjs';

const origGet = axios.get;
let httpCalls = [];
jmaBreaker.state = 'OPEN';
jmaBreaker.cooldownPeriod = 300000;
jmaBreaker.lastStateChanged = Date.now();

function offlineGet() {
  axios.get = async (url) => { httpCalls.push(String(url)); throw new Error('offline in test'); };
}

async function runSim(from, to = '渋谷', language = 'ja') {
  cache._store.clear();
  httpCalls = [];
  offlineGet();
  return searchRoute({ from, to, language }, { _directOperatorDisruptions: [] });
}

try {
  // --- 文言の不整合（低） ---
  {
    assert.ok(MULTILINGUAL_ADVICE.vehicle_failure.ja.includes('車両故障'));
    assert.ok(!MULTILINGUAL_ADVICE.vehicle_failure.ja.includes('機材故障'));
    assert.ok(!MULTILINGUAL_ADVICE.vehicle_failure.ja.includes('航空機'));
    assert.ok(!MULTILINGUAL_ADVICE.vehicle_failure.en.includes('aircraft'));
    assert.ok(MULTILINGUAL_ADVICE.hot.ja.includes('休息'), '熱中症留意に休息を含む');
    assert.ok(MULTILINGUAL_ADVICE.hot.ja.includes('涼しい場所'));
    const rV = await runSim('上野 -test 車両故障');
    assert.ok((rV.structuredContent.weather_text || '').includes('車両故障'));
    assert.ok(!(rV.structuredContent.weather_text || '').includes('機材故障'));
    const rP = await runSim('上野 -test 停電');
    assert.ok(!(rP.structuredContent.weather_text || '').includes('雨天警戒'), '停電に雨天警戒と表示しない');
  }

  // --- 深刻度レベル ---
  {
    const cases = [
      ['台風', 'emergency'], ['浸水', 'emergency'], ['火災', 'emergency'], ['豪雨', 'emergency'],
      ['人身事故', 'suspension'], ['脱線事故', 'suspension'], ['降雪', 'suspension'], ['倒木', 'suspension'], ['車両故障', 'suspension'],
      ['遅延', 'advisory'], ['熱中症', 'advisory'], ['再開', 'advisory'], ['猛暑', 'advisory']
    ];
    for (const [ty, expect] of cases) {
      const r = await runSim(`上野 -test ${ty}`);
      assert.equal(r.structuredContent.severity_level, expect, `${ty}: severity_level`);
    }
    assert.equal(FAILURE_SEVERITY_BY_ADVICE_KEY.typhoon, 'emergency');
    assert.equal(FAILURE_SEVERITY_BY_ADVICE_KEY.infrastructure, 'suspension');
  }

  // --- 運転継続が前提の種別は経路を返す（遅延・熱中症・猛暑・再開） ---
  {
    for (const ty of ['遅延', '熱中症', '猛暑', '再開']) {
      const r = await runSim(`上野 -test ${ty}`);
      const sc = r.structuredContent;
      assert.equal(sc.status, 'TEST_MODE', `${ty}: TEST_MODE`);
      assert.ok(Array.isArray(sc.routes) && sc.routes.length > 0, `${ty}: routes が返る`);
      assert.equal(sc.simulated_incident?.assumption, 'service_continues', `${ty}: assumption`);
      assert.equal(sc.external_api_called, undefined);
      assert.equal(sc.simulated_incident?.external_api_called, false);
      assert.ok((r.content?.[0]?.text || '').startsWith('🧪'), `${ty}: 本文冒頭に模擬明示`);
    }
  }

  // --- 重災害時の補助情報抑止（台風・浸水・火災・豪雨） ---
  {
    for (const ty of ['台風', '浸水', '火災', '豪雨']) {
      const r = await runSim(`上野 -test ${ty}`);
      const sc = r.structuredContent;
      const txt = r.content?.[0]?.text || '';
      assert.equal(sc.community_bus_access, undefined, `${ty}: コミュニティバス抑止`);
      assert.equal(sc.station_bus_stops, undefined, `${ty}: 駅周辺バス停抑止`);
      assert.equal(sc.gov_facility_search_support, undefined, `${ty}: 公的機関検索抑止`);
      assert.equal(sc.direct_search_url, undefined, `${ty}: 外部乗換検索リンク抑止`);
      assert.equal(sc.fare_fallback_url, undefined, `${ty}: 運賃フォールバックリンク抑止`);
      assert.equal(sc.destination_cultural_facilities, undefined, `${ty}: 文化施設抑止`);
      assert.equal(sc.destination_bike_share, undefined, `${ty}: 到着地レンタサイクル抑止`);
      assert.equal(sc.cycling_alternative, undefined, `${ty}: シェアサイクル代替抑止`);
      assert.equal(sc.auxiliary_info_suppressed?.reason, 'severe_disaster', `${ty}: 抑止理由`);
      assert.ok(txt.includes('重災害時のため、移動を促す補助情報'), `${ty}: 本文に抑止の明示`);
      assert.ok(!txt.includes('Yahoo!乗換案内'), `${ty}: 本文に Yahoo!乗換案内リンクなし`);
    }
    // 非災害の運転見合わせでは補助情報は残る
    const rAcc = await runSim('上野 -test 人身事故');
    assert.ok(Array.isArray(rAcc.structuredContent.community_bus_access) && rAcc.structuredContent.community_bus_access.length > 0,
      '人身事故: 補助情報は抑止しない');
    assert.equal(rAcc.structuredContent.auxiliary_info_suppressed, undefined);
  }

  // --- 未知種別: 根拠のない運休を生成せず、未対応種別として扱う ---
  {
    const r = await runSim('上野 -test 謎の障害');
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.equal(sc.status, 'TEST_MODE');
    assert.equal(sc.unsupported_failure_type, true);
    assert.equal(sc.severity_level, 'unsupported');
    assert.equal(sc.simulated_incident?.supported, false);
    assert.equal(sc.simulated_incident?.assumption, 'unsupported_type');
    assert.ok(Array.isArray(sc.routes) && sc.routes.length > 0, '未対応種別では通常経路を返す');
    assert.ok(sc.ai_transit_advice.includes('未対応の障害種別'));
    assert.ok(!txt.includes('謎の障害 のため一部列車が運行停止中'), '根拠のない運休文を生成しない');
    assert.ok(!txt.includes('鉄道路線の運行不能を検知'), '緊急モードにしない');
  }

  // --- 複合種別: 両方の留意を併記 ---
  {
    const r = await runSim('上野 -test 台風と浸水');
    const sc = r.structuredContent;
    assert.deepEqual(sc.simulated_failure_types, ['typhoon', 'flood']);
    assert.equal(sc.severity_level, 'emergency');
    assert.ok(sc.ai_transit_advice.includes('荒天（大雨・強風）'), '台風の留意');
    assert.ok(sc.ai_transit_advice.includes('浸水の可能性'), '浸水の留意');
    assert.equal(sc.auxiliary_info_suppressed?.reason, 'severe_disaster');
  }

  // --- -test では外部 API を呼ばない（ODPT/JMA/GBFS/GSI） ---
  {
    for (const ty of ['台風', '脱線事故', '地震', '遅延']) {
      const r = await runSim(`上野 -test ${ty}`);
      assert.equal(httpCalls.length, 0, `${ty}: -test で外部リクエスト 0 件 (got ${httpCalls.length})`);
      if (ty === '地震') assert.equal(r.structuredContent.external_api_called, false);
    }
  }

  // --- 地震: 避難場所を取得できない理由・本文の文章化 ---
  {
    const r = await runSim('上野 -test 地震');
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.equal(sc.test_mode, true);
    // 通信は行わず、模擬（モック）候補を明示付きで返す
    assert.equal(sc.ground_emergency_shelters?.data_available, true, '模擬候補を返す');
    assert.equal(sc.ground_emergency_shelters?.mock, true, 'mock: true');
    assert.equal(sc.ground_emergency_shelters?.reason, 'simulation_mock');
    assert.ok(sc.ground_emergency_shelters?.candidates?.length >= 1, '模擬候補が入る');
    assert.ok(sc.ground_emergency_shelters.candidates.every(c => c.mock === true));
    assert.ok(sc.ground_emergency_shelters.candidates[0].name.includes('模擬'), '候補名に模擬と明記');
    assert.ok((sc.ground_emergency_shelters?.note || '').includes('模擬候補'));
    assert.deepEqual(sc.mock_data, ['ground_emergency_shelters'], '模擬データ種別を明示');
    assert.ok(txt.includes('シミュレーション（-test）による模擬結果'), '地震形式も冒頭に模擬明示');
    assert.ok(txt.includes('🚨 【地震時：地上交通の安全確保】'), '見出しが文章で出る');
    assert.ok(txt.includes('・揺れが収まるまで'), '行動指示が箇条書きで出る');
    assert.ok(txt.includes('🏠 模擬避難場所候補（シミュレーション用・実データではありません・近い順）'), '本文に模擬候補の見出し');
    assert.ok(txt.includes('【模擬】模擬避難場所A'), '本文に模擬候補名');
    assert.ok(txt.includes('実際の指定緊急避難場所ではありません'), '実データでない旨を本文に明示');
    assert.ok(!txt.includes('国土地理院データから抽出'), '模擬を国土地理院データと表示しない');
    assert.ok(txt.includes('[指定緊急避難場所を検索'), '避難場所検索リンク');
    assert.ok(!txt.startsWith('# '), 'Markdown のフィールド羅列にしない');
  }

  // --- 避難場所: 対象外地点と上流失敗の理由表示 ---
  {
    offlineGet();
    cache._store.clear();
    const rCov = await getGroundEmergencyShelters('存在しない地点XYZ', 'earthquake', 'ja');
    assert.equal(rCov.data_available, false);
    assert.equal(rCov.reason, 'location_not_covered');
    assert.ok(rCov.note.includes('対象外'));
    cache._store.clear();
    const rUpFallback = await getGroundEmergencyShelters('上野', 'earthquake', 'ja');
    assert.equal(rUpFallback.data_available, true);
    assert.equal(rUpFallback.data_freshness, 'snapshot');
    assert.equal(rUpFallback.snapshot_fallback, true);
    assert.equal(rUpFallback.as_of, EVACUATION_DATASET_META.retrieved_date);
    assert.ok(rUpFallback.candidates.length > 0);
    cache._store.clear();
    const rUp = await getGroundEmergencyShelters('上野', 'earthquake', 'ja', { disableOfflineFallback: true });
    assert.equal(rUp.data_available, false);
    assert.equal(rUp.reason, 'upstream_fetch_failed');
    assert.ok(rUp.note.includes('国土地理院データから避難場所候補を取得できませんでした'));
    assert.ok(rUp.note.includes('理由:'));
  }

  // --- シェアサイクル代替の適否（実運行情報モック） ---
  {
    odptBreaker.onSuccess();
    jmaBreaker.state = 'OPEN';
    // 東京メトロ銀座線の脱線運休をモック
    const mockGinza = (url) => {
      if (String(url).includes('odpt:TrainInformation')) {
        return { data: [{
          'odpt:railway': 'odpt.Railway:TokyoMetro.Ginza',
          'odpt:trainInformationStatus': { ja: '運転見合わせ' },
          'odpt:trainInformationText': { ja: '脱線事故のため全線で運転を見合わせています。' }
        }] };
      }
      if (String(url).includes('gbfs')) {
        const net = String(url).includes('hellocycling') ? 'hellocycling' : 'docomo-cycle-tokyo';
        if (String(url).includes('station_information')) {
          return { data: { data: { stations: [
            { station_id: 'p1', name: '上野ポート', lat: 35.713, lon: 139.777 },
            { station_id: 'p2', name: '浅草ポート', lat: 35.715, lon: 139.797 }
          ] } } };
        }
        return { data: { data: { stations: [
          { station_id: 'p1', is_renting: true, num_bikes_available: 3, num_docks_available: 5 },
          { station_id: 'p2', is_renting: true, num_bikes_available: 2, num_docks_available: 4 }
        ] } } };
      }
      throw new Error('unexpected ' + url);
    };

    // 長距離（上野→渋谷 約 9.3km）: 自転車代替は案内せず、理由を返す
    cache._store.clear();
    axios.get = async (url) => mockGinza(url);
    const rLong = await searchRoute({ from: '上野', to: '渋谷', language: 'ja' }, { _directOperatorDisruptions: [] });
    const scLong = rLong.structuredContent;
    assert.equal(scLong.cycling_alternative, undefined, '長距離では自転車代替を案内しない');
    assert.equal(scLong.cycling_alternative_suppressed?.reason, 'distance_too_far');
    assert.ok(scLong.cycling_alternative_suppressed.straight_line_distance_km > 5);
    assert.ok((rLong.content?.[0]?.text || '').includes('シェアサイクル代替は案内しません'));

    // 短距離（上野→浅草 約 1.7km）: 距離・所要時間目安・注意書き付きで案内し、外部リンク抑止はしない
    cache._store.clear();
    axios.get = async (url) => mockGinza(url);
    const rShort = await searchRoute({ from: '上野', to: '浅草', language: 'ja' }, { _directOperatorDisruptions: [] });
    const scShort = rShort.structuredContent;
    assert.ok(scShort.cycling_alternative, '短距離では自転車代替を案内する');
    assert.ok(scShort.cycling_alternative.straight_line_distance_km > 0 && scShort.cycling_alternative.straight_line_distance_km <= 5);
    assert.ok(Number.isInteger(scShort.cycling_alternative.estimated_cycling_minutes) && scShort.cycling_alternative.estimated_cycling_minutes >= 1);
    assert.ok(typeof scShort.cycling_alternative.caution === 'string' && scShort.cycling_alternative.caution.length > 10);
    assert.ok((rShort.content?.[0]?.text || '').includes('自転車は道路事情・天候・体力に左右されます'));
  }
} finally {
  axios.get = origGet;
  jmaBreaker.onSuccess();
  odptBreaker.onSuccess();
}

console.log('✅ issue-148-regression tests: all passed');
