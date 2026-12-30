/**
 * 回帰テスト（交通網セクション1）:
 * - 孤立路線（富士急行線）解消（JR中央本線 高尾〜大月追加）と単一連結成分の保証
 * - 京浜東北線（根岸〜大船延伸）・lineToOperatorId（京浜東北線/東成田線）
 * - 都営大江戸線 6の字ループ（都庁前⇔新宿西口⇔東新宿、光が丘方面からの新宿西口誤混入解消）
 * - 横浜市営地下鉄ブルーライン（架空混入「井土ヶ谷」削除・32駅）
 * - 都営新宿線（一之江→瑞江）・東京メトロ千代田線（根津→千駄木）・JR中央線各停（武蔵境＋東小金井→武蔵小金井）
 * - JR南武支線（小田栄追加）・東急大井町線（溝の口延伸）
 * - 全駅座標・読み・表示名・事業者IDの欠落0
 */
import assert from 'node:assert/strict';
import { RAILWAY_LINES, STATION_COORDS, WALK_TRANSFERS } from '../src/data/railway-lines.mjs';
import { STATION_COORDS_EXTRA } from '../src/data/station-coords-extra.mjs';
import { STATION_DISPLAY_NAMES, LINE_DISPLAY_NAMES } from '../src/data/station-names.mjs';
import { STATION_READINGS } from '../src/data/station-readings.mjs';
import { lineToOperatorId } from '../src/data/misc.mjs';
import { computeRoutes } from '../src/handlers/route-graph.mjs';

// 1. 全グラフ単一連結（孤立路線 0 件）
{
  const adj = new Map();
  const add = (a, b) => {
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a).add(b);
    adj.get(b).add(a);
  };
  for (const sts of Object.values(RAILWAY_LINES)) {
    for (let i = 0; i < sts.length - 1; i++) add(sts[i], sts[i + 1]);
  }
  for (const w of WALK_TRANSFERS) add(w.from, w.to);
  const visited = new Set();
  const first = adj.keys().next().value;
  const q = [first];
  visited.add(first);
  while (q.length) {
    const cur = q.shift();
    for (const nxt of adj.get(cur) || []) {
      if (!visited.has(nxt)) { visited.add(nxt); q.push(nxt); }
    }
  }
  assert.equal(visited.size, adj.size, `全駅が単一連結であること（孤立 ${adj.size - visited.size} 駅）`);

  const r1 = computeRoutes('新宿', '河口湖');
  assert.ok(r1.routes?.length > 0, '新宿 → 河口湖 が到達可能');
  const r2 = computeRoutes('高尾', '大月');
  assert.equal(r2.routes?.[0]?.segments?.[0]?.line, 'JR中央本線');
  assert.equal(r2.routes?.[0]?.segments?.[0]?.stops, 8);
}

// 2. 都営大江戸線 6の字ループ修復
{
  const r1 = computeRoutes('東新宿', '新宿西口');
  assert.equal(r1.routes?.[0]?.summary?.transfers, 0, '東新宿 → 新宿西口 は乗換0回');
  assert.equal(r1.routes?.[0]?.segments?.[0]?.line, '都営大江戸線');
  assert.equal(r1.routes?.[0]?.segments?.[0]?.stops, 1, '東新宿 → 新宿西口 は1駅');

  const r2 = computeRoutes('都庁前', '新宿西口');
  assert.equal(r2.routes?.[0]?.summary?.transfers, 0, '都庁前 → 新宿西口 は乗換0回');
  assert.equal(r2.routes?.[0]?.segments?.[0]?.line, '都営大江戸線');
  assert.equal(r2.routes?.[0]?.segments?.[0]?.stops, 1, '都庁前 → 新宿西口 は1駅');

  const r3 = computeRoutes('中野坂上', '都庁前');
  assert.equal(r3.routes?.[0]?.segments?.[0]?.line, '都営大江戸線');
  assert.equal(r3.routes?.[0]?.segments?.[0]?.stops, 2, '中野坂上 → 西新宿五丁目 → 都庁前 は2駅（新宿西口を経由しない）');
}

// 3. 京浜東北線（根岸〜大船延伸）＋ lineToOperatorId
{
  const kh = RAILWAY_LINES['京浜東北線'];
  assert.equal(kh.length, 47);
  assert.deepEqual(kh.slice(-7), ['根岸', '磯子', '新杉田', '洋光台', '港南台', '本郷台', '大船']);
  const r = computeRoutes('新杉田', '大船');
  assert.equal(r.routes?.[0]?.summary?.transfers, 0);
  assert.equal(r.routes?.[0]?.segments?.[0]?.line, '京浜東北線');
  assert.equal(r.routes?.[0]?.segments?.[0]?.stops, 4);
  assert.equal(lineToOperatorId('京浜東北線'), 'JR-East');
  assert.equal(lineToOperatorId('東成田線'), 'Keisei');
}

// 4. 横浜市営地下鉄ブルーライン（架空駅「井土ヶ谷」削除）
{
  const bl = RAILWAY_LINES['横浜市営地下鉄ブルーライン'];
  assert.equal(bl.length, 32);
  assert.equal(bl.includes('井土ヶ谷'), false, 'ブルーラインに京急「井土ヶ谷」を含まない');
  assert.equal(bl[bl.indexOf('弘明寺') + 1], '蒔田');
}

// 5. 駅順修正 3 路線
{
  const shinjuku = RAILWAY_LINES['都営新宿線'];
  assert.deepEqual(shinjuku.slice(shinjuku.indexOf('船堀')), ['船堀', '一之江', '瑞江', '篠崎', '本八幡']);

  const chiyoda = RAILWAY_LINES['東京メトロ千代田線'];
  const yIdx = chiyoda.indexOf('湯島');
  assert.deepEqual(chiyoda.slice(yIdx, yIdx + 4), ['湯島', '根津', '千駄木', '西日暮里']);

  const chuoLocal = RAILWAY_LINES['JR中央線各停'];
  assert.equal(chuoLocal.length, 13);
  assert.deepEqual(chuoLocal.slice(0, 5), ['三鷹', '武蔵境', '東小金井', '武蔵小金井', '国分寺']);

  for (const sobuName of ['JR総武線各停', 'JR中央総武線各停']) {
    const sobu = RAILWAY_LINES[sobuName];
    const tIdx = sobu.indexOf('津田沼');
    assert.deepEqual(sobu.slice(tIdx, tIdx + 4), ['津田沼', '幕張本郷', '幕張', '新検見川'], `${sobuName}: 幕張本郷→幕張の正順`);
  }
}

// 6. JR南武支線（小田栄追加）
{
  assert.deepEqual(RAILWAY_LINES['JR南武支線'], ['尻手', '八丁畷', '川崎新町', '小田栄', '浜川崎']);
  const r = computeRoutes('川崎', '小田栄');
  assert.ok(r.routes?.length > 0);
}

// 7. 東急大井町線（溝の口延伸）
{
  const om = RAILWAY_LINES['東急大井町線'];
  assert.equal(om.length, 18);
  assert.deepEqual(om.slice(-4), ['二子玉川', '二子新地', '高津', '溝の口']);
  const r = computeRoutes('大井町', '溝の口');
  assert.equal(r.routes?.[0]?.summary?.transfers, 0, '大井町 → 溝の口 は乗換0回直通');
  assert.equal(r.routes?.[0]?.segments?.[0]?.line, '東急大井町線');
}

// 8. 全路線・全駅の不変条件（欠落0）
{
  const missingCoords = [];
  const missingReadings = [];
  const missingDisp = [];
  const allStations = new Set(Object.values(RAILWAY_LINES).flat());
  for (const st of allStations) {
    if (!STATION_COORDS[st] && !STATION_COORDS_EXTRA[st]) missingCoords.push(st);
    if (!STATION_READINGS[st]) missingReadings.push(st);
    if (!STATION_DISPLAY_NAMES[st]) missingDisp.push(st);
  }
  assert.deepEqual(missingCoords, [], '座標欠落駅 0 件');
  assert.deepEqual(missingReadings, [], '読み欠落駅 0 件');
  assert.deepEqual(missingDisp, [], '表示名欠落駅 0 件');

  for (const lineName of Object.keys(RAILWAY_LINES)) {
    assert.ok(lineToOperatorId(lineName), `lineToOperatorId(${lineName}) が非 null`);
    assert.ok(LINE_DISPLAY_NAMES[lineName], `LINE_DISPLAY_NAMES[${lineName}] が存在する`);
  }
}

console.log('✅ network-integrity-section1-regression tests: all passed');
