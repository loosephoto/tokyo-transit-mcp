// v2.58.40 回帰テスト: 安全・復旧系の修正（避難場所・jmaBreaker HALF-OPEN 二重取得・
// fetchFerryData の OPEN スキップ・searchBus の OPEN 強制解消と劣化キャッシュ・
// getTimetable の探査枠リーク・community_bus_access 本文欠落・ランドマーク乗っ取り・
// 自転車空キャッシュ・runTool タイマー解放）を、外部 API を叩かずに固定する。
import { odptBreaker, jmaBreaker, cache } from '../src/config.mjs';
import { getGroundEmergencyShelters } from '../src/advice/earthquake.mjs';
import { getWeather } from '../src/advice/weather.mjs';
import { fetchFerryData, searchFerry } from '../src/handlers/ferry.mjs';
import { searchBus } from '../src/handlers/bus.mjs';
import { getTimetable } from '../src/handlers/timetable.mjs';
import { searchRoute, normalizeStationName, fetchBikeShareData } from '../src/handlers/search-route.mjs';
import axios from 'axios';

let pass = 0, fail = 0;
const ok = (cond, label, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); }
};
const clearCache = () => cache._store.clear();
const resetBreakers = () => { odptBreaker.onSuccess(); jmaBreaker.onSuccess(); odptBreaker.setState('CLOSED'); jmaBreaker.setState('CLOSED'); };
const forceOpen = (b) => {
  b.state = 'OPEN';
  b.cooldownPeriod = 60000;
  b.lastStateChanged = Date.now();
  b.halfOpenProbeInFlight = false;
};
const forceHalfOpenReady = (b) => {
  b.state = 'OPEN';
  b.cooldownPeriod = 1000;
  b.lastStateChanged = Date.now() - 5000;
  b.halfOpenProbeInFlight = false;
};
const GSI_STUB = { available: true, source_url: 'stub', features: [{ type: 'Feature', properties: { '施設・場所名': 'テスト避難所', '住所': 'テスト1-1', '共通ID': 'X1', '地震': '1', '津波': '1' }, geometry: { coordinates: [139.76, 35.65] } }] };
const JMA_STUB = [{ timeSeries: [{ areas: [{ area: { code: '130010', name: '東京地方' }, weathers: ['晴れ'], winds: ['南の風'], waves: ['0.5メートル'] }] }, { areas: [{ area: { name: '東京' }, temps: ['10', '20'] }] }] }];

console.log('== v2.58.40 regression ==');

// H-1: 避難場所が STATION_COORDS_EXTRA の駅でも解決できる（竹芝・新橋・大手町）
{
  const origGet = axios.get;
  axios.get = async () => ({ data: GSI_STUB });
  const r1 = await getGroundEmergencyShelters('竹芝', 'tsunami', 'ja');
  const r2 = await getGroundEmergencyShelters('新橋', 'earthquake', 'ja');
  const r3 = await getGroundEmergencyShelters('大手町', 'earthquake', 'en');
  axios.get = origGet;
  ok(r1 !== null && Array.isArray(r1.candidates) && r1.candidates.length === 1, 'H-1a 竹芝（tsunami）の避難場所が返る', r1);
  ok(r2 !== null && r2.municipality_code === '13103', 'H-1b 新橋（earthquake）が港区コードで解決', r2 && r2.municipality_code);
  ok(r3 !== null && r3.municipality_code === '13101', 'H-1c 大手町（earthquake/en）が千代田区で解決', r3 && r3.municipality_code);
}

// H-2: jmaBreaker HALF-OPEN 二重 canExecute 解消 — getWeather / searchRoute が HTTP 1 回で復旧する
{
  clearCache(); resetBreakers(); forceHalfOpenReady(jmaBreaker);
  const origGet = axios.get;
  let jmaCalls = 0;
  axios.get = async (url) => {
    if (String(url).includes('jma.go.jp')) { jmaCalls++; return { data: JMA_STUB }; }
    return { data: [] };
  };
  const r1 = await getWeather({ area_name: '東京' });
  ok(r1.structuredContent?.status === 'SUCCESS', 'H-2a HALF-OPEN 探査後の getWeather が SUCCESS', r1.structuredContent?.error_type);
  ok(jmaCalls === 1, 'H-2b JMA HTTP は 1 回', jmaCalls);
  ok(jmaBreaker.state === 'CLOSED', 'H-2c 探査成功で jmaBreaker が CLOSED に復旧', jmaBreaker.state);

  clearCache(); forceHalfOpenReady(jmaBreaker);
  const r2 = await searchRoute({ from: '東京', to: '渋谷' });
  ok(r2.structuredContent?.status === 'SUCCESS' && r2.structuredContent?.weather_text !== '未取得', 'H-2d searchRoute の weather_text が取得できる', r2.structuredContent?.weather_text);
  ok(jmaBreaker.state === 'CLOSED', 'H-2e searchRoute 経由でも jmaBreaker が CLOSED', jmaBreaker.state);

  // キャッシュ命中時も探査枠を解放する
  clearCache(); forceHalfOpenReady(jmaBreaker);
  await getWeather({ area_name: '東京' });
  forceHalfOpenReady(jmaBreaker);
  await getWeather({ area_name: '東京' });
  ok(jmaBreaker.halfOpenProbeInFlight === false, 'H-2f キャッシュ命中時に探査枠が解放される', jmaBreaker.halfOpenProbeInFlight);
  axios.get = origGet; resetBreakers();
}

// H-3: fetchFerryData は OPEN 中に ODPT へ通信しない（ハードコードは維持）
{
  clearCache(); forceOpen(odptBreaker);
  const origGet = axios.get;
  let httpCalls = 0;
  axios.get = async () => { httpCalls++; throw new Error('MOCK'); };
  const data = await fetchFerryData();
  axios.get = origGet;
  ok(httpCalls === 0, 'H-3a OPEN 中の fetchFerryData は HTTP 0 回', httpCalls);
  ok(Array.isArray(data.stops) && data.stops.length > 0, 'H-3b ハードコード港は提供される', data.stops?.length);
  ok(odptBreaker.state === 'OPEN' && odptBreaker.halfOpenProbeInFlight === false, 'H-3c OPEN のまま・探査枠残留なし', { s: odptBreaker.state, f: odptBreaker.halfOpenProbeInFlight });
  resetBreakers();
}

// H-4: searchBus は OPEN を解消せず、劣化結果を通常 TTL で保存しない
{
  clearCache(); forceOpen(odptBreaker);
  const origGet = axios.get;
  let odptCalls = 0;
  axios.get = async (url) => { if (String(url).includes('odpt.org')) odptCalls++; throw new Error('MOCK'); };
  const r = await searchBus({ busstop_name: 'ちぃばす' });
  axios.get = origGet;
  ok(odptCalls === 0, 'H-4a OPEN 中の searchBus は ODPT を呼ばない', odptCalls);
  ok(odptBreaker.state === 'OPEN', 'H-4b searchBus 後も odptBreaker は OPEN のまま', odptBreaker.state);
  const c = cache._store.get(cache.busData.key);
  ok(r.structuredContent?.status === 'SUCCESS', 'H-4c コミュニティバス検索は SUCCESS', r.structuredContent?.status);
  ok(!c || c.ttl <= 5000, 'H-4d 劣化スナップショットは通常 TTL(10分)で保存されない', c && c.ttl);
  resetBreakers();
}

// H-5: getTimetable は対象外路線・キャッシュ命中で探査枠を解放する
{
  clearCache();
  cache.set(`${cache.trainTimetable.key}:railways`, ['odpt.Railway:TokyoMetro.Ginza'], 60000);
  forceHalfOpenReady(odptBreaker);
  const origGet = axios.get;
  axios.get = async () => ({ data: [] });
  const r = await getTimetable({ station_name: '東京', railway: 'JR山手線' });
  axios.get = origGet;
  ok(r.structuredContent?.status === 'NO_DATA', 'H-5a 対象外路線は NO_DATA', r.structuredContent?.status);
  ok(odptBreaker.halfOpenProbeInFlight === false && odptBreaker.canExecute() === true, 'H-5b 対象外路線でも次の canExecute が true', { f: odptBreaker.halfOpenProbeInFlight });
  resetBreakers();
}

// H-6: search_route 本文にコミュニティバス接続が出る
{
  const r = await searchRoute({ from: '東京', to: '六本木' });
  const txt = r.content?.[0]?.text || '';
  const cba = r.structuredContent?.community_bus_access;
  ok(Array.isArray(cba) && cba.length > 0, 'H-6a structuredContent に community_bus_access がある', cba?.length);
  ok(cba && txt.includes('コミュニティバス'), 'H-6b 本文に「コミュニティバス」が出る');
}

// H-7: ランドマーク名が normalizeStationName で別駅に書き換わらない
{
  const cases = [
    ['Yanaka', 'Yanaka'], ['Yomiuriland', 'Yomiuriland'], ['Narita', 'Narita'],
    ['Tokyo Big Sight', 'Tokyo Big Sight'], ['代代木公园', '代代木公园']
  ];
  for (const [inp, expect] of cases) {
    ok(normalizeStationName(inp) === expect, `H-7 normalizeStationName('${inp}') が保持される`, normalizeStationName(inp));
  }
  const r = await searchRoute({ from: 'Yanaka', to: '上野' });
  const from = r.structuredContent?.from || '';
  ok(!String(from).includes('家中'), 'H-7f Yanaka が家中（栃木県）へ解決されない', from);
}

// H-8: 中断時の自転車空結果をキャッシュしない
{
  clearCache();
  const ac = new AbortController(); ac.abort();
  await fetchBikeShareData(ac.signal);
  ok(cache.get(cache.bikeShare.key) === null, 'H-8 中断時の空データはキャッシュされない', cache.get(cache.bikeShare.key));
}

console.log(`== v2.58.40 regression: ${pass} pass / ${fail} fail ==`);
process.exit(fail ? 1 : 0);
