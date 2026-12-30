/**
 * 回帰テスト（交通網セクション2-B）:
 * 優先度中8路線追加＋JR八高線寄居〜高崎延伸・山万ユーカリが丘線ループ・松田⇔新松田乗換・
 * 足柄同名別駅分離・JR東海（御殿場線）事業者ID解決を検証。
 */
import assert from 'node:assert/strict';
import { RAILWAY_LINES, AMBIGUOUS_STATION_NAMES } from '../src/data/railway-lines.mjs';
import { lineToOperatorId } from '../src/data/misc.mjs';
import { computeRoutes, resolveStation } from '../src/handlers/route-graph.mjs';

// 1. JR成田線（我孫子支線・銚子方面）・JR総武本線・JR東金線
{
  assert.equal(RAILWAY_LINES['JR成田線（我孫子支線）'].length, 10);
  assert.equal(RAILWAY_LINES['JR成田線（銚子方面）'].length, 15);
  assert.equal(RAILWAY_LINES['JR総武本線'].length, 17);
  assert.equal(RAILWAY_LINES['JR東金線'].length, 5);

  const r1 = computeRoutes('我孫子', '成田');
  assert.equal(r1.routes?.[0]?.summary?.transfers, 0);
  assert.equal(r1.routes?.[0]?.segments?.[0]?.line, 'JR成田線（我孫子支線）');

  const r2 = computeRoutes('東京', '銚子');
  assert.ok(r2.routes?.length > 0, '東京 → 銚子 到達可能');

  const r3 = computeRoutes('大網', '成東');
  assert.equal(r3.routes?.[0]?.segments?.[0]?.line, 'JR東金線');
}

// 2. 山万ユーカリが丘線（ラケット型ループ接続）
{
  assert.equal(RAILWAY_LINES['山万ユーカリが丘線'].length, 6);
  const r1 = computeRoutes('ユーカリが丘', '井野');
  assert.equal(r1.routes?.[0]?.segments?.[0]?.line, '山万ユーカリが丘線');
  const r2 = computeRoutes('井野', '公園');
  assert.equal(r2.routes?.[0]?.segments?.[0]?.stops, 1, '井野→公園 はループエッジで1駅');
}

// 3. JR八高線（八王子〜寄居〜高崎 24駅）
{
  const hk = RAILWAY_LINES['JR八高線'];
  assert.equal(hk.length, 24);
  assert.equal(hk[0], '八王子');
  assert.equal(hk[hk.length - 1], '高崎');
  const r = computeRoutes('寄居', '群馬藤岡');
  assert.equal(r.routes?.[0]?.segments?.[0]?.line, 'JR八高線');
}

// 4. 伊豆箱根鉄道大雄山線（小田原〜大雄山 12駅）
{
  assert.equal(RAILWAY_LINES['伊豆箱根鉄道大雄山線'].length, 12);
  const r = computeRoutes('小田原', '大雄山');
  assert.equal(r.routes?.[0]?.summary?.transfers, 0);
  assert.equal(r.routes?.[0]?.segments?.[0]?.line, '伊豆箱根鉄道大雄山線');
}

// 5. JR御殿場線（JR-Central）・松田⇔新松田乗換・足柄同名別駅分離
{
  assert.equal(RAILWAY_LINES['JR御殿場線'].length, 19);
  assert.equal(lineToOperatorId('JR御殿場線'), 'JR-Central');
  const r1 = computeRoutes('新宿', '御殿場');
  assert.ok(r1.routes?.length > 0, '新宿 → 御殿場（新松田⇔松田乗換等）到達可能');
  assert.ok(r1.routes[0].segments.some(s => s.line === 'JR御殿場線'));

  assert.ok(AMBIGUOUS_STATION_NAMES['足柄']?.includes('足柄（JR御殿場線）'));
  assert.equal(resolveStation('足柄').ambiguous, true);
  assert.equal(resolveStation('足柄（JR御殿場線）').station, '足柄（JR御殿場線）');
  assert.equal(resolveStation('足柄（小田急小田原線）').station, '足柄');
}

// 6. JR伊東線（熱海〜伊東 6駅）
{
  assert.equal(RAILWAY_LINES['JR伊東線'].length, 6);
  const r = computeRoutes('東京', '伊東');
  assert.ok(r.routes?.length > 0, '東京 → 伊東 到達可能');
  assert.ok(r.routes[0].segments.some(s => s.line === 'JR伊東線'));
}

console.log('✅ network-section2b-regression tests: all passed');
