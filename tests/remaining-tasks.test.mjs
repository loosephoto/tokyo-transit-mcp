// 残課題（共通ユーティリティ統合・ハンドラ分割・祝日/after/方面均等化・README分割同期）の回帰テスト
// 実行: node tests/remaining-tasks.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MinHeap } from '../src/lib/heap.mjs';
import { kanaToRomaji, simplify } from '../src/lib/kana-romaji.mjs';
import { isJapaneseHoliday, isHolidayScheduleDate } from '../src/lib/jp-holidays.mjs';
import {
  resolveTimetableCalendar,
  parseAfterMinutes,
  selectBalancedTimetable,
  getTimetable,
} from '../src/handlers/timetable.mjs';
import * as busMod from '../src/handlers/bus.mjs';
import * as srMod from '../src/handlers/search-route.mjs';
import * as nbMod from '../src/handlers/nearby.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const fail = (m, extra) => { failures++; console.error(`  ✗ ${m}${extra ? ` — ${extra}` : ''}`); };
const eq = (actual, expected, m) => {
  if (actual === expected) ok(m);
  else fail(m, `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
};
const check = (cond, m, extra) => {
  if (cond) ok(m);
  else fail(m, extra);
};

console.log('=== 1. MinHeap 共通化 ===');
{
  const h = new MinHeap();
  h.push({ cost: 30, id: 'c' });
  h.push({ cost: 10, id: 'a' });
  h.push({ cost: 20, id: 'b' });
  eq(h.size(), 3, 'size() === 3');
  eq(h.length, 3, 'length === 3');
  eq(h.pop().id, 'a', '1st pop is lowest cost (10)');
  eq(h.pop().id, 'b', '2nd pop is 20');
  eq(h.pop().id, 'c', '3rd pop is 30');
  eq(h.pop(), undefined, 'empty pop returns undefined');

  const h2 = new MinHeap((a, b) => a.p - b.p || a.t - b.t);
  h2.push({ p: 1, t: 5 });
  h2.push({ p: 1, t: 2 });
  h2.push({ p: 0, t: 9 });
  eq(h2.pop().p, 0, 'custom comparator orders by primary key');
  eq(h2.pop().t, 2, 'custom comparator breaks ties by secondary key');
  check(busMod.MinHeap === MinHeap, 'bus.mjs が lib/heap.mjs の MinHeap を再エクスポート');
}

console.log('\n=== 2. kana-romaji 撥音修正・O(1) 化 ===');
{
  eq(kanaToRomaji('しんゆりがおか'), "shin'yurigaoka", "しんゆりがおか → shin'yurigaoka（ん+y行）");
  eq(kanaToRomaji('しんじゅく'), 'shinjuku', 'しんじゅく → shinjuku');
  eq(simplify(kanaToRomaji('とうきょう')), 'tokyo', 'とうきょう → tokyo');
}

console.log('\n=== 3. 分割後ハンドラの再エクスポート互換 ===');
{
  const expectedBus = [
    'buildHardCodedBusRecords', 'poleIdSeg', 'fetchAllBuses', 'normalizeBusStop',
    'fetchBusGraph', 'fetchBusTimetable', 'buildTransferGraph', 'buildTrainNameGraph',
    'fetchBusstopPoleTimetables', 'fetchBusStopGeo', 'fetchStationGeo', 'fetchBusStopStationLinks',
    'getDisplayBusstopName', 'opIdOf', 'findTransferPath', 'findBusSegment',
    'VEHICLE_WEIGHTS', 'edgeTypeToMode', 'findWeightedPath', 'buildSegmentsFromPath',
    'pathHasMode', 'scorePath', 'searchBusTransfer', 'levenshteinDist', 'searchBus', 'MinHeap',
  ];
  const missingBus = expectedBus.filter((k) => !(k in busMod));
  check(missingBus.length === 0, `bus.mjs 全 ${expectedBus.length} export 互換`, missingBus.join(', '));

  const expectedSr = [
    'getStationRomanToJa', 'resolveSuspendedLineNames', 'fetchBikeShareData', 'STATION_TO_LINES',
    'normalizeLineHint', 'extractRailwayHint', 'resolveStation', 'findShortestPath',
    'buildRouteSegments', 'commonLines', 'computeRoutes', 'findNearestBikeStations',
    'getDestinationCulturalFacilities', 'resolveLandmark', 'STATION_NAME_MAP_LOWER',
    'normalizeStationName', 'detectPrivateExpressOperator', 'detectLimitedExpressRequest',
    'findLimitedExpressStation', 'buildLimitedExpressGuidance', 'searchRoute',
    'findCommunityBusAccess', 'buildCommunityBusAccessBlock', 'buildDisplayText',
  ];
  const missingSr = expectedSr.filter((k) => !(k in srMod));
  check(missingSr.length === 0, `search-route.mjs 全 ${expectedSr.length} export 互換`, missingSr.join(', '));

  check(typeof nbMod.findNearbyStops === 'function' && typeof nbMod.dataSourceUnavailableError === 'function',
    'nearby.mjs 全 export 互換');

  const gtfsSqliteSrc = fs.readFileSync(path.join(root, 'src/lib/gtfs-sqlite.mjs'), 'utf8');
  check(!gtfsSqliteSrc.includes('function haversineMeters'), 'gtfs-sqlite.mjs から重複 haversineMeters を除去済み');
  check(gtfsSqliteSrc.includes("from './geo.mjs'"), 'gtfs-sqlite.mjs が geo.mjs の haversineM を再利用');
}

console.log('\n=== 4. 日本の祝日・休日ダイヤ判定 ===');
{
  const holidays2026 = [
    '2026-01-01', '2026-01-12', '2026-02-11', '2026-02-23', '2026-03-20',
    '2026-04-29', '2026-05-03', '2026-05-04', '2026-05-05', '2026-05-06',
    '2026-07-20', '2026-08-11', '2026-09-21', '2026-09-22', '2026-09-23',
    '2026-10-12', '2026-11-03', '2026-11-23',
  ];
  const missingHolidays = holidays2026.filter((d) => !isJapaneseHoliday(d));
  check(missingHolidays.length === 0, '2026年の全18祝日（振替・国民の休日含む）を判定', missingHolidays.join(', '));

  eq(isJapaneseHoliday('2026-08-31'), false, '通常平日 2026-08-31 は祝日ではない');
  eq(isJapaneseHoliday('2026-09-24'), false, '通常平日 2026-09-24 は祝日ではない');
  eq(isHolidayScheduleDate('2026-12-30'), true, '年末 2026-12-30 は休日ダイヤ対象');
  eq(isHolidayScheduleDate('2026-01-03'), true, '年始 2026-01-03 は休日ダイヤ対象');

  eq(resolveTimetableCalendar(null, '2026-05-06'), 'SaturdayHoliday', '振替休日 2026-05-06 → SaturdayHoliday');
  eq(resolveTimetableCalendar(null, '2026-09-22'), 'SaturdayHoliday', '国民の休日 2026-09-22 → SaturdayHoliday');
  eq(resolveTimetableCalendar(null, '2026-08-31'), 'Weekday', '平日月曜 2026-08-31 → Weekday');
  eq(resolveTimetableCalendar('平日', '2026-01-01'), 'Weekday', '明示指定 calendar=平日 は祝日でも優先');
}

console.log('\n=== 5. 時刻表 after フィルタ・方面均等配分 ===');
{
  eq(parseAfterMinutes('08:30'), 510, '08:30 → 510分');
  eq(parseAfterMinutes('00:15'), 1455, '深夜 00:15 → 1455分（24:15 扱い）');
  eq(parseAfterMinutes('25:60'), null, '不正時刻 25:60 → null');
  eq(parseAfterMinutes('abc'), null, '不正時刻 abc → null');

  const balanced = selectBalancedTimetable({
    dirA: ['A1', 'A2', 'A3', 'A4'],
    dirB: ['B1', 'B2'],
    dirC: ['C1'],
  }, 5);
  eq(JSON.stringify(balanced), JSON.stringify(['A1', 'B1', 'C1', 'A2', 'B2']), 'ラウンドロビンで方面均等配分');

  const badRes = await getTimetable({ station_name: '新宿', after: '99:99' });
  const badPayload = badRes.structuredContent || JSON.parse(badRes.content[0].text);
  eq(badPayload.error_type, 'INVALID_INPUT', '不正な after 指定は INVALID_INPUT');
}

console.log('\n=== 6. README 分割・数値同期・scripts 整理 ===');
{
  // 路線・駅を増減したときに README の更新漏れを検出できるよう、固定値ではなく実データから数える
  const { RAILWAY_LINES } = await import('../src/data/railway-lines.mjs');
  const lineCount = Object.keys(RAILWAY_LINES).length;
  const stationCount = new Set(Object.values(RAILWAY_LINES).flat()).size.toLocaleString('en-US');
  for (const rel of ['README.md', 'docs/README.en.md', 'docs/README.zh.md']) {
    const p = path.join(root, rel);
    check(fs.existsSync(p), `${rel} が実在する`);
    const txt = fs.readFileSync(p, 'utf8');
    check(txt.includes(stationCount) && txt.includes(`${lineCount}`), `${rel} の表記が実データ（${lineCount}路線・${stationCount}駅）と一致する`);
    check(!txt.includes('1,472') && !txt.includes('1,476'), `${rel} に古い駅数の表記が残っていない`);
  }
  const jaTxt = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  check(jaTxt.includes('docs/README.en.md') && jaTxt.includes('docs/README.zh.md'),
    'README.md から英・中ドキュメントへのリンクがある');
  check(fs.existsSync(path.join(root, 'scripts/README.md')), 'scripts/README.md が実在する');
  check(fs.existsSync(path.join(root, 'scripts/archive')) && fs.readdirSync(path.join(root, 'scripts/archive')).length > 0,
    'scripts/archive/ に孤立スクリプトが退避されている');
}

console.log('');
if (failures === 0) {
  console.log('✅ remaining-tasks 回帰テスト: すべて成功');
  process.exit(0);
} else {
  console.error(`❌ remaining-tasks 回帰テスト: ${failures} 件の失敗`);
  process.exit(1);
}
