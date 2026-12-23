// v2.58.35 監査修正 回帰テスト（オフライン決定的）
// 実行: node tests/v25835-regression.test.mjs
import { resolveStation, searchRoute } from '../src/handlers/search-route.mjs';
import { findNearbyStops } from '../src/handlers/nearby.mjs';
import { listTransitOperators, getOperatorRoutes } from '../src/handlers/station-info.mjs';
import { AMBIGUOUS_STATION_NAMES, AMBIGUOUS_STATION_LINES } from '../src/data/railway-lines.mjs';
import { getDisplayStationName, getLineDisplayName, detectLanguage } from '../src/lib/lang.mjs';
import { isRateLimitError, handleApiError } from '../src/lib/common.mjs';
import { withOdptSlot } from '../src/config.mjs';
import { alertsToRunningLines } from '../src/lib/gtfs-realtime.mjs';
import { pickMaxTemp } from '../src/advice/weather.mjs';
import { toMarkdown } from '../src/lib/markdown.mjs';
import { getJstDateCompact, getJstDay, normalizeOvernightTime } from '../src/lib/time.mjs';
import { kanaToRomei } from '../src/lib/kana.mjs';

let failures = 0;
const ok = (msg) => console.log(`  ✓ ${msg}`);
const fail = (msg) => { failures++; console.error(`  ✗ ${msg}`); };
const eq = (got, exp, label) => {
  if (got === exp) ok(label);
  else fail(`${label}: got=${JSON.stringify(got)}, expected=${JSON.stringify(exp)}`);
};

console.log('=== v2.58.35 監査修正 回帰テスト ===');

// ---- 1. 曖昧駅ラベル再入力（ja / en / zh 全45ラベル） ----
console.log('-- 1. 曖昧駅ラベル再入力（ja/en/zh） --');
for (const lang of ['ja', 'en', 'zh']) {
  let total = 0;
  let passed = 0;
  const bad = [];
  for (const [base, cands] of Object.entries(AMBIGUOUS_STATION_NAMES)) {
    const lines = AMBIGUOUS_STATION_LINES[base] || [];
    for (let i = 0; i < cands.length; i++) {
      total++;
      const cand = cands[i];
      const hasParen = /[（(]/.test(cand);
      let label;
      if (hasParen) {
        label = getDisplayStationName(cand, lang);
      } else {
        const stDisp = getDisplayStationName(cand, lang);
        const lineJa = lines[i] || '';
        const lineDisp = lang === 'ja' ? lineJa
          : (lineJa === '東京メトロ' ? (lang === 'en' ? 'Tokyo Metro' : '东京地铁') : getLineDisplayName(lineJa, lang));
        label = lang === 'en' ? `${stDisp} (${lineDisp})` : `${stDisp}（${lineDisp}）`;
      }
      const res = resolveStation(label);
      if (res.station === cand && !res.ambiguous) passed++;
      else bad.push(`${label} -> ${JSON.stringify(res.station)} (amb=${res.ambiguous})`);
    }
  }
  if (passed === total) ok(`${lang}: 全 ${total} 候補ラベルが再入力可能`);
  else fail(`${lang}: ${passed}/${total} (${bad.slice(0, 5).join('; ')})`);
}

// ---- 2. find_nearby_stops: 確定半径フィルタ & null/空文字座標ガード ----
console.log('-- 2. find_nearby_stops 半径フィルタ & null/空文字ガード --');
{
  const lat = 35.6812, lon = 139.7671;
  const r = await findNearbyStops({ lat, lon, type: 'all', radius_m: 1000, limit: 5, language: 'ja' }, {
    _stationGeo: async () => ({}),
    _busStopGeo: async () => ({}),
    _bikeShareData: async () => ({
      sources: ['docomo-cycle-tokyo'],
      stations: [
        { station_id: 'b1', name: '近いポート', network: 'docomo-cycle-tokyo', lat: lat + 0.0018, lon },
        { station_id: 'b2', name: '遠いポート', network: 'docomo-cycle-tokyo', lat: lat + 0.0288, lon },
      ],
      statuses: {
        b1: { is_renting: true, num_bikes_available: 3, num_docks_available: 5 },
        b2: { is_renting: true, num_bikes_available: 3, num_docks_available: 5 },
      },
    }),
    _ferryStops: async () => ([
      { stop_name: '浅草', stop_lat: String(lat + 0.0018), stop_lon: String(lon), operator: 'tokyocruise' },
      { stop_name: '竹芝', stop_lat: String(lat + 0.0288), stop_lon: String(lon), operator: 'tokyocruise' },
    ]),
  });
  const sc = r.structuredContent;
  eq(sc.bike_radius_m, 1000, 'bike_radius_m は 1000m');
  eq(sc.bike_ports.length, 1, 'bike_ports は確定半径 1000m 以内の 1 件のみ（3.2km 先を混ぜない）');
  eq(sc.ferry_radius_m, 1000, 'ferry_radius_m は 1000m');
  eq(sc.water_bus_piers.length, 1, 'water_bus_piers は確定半径 1000m 以内の 1 件のみ');

  const nullCoord = await findNearbyStops({ lat: null, lon: null, language: 'en' });
  eq(nullCoord.structuredContent.status, 'ERROR', 'lat/lon=null は ERROR');
  eq(nullCoord.structuredContent.error_type, 'INVALID_INPUT', 'lat/lon=null は INVALID_INPUT');

  const emptyCoord = await findNearbyStops({ lat: '', lon: '', language: 'ja' });
  eq(emptyCoord.structuredContent.status, 'ERROR', 'lat/lon="" は ERROR');
  eq(emptyCoord.structuredContent.error_type, 'INVALID_INPUT', 'lat/lon="" は INVALID_INPUT');

  const nullOpts = await findNearbyStops({ lat, lon, radius_m: null, limit: null, type: 'station', language: 'ja' }, {
    _stationGeo: async () => ({}),
  });
  eq(nullOpts.structuredContent.query.radius_m, 1000, 'radius_m=null は既定値 1000');
  eq(nullOpts.structuredContent.query.limit, 5, 'limit=null は既定値 5');
}

// ---- 3. common.mjs: 429 多言語・isRateLimitError・null ガード ----
console.log('-- 3. common.mjs (429多言語・誤検知防止・null安全) --');
{
  eq(isRateLimitError(new Error('station429 not found')), false, 'station429 はレート制限と誤検知しない');
  eq(isRateLimitError({ response: { status: 429 } }), true, 'HTTP 429 はレート制限');
  eq(isRateLimitError({ code: 'RATE_LIMIT_BUDGET_EXCEEDED' }), true, 'RATE_LIMIT_BUDGET_EXCEEDED はレート制限');
  eq(isRateLimitError(new Error('Request failed with status code 429')), true, 'status code 429 はレート制限');
  eq(isRateLimitError(null), false, 'isRateLimitError(null) は false');

  const rEn = handleApiError({ response: { status: 429 } }, { userLang: 'en' }).structuredContent;
  const rZh = handleApiError({ response: { status: 429 } }, { userLang: 'zh' }).structuredContent;
  if (/rate limit/i.test(rEn.error_message) && !/[\u3040-\u30ff]/.test(rEn.error_message)) ok('429 en は英語メッセージ');
  else fail(`429 en: ${rEn.error_message}`);
  if (/速率限制/.test(rZh.error_message) && !/[\u3040-\u30ff]/.test(rZh.error_message)) ok('429 zh は中国語メッセージ');
  else fail(`429 zh: ${rZh.error_message}`);

  const rNull = handleApiError(null, { userLang: 'en' }).structuredContent;
  eq(rNull.status, 'ERROR', 'handleApiError(null) がクラッシュせず ERROR を返す');
}

// ---- 4. config.mjs: withOdptSlot の最小間隔 120ms 制御 ----
console.log('-- 4. withOdptSlot 最小間隔保証 --');
{
  const starts = [];
  await Promise.all([1, 2, 3].map(() => withOdptSlot(async () => {
    starts.push(Date.now());
  })));
  const d1 = starts[1] - starts[0];
  const d2 = starts[2] - starts[1];
  if (d1 >= 100 && d2 >= 100) ok(`3並列の開始間隔が保証されている (${d1}ms, ${d2}ms)`);
  else fail(`3並列の開始間隔が短い (${d1}ms, ${d2}ms)`);
}

// ---- 5. gtfs-realtime.mjs: description 側のステータス検出 ----
console.log('-- 5. alertsToRunningLines description ステータス判定 --');
{
  const lines = alertsToRunningLines([
    { alert: { routes: ['JY'], header: '山手線 運行情報', description: '人身事故の影響で運転を見合わせています。' } },
    { alert: { routes: ['G'], header: '銀座線 運行情報', description: '一部列車に遅延が発生しています。' } },
  ]);
  eq(lines[0].status, 'suspended', '汎用見出し + description 運転見合わせ → suspended');
  eq(lines[1].status, 'delay', '汎用見出し + description 遅延 → delay');
}

// ---- 6. weather.mjs: pickMaxTemp 負気温 + 空文字 ----
console.log('-- 6. pickMaxTemp 負気温 + 空文字 --');
{
  const ts = [{ areas: [{ area: { name: '東京' }, temps: ['', '-2', '-5'] }] }];
  eq(pickMaxTemp(ts), -2, '負気温配列に空文字が混ざっても 0 に化けない (-2)');
  const tsEmpty = [{ areas: [{ area: { name: '東京' }, temps: ['', ''] }] }];
  // v2.58.42: データ無しは「0℃」と区別するため null を返す
  eq(pickMaxTemp(tsEmpty), null, 'すべて空文字なら null（0℃と区別）');
}

// ---- 7. markdown.mjs: en/zh 見出し・打ち切り・URLパイプ・NO_DATA 重複抑止 ----
console.log('-- 7. markdown.mjs 多言語・エスケープ・重複抑止 --');
{
  const items = Array.from({ length: 105 }, (_, i) => ({ id: i + 1, name: `S${i + 1}` }));
  const mdEn = toMarkdown({ status: 'SUCCESS', detected_language: 'en', stations: items });
  if (mdEn.includes('## stations (105 total)') && mdEn.includes('Showing 100 of 105 items') && !/[\u3040-\u30ff]/.test(mdEn)) {
    ok('en Markdown に日本語見出し/打ち切り注記が混入しない');
  } else {
    fail(`en Markdown に日本語混入または文言不正`);
  }
  const mdZh = toMarkdown({ status: 'SUCCESS', detected_language: 'zh', stations: items });
  if (mdZh.includes('## stations（共 105 条）') && mdZh.includes('共 105 条，显示前 100 条')) {
    ok('zh Markdown が中国語見出し/打ち切り注記になる');
  } else {
    fail(`zh Markdown 見出し/打ち切り注記不正`);
  }
  const mdUrl = toMarkdown({ status: 'SUCCESS', items: [{ name: 'A', url: 'https://example.com/a|b' }] });
  if (mdUrl.includes('<https://example.com/a%7Cb>')) ok('テーブル URL 内の | を %7C にエスケープ');
  else fail(`URL パイプ未エスケープ: ${mdUrl}`);

  const mdNoData = toMarkdown({ status: 'NO_DATA', detected_language: 'ja', message: '該当データなし', total: 0 });
  const count = (mdNoData.match(/該当データなし/g) || []).length;
  eq(count, 1, 'NO_DATA の message がメタ行と本文で重複しない');
}

// ---- 8. list_transit_operators の rail label 多言語化 & エラー多言語 ----
console.log('-- 8. list_transit_operators rail label & ハンドラエラー多言語 --');
{
  const jaOps = (await listTransitOperators({ type_filter: 'rail', language: 'ja' })).structuredContent.operators;
  const enOps = (await listTransitOperators({ type_filter: 'rail', language: 'en' })).structuredContent.operators;
  const zhOps = (await listTransitOperators({ type_filter: 'rail', language: 'zh' })).structuredContent.operators;
  eq(jaOps.find(o => o.key === 'tokyometro')?.label, '東京メトロ', 'rail ja label: 東京メトロ');
  eq(enOps.find(o => o.key === 'tokyometro')?.label, 'Tokyo Metro', 'rail en label: Tokyo Metro');
  eq(zhOps.find(o => o.key === 'tokyometro')?.label, '东京地铁', 'rail zh label: 东京地铁');
  eq(jaOps.filter(o => o.label === o.id).length, 0, 'rail 全22社で label が生 ODPT ID のままではない');

  const opErrEn = (await getOperatorRoutes({ operator_name: 'nosuchop', language: 'en' })).structuredContent;
  const opErrZh = (await getOperatorRoutes({ operator_name: 'nosuchop', language: 'zh' })).structuredContent;
  if (/Unknown operator/.test(opErrEn.error_message)) ok('getOperatorRoutes 不明事業者 en エラー');
  else fail(`getOperatorRoutes en: ${opErrEn.error_message}`);
  if (/未知运营商/.test(opErrZh.error_message)) ok('getOperatorRoutes 不明事業者 zh エラー');
  else fail(`getOperatorRoutes zh: ${opErrZh.error_message}`);

  const srErrEn = (await searchRoute({ from: '', to: 'Shibuya', language: 'en' })).structuredContent;
  if (/Please specify both/.test(srErrEn.error_message)) ok('searchRoute 空入力 en エラー');
  else fail(`searchRoute empty en: ${srErrEn.error_message}`);

  const ac = new AbortController();
  ac.abort();
  const srCancelJa = (await searchRoute({ from: '東京', to: '渋谷', language: 'ja' }, { signal: ac.signal })).structuredContent;
  eq(srCancelJa.message, 'リクエストがキャンセルされました。', 'searchRoute キャンセル ja メッセージ');
}

// ---- 9. detectLanguage / kana / time ----
console.log('-- 9. detectLanguage / kana / time --');
{
  for (const w of ['到着', '東京 到着', '過去', '退去', '撤去', '附近', '如何']) {
    eq(detectLanguage(w), 'ja', `detectLanguage('${w}') = ja`);
  }
  eq(kanaToRomei('くりにっく'), 'clinic', 'kanaToRomei くりにっく → clinic');
  eq(getJstDateCompact(new Date(NaN)), null, 'getJstDateCompact(NaN) = null');
  eq(getJstDay('invalid'), null, 'getJstDay("invalid") = null');
  eq(normalizeOvernightTime('48:30'), '00:30', 'normalizeOvernightTime("48:30") = 00:30');
}

console.log('');
if (failures === 0) {
  console.log('✅ v2.58.35 回帰テスト: すべて成功');
  process.exit(0);
} else {
  console.error(`❌ v2.58.35 回帰テスト: ${failures} 件失敗`);
  process.exit(1);
}
