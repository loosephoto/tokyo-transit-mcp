// v2.58.48（全ツールキャンセル貫通・3言語統一・ブレーカー保護・破損ZIP防御・運行状況短期キャッシュ）回帰テスト
// 実行: node tests/v25848-regression.test.mjs
import fs from 'node:fs';
import { odptBreaker, jmaBreaker } from '../src/config.mjs';
import { shouldPersistCacheKey } from '../src/lib/kv-cache-sqlite.mjs';
import { isAbortError, cancelledResponse } from '../src/lib/common.mjs';
import { isZipBuffer } from '../src/lib/gtfs.mjs';
import { getWeather, placeToMunicipality } from '../src/advice/weather.mjs';
import { getStationInfo, getOperatorRoutes } from '../src/handlers/station-info.mjs';
import { searchFare } from '../src/handlers/fare.mjs';
import { getTimetable } from '../src/handlers/timetable.mjs';
import { searchFlight } from '../src/handlers/flight.mjs';
import { searchFerry, listFerryPorts } from '../src/handlers/ferry.mjs';
import { getRunningStatus } from '../src/handlers/running-status.mjs';
import { searchBus } from '../src/handlers/bus.mjs';

let failures = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const fail = (m) => { failures++; console.error(`  ✗ ${m}`); };
const eq = (a, b, label) => (a === b ? ok(label) : fail(`${label}: 期待 ${JSON.stringify(b)} / 実際 ${JSON.stringify(a)}`));

function snapshotBreaker(b) {
  return {
    state: b.state,
    failureCount: b.failureCount,
    tripCount: b.tripCount,
    cooldownPeriod: b.cooldownPeriod,
    lastStateChanged: b.lastStateChanged,
    halfOpenProbeInFlight: b.halfOpenProbeInFlight,
  };
}

function restoreBreaker(b, snap) {
  Object.assign(b, snap);
}

const EXPECTED_CANCEL_MSG = {
  ja: 'リクエストがキャンセルされました。',
  en: 'Request cancelled.',
  zh: '请求已取消。',
};

const odptSnap = snapshotBreaker(odptBreaker);
const jmaSnap = snapshotBreaker(jmaBreaker);

try {
  console.log('-- 1. isAbortError / cancelledResponse（3言語統一） --');
  {
    const ac = new AbortController();
    ac.abort();
    eq(isAbortError(null, ac.signal), true, 'signal.aborted を検知');
    eq(isAbortError({ name: 'AbortError' }), true, 'AbortError を検知');
    eq(isAbortError({ name: 'CanceledError' }), true, 'CanceledError を検知');
    eq(isAbortError({ code: 'ERR_CANCELED' }), true, 'ERR_CANCELED を検知');
    eq(isAbortError(new Error('network')), false, '通常エラーは false');

    for (const lang of ['ja', 'en', 'zh']) {
      const r = cancelledResponse(lang);
      eq(r.structuredContent?.status, 'CANCELLED', `cancelledResponse(${lang}) status=CANCELLED`);
      eq(r.structuredContent?.cancelled, true, `cancelledResponse(${lang}) cancelled=true`);
      eq(r.isError, true, `cancelledResponse(${lang}) isError=true`);
      eq(r.structuredContent?.message, EXPECTED_CANCEL_MSG[lang], `cancelledResponse(${lang}) 文言一致`);
    }
  }

  console.log('-- 2. 全ツール事前 abort → 3言語 CANCELLED・ブレーカー失敗加算なし --');
  {
    const baseOdptFail = odptBreaker.failureCount;
    const baseJmaFail = jmaBreaker.failureCount;
    const ac = new AbortController();
    ac.abort();
    const ctx = { signal: ac.signal };

    const cases = [
      ['getStationInfo', (lang) => getStationInfo({ station_name: '渋谷', language: lang }, ctx)],
      ['getOperatorRoutes', (lang) => getOperatorRoutes({ operator_name: 'TokyoMetro', language: lang }, ctx)],
      ['searchFare', (lang) => searchFare({ from: '渋谷', to: '新宿', language: lang }, ctx)],
      ['getTimetable', (lang) => getTimetable({ station_name: '渋谷', language: lang }, ctx)],
      ['searchFlight', (lang) => searchFlight({ airport: '羽田空港', language: lang }, ctx)],
      ['getWeather', (lang) => getWeather({ area_name: '東京', language: lang }, ctx)],
      ['searchFerry', (lang) => searchFerry({ from_port: '竹芝', to_port: '大島', language: lang }, ctx)],
      ['listFerryPorts', (lang) => listFerryPorts({ language: lang }, ctx)],
      ['getRunningStatus', (lang) => getRunningStatus({ operator: 'TokyoMetro', language: lang }, ctx)],
      ['searchBus(transfer)', (lang) => searchBus({ from: '渋谷', to: '新宿', language: lang }, ctx)],
      ['searchBus(stop)', (lang) => searchBus({ busstop_name: '渋谷駅前', language: lang }, ctx)],
    ];

    for (const [name, fn] of cases) {
      for (const lang of ['ja', 'en', 'zh']) {
        const res = await fn(lang);
        eq(res?.structuredContent?.status, 'CANCELLED', `${name}(${lang}) → CANCELLED`);
        eq(res?.structuredContent?.message, EXPECTED_CANCEL_MSG[lang], `${name}(${lang}) 文言統一`);
      }
    }

    eq(odptBreaker.failureCount, baseOdptFail, '事前 abort で odptBreaker.failureCount が増えない');
    eq(jmaBreaker.failureCount, baseJmaFail, '事前 abort で jmaBreaker.failureCount が増えない');
  }

  console.log('-- 3. getOperatorRoutes: odptBreaker OPEN 時は degraded: true で縮退 --');
  {
    odptBreaker.state = 'OPEN';
    odptBreaker.lastStateChanged = Date.now();
    odptBreaker.cooldownPeriod = 600_000;
    const r = await getOperatorRoutes({ operator_name: 'TokyoMetro', language: 'ja' }, {});
    eq(r?.structuredContent?.status, 'SUCCESS', 'OPEN 時も内蔵路線で SUCCESS');
    eq(r?.structuredContent?.degraded, true, 'OPEN 時は degraded: true');
    eq(r?.structuredContent?.degraded_reason, 'ODPT_BREAKER_OPEN', 'degraded_reason=ODPT_BREAKER_OPEN');
    if (Array.isArray(r?.structuredContent?.routes) && r.structuredContent.routes.length > 0) {
      ok(`内蔵路線を ${r.structuredContent.routes.length} 件返却`);
    } else {
      fail('内蔵路線が空');
    }
    restoreBreaker(odptBreaker, odptSnap);
  }

  console.log('-- 4. placeToMunicipality: 英語・中国語フォールバック --');
  {
    eq(placeToMunicipality('Shibuya')?.ja, '渋谷区', "placeToMunicipality('Shibuya') → 渋谷区");
    eq(placeToMunicipality('涩谷')?.ja, '渋谷区', "placeToMunicipality('涩谷') → 渋谷区");
  }

  console.log('-- 5. running_status_op: は L1 のみ（SQLite 非永続） --');
  {
    eq(shouldPersistCacheKey('running_status_op:tokyometro', 60_000), false, 'running_status_op:* は SQLite 非永続');
  }

  console.log('-- 6. 破損 ZIP 防御・バス出力統一・運行状況防御（配線検査） --');
  {
    eq(isZipBuffer(Buffer.from('<html>error</html>')), false, 'isZipBuffer: HTML を拒否');
    eq(isZipBuffer(Buffer.alloc(10)), false, 'isZipBuffer: 短すぎるバッファを拒否');

    const gtfsSrc = fs.readFileSync('src/lib/gtfs.mjs', 'utf8');
    if (gtfsSrc.includes('if (!isZipBuffer(buf))') && gtfsSrc.includes('unlinkSync(p)')) {
      ok('readDiskCache が破損/非ZIPキャッシュを検証・削除する');
    } else {
      fail('readDiskCache の破損/非ZIP防御が見当たらない');
    }

    const busSrc = fs.readFileSync('src/handlers/bus.mjs', 'utf8');
    if (busSrc.includes("buildErrorResponse('AMBIGUOUS_BUS_STOP'")) {
      ok('bus.mjs の AMBIGUOUS_BUS_STOP が buildErrorResponse 経由');
    } else {
      fail('bus.mjs に buildErrorResponse(AMBIGUOUS_BUS_STOP) が無い');
    }
    const cbNameCount = (busSrc.match(/getCommunityBusDisplayName\(/g) || []).length;
    const muniNameCount = (busSrc.match(/getMunicipalityDisplayName\(/g) || []).length;
    if (cbNameCount >= 2 && muniNameCount >= 2) {
      ok(`bus.mjs でコミュニティバス/自治体3言語化を使用 (cb=${cbNameCount}, muni=${muniNameCount})`);
    } else {
      fail(`bus.mjs の3言語化使用数が不足 (cb=${cbNameCount}, muni=${muniNameCount})`);
    }

    const rsSrc = fs.readFileSync('src/handlers/running-status.mjs', 'utf8');
    if (rsSrc.includes("typeof html !== 'string'") && rsSrc.includes('running_status_op:')) {
      ok('running-status.mjs に HTML 型防御と 60秒 L1 キャッシュあり');
    } else {
      fail('running-status.mjs の防御/短期キャッシュが見当たらない');
    }

    const ferrySrc = fs.readFileSync('src/handlers/ferry.mjs', 'utf8');
    if (ferrySrc.includes('redactApiSecrets(')) {
      ok('ferry.mjs で redactApiSecrets を適用済み');
    } else {
      fail('ferry.mjs に redactApiSecrets が見当たらない');
    }

    const weatherSrc = fs.readFileSync('src/advice/weather.mjs', 'utf8');
    if (weatherSrc.includes('options?.signal') && weatherSrc.includes('isAbortError(')) {
      ok('weather.mjs が options.signal と isAbortError に対応');
    } else {
      fail('weather.mjs の signal / isAbortError 対応が見当たらない');
    }
  }
} finally {
  restoreBreaker(odptBreaker, odptSnap);
  restoreBreaker(jmaBreaker, jmaSnap);
}

console.log('');
if (failures === 0) console.log('✅ ALL PASS');
else {
  console.error(`❌ ${failures} 件の失敗`);
  process.exit(1);
}
