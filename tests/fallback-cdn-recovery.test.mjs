/**
 * 回帰テスト: 別 CDN / 独立リレーフォールバック（Open-Meteo JMA モデル & P2P地震情報 津波 fail-safe 昇格）
 * 外部通信は axios.get モックで完全遮断する（オフライン決定的）。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, jmaBreaker, openMeteoBreaker, p2pTsunamiBreaker } from '../src/config.mjs';
import {
  mapWmoCodeToJaWeather,
  getWeatherAdvice,
  getWeather,
} from '../src/advice/weather.mjs';
import {
  P2P_TSUNAMI_FALLBACK_CACHE_TTL_MS,
  parseP2pTsunamiActiveWarning,
  fetchJmaTsunamiSafety,
  checkSevereWaterWeather,
  searchFerry,
} from '../src/handlers/ferry.mjs';

const origGet = axios.get;
const origOfflineEnv = process.env.TOKYO_TRANSIT_OFFLINE_NO_NET;
const HAS_JP_CHAR = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const HAS_KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

let httpCalls = [];

function resetState() {
  cache._store.clear();
  jmaBreaker.onSuccess();
  jmaBreaker.setState('CLOSED');
  openMeteoBreaker.onSuccess();
  openMeteoBreaker.setState('CLOSED');
  p2pTsunamiBreaker.onSuccess();
  p2pTsunamiBreaker.setState('CLOSED');
  httpCalls = [];
}

function forceJmaOpen() {
  jmaBreaker.state = 'OPEN';
  jmaBreaker.cooldownPeriod = 300000;
  jmaBreaker.lastStateChanged = Date.now();
  jmaBreaker.halfOpenProbeInFlight = false;
}

function formatJstSlash(ms) {
  const jst = new Date(ms + 9 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${jst.getUTCFullYear()}/${pad(jst.getUTCMonth() + 1)}/${pad(jst.getUTCDate())} ${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())}:${pad(jst.getUTCSeconds())}`;
}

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

console.log('=== fallback CDN recovery regression tests ===');

try {
  // テスト内のみフォールバック経路をモック経由で有効化（実通信は axios.get モックで完全遮断）
  delete process.env.TOKYO_TRANSIT_OFFLINE_NO_NET;

  await test('mapWmoCodeToJaWeather: WMO コードの主要パターン変換', async () => {
    assert.equal(mapWmoCodeToJaWeather(0), '晴れ');
    assert.equal(mapWmoCodeToJaWeather(2), '晴れ 時々 くもり');
    assert.equal(mapWmoCodeToJaWeather(3), 'くもり');
    assert.equal(mapWmoCodeToJaWeather(45), '霧');
    assert.equal(mapWmoCodeToJaWeather(61), '雨');
    assert.equal(mapWmoCodeToJaWeather(65), '大雨');
    assert.equal(mapWmoCodeToJaWeather(71), '雪');
    assert.equal(mapWmoCodeToJaWeather(75), '大雪');
    assert.equal(mapWmoCodeToJaWeather(95), '雨で雷を伴い激しく降る');
  });

  await test('Open-Meteo フォールバック: JMA 障害時に天気・高温・強風を復帰し jmaBreaker は回復させない', async () => {
    axios.get = async (url) => {
      httpCalls.push(String(url));
      if (String(url).includes('jma.go.jp')) throw new Error('JMA down');
      if (String(url).includes('api.open-meteo.com')) {
        assert.ok(String(url).includes('models=jma_seamless'));
        return {
          data: {
            daily: {
              weather_code: [61],
              temperature_2m_max: [34.6],
              wind_speed_10m_max: [56],
            },
          },
        };
      }
      throw new Error(`unexpected URL: ${url}`);
    };

    const adv = await getWeatherAdvice('ja', '130000', null);
    assert.equal(adv.fallback, true);
    assert.equal(adv.source, 'Open-Meteo (JMA model fallback)');
    assert.equal(adv.weather, '雨');
    assert.equal(adv.isRainy, true);
    assert.equal(adv.maxTemp, 35);
    assert.equal(adv.isHot, true);
    assert.equal(adv.isSevere, true);
    assert.equal(adv.isSpecial, false);
    assert.equal(jmaBreaker.failureCount, 1, 'Open-Meteo 成功でも jmaBreaker 失敗数は消さない');

    // jmaBreaker OPEN 中でも getWeather が Open-Meteo 経由で SUCCESS + warning_note (3言語純度) を返す
    cache._store.clear();
    forceJmaOpen();
    for (const [lang, area] of [['ja', '東京'], ['en', 'Tokyo'], ['zh', '东京']]) {
      cache._store.clear();
      forceJmaOpen();
      const res = await getWeather({ area_name: area, language: lang });
      const sc = res.structuredContent;
      assert.equal(sc.status, 'SUCCESS', `${lang}: SUCCESS`);
      assert.equal(sc.weather_fallback, true, `${lang}: weather_fallback`);
      assert.equal(sc.data_source, 'Open-Meteo (JMA model fallback)');
      assert.ok(sc.warning_note && sc.warning_note.length > 10);
      if (lang === 'en') assert.ok(!HAS_JP_CHAR.test(sc.warning_note), 'en warning_note pure');
      if (lang === 'zh') assert.ok(!HAS_KANA.test(sc.warning_note), 'zh warning_note pure');
    }
  });

  await test('水上安全判定は Open-Meteo へフォールバックせず波高未確認を隠さない', async () => {
    let omCalls = 0;
    axios.get = async (url) => {
      if (String(url).includes('api.open-meteo.com')) omCalls++;
      throw new Error('JMA down');
    };
    const res = await checkSevereWaterWeather('東京・竹芝', '大島', 'ja');
    assert.equal(omCalls, 0, 'checkSevereWaterWeather は Open-Meteo を呼ばない');
    assert.equal(res.available, false);
  });

  await test('openMeteoBreaker: 3回連続失敗で OPEN になり4回目は通信せず JMA エラーを返す', async () => {
    forceJmaOpen();
    axios.get = async (url) => {
      httpCalls.push(String(url));
      throw new Error('Open-Meteo timeout');
    };
    for (let i = 0; i < 3; i++) {
      await assert.rejects(() => getWeatherAdvice('ja', '130000', null), /JMA_API_UNAVAILABLE/);
    }
    assert.equal(httpCalls.length, 3);
    assert.equal(openMeteoBreaker.state, 'OPEN');

    httpCalls = [];
    await assert.rejects(() => getWeatherAdvice('ja', '130000', null), /JMA_API_UNAVAILABLE/);
    assert.equal(httpCalls.length, 0, 'OPEN 中は通信しない');
  });

  await test('P2P地震情報 津波 fail-safe 昇格: 有効警報のみ EMERGENCY_MODE_ACTIVE、解除/古電文は UNKNOWN 維持', async () => {
    const nowMs = Date.now();
    const recentStr = formatJstSlash(nowMs - 10 * 60 * 1000);
    const oldStr = formatJstSlash(nowMs - 26 * 60 * 60 * 1000);

    // cancelled: true は昇格しない
    assert.equal(parseP2pTsunamiActiveWarning([{ time: recentStr, cancelled: true, areas: [{ name: '東京湾内湾', grade: 'Warning' }] }], nowMs), null);
    // 24時間超の古い電文は昇格しない
    assert.equal(parseP2pTsunamiActiveWarning([{ time: oldStr, cancelled: false, areas: [{ name: '東京湾内湾', grade: 'Warning' }] }], nowMs), null);

    // 配列順序が逆（古い有効電文が先頭・新しい解除電文が 2 番目）でも解除優先で昇格しない
    const olderActiveStr = formatJstSlash(nowMs - 20 * 60 * 1000);
    assert.equal(parseP2pTsunamiActiveWarning([
      { time: olderActiveStr, cancelled: false, areas: [{ name: '東京湾内湾', grade: 'Warning' }] },
      { time: recentStr, cancelled: true, areas: [] },
    ], nowMs), null);

    // 同一時刻（または 5 秒以内）に有効電文と解除電文が混在しても解除優先で昇格しない
    const nearTieCancelStr = formatJstSlash(nowMs - 10 * 60 * 1000 - 3000);
    assert.equal(parseP2pTsunamiActiveWarning([
      { time: recentStr, cancelled: false, areas: [{ name: '東京湾内湾', grade: 'Warning' }] },
      { time: nearTieCancelStr, cancelled: true, areas: [] },
    ], nowMs), null);

    // JMA OPEN + P2P 有効津波警報 → fail-safe 昇格
    forceJmaOpen();
    axios.get = async (url) => {
      httpCalls.push(String(url));
      if (String(url).includes('api.p2pquake.net')) {
        return {
          data: [{
            time: recentStr,
            cancelled: false,
            issue: { source: '気象庁', time: recentStr, type: 'Focus' },
            areas: [{ name: '東京湾内湾', grade: 'Warning', maxHeight: { description: '３ｍ', value: 3 }, firstHeight: { condition: '津波到達中と推測' } }],
          }],
        };
      }
      throw new Error(`unexpected URL: ${url}`);
    };

    const ts = await fetchJmaTsunamiSafety();
    assert.equal(ts.available, true);
    assert.equal(ts.active, true);
    assert.equal(ts.fallback, true);
    assert.equal(ts.source, 'P2PQuake (JMA Tsunami Relay Fallback)');
    assert.equal(ts.areas[0].name, '東京湾内湾');
    assert.equal(ts.areas[0].kind, '津波警報');
    assert.equal(cache._store.get(cache.jmaTsunami.key)?.ttl, P2P_TSUNAMI_FALLBACK_CACHE_TTL_MS, 'P2P昇格キャッシュTTLは60秒');

    // searchFerry 統合でも EMERGENCY_MODE_ACTIVE（tsunami）へ昇格
    const fRes = await searchFerry({ from_port: '浅草', to_port: '浜離宮', language: 'ja' });
    assert.equal(fRes.structuredContent.status, 'EMERGENCY_MODE_ACTIVE');
    assert.equal(fRes.structuredContent.emergency_type, 'tsunami');

    // JMA OPEN + P2P 解除済み（cancelled: true） → MARITIME_SAFETY_UNKNOWN 維持
    cache._store.clear();
    forceJmaOpen();
    axios.get = async (url) => {
      if (String(url).includes('api.p2pquake.net')) {
        return { data: [{ time: recentStr, cancelled: true, areas: [] }] };
      }
      throw new Error('offline');
    };
    const tsCancelled = await fetchJmaTsunamiSafety();
    assert.equal(tsCancelled.available, false);
    assert.equal(tsCancelled.active, false);
  });

  await test('p2pTsunamiBreaker: 3回連続失敗で OPEN になり4回目は通信せず available: false', async () => {
    forceJmaOpen();
    axios.get = async (url) => {
      httpCalls.push(String(url));
      throw new Error('P2P timeout');
    };
    for (let i = 0; i < 3; i++) {
      const r = await fetchJmaTsunamiSafety();
      assert.equal(r.available, false);
    }
    assert.equal(httpCalls.length, 3);
    assert.equal(p2pTsunamiBreaker.state, 'OPEN');

    httpCalls = [];
    const r4 = await fetchJmaTsunamiSafety();
    assert.equal(httpCalls.length, 0);
    assert.equal(r4.available, false);
  });
} finally {
  axios.get = origGet;
  if (origOfflineEnv === undefined) delete process.env.TOKYO_TRANSIT_OFFLINE_NO_NET;
  else process.env.TOKYO_TRANSIT_OFFLINE_NO_NET = origOfflineEnv;
  resetState();
}

console.log(`\n=== fallback CDN recovery regression tests: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
