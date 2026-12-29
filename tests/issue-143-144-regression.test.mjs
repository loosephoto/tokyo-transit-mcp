// #143 / #144 回帰テスト — 徒歩経路リンク(directions_url)・座標丸め・精度/鮮度注記・
// 座標指定経路検索と候補比較・運賃対象外案内・バス所要時間目安/乗換過多注記。
// 実行: node tests/issue-143-144-regression.test.mjs
import assert from 'node:assert/strict';
import { cache, jmaBreaker, odptBreaker } from '../src/config.mjs';
import { roundCoord, directionsUrl, evaluateLocationQuality } from '../src/lib/geo.mjs';
import { redactApiSecrets } from '../src/lib/json-safe.mjs';
import { findNearbyStops } from '../src/handlers/nearby.mjs';
import { searchRoute } from '../src/handlers/search-route.mjs';
import { buildDisplayText } from '../src/handlers/route-format.mjs';
import { searchBus, computeBusEstimate } from '../src/handlers/bus.mjs';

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

const WHITE = { lat: 35.73112345, lon: 139.81487654 };
const FIXTURE_BUS = {
  '水神前': { lat: 35.73158, lon: 139.81427, operator: 'Toei', poles: 2, patterns: 2, titleEn: 'Suijin-Mae', kana: 'すいじんまえ' },
};
const FIXTURE_BIKE = {
  sources: ['docomo-cycle-tokyo'],
  stations: [{ network: 'docomo-cycle-tokyo', station_id: 'd1', name: '白鬚橋ポート', lat: 35.7312, lon: 139.8144 }],
  statuses: { 'docomo-cycle-tokyo:d1': { is_renting: true, num_bikes_available: 4, num_docks_available: 6 } }
};
const FIXTURE_FERRY = [
  { stop_name: '浅草', stop_lat: '35.7127', stop_lon: '139.7985' },
  { stop_name: '東京・竹芝', stop_lat: '35.6543', stop_lon: '139.7618' }
];
const nearbyCtx = {
  _busStopGeo: async () => FIXTURE_BUS,
  _stationGeo: async () => ({}),
  _bikeShareData: async () => FIXTURE_BIKE,
  _ferryStops: async () => FIXTURE_FERRY
};

function openBreakers() {
  jmaBreaker.state = 'OPEN';
  jmaBreaker.lastStateChanged = Date.now();
  jmaBreaker.cooldownPeriod = 300000;
  odptBreaker.state = 'OPEN';
  odptBreaker.lastStateChanged = Date.now();
  odptBreaker.cooldownPeriod = 300000;
}
function resetBreakers() {
  jmaBreaker.onSuccess();
  odptBreaker.onSuccess();
}

console.log('=== #143 / #144 回帰テスト ===');

await test('#143 geo.mjs: roundCoord / directionsUrl（5桁丸め・dir_actionなし・範囲検証）', () => {
  assert.equal(roundCoord(35.73112345, 5), 35.73112);
  assert.equal(roundCoord(139.81487654, 5), 139.81488);
  const url = directionsUrl({ lat: 35.73112345, lon: 139.81487654 }, { lat: 35.73158123, lon: 139.81427987 });
  assert.equal(
    url,
    'https://www.google.com/maps/dir/?api=1&origin=35.73112,139.81488&destination=35.73158,139.81428&travelmode=walking'
  );
  assert.ok(!url.includes('dir_action=navigate'));
  assert.equal(directionsUrl({ lat: 999, lon: 139.8 }, { lat: 35.7, lon: 139.8 }), '');
});

await test('#143 json-safe: redactApiSecrets が origin=/saddr= の起点座標を秘匿する', () => {
  const raw = 'Error calling https://www.google.com/maps/dir/?api=1&origin=35.73112,139.81488&destination=35.73158,139.81428&travelmode=walking';
  const redacted = redactApiSecrets(raw);
  assert.ok(!redacted.includes('35.73112'), redacted);
  assert.ok(redacted.includes('origin=[REDACTED]'), redacted);
  const apple = 'https://maps.apple.com/?saddr=35.73112%2C139.81488&daddr=35.73158,139.81428';
  assert.ok(redactApiSecrets(apple).includes('saddr=[REDACTED]'));
});

await test('#143 find_nearby_stops: 全4種別に lat/lon/directions_url・丸め・精度/鮮度・直線距離・3言語', async () => {
  const oldTime = new Date(Date.now() - 25 * 60 * 1000).toISOString();
  const rJa = await findNearbyStops({ ...WHITE, accuracy_m: 180, observed_at: oldTime, language: 'ja' }, nearbyCtx);
  const p = rJa.structuredContent;
  const txtJa = rJa.content[0].text;
  assert.equal(p.status, 'SUCCESS');
  assert.equal(p.query.lat, 35.73112);
  assert.equal(p.query.lon, 139.81488);
  assert.ok(!JSON.stringify(p).includes('35.73112345'), '未丸め座標が出力に含まれないこと');
  assert.equal(p.distance_basis, 'straight_line');
  assert.equal(p.location_quality.low_accuracy, true);
  assert.equal(p.location_quality.stale, true);
  assert.ok(txtJa.includes('測位精度が粗い'));
  assert.ok(txtJa.includes('経過しています'));
  assert.ok(txtJa.includes('直線距離ベース'));
  assert.ok(txtJa.includes('[徒歩経路](https://www.google.com/maps/dir/?api=1&origin=35.73112,139.81488&destination='));
  assert.ok(p.privacy_note.includes('Google マップ'));

  for (const list of [p.stations, p.bus_stops, p.bike_ports, p.water_bus_piers]) {
    assert.ok(list.length > 0);
    const it = list[0];
    assert.equal(typeof it.lat, 'number');
    assert.equal(typeof it.lon, 'number');
    assert.ok(it.directions_url.startsWith('https://www.google.com/maps/dir/?api=1&origin=35.73112,139.81488&destination='));
    assert.ok(it.directions_url.endsWith('&travelmode=walking'));
  }

  const rEn = await findNearbyStops({ ...WHITE, language: 'en' }, nearbyCtx);
  assert.ok(rEn.content[0].text.includes('[Walking directions]('));
  const rZh = await findNearbyStops({ ...WHITE, language: 'zh' }, nearbyCtx);
  assert.ok(rZh.content[0].text.includes('[步行路线]('));

  // 精度良好・最新なら警告なし
  assert.equal(evaluateLocationQuality({ accuracy_m: 15, observed_at: new Date().toISOString() }), null);
});

await test('#143/#144 search_route: 目的地座標で最寄り駅より速い候補を上位に選び徒歩経路リンク・運賃非対応を返す', async () => {
  cache._store.clear();
  openBreakers();
  try {
    // 渋谷 → 六本木一丁目付近（最寄りは六本木一丁目 25分 vs 2番目の神谷町 20分）
    const r = await searchRoute({
      from: '渋谷',
      to_location: { lat: 35.66451234, lon: 139.73954321 },
      to_name: '六本木バー',
      user_location: { lat: 35.65801234, lon: 139.70163456, accuracy_m: 150 },
      language: 'ja'
    });
    const p = r.structuredContent;
    const txt = r.content[0].text;
    assert.equal(p.status, 'SUCCESS');
    assert.equal(p.to, '神谷町', `最寄り(六本木一丁目)より総時間で速い神谷町が1位になること: got ${p.to}`);
    assert.ok(Array.isArray(p.candidate_routes) && p.candidate_routes.length >= 2);
    assert.ok(p.candidate_routes[0].total_minutes <= p.candidate_routes[1].total_minutes);
    assert.equal(p.destination_place.name, '六本木バー');
    assert.equal(p.destination_place.lat, 35.66451);
    assert.equal(p.destination_place.lon, 139.73954);
    assert.ok(p.origin_walk.directions_url.includes('origin=35.65801,139.70163'));
    assert.ok(p.destination_place.directions_url.includes('destination=35.66451,139.73954'));
    assert.ok(p.destination_place.direct_directions_url.includes('origin=35.65801,139.70163'));
    assert.ok(!JSON.stringify(p).includes('35.65801234'), '未丸め出発座標が含まれないこと');
    assert.ok(!JSON.stringify(p).includes('35.66451234'), '未丸め到着座標が含まれないこと');
    assert.equal(p.location_quality.low_accuracy, true);
    assert.ok(txt.includes('六本木バー'));
    assert.ok(txt.includes('候補比較（徒歩込み総時間順）'));
    assert.ok(txt.includes('[徒歩経路]('));
    // キャッシュキーに座標が残っていないこと
    for (const k of cache._store.keys()) {
      assert.ok(!k.includes('35.658') && !k.includes('35.664'), `キャッシュキーに座標漏洩: ${k}`);
    }

    // 出発・到着とも座標指定（from_location + to_location）
    const rBoth = await searchRoute({
      from_location: { lat: 35.65801234, lon: 139.70163456 },
      to_location: { lat: 35.66451234, lon: 139.73954321 },
      to_name: 'Bar Test',
      language: 'en'
    });
    const pb = rBoth.structuredContent;
    assert.equal(pb.status, 'SUCCESS');
    assert.ok(pb.origin_walk.distance_m >= 0);
    assert.ok(pb.candidate_routes[0].origin_walk_minutes >= 1);
    assert.equal(pb.candidate_routes[0].total_minutes,
      pb.candidate_routes[0].origin_walk_minutes + pb.candidate_routes[0].transit_minutes + pb.candidate_routes[0].dest_walk_minutes);
    assert.ok(rBoth.content[0].text.includes('Candidate comparison'));

    // 同一最寄り駅圏内（直接徒歩案内）
    const rSame = await searchRoute({
      from_location: { lat: 35.6812, lon: 139.7671 },
      to_location: { lat: 35.6815, lon: 139.7674 },
      to_name: '隣の店',
      language: 'ja'
    });
    assert.equal(rSame.structuredContent.status, 'SUCCESS');
    assert.ok(rSame.structuredContent.destination_place.direct_directions_url);

    // 運賃対象外（JR山手線）
    const rJr = await searchRoute({ from: '渋谷', to: '新宿', language: 'ja' });
    assert.equal(rJr.structuredContent.fare_available, false);
    assert.ok(Array.isArray(rJr.structuredContent.fare_unsupported_lines) && rJr.structuredContent.fare_unsupported_lines.length > 0);
    assert.ok(rJr.structuredContent.fare_fallback_url.startsWith('https://transit.yahoo.co.jp/search/result?'));
    assert.ok(rJr.content[0].text.includes('ODPT 運賃データ対象外'));

    // 運賃対象内（東京メトロ銀座線）
    const rMetro = await searchRoute({ from: '浅草', to: '上野', language: 'ja' });
    assert.equal(rMetro.structuredContent.fare_available, true);
    assert.equal(rMetro.structuredContent.fare_unsupported_lines, undefined);

    // 3言語 buildDisplayText（zh）
    const zhTxt = buildDisplayText({
      ...pb,
      detected_language: 'zh',
      origin_walk: { ...pb.origin_walk, link_label: '步行路线' },
      destination_place: { ...pb.destination_place, link_label: '步行路线' }
    }, 'zh');
    assert.ok(zhTxt.includes('候选路线比较'));
    assert.ok(zhTxt.includes('步行路线'));
  } finally {
    resetBreakers();
    cache._store.clear();
  }
});

await test('#144 search_bus: 所要時間目安（推定明示）と乗換過多注記（4回以上・3言語）', async () => {
  // 2区間（乗換1回）: バス3区間(9分) + 電車2駅(4分) + 乗換1回(5分) = 18分、過多フラグなし
  const simple = computeBusEstimate([
    { mode: 'bus', stops: ['A', 'B', 'C', 'D'] },
    { mode: 'train', stops: ['D', 'E', 'F'] }
  ], 'ja');
  assert.equal(simple.transfers, 1);
  assert.equal(simple.estimated_minutes, 18);
  assert.equal(simple.estimated_minutes_is_estimate, true);
  assert.ok(simple.estimated_minutes_note.includes('概算'));
  assert.equal(simple.excessive_transfers, undefined);

  // 5区間（乗換4回）: 過多フラグあり・3言語
  const manySegs = [
    { mode: 'bus', stops: ['A', 'B'] },
    { mode: 'bus', stops: ['B', 'C'] },
    { mode: 'train', stops: ['C', 'D'] },
    { mode: 'bus', stops: ['D', 'E'] },
    { mode: 'bus', stops: ['E', 'F'] }
  ];
  const exJa = computeBusEstimate(manySegs, 'ja');
  assert.equal(exJa.transfers, 4);
  assert.equal(exJa.estimated_minutes, 4 * 3 + 2 + 4 * 5);
  assert.equal(exJa.excessive_transfers, true);
  assert.ok(exJa.excessive_transfers_note.includes('現実的でない'));
  assert.ok(computeBusEstimate(manySegs, 'en').excessive_transfers_note.includes('Impractical route'));
  assert.ok(computeBusEstimate(manySegs, 'zh').excessive_transfers_note.includes('不切实际'));

  openBreakers();
  try {
    // バス検索の実呼び出し（オフラインでも落ちないこと）
    const r = await searchBus({ from: '押上', to: '新宿', language: 'ja' });
    if (r.structuredContent.status === 'SUCCESS' && r.structuredContent.found) {
      assert.equal(typeof r.structuredContent.estimated_minutes, 'number');
      assert.equal(r.structuredContent.estimated_minutes_is_estimate, true);
    }
    // エリア外座標は NO_DATA（isError ではない）かつ座標を含まないこと
    const rOut = await searchRoute({ from: '渋谷', to_location: { lat: 30.123456, lon: 140.654321 }, language: 'ja' });
    assert.equal(rOut.structuredContent.status, 'NO_DATA');
    assert.equal(rOut.isError, undefined);
    assert.ok(!JSON.stringify(rOut).includes('30.123456'));
  } finally {
    resetBreakers();
  }
});

console.log(`\n=== #143 / #144 回帰テスト: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
