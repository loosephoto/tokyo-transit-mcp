/**
 * 回帰テスト: Issue #158 / #159
 * - #159: find_nearby_shelters の自治体推定精度改善（2 表比較・駅辞書優先・低確度ガード・墨田区公式リンク）
 * - #158: 緊急避難場所の未登録・災害種別未登録・遠方時の理由説明と指定避難所との距離差明示
 * 完全オフライン（外部通信 0 件）。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import {
  MUNICIPALITY_HIGH_CONFIDENCE_MAX_M,
  findNearestMunicipalityFromSnapshot,
  getMunicipalityEmergencyCoverage,
} from '../src/data/evacuation-shelters.mjs';
import { MUNICIPALITY_OFFICIAL_LINKS } from '../src/data/official-links.mjs';
import { findNearbyShelters } from '../src/handlers/shelters.mjs';

const origGet = axios.get;
let httpCalls = [];
axios.get = async (url) => {
  httpCalls.push(String(url));
  throw new Error(`offline in test: ${url}`);
};

const HAS_JP_CHAR = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const HAS_KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    httpCalls = [];
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name} — ${err?.stack || err?.message || err}`);
  }
}

console.log('=== issue #158 / #159 regression tests ===');

try {
  // 1. #159: 墨田区（錦糸町・東向島）の自治体推定と墨田区公式リンク
  await test('#159: 錦糸町・東向島で nearest_municipality が墨田区(13107)になり墨田区防災リンクが出る', async () => {
    const sumidaUrl = MUNICIPALITY_OFFICIAL_LINKS['13107']?.url;
    assert.equal(sumidaUrl, 'https://www.city.sumida.lg.jp/anzen_anshin/bousai/index.html');

    for (const st of ['錦糸町', '東向島']) {
      const res = await findNearbyShelters({
        location: st,
        hazard_type: 'earthquake',
        shelter_type: 'both',
        language: 'ja',
      });
      assert.equal(httpCalls.length, 0);
      const sc = res.structuredContent;
      assert.equal(sc.status, 'SUCCESS');
      assert.equal(sc.nearest_municipality?.municipality_code, '13107', `${st}: 墨田区`);
      assert.equal(sc.nearest_municipality?.municipality, '東京都墨田区', `${st}: ラベル`);
      assert.equal(sc.nearest_municipality?.confidence, 'high', `${st}: high confidence`);
      assert.equal(sc.nearest_municipality?.basis, 'designated_shelter', `${st}: 指定避難所側を採用`);
      assert.ok(sc.official_links.some(l => l.scope === 'municipality' && l.url === sumidaUrl), `${st}: 墨田区公式リンク`);
    }

    // 境界越え検索自体は引き続き機能する（錦糸町・駒込）
    const kinshi = await findNearbyShelters({ location: '錦糸町', hazard_type: 'earthquake', shelter_type: 'both', limit: 10, language: 'ja' });
    const shlMunis = new Set(kinshi.structuredContent.designated_shelters.candidates.map(c => c.municipality_code));
    assert.ok(shlMunis.size >= 2, `錦糸町で複数自治体の指定避難所が返る: ${[...shlMunis].join(',')}`);
    const koma = await findNearbyShelters({ location: '駒込', hazard_type: 'earthquake', shelter_type: 'both', limit: 10, language: 'ja' });
    const komaMunis = new Set(koma.structuredContent.emergency_evacuation_sites.candidates.map(c => c.municipality_code));
    assert.ok(komaMunis.size >= 2, `駒込で複数自治体の指定緊急避難場所が返る: ${[...komaMunis].join(',')}`);
  });

  // 2. #159: 駅辞書優先（浅草）・蒲田・低確度ガード（東京湾中央）
  await test('#159: 浅草は station_dictionary/exact、蒲田は大田区/high、遠方座標は low 確度で自治体リンクを抑止', async () => {
    const asakusa = await findNearbyShelters({ location: '浅草', hazard_type: 'earthquake', shelter_type: 'both', language: 'ja' });
    assert.equal(asakusa.structuredContent.nearest_municipality?.municipality_code, '13106');
    assert.equal(asakusa.structuredContent.nearest_municipality?.basis, 'station_dictionary');
    assert.equal(asakusa.structuredContent.nearest_municipality?.confidence, 'exact');
    assert.equal(asakusa.structuredContent.nearest_municipality?.estimated, false);

    const kamata = await findNearbyShelters({ location: '蒲田', hazard_type: 'earthquake', shelter_type: 'both', language: 'ja' });
    assert.equal(kamata.structuredContent.nearest_municipality?.municipality_code, '13111');
    assert.equal(kamata.structuredContent.nearest_municipality?.confidence, 'high');

    // 東京湾中央（最寄りが川崎市 14130 で 1500m 超 → low 確度）
    const snap = findNearestMunicipalityFromSnapshot(35.52, 139.85, 20000);
    assert.ok(snap && snap.distance_m > MUNICIPALITY_HIGH_CONFIDENCE_MAX_M, `distance_m=${snap?.distance_m}`);
    assert.equal(snap.confidence, 'low');

    const bay = await findNearbyShelters({ lat: 35.52, lon: 139.85, hazard_type: 'earthquake', shelter_type: 'both', language: 'ja' });
    const scB = bay.structuredContent;
    const txtB = bay.content?.[0]?.text || '';
    assert.equal(scB.status, 'SUCCESS');
    assert.equal(scB.nearest_municipality?.confidence, 'low');
    assert.ok(scB.nearest_municipality?.note?.includes('確度が低い'));
    assert.ok(!scB.official_links.some(l => l.scope === 'municipality'), '低確度時は誤った市区町村ポータルを出さない');
    assert.ok(scB.official_links.some(l => l.scope === 'prefecture'), '都道府県リンクは出る');
    assert.ok(txtB.includes('確度が低い'));
  });

  // 3. #158: 緊急避難場所未登録自治体（墨田区）・災害種別未登録自治体（台東区・大田区）・充実自治体（渋谷）
  await test('#158: 登録なし/災害未登録の理由説明と指定避難所との距離差表示', async () => {
    const sumidaCov = getMunicipalityEmergencyCoverage('13107', 'earthquake');
    assert.equal(sumidaCov.has_any_emergency_sites, false);
    assert.equal(sumidaCov.total_sites, 0);

    for (const st of ['錦糸町', '東向島']) {
      const res = await findNearbyShelters({ location: st, hazard_type: 'earthquake', shelter_type: 'both', language: 'ja' });
      const emg = res.structuredContent.emergency_evacuation_sites;
      const txt = res.content?.[0]?.text || '';
      assert.equal(emg.coverage_notice?.reason, 'municipality_no_emergency_sites', `${st}: reason`);
      assert.equal(emg.coverage_notice?.municipality_total_emergency_sites, 0, `${st}: total 0`);
      assert.equal(emg.coverage_notice?.showing_neighboring_municipalities, true, `${st}: neighboring`);
      assert.ok(emg.coverage_notice?.message.includes('指定緊急避難場所の登録がない'));
      assert.ok(emg.coverage_notice?.designated_distance_note?.includes('指定避難所'));
      assert.ok(txt.includes(emg.coverage_notice.message), `${st}: displayText に理由`);
      assert.ok(txt.includes(emg.coverage_notice.designated_distance_note), `${st}: displayText に距離差`);
    }

    // shelter_type: 'emergency' のみでも指定避難所との距離差を補助確認して出す
    const kinshiEmgOnly = await findNearbyShelters({ location: '錦糸町', hazard_type: 'earthquake', shelter_type: 'emergency', language: 'ja' });
    assert.ok(kinshiEmgOnly.structuredContent.emergency_evacuation_sites.coverage_notice?.designated_distance_note?.includes('指定避難所'));

    // 台東区（浅草）・大田区（蒲田）は他災害登録あり・地震登録なし
    for (const [st, code] of [['浅草', '13106'], ['蒲田', '13111']]) {
      const cov = getMunicipalityEmergencyCoverage(code, 'earthquake');
      assert.equal(cov.has_any_emergency_sites, true, `${st}: 他災害あり`);
      assert.equal(cov.has_hazard_sites, false, `${st}: 地震登録なし`);
      const res = await findNearbyShelters({ location: st, hazard_type: 'earthquake', shelter_type: 'both', language: 'ja' });
      const emg = res.structuredContent.emergency_evacuation_sites;
      const txt = res.content?.[0]?.text || '';
      assert.equal(emg.coverage_notice?.reason, 'municipality_no_hazard_registration', `${st}: reason`);
      assert.ok(emg.coverage_notice?.municipality_total_emergency_sites > 0);
      assert.equal(emg.coverage_notice?.municipality_hazard_sites, 0);
      assert.equal(emg.coverage_notice?.showing_neighboring_municipalities, true);
      assert.ok(emg.coverage_notice?.message.includes('地震対応の指定緊急避難場所の登録がない'));
      assert.ok(emg.coverage_notice?.designated_distance_note?.includes('指定避難所'));
      assert.ok(txt.includes(emg.coverage_notice.message));
    }

    // 登録が充実し近距離に候補がある駅（東京 290m）では coverage_notice 不要
    const tokyo = await findNearbyShelters({ location: '東京', hazard_type: 'earthquake', shelter_type: 'both', language: 'ja' });
    assert.equal(tokyo.structuredContent.emergency_evacuation_sites.coverage_notice, undefined);

    // 登録はあるが最寄りが 1km 超の駅（新宿 1006m）では nearest_candidate_far
    const shinjuku = await findNearbyShelters({ location: '新宿', hazard_type: 'earthquake', shelter_type: 'both', language: 'ja' });
    assert.equal(shinjuku.structuredContent.emergency_evacuation_sites.coverage_notice?.reason, 'nearest_candidate_far');
  });

  // 4. 3 言語純度（en / zh の coverage_notice・低確度 note・墨田区公式リンク）
  await test('#158/#159: en / zh 応答の言語純度', async () => {
    for (const st of ['錦糸町', '浅草']) {
      const rEn = await findNearbyShelters({ location: st, hazard_type: 'earthquake', shelter_type: 'both', language: 'en' });
      const cnEn = rEn.structuredContent.emergency_evacuation_sites.coverage_notice;
      assert.ok(cnEn && !HAS_JP_CHAR.test(cnEn.message), `${st} en message pure: ${cnEn?.message}`);
      assert.ok(!HAS_JP_CHAR.test(cnEn.designated_distance_note || ''), `${st} en des note pure`);
      assert.ok(rEn.structuredContent.official_links.every(l => !HAS_JP_CHAR.test(l.label) && !HAS_JP_CHAR.test(l.note)));

      const rZh = await findNearbyShelters({ location: st, hazard_type: 'earthquake', shelter_type: 'both', language: 'zh' });
      const cnZh = rZh.structuredContent.emergency_evacuation_sites.coverage_notice;
      assert.ok(cnZh && !HAS_KANA.test(cnZh.message), `${st} zh message pure: ${cnZh?.message}`);
      assert.ok(!HAS_KANA.test(cnZh.designated_distance_note || ''), `${st} zh des note pure`);
      assert.ok(rZh.structuredContent.official_links.every(l => !HAS_KANA.test(l.label) && !HAS_KANA.test(l.note)));
    }

    const bayEn = await findNearbyShelters({ lat: 35.52, lon: 139.85, language: 'en' });
    assert.ok(!HAS_JP_CHAR.test(bayEn.structuredContent.nearest_municipality.note));
    const bayZh = await findNearbyShelters({ lat: 35.52, lon: 139.85, language: 'zh' });
    assert.ok(!HAS_KANA.test(bayZh.structuredContent.nearest_municipality.note));
  });
} finally {
  axios.get = origGet;
}

console.log(`\n=== issue #158 / #159 regression tests: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
