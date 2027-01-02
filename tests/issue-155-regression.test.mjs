/**
 * 回帰テスト: Issue #155（避難・安全確保レスポンスのLLM表示設計と地図表示対応）
 * - 状態モデル（opening_status / as_of / data_freshness / source / source_url / fallback_guidance / presentation）
 * - 構造化ガイダンス（phase: immediate -> next -> verify、災害種別×交通モード、guidance 互換）
 * - 地図表示対応（walk_minutes / bearing / map_url / osm_map_url / map_features / walk_radii_m / all_candidates_far）
 * - プライバシー保護（現在地座標非露出、mock 座標の userLocation 非依存、精密 bearing_deg 非露出）
 * - 公式防災リンク（13自治体＋未解決時フォールバック＋気象庁・国リンク）
 * - 障害時の誤認防止（MARITIME_SAFETY_UNKNOWN で地震/台風文言を出さない）
 * - 各ツール統合（search_ferry -test 津波 / search_flight -test 津波 / search_route 複合災害・重災害アラート）
 * 外部通信は axios.get モックで完全遮断する（オフライン決定的）。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, jmaBreaker, odptBreaker } from '../src/config.mjs';
import { GSI_MUNICIPALITY_LABELS } from '../src/data/misc.mjs';
import { buildOfficialLinks, MUNICIPALITY_OFFICIAL_LINKS, JMA_OFFICIAL_LINKS, NATIONAL_SHELTER_LINK } from '../src/data/official-links.mjs';
import { EVACUATION_DATASET_META } from '../src/data/evacuation-shelters.mjs';
import {
  estimateWalkMinutes,
  calculateBearingDeg,
  bearingToCompass8,
  googleMapsPinUrl,
  osmPinUrl,
  buildShelterMapFeatures,
} from '../src/lib/geo.mjs';
import {
  SHELTER_FAR_THRESHOLD_M,
  buildDisasterTransportSafety,
  buildEarthquakeTransportSafety,
  buildDisasterDisplayText,
  getGroundEmergencyShelters,
  buildEarthquakeSafetyResponse,
} from '../src/advice/earthquake.mjs';
import { searchRoute } from '../src/handlers/search-route.mjs';
import {
  searchFerry,
  buildTsunamiWaterSafetyResponse,
  buildSevereWeatherWaterSafetyResponse,
} from '../src/handlers/ferry.mjs';
import { searchFlight } from '../src/handlers/flight.mjs';

const origGet = axios.get;
const origGetStale = cache.getStale.bind(cache);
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
  cache.getStale = origGetStale;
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

console.log('=== issue #155 regression tests ===');

try {
  // --------------------------------------------------
  // 1. 地理・地図純関数（geo.mjs）
  // --------------------------------------------------
  await test('geo.mjs: 徒歩概算・方位角・8方位・単点ピンURL・GeoJSON', async () => {
    assert.equal(estimateWalkMinutes(0), 1);
    assert.equal(estimateWalkMinutes(400), 5);
    assert.equal(estimateWalkMinutes(NaN), null);

    assert.equal(calculateBearingDeg(35.68, 139.76, 35.68, 139.76), null);
    const north = calculateBearingDeg(35.68, 139.76, 35.69, 139.76);
    assert.ok(north !== null && (north < 1 || north > 359), `north=${north}`);
    assert.deepEqual(bearingToCompass8(north, 'ja'), { code: 'N', label: '北' });
    assert.deepEqual(bearingToCompass8(90, 'en'), { code: 'E', label: 'E' });
    assert.deepEqual(bearingToCompass8(225, 'zh'), { code: 'SW', label: '西南' });

    const gUrl = googleMapsPinUrl(35.681236, 139.767124);
    assert.equal(gUrl, 'https://www.google.com/maps/search/?api=1&query=35.68124,139.76712');
    assert.ok(!gUrl.includes('origin='), 'origin を含めない');
    const oUrl = osmPinUrl(35.681236, 139.767124);
    assert.ok(oUrl.includes('mlat=35.68124') && oUrl.includes('mlon=139.76712'));
    assert.equal(googleMapsPinUrl(999, 139.76), '');
    assert.equal(osmPinUrl(35.68, -999), '');

    const fc = buildShelterMapFeatures([
      {
        name: 'テスト避難所',
        common_id: 'ID-1',
        opening_status: 'unknown',
        hazard_compatible: true,
        distance_m: 320,
        walk_minutes: 4,
        display_order: 1,
        bearing: '北東',
        bearing_code: 'NE',
        latitude: 35.685,
        longitude: 139.77,
        map_url: gUrl,
        osm_map_url: oUrl,
      },
      { name: '座標なし候補', distance_m: 500 },
    ], { hazardType: 'earthquake', mock: false });
    assert.equal(fc.type, 'FeatureCollection');
    assert.equal(fc.mock, false);
    assert.equal(fc.includes_user_location, false);
    assert.equal(fc.features.length, 1);
    assert.deepEqual(fc.features[0].geometry, { type: 'Point', coordinates: [139.77, 35.685] });
    assert.equal(fc.features[0].properties.opening_status, 'unknown');
    assert.equal(fc.features[0].properties.hazard_compatible, true);
    assert.equal(fc.features[0].properties.mock, false);
  });

  // --------------------------------------------------
  // 2. 公式防災リンク辞書（official-links.mjs）
  // --------------------------------------------------
  await test('official-links.mjs: 全13自治体登録・未解決フォールバック・3言語純度', async () => {
    for (const code of Object.keys(GSI_MUNICIPALITY_LABELS)) {
      assert.ok(MUNICIPALITY_OFFICIAL_LINKS[code]?.url?.startsWith('https://'), `${code} URL exists`);
    }
    const shibuyaJa = buildOfficialLinks({ municipalityCode: '13113', hazardType: 'earthquake', userLang: 'ja' });
    assert.equal(shibuyaJa[0].scope, 'municipality');
    assert.equal(shibuyaJa[0].url, 'https://bosai.city.shibuya.tokyo.jp/');
    assert.ok(shibuyaJa.some(l => l.scope === 'prefecture' && l.url === 'https://map.bosai.metro.tokyo.lg.jp/'));
    assert.ok(shibuyaJa.some(l => l.scope === 'jma' && l.url === JMA_OFFICIAL_LINKS.earthquake));
    assert.ok(shibuyaJa.some(l => l.scope === 'national' && l.url === NATIONAL_SHELTER_LINK));

    // 自治体コード未解決時は都道府県を誤推定せず、国ポータル＋気象庁のみ
    const unknown = buildOfficialLinks({ municipalityCode: null, hazardType: 'tsunami', userLang: 'en' });
    assert.ok(!unknown.some(l => l.scope === 'prefecture'), '未解決時に東京都リンクを出さない');
    assert.ok(unknown.some(l => l.scope === 'national' && l.url === NATIONAL_SHELTER_LINK));
    assert.ok(unknown.some(l => l.scope === 'jma' && l.url === JMA_OFFICIAL_LINKS.tsunami));
    for (const link of unknown) {
      assert.ok(!HAS_JP_CHAR.test(link.label), `en label pure: ${link.label}`);
      assert.ok(!HAS_JP_CHAR.test(link.note), `en note pure: ${link.note}`);
    }

    const zhLinks = buildOfficialLinks({ municipalityCode: '14100', hazardType: 'flood', userLang: 'zh' });
    assert.ok(zhLinks.some(l => l.url === 'https://www.bousai.pref.kanagawa.jp/'));
    assert.ok(zhLinks.some(l => l.url === JMA_OFFICIAL_LINKS.risk));
    for (const link of zhLinks) {
      assert.ok(!HAS_KANA.test(link.label), `zh label pure: ${link.label}`);
      assert.ok(!HAS_KANA.test(link.note), `zh note pure: ${link.note}`);
    }
  });

  // --------------------------------------------------
  // 3. 実データ（GSI モック返却）の鮮度遷移・状態モデル・地図フィールド
  // --------------------------------------------------
  await test('getGroundEmergencyShelters: live -> cached -> stale の as_of 維持と全フィールド', async () => {
    const gsiGeoJson = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { '施設・場所名': '渋谷小学校', '住所': '東京都渋谷区1-1', '共通ID': 'GSI-1', '地震': '1', '津波': '0' },
          geometry: { type: 'Point', coordinates: [139.705, 35.660] },
        },
      ],
    };
    let fetchCount = 0;
    axios.get = async () => {
      fetchCount++;
      return { data: gsiGeoJson };
    };

    // live
    const rLive = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja');
    assert.equal(fetchCount, 1);
    assert.equal(rLive.data_available, true);
    assert.equal(rLive.data_freshness, 'live');
    assert.ok(rLive.as_of && Number.isFinite(Date.parse(rLive.as_of)));
    assert.equal(rLive.walk_speed_m_per_min, 80);
    assert.equal(rLive.distance_basis, 'straight_line');
    assert.deepEqual(rLive.walk_radii_m, [500, 1000]);
    assert.equal(rLive.all_candidates_far, false);
    assert.equal(rLive.far_warning, undefined);
    assert.ok(rLive.opening_status_note.includes('unknown'));
    assert.ok(rLive.walk_estimate_note.includes('80'));
    assert.ok(rLive.presentation?.must_not?.includes('claim_shelter_is_open'));
    assert.ok(rLive.official_links.some(l => l.url === 'https://bosai.city.shibuya.tokyo.jp/'));
    const c0 = rLive.candidates[0];
    assert.equal(c0.opening_status, 'unknown');
    assert.equal(c0.display_order, 1);
    assert.equal(c0.rank_reason, 'hazard_compatible_and_nearest_distance');
    assert.equal(c0.walk_minutes, estimateWalkMinutes(c0.distance_m));
    assert.ok(c0.bearing && c0.bearing_code);
    assert.equal(c0.bearing_deg, undefined, '精密角度は露出しない');
    assert.ok(c0.map_url.startsWith('https://www.google.com/maps/search/?api=1&query='));
    assert.ok(!c0.map_url.includes('origin='));
    assert.ok(c0.osm_map_url.startsWith('https://www.openstreetmap.org/'));
    assert.equal(rLive.map_features.type, 'FeatureCollection');
    assert.equal(rLive.map_features.includes_user_location, false);
    assert.equal(rLive.map_features.features[0].geometry.coordinates[0], 139.705);
    assert.equal(rLive.map_features.features[0].geometry.coordinates[1], 35.66);

    // cached（同じ as_of を維持し、再通信しない）
    const rCached = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja');
    assert.equal(fetchCount, 1);
    assert.equal(rCached.data_freshness, 'cached');
    assert.equal(rCached.as_of, rLive.as_of, 'キャッシュ時に as_of が上書きされない');

    // stale（通信失敗時に stale の fetchedAt を as_of として維持）
    const staleIso = '2026-12-31T10:00:00.000Z';
    const staleMs = Date.parse(staleIso);
    cache._store.clear();
    axios.get = async () => { throw new Error('network down'); };
    cache.getStale = () => ({
      fetchedAt: staleMs,
      data: { available: true, source_url: 'https://hinanmap.gsi.go.jp/stub', features: gsiGeoJson.features },
    });
    const rStale = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja');
    assert.equal(rStale.data_available, true);
    assert.equal(rStale.stale, true);
    assert.equal(rStale.data_freshness, 'stale');
    assert.equal(rStale.as_of, staleIso, 'stale 時に cached_at を as_of として保持する');
  });

  // --------------------------------------------------
  // 4. 測位誤差ガード・距離遠方警告（津波非待機）
  // --------------------------------------------------
  await test('測位誤差内/極近接時は bearing 非出力、1500m超は far_warning（津波は待機禁止）', async () => {
    axios.get = async () => ({
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { '施設・場所名': '極近接避難所', '住所': 'A', '共通ID': 'N1', '地震': '1', '津波': '1' },
            geometry: { type: 'Point', coordinates: [139.70161, 35.65801] },
          },
          {
            type: 'Feature',
            properties: { '施設・場所名': '遠方高台', '住所': 'B', '共通ID': 'F1', '地震': '1', '津波': '1' },
            geometry: { type: 'Point', coordinates: [139.73, 35.68] },
          },
        ],
      },
    });
    const rClose = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja', {
      userLocation: { lat: 35.658, lon: 139.7016, accuracy_m: 150 },
    });
    assert.ok(rClose.candidates[0].distance_m < 10);
    assert.equal(rClose.candidates[0].bearing, undefined, '極近接では bearing を出さない');

    cache._store.clear();
    axios.get = async () => ({
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { '施設・場所名': '誤差内避難所', '住所': 'A', '共通ID': 'A1', '地震': '1' },
            geometry: { type: 'Point', coordinates: [139.7025, 35.658] },
          },
        ],
      },
    });
    const rAcc = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja', {
      userLocation: { lat: 35.658, lon: 139.7016, accuracy_m: 200 },
    });
    assert.ok(rAcc.candidates[0].distance_m <= 200);
    assert.equal(rAcc.candidates[0].bearing, undefined, '測位誤差内では bearing を出さない');

    // 1500m 超（津波 vs 地震）
    cache._store.clear();
    axios.get = async () => ({
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { '施設・場所名': '遠方施設', '住所': 'C', '共通ID': 'FAR1', '地震': '1', '津波': '1' },
            geometry: { type: 'Point', coordinates: [139.73, 35.68] },
          },
        ],
      },
    });
    const rFarTsunami = await getGroundEmergencyShelters('渋谷', 'tsunami', 'ja');
    assert.equal(rFarTsunami.all_candidates_far, true);
    assert.ok(rFarTsunami.nearest_distance_m > SHELTER_FAR_THRESHOLD_M);
    assert.ok(rFarTsunami.far_warning.includes('低地で待機せず') && rFarTsunami.far_warning.includes('津波避難ビル'));

    const rFarQuake = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja');
    assert.equal(rFarQuake.all_candidates_far, true);
    assert.ok(rFarQuake.far_warning.includes('無理な長距離移動を避け'));
  });

  // --------------------------------------------------
  // 5. 0件・取得失敗系（fallback_guidance と誤表示防止）
  // --------------------------------------------------
  await test('取得失敗・対象外・模擬非取得・取得成功0件で fallback_guidance と official_links', async () => {
    const rCov = await getGroundEmergencyShelters('存在しない地点XYZ', 'earthquake', 'ja');
    assert.equal(rCov.data_available, false);
    assert.equal(rCov.reason, 'location_not_covered');
    assert.ok(Array.isArray(rCov.fallback_guidance) && rCov.fallback_guidance.length >= 2);
    assert.ok(rCov.official_links.length >= 2);

    const rSim = await getGroundEmergencyShelters('渋谷', 'earthquake', 'en', { skipNetwork: true });
    assert.equal(rSim.data_available, false);
    assert.equal(rSim.reason, 'simulation_no_fetch');
    assert.ok(rSim.fallback_guidance.length >= 2);
    assert.ok(rSim.fallback_guidance.every(f => !HAS_JP_CHAR.test(f.text)));

    const rUpSnap = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja');
    assert.equal(rUpSnap.data_available, true);
    assert.equal(rUpSnap.data_freshness, 'snapshot');
    assert.equal(rUpSnap.snapshot_fallback, true);
    assert.equal(rUpSnap.as_of, EVACUATION_DATASET_META.retrieved_date);
    assert.ok(rUpSnap.candidates.length > 0);

    const rUp = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja', { disableOfflineFallback: true });
    assert.equal(rUp.data_available, false);
    assert.equal(rUp.reason, 'upstream_fetch_failed');
    assert.ok(rUp.fallback_guidance.length >= 2);

    // 取得成功だが津波=1 の施設が 0 件
    axios.get = async () => ({
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { '施設・場所名': '地震専用施設', '住所': 'A', '共通ID': 'Q1', '地震': '1', '津波': '0' },
            geometry: { type: 'Point', coordinates: [139.705, 35.660] },
          },
        ],
      },
    });
    const rZero = await getGroundEmergencyShelters('渋谷', 'tsunami', 'ja');
    assert.equal(rZero.data_available, true);
    assert.equal(rZero.candidates.length, 0);
    assert.equal(rZero.reason, 'no_matching_shelters');
    assert.ok(rZero.fallback_guidance.length >= 2);
    const txtZero = buildDisasterDisplayText({
      transport_safety: buildDisasterTransportSafety('tsunami', 'ground', 'ja'),
      ground_emergency_shelters: rZero,
    }, 'ja');
    assert.ok(!txtZero.includes('避難場所候補を取得できませんでした'), '0件を取得失敗と誤表示しない');
    assert.ok(txtZero.includes('登録されていませんでした'));
  });

  // --------------------------------------------------
  // 6. 模擬候補のプライバシー保護（userLocation 逆算封鎖 & displayText 地図リンク抑止）
  // --------------------------------------------------
  await test('-test 地震: from_location 指定時にモック座標逆算を封鎖し displayText に実地図リンクを出さない', async () => {
    const userLat = 35.7243341;
    const userLon = 139.8193077;
    const r = await buildEarthquakeSafetyResponse('ground', 'ja', {
      from: '',
      to: '上野',
      userLocation: { lat: userLat, lon: userLon },
    });
    const sc = r.structuredContent;
    const gs = sc.ground_emergency_shelters;
    const rawJson = JSON.stringify(sc);
    const txt = r.content?.[0]?.text || '';
    assert.equal(gs.mock, true);
    assert.equal(gs.data_freshness, 'simulation_mock');
    assert.equal(gs.map_features.mock, true);
    assert.equal(gs.map_features.includes_user_location, false);
    assert.equal(gs.map_features.features.length, 0, '駅座標なし時はモック座標を生成しない');
    assert.ok(gs.candidates.every(c => c.latitude === undefined && c.longitude === undefined && c.map_url === undefined));
    assert.ok(!rawJson.includes('35.72433') && !rawJson.includes('139.81931'));
    assert.ok(!rawJson.includes('35.72633') && !rawJson.includes('139.82131'), '+0.002 オフセット座標も出さない');
    assert.ok(!txt.includes('[地図]('), '模擬候補の displayText に実地図リンクを出さない');
    assert.ok(txt.includes('（開設状況: 不明）'));

    // 既知駅（東向島）の模擬候補には公開駅座標由来の地図構造が付くが displayText では地図リンクを抑止
    const rKnown = await searchRoute({ from: '東向島 -test 地震', to: '上野', language: 'ja' }, { _directOperatorDisruptions: [] });
    const kGs = rKnown.structuredContent.ground_emergency_shelters;
    const kTxt = rKnown.content?.[0]?.text || '';
    assert.equal(httpCalls.length, 0);
    assert.equal(kGs.map_features.features.length, 3);
    assert.ok(kGs.map_features.features.every(f => f.properties.mock === true && f.properties.not_real_facility === true));
    assert.ok(!kTxt.includes('[地図]('), '既知駅の模擬でも displayText に実地図リンクを出さない');
    assert.ok(kTxt.includes('1. 今すぐすること') && kTxt.includes('2. 次にすること') && kTxt.includes('3. 公式確認'));
  });

  // --------------------------------------------------
  // 7. 構造化ガイダンス（5災害 × 2モード + maritime_safety_unknown）と障害誤認防止
  // --------------------------------------------------
  await test('structured_guidance の順序・互換性・行動逆転・障害誤認防止・言語純度', async () => {
    const cases = [
      ['earthquake', 'ground'], ['earthquake', 'water'],
      ['tsunami', 'ground'], ['tsunami', 'water'],
      ['typhoon', 'ground'], ['typhoon', 'water'],
      ['flood', 'ground'], ['flood', 'water'],
      ['fire', 'ground'], ['fire', 'water'],
      ['maritime_safety_unknown', 'water'],
    ];
    for (const [hazard, mode] of cases) {
      for (const lang of ['ja', 'en', 'zh']) {
        const s = buildDisasterTransportSafety(hazard, mode, lang);
        assert.deepEqual(s.structured_guidance.map(g => g.phase), ['immediate', 'next', 'verify'], `${hazard}/${mode}/${lang}`);
        assert.deepEqual(s.guidance, s.structured_guidance.map(g => g.text), 'guidance 互換一致');
        if (lang === 'en') {
          assert.ok(!HAS_JP_CHAR.test(s.title), `en title pure: ${hazard}/${mode}`);
          assert.ok(!HAS_JP_CHAR.test(s.action), `en action pure: ${hazard}/${mode}`);
          assert.ok(s.guidance.every(t => !HAS_JP_CHAR.test(t)), `en guidance pure: ${hazard}/${mode}`);
        }
        if (lang === 'zh') {
          assert.ok(!HAS_KANA.test(s.title), `zh title pure: ${hazard}/${mode}`);
          assert.ok(s.guidance.every(t => !HAS_KANA.test(t)), `zh guidance pure: ${hazard}/${mode}`);
        }
      }
    }
    // 互換ラッパー
    assert.deepEqual(buildEarthquakeTransportSafety('ground', 'ja'), buildDisasterTransportSafety('earthquake', 'ground', 'ja'));

    // 行動逆転チェック
    const eqG = buildDisasterTransportSafety('earthquake', 'ground', 'ja');
    const tsG = buildDisasterTransportSafety('tsunami', 'ground', 'ja');
    assert.ok(eqG.structured_guidance[0].text.includes('その場で身の安全を確保'));
    assert.ok(tsG.structured_guidance[0].text.includes('直ちに沿岸'));

    // 障害時（MARITIME_SAFETY_UNKNOWN）に「地震」「台風」と誤認させない
    const tsUnk = await buildTsunamiWaterSafetyResponse('ja', { available: false, active: false, source: 'test' }, { from_port: '竹芝' });
    const tsUnkSc = tsUnk.structuredContent;
    const tsUnkTxt = tsUnk.content?.[0]?.text || '';
    assert.equal(tsUnkSc.status, 'MARITIME_SAFETY_UNKNOWN');
    assert.equal(tsUnkSc.emergency_type, 'maritime_safety_unknown');
    assert.ok(!tsUnkTxt.includes('地震時'), '津波API障害で地震と誤表示しない');
    assert.ok(tsUnkTxt.includes('安全情報未確認'));
    assert.ok(tsUnkSc.official_links.length >= 2);
    assert.ok(tsUnkSc.presentation?.tone === 'calm_concise_direct');

    const wUnk = await buildSevereWeatherWaterSafetyResponse('ja', '', '', { weather_check_available: false, from_port: '竹芝' });
    const wUnkSc = wUnk.structuredContent;
    const wUnkTxt = wUnk.content?.[0]?.text || '';
    assert.equal(wUnkSc.status, 'MARITIME_SAFETY_UNKNOWN');
    assert.ok(!wUnkTxt.includes('荒天（大雨・強風）'), '気象API障害で台風留意を出さない');
    assert.ok(wUnkTxt.includes('安全情報未確認'));
  });

  // --------------------------------------------------
  // 8. 各ツール統合（ferry / flight / search_route）
  // --------------------------------------------------
  await test('統合: ferry -test 津波（0 HTTP・模擬候補）、flight -test 津波、search_route 複合災害', async () => {
    // searchFerry -test 津波
    const fRes = await searchFerry({ from_port: '浅草', to_port: '浜離宮', '-test': '津波', language: 'ja' });
    const fSc = fRes.structuredContent;
    assert.equal(httpCalls.length, 0, 'ferry -test 津波で外部通信 0 件');
    assert.equal(fSc.status, 'EMERGENCY_MODE_ACTIVE');
    assert.equal(fSc.emergency_type, 'tsunami');
    assert.equal(fSc.maritime_safety_status.official_detail_url, JMA_OFFICIAL_LINKS.tsunami);
    assert.equal(fSc.tsunami_emergency_shelter?.mock, true);
    assert.deepEqual(fSc.mock_data, ['tsunami_emergency_shelter']);
    assert.ok((fRes.content?.[0]?.text || '').includes('🧪'));

    // searchFlight -test 津波（地震に誤分岐しない）
    resetState();
    const flRes = await searchFlight({ airport: '羽田空港', '-test': '津波', language: 'ja' });
    const flSc = flRes.structuredContent;
    assert.equal(httpCalls.length, 0);
    assert.equal(flSc.status, 'EMERGENCY_MODE_ACTIVE');
    assert.equal(flSc.emergency_type, 'tsunami', 'flight -test 津波が tsunami で返る');
    assert.ok((flRes.content?.[0]?.text || '').includes('津波時'));

    // searchRoute -test 台風と地震（複合災害でも地震安全応答へ入る）
    resetState();
    const rCombo = await searchRoute({ from: '上野 -test 台風と地震', to: '渋谷', language: 'ja' }, { _directOperatorDisruptions: [] });
    assert.equal(rCombo.structuredContent.status, 'EMERGENCY_MODE_ACTIVE');
    assert.equal(rCombo.structuredContent.emergency_type, 'earthquake');
    assert.equal(rCombo.structuredContent.route_guidance_suspended, true);

    // searchRoute -test 台風（emergency_alert に 3段階ガイダンス・公式リンク・presentation）
    resetState();
    const rTyphoon = await searchRoute({ from: '上野 -test 台風', to: '渋谷', language: 'ja' }, { _directOperatorDisruptions: [] });
    const tSc = rTyphoon.structuredContent;
    const tTxt = rTyphoon.content?.[0]?.text || '';
    assert.equal(tSc.emergency_alert?.hazard_type, 'typhoon');
    assert.deepEqual(tSc.emergency_alert?.structured_guidance?.map(g => g.phase), ['immediate', 'next', 'verify']);
    assert.ok(Array.isArray(tSc.emergency_alert?.official_links) && tSc.emergency_alert.official_links.length >= 2);
    assert.equal(tSc.presentation?.hazard_type, 'typhoon');
    assert.ok(tTxt.includes('1. 今すぐすること') && tTxt.includes('2. 次にすること') && tTxt.includes('3. 公式確認'));
  });
} finally {
  axios.get = origGet;
  cache.getStale = origGetStale;
  cache._store.clear();
  jmaBreaker.onSuccess();
  odptBreaker.onSuccess();
}

console.log(`\n=== issue #155 regression tests: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
