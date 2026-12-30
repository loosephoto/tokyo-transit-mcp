/**
 * 回帰テスト（交通網セクション2）:
 * 1都3県主要6路線（横浜シーサイドライン・京王競馬場線・東急こどもの国線・流鉄流山線・JR内房線・JR外房線）の
 * 経路算出・同名別駅分離（平和台・永田）・新松戸⇔幸谷徒歩連絡・ランドマーク連携・不変条件を検証。
 */
import assert from 'node:assert/strict';
import { RAILWAY_LINES, AMBIGUOUS_STATION_NAMES } from '../src/data/railway-lines.mjs';
import { computeRoutes, resolveStation } from '../src/handlers/route-graph.mjs';

// 1. 横浜シーサイドライン（新杉田〜金沢八景 14駅）＋ 八景島シーパラダイス直通
{
  assert.equal(RAILWAY_LINES['横浜シーサイドライン'].length, 14);
  const r1 = computeRoutes('金沢八景', '八景島');
  assert.equal(r1.routes?.[0]?.summary?.transfers, 0);
  assert.equal(r1.routes?.[0]?.segments?.[0]?.line, '横浜シーサイドライン');
  assert.equal(r1.routes?.[0]?.segments?.[0]?.stops, 4);

  const r2 = computeRoutes('横浜', '八景島シーパラダイス');
  assert.equal(r2.to, '八景島', '八景島シーパラダイスが八景島駅へ解決');
  assert.ok(r2.routes?.length > 0);
}

// 2. 京王競馬場線（東府中〜府中競馬正門前 2駅）＋ 東京競馬場
{
  assert.deepEqual(RAILWAY_LINES['京王競馬場線'], ['東府中', '府中競馬正門前']);
  const r = computeRoutes('新宿', '東京競馬場');
  assert.equal(r.to, '府中競馬正門前');
  assert.ok(r.routes?.[0]?.segments?.some(s => s.line === '京王競馬場線'));
}

// 3. 東急こどもの国線（長津田〜恩田〜こどもの国 3駅）
{
  assert.deepEqual(RAILWAY_LINES['東急こどもの国線'], ['長津田', '恩田', 'こどもの国']);
  const r = computeRoutes('渋谷', 'こどもの国');
  assert.equal(r.routes?.[0]?.summary?.transfers, 1);
  assert.ok(r.routes?.[0]?.segments?.some(s => s.line === '東急こどもの国線'));
}

// 4. 流鉄流山線（馬橋〜流山 6駅）＋ 幸谷⇔新松戸徒歩連絡 ＋ 平和台（同名別駅分離）
{
  assert.equal(RAILWAY_LINES['流鉄流山線'].length, 6);
  const r1 = computeRoutes('新松戸', '流山');
  assert.ok(r1.routes?.length > 0, '新松戸→幸谷徒歩連絡経由で流山へ到達');
  assert.ok(r1.routes[0].segments.some(s => s.line === '流鉄流山線'));

  // 平和台は曖昧駅（東京メトロ有楽町線 vs 流鉄流山線）
  assert.ok(AMBIGUOUS_STATION_NAMES['平和台']?.includes('平和台（流鉄流山線）'));
  const amb = resolveStation('平和台');
  assert.equal(amb.ambiguous, true);
  assert.equal(resolveStation('平和台（流鉄流山線）').station, '平和台（流鉄流山線）');
  assert.equal(resolveStation('平和台（東京メトロ有楽町線）').station, '平和台');
}

// 5. JR内房線（蘇我〜安房鴨川 30駅）＆ JR外房線（千葉〜安房鴨川 27駅）＋ 永田（同名別駅分離）
{
  assert.equal(RAILWAY_LINES['JR内房線'].length, 30);
  assert.equal(RAILWAY_LINES['JR外房線'].length, 27);

  const r1 = computeRoutes('東京', '館山');
  assert.ok(r1.routes?.length > 0, '東京 → 館山 到達可能');
  assert.ok(r1.routes[0].segments.some(s => s.line === 'JR内房線'));

  const r2 = computeRoutes('東京', '勝浦');
  assert.ok(r2.routes?.length > 0, '東京 → 勝浦 到達可能');
  assert.ok(r2.routes[0].segments.some(s => s.line === 'JR外房線'));

  const r3 = computeRoutes('東京', 'マザー牧場');
  assert.equal(r3.to, '君津');
  assert.ok(r3.routes?.length > 0);

  const r4 = computeRoutes('東京', '鴨川シーワールド');
  assert.equal(r4.to, '安房鴨川');
  assert.ok(r4.routes?.length > 0);

  // 永田は曖昧駅（秩父鉄道秩父本線 vs JR外房線）
  assert.ok(AMBIGUOUS_STATION_NAMES['永田']?.includes('永田（JR外房線）'));
  const amb = resolveStation('永田');
  assert.equal(amb.ambiguous, true);
  assert.equal(resolveStation('永田（JR外房線）').station, '永田（JR外房線）');
  assert.equal(resolveStation('永田（秩父鉄道秩父本線）').station, '永田');
}

console.log('✅ network-section2-regression tests: all passed');
