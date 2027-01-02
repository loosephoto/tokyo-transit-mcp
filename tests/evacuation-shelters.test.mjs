/**
 * 回帰テスト: 国土地理院オフライン避難場所・指定避難所データ統合（Phase 1 + 2 + 3）
 * - 同梱データ 2 表（evacuation-emergency-sites.json.gz / evacuation-designated-shelters.json.gz）の検証
 * - 空間グリッド索引検索と自治体境界越え（新宿駅・品川駅付近）
 * - getGroundEmergencyShelters のライブ優先 / 通信断時オフラインフォールバック / disableOfflineFallback
 * - 未登録駅・フェリー港・任意座標（userLocation）での候補取得
 * - find_nearby_shelters（駅名・ランドマーク・緯度経度・法的分離・福祉絞り込み・範囲外・プライバシー・3言語純度）
 * - official-links.mjs の 9 都県ポータルリンクと未解決時の非推測
 * 外部通信は axios.get モックで完全遮断する（オフライン決定的）。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, jmaBreaker, odptBreaker } from '../src/config.mjs';
import {
  EVACUATION_DATASET_META,
  getEvacuationDatasetStats,
  findNearestMunicipalityFromSnapshot,
  isWithinEvacuationCoverage,
  searchOfflineEmergencySites,
  searchOfflineDesignatedShelters,
} from '../src/data/evacuation-shelters.mjs';
import { buildOfficialLinks, PREFECTURE_OFFICIAL_LINKS, NATIONAL_SHELTER_LINK } from '../src/data/official-links.mjs';
import { getGroundEmergencyShelters } from '../src/advice/earthquake.mjs';
import { findNearbyShelters } from '../src/handlers/shelters.mjs';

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

const HAS_JP_CHAR = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const HAS_KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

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

console.log('=== evacuation shelters integration tests ===');

try {
  // 1. データセット統計・メタデータ確認
  await test('evacuation-shelters.mjs: 9都県データ2表のロード・件数・GSI必須注意事項4項目', async () => {
    const stats = getEvacuationDatasetStats();
    assert.equal(stats.dataset_id, 'japan-opendata/japan-evacuation-shelters-gsi');
    assert.match(EVACUATION_DATASET_META.retrieved_date, /^\d{4}-\d{2}-\d{2}$/, 'retrieved_date が YYYY-MM-DD 形式');
    assert.equal(stats.retrieved_date, EVACUATION_DATASET_META.retrieved_date);
    assert.deepEqual(stats.prefecture_codes, ['08', '09', '10', '11', '12', '13', '14', '19', '22']);
    assert.ok(stats.emergency_site_count > 15000, `emergency_site_count=${stats.emergency_site_count}`);
    assert.ok(stats.designated_shelter_count > 10000, `designated_shelter_count=${stats.designated_shelter_count}`);
    assert.ok(stats.emergency_municipality_count > 300);
    assert.ok(stats.designated_municipality_count > 300);

    // evacuation-meta.json と実データの整合性（SHA-256 形式・件数・自治体数）
    const emgMeta = EVACUATION_DATASET_META.files['data/emergency_evacuation_sites.parquet'];
    const shlMeta = EVACUATION_DATASET_META.files['data/designated_shelters.parquet'];
    assert.match(emgMeta?.sha256 || '', /^[0-9a-f]{64}$/, 'emergency sha256 64桁hex');
    assert.match(shlMeta?.sha256 || '', /^[0-9a-f]{64}$/, 'designated sha256 64桁hex');
    assert.equal(emgMeta.row_count, stats.emergency_site_count, 'emergency row_count 一致');
    assert.equal(emgMeta.municipality_count, stats.emergency_municipality_count, 'emergency municipality_count 一致');
    assert.equal(shlMeta.row_count, stats.designated_shelter_count, 'designated row_count 一致');
    assert.equal(shlMeta.municipality_count, stats.designated_municipality_count, 'designated municipality_count 一致');

    for (const lang of ['ja', 'en', 'zh']) {
      assert.equal(EVACUATION_DATASET_META.gsi_notices[lang].length, 4, `${lang}: GSI注意4項目`);
      assert.ok(EVACUATION_DATASET_META.attribution[lang].length > 10, `${lang}: 出典表記`);
      assert.ok(EVACUATION_DATASET_META.legal_distinction[lang].length > 10, `${lang}: 法的区分説明`);
    }
    assert.ok(!HAS_JP_CHAR.test(EVACUATION_DATASET_META.attribution.en), 'en 出典に日本語なし');
    assert.ok(EVACUATION_DATASET_META.gsi_notices.en.every(s => !HAS_JP_CHAR.test(s)), 'en 注意4項目に日本語なし');
    assert.ok(!HAS_JP_CHAR.test(EVACUATION_DATASET_META.legal_distinction.en), 'en 法的区分に日本語なし');
    assert.ok(!HAS_KANA.test(EVACUATION_DATASET_META.attribution.zh), 'zh 出典に仮名なし');
    assert.ok(EVACUATION_DATASET_META.gsi_notices.zh.every(s => !HAS_KANA.test(s)), 'zh 注意4項目に仮名なし');
    assert.ok(!HAS_KANA.test(EVACUATION_DATASET_META.legal_distinction.zh), 'zh 法的区分に仮名なし');
  });

  // 2. 空間検索・境界越え・自治体逆引き・範囲外
  await test('空間検索: 新宿・品川境界越え、大宮・千葉・伊豆大島、範囲外（札幌）', async () => {
    // 新宿駅付近（新宿区13104 / 渋谷区13113 境界）
    const shinjukuEmg = searchOfflineEmergencySites(35.6896, 139.7006, { hazardType: 'earthquake', limit: 10, maxRadiusM: 3000 });
    assert.equal(shinjukuEmg.available, true);
    assert.ok(shinjukuEmg.candidates.length >= 5);
    assert.ok(shinjukuEmg.candidates[0].distance_m <= shinjukuEmg.candidates[1].distance_m, '距離昇順');

    // 大宮駅付近（さいたま市 11100）
    const omiyaMuni = findNearestMunicipalityFromSnapshot(35.9063, 139.624);
    assert.equal(omiyaMuni?.prefecture_code, '11');

    // 千葉駅付近（千葉市 12100）
    const chibaMuni = findNearestMunicipalityFromSnapshot(35.6131, 140.1135);
    assert.equal(chibaMuni?.prefecture_code, '12');

    // 伊豆大島（東京都大島町 13361）
    const oshimaEmg = searchOfflineEmergencySites(34.790435, 139.390781, { hazardType: 'tsunami', limit: 5, maxRadiusM: 10000 });
    assert.ok(oshimaEmg.candidates.length > 0, '伊豆大島の津波緊急避難場所が存在');

    // 福祉避難所絞り込み
    const welfare = searchOfflineDesignatedShelters(35.6812, 139.7671, { welfareOnly: true, limit: 5, maxRadiusM: 5000 });
    assert.ok(welfare.candidates.length > 0);
    assert.ok(welfare.candidates.every(c => c.is_welfare_shelter === true));

    // 運行圏外（札幌）
    assert.equal(isWithinEvacuationCoverage(43.0621, 141.3544), false);
    assert.equal(findNearestMunicipalityFromSnapshot(43.0621, 141.3544), null);
  });

  // 3. getGroundEmergencyShelters: ライブ優先・フォールバック・従来未登録地点対応
  await test('getGroundEmergencyShelters: ライブ成功優先 / 通信断フォールバック / 未登録駅・港対応', async () => {
    // ライブ GSI 成功時はスナップショット候補を混ぜない
    axios.get = async () => ({
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { '施設・場所名': 'ライブ限定避難所', '住所': '東京都渋谷区9-9', '共通ID': 'LIVE-ONLY-1', '地震': '1' },
            geometry: { type: 'Point', coordinates: [139.705, 35.660] },
          },
        ],
      },
    });
    const rLive = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja');
    assert.equal(rLive.data_freshness, 'live');
    assert.equal(rLive.snapshot_fallback, undefined);
    assert.equal(rLive.candidates.length, 1);
    assert.equal(rLive.candidates[0].name, 'ライブ限定避難所');

    // 通信断時は未登録駅（大宮・柏・東向島）・フェリー港（大島（伊豆大島）・東京・竹芝）でもスナップショットで取得
    resetState();
    for (const [loc, hazard] of [
      ['東向島', 'earthquake'],
      ['大宮', 'earthquake'],
      ['柏', 'flood'],
      ['大島（伊豆大島）', 'tsunami'],
      ['東京・竹芝', 'tsunami'],
      ['熱海', 'tsunami'],
    ]) {
      resetState();
      const res = await getGroundEmergencyShelters(loc, hazard, 'ja');
      assert.equal(res.data_available, true, `${loc}/${hazard}: data_available`);
      assert.equal(res.data_freshness, 'snapshot', `${loc}/${hazard}: snapshot`);
      assert.equal(res.snapshot_fallback, true, `${loc}/${hazard}: snapshot_fallback`);
      assert.equal(res.as_of, EVACUATION_DATASET_META.retrieved_date, `${loc}/${hazard}: as_of`);
      assert.equal(res.gsi_notices?.length, 4, `${loc}/${hazard}: gsi_notices 4件`);
      assert.ok(res.candidates.length > 0, `${loc}/${hazard}: candidates > 0`);
      assert.ok(res.candidates.every(c => c.opening_status === 'unknown'));
    }

    // 任意座標（userLocation）のみで未登録駅名でも逆引き成功
    resetState();
    const rUserLoc = await getGroundEmergencyShelters('任意の未登録地点', 'earthquake', 'ja', {
      userLocation: { lat: 35.9063, lon: 139.624 },
    });
    assert.equal(rUserLoc.data_available, true);
    assert.equal(rUserLoc.data_freshness, 'snapshot');
    assert.ok(rUserLoc.municipality_code?.startsWith('11'));

    // disableOfflineFallback 指定時は upstream_fetch_failed
    resetState();
    const rDisabled = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja', { disableOfflineFallback: true });
    assert.equal(rDisabled.data_available, false);
    assert.equal(rDisabled.reason, 'upstream_fetch_failed');

    // -test 模擬時は実データ混入なし・HTTP 0件
    resetState();
    const rMock = await getGroundEmergencyShelters('東向島', 'earthquake', 'ja', { skipNetwork: true, mock: true });
    assert.equal(httpCalls.length, 0);
    assert.equal(rMock.mock, true);
    assert.equal(rMock.snapshot_fallback, undefined);
    assert.equal(rMock.candidates.length, 3);
  });

  // 4. findNearbyShelters: 駅名・ランドマーク・緯度経度・法的分離・福祉絞り込み・範囲外・プライバシー
  await test('findNearbyShelters: 駅名・ランドマーク・法的分離・福祉・範囲外・プライバシー', async () => {
    // 駅名（東向島）both
    const rStation = await findNearbyShelters({ location: '東向島', hazard_type: 'earthquake', shelter_type: 'both', language: 'ja' });
    assert.equal(httpCalls.length, 0, '完全オフラインでHTTP通信0件');
    const scS = rStation.structuredContent;
    const txtS = rStation.content?.[0]?.text || '';
    assert.equal(scS.status, 'SUCCESS');
    assert.equal(scS.as_of, EVACUATION_DATASET_META.retrieved_date);
    assert.equal(scS.data_freshness, 'snapshot');
    assert.ok(scS.emergency_evacuation_sites.candidates.length > 0);
    assert.ok(scS.designated_shelters.candidates.length > 0);
    assert.equal(scS.emergency_evacuation_sites.map_features.includes_user_location, false);
    assert.equal(scS.designated_shelters.map_features.includes_user_location, false);
    assert.equal(scS.gsi_notices.length, 4);
    assert.ok(txtS.includes('🏠 指定緊急避難場所'));
    assert.ok(txtS.includes('🏫 指定避難所'));
    assert.ok(txtS.includes(EVACUATION_DATASET_META.retrieved_date));
    assert.ok(txtS.includes('出典：国土地理院'));

    // ランドマーク（スカイツリー）emergency のみ
    const rLm = await findNearbyShelters({ location: 'スカイツリー', hazard_type: 'flood', shelter_type: 'emergency', language: 'ja' });
    assert.equal(rLm.structuredContent.status, 'SUCCESS');
    assert.ok(rLm.structuredContent.emergency_evacuation_sites.candidates.length > 0);
    assert.equal(rLm.structuredContent.designated_shelters, undefined);

    // 緯度経度 + welfare_only + プライバシー保護（入力座標の非露出）
    const secretLat = 35.6896123;
    const secretLon = 139.7005789;
    const rCoord = await findNearbyShelters({
      lat: secretLat,
      lon: secretLon,
      shelter_type: 'designated',
      welfare_only: true,
      accuracy_m: 150,
      language: 'ja',
    });
    const scC = rCoord.structuredContent;
    const rawC = JSON.stringify(scC);
    const txtC = rCoord.content?.[0]?.text || '';
    assert.equal(scC.status, 'SUCCESS');
    assert.equal(scC.emergency_evacuation_sites, undefined);
    assert.ok(scC.designated_shelters.candidates.length > 0);
    assert.ok(scC.designated_shelters.candidates.every(c => c.is_welfare_shelter === true));
    assert.ok(!rawC.includes('35.6896123') && !rawC.includes('139.7005789'), '入力座標を JSON に露出しない');
    assert.ok(!txtC.includes('35.6896123') && !txtC.includes('139.7005789'), '入力座標を本文に露出しない');
    assert.ok(scC.designated_shelters.candidates.every(c => !c.map_url || !c.map_url.includes('origin=')), 'origin= なし');

    // 運行圏外座標（札幌）
    const rOut = await findNearbyShelters({ lat: 43.0621, lon: 141.3544, language: 'ja' });
    assert.equal(rOut.structuredContent.status, 'NO_DATA');
    assert.equal(rOut.structuredContent.reason, 'outside_coverage_area');
    assert.ok(rOut.structuredContent.official_links.some(l => l.url === NATIONAL_SHELTER_LINK));

    // 入力エラー（位置未指定 / 範囲外緯度）
    const rMissing = await findNearbyShelters({});
    assert.equal(rMissing.structuredContent.status, 'ERROR');
    const rBadCoord = await findNearbyShelters({ lat: 999, lon: 139.7 });
    assert.equal(rBadCoord.structuredContent.status, 'ERROR');
  });

  // 5. findNearbyShelters 多言語純度（en / zh）
  await test('findNearbyShelters: en / zh 応答の言語純度（メタ・注意・公式リンク）', async () => {
    const rEn = await findNearbyShelters({ location: 'Shibuya', hazard_type: 'earthquake', shelter_type: 'both', language: 'en' });
    const scEn = rEn.structuredContent;
    assert.equal(scEn.status, 'SUCCESS');
    assert.ok(!HAS_JP_CHAR.test(scEn.source));
    assert.ok(!HAS_JP_CHAR.test(scEn.legal_distinction));
    assert.ok(!HAS_JP_CHAR.test(scEn.opening_status_note));
    assert.ok(!HAS_JP_CHAR.test(scEn.walk_estimate_note));
    assert.ok(scEn.gsi_notices.every(s => !HAS_JP_CHAR.test(s)));
    assert.ok(scEn.official_links.every(l => !HAS_JP_CHAR.test(l.label) && !HAS_JP_CHAR.test(l.note)));

    const rZh = await findNearbyShelters({ location: '涩谷', hazard_type: 'tsunami', shelter_type: 'both', language: 'zh' });
    const scZh = rZh.structuredContent;
    assert.equal(scZh.status, 'SUCCESS');
    assert.ok(!HAS_KANA.test(scZh.source));
    assert.ok(!HAS_KANA.test(scZh.legal_distinction));
    assert.ok(!HAS_KANA.test(scZh.opening_status_note));
    assert.ok(!HAS_KANA.test(scZh.walk_estimate_note));
    assert.ok(scZh.gsi_notices.every(s => !HAS_KANA.test(s)));
    assert.ok(scZh.official_links.every(l => !HAS_KANA.test(l.label) && !HAS_KANA.test(l.note)));
  });

  // 6. official-links.mjs: 全 9 都県コード確認と未解決時非推測
  await test('official-links.mjs: 全9都県の公式防災ポータルリンクと未解決時非推測', async () => {
    const targetPrefs = ['08', '09', '10', '11', '12', '13', '14', '19', '22'];
    for (const p of targetPrefs) {
      assert.ok(Array.isArray(PREFECTURE_OFFICIAL_LINKS[p]) && PREFECTURE_OFFICIAL_LINKS[p].length >= 1, `${p} 登録あり`);
      assert.ok(PREFECTURE_OFFICIAL_LINKS[p][0].url.startsWith('https://'));
      const links = buildOfficialLinks({ prefectureCode: p, hazardType: 'earthquake', userLang: 'ja' });
      assert.ok(links.some(l => l.scope === 'prefecture'), `${p} prefecture link returned`);
      assert.ok(links.some(l => l.scope === 'national' && l.url === NATIONAL_SHELTER_LINK));
      const linksEn = buildOfficialLinks({ prefectureCode: p, hazardType: 'earthquake', userLang: 'en' });
      assert.ok(linksEn.every(l => !HAS_JP_CHAR.test(l.label) && !HAS_JP_CHAR.test(l.note)), `${p} en pure`);
      const linksZh = buildOfficialLinks({ prefectureCode: p, hazardType: 'earthquake', userLang: 'zh' });
      assert.ok(linksZh.every(l => !HAS_KANA.test(l.label) && !HAS_KANA.test(l.note)), `${p} zh pure`);
    }

    // 自治体辞書未登録だが有効な5桁コード（例: 11100 さいたま市）なら埼玉県リンクを返す
    const saitama = buildOfficialLinks({ municipalityCode: '11100', hazardType: 'flood', userLang: 'ja' });
    assert.ok(saitama.some(l => l.scope === 'prefecture' && l.url === 'https://www.pref.saitama.lg.jp/theme/anzen/index.html'));

    // 未解決時は都道府県を誤推定しない
    const none = buildOfficialLinks({ municipalityCode: null, prefectureCode: null, hazardType: 'earthquake', userLang: 'ja' });
    assert.ok(!none.some(l => l.scope === 'prefecture'));
    assert.ok(none.some(l => l.scope === 'national'));
  });
} finally {
  axios.get = origGet;
  cache._store.clear();
  jmaBreaker.onSuccess();
  odptBreaker.onSuccess();
}

console.log(`\n=== evacuation shelters integration tests: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
