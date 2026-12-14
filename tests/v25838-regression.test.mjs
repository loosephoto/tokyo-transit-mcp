// search_flight の日付・航空会社・遅延計算の回帰テスト（🔴 v2.58.38 / #123 #124 #125）
// 実行: node tests/v25838-regression.test.mjs
//
// 方針（skill §2「検証ゲート」）:
//   - 外部ネットワークを叩かない。ODPT/AviationStack の取得関数は ctx 注入で差し替える。
//   - #123: 指定日が当日でないとき ODPT（当日分のみ）を使わず、当日の便を指定日の結果として返さない。
//   - #124: IATA コード（NH/JL）を ODPT の事業者 ID（ANA/JAL）へ変換する。未対応コードは絞り込みを解除しない。
//   - #125: 時刻だけのデータで日跨ぎと長時間遅延を区別できないときは、候補つきで曖昧と明示する。
import { searchFlight, flightDelayDetail, calculateFlightDelayMinutes,
         resolveOdpAirlineOperator, buildOdpFlightQuery, filterFlightsByDate } from '../src/handlers/flight.mjs';
import { getJstDateStr } from '../src/lib/time.mjs';

let failures = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const fail = (m) => { failures++; console.error(`  ✗ ${m}`); };
const eq = (cond, m, extra) => { if (cond) ok(m); else fail(extra ? `${m} — ${extra}` : m); };
const sc = (r) => r.structuredContent;

// ODPT 形式（FlightInformationArrival）の最小 fixture
const odpArrival = (num, extra = {}) => ({
  '@type': 'odpt:FlightInformationArrival',
  'odpt:operator': 'odpt.Operator:ANA',
  'odpt:flightNumber': [`NH${num}`],
  'odpt:flightStatus': 'odpt:FlightStatus:Arrived',
  'odpt:originAirport': 'odpt.Airport:AKJ',
  'odpt:arrivalAirport': 'odpt.Airport:HND',
  'odpt:arrivalAirportTerminal': 'odpt.AirportTerminal:HND.Terminal2',
  'odpt:scheduledArrivalTime': '11:10',
  'odpt:actualArrivalTime': '11:15',
  ...extra
});

console.log('=== search_flight 回帰テスト（#123 日付 / #124 航空会社 / #125 遅延） ===');

// --- 1. #124: IATA コード → ODPT 事業者 ID ---
{
  eq(resolveOdpAirlineOperator('NH') === 'ANA', 'NH → ANA', String(resolveOdpAirlineOperator('NH')));
  eq(resolveOdpAirlineOperator('jl') === 'JAL', 'jl（小文字）→ JAL', String(resolveOdpAirlineOperator('jl')));
  eq(resolveOdpAirlineOperator('ANA') === 'ANA', 'ANA（ODPT ID）はそのまま', String(resolveOdpAirlineOperator('ANA')));
  eq(resolveOdpAirlineOperator('MM') === null, '未対応コード（MM）は null（黙って解除しない）', String(resolveOdpAirlineOperator('MM')));
  eq(resolveOdpAirlineOperator('') === null && resolveOdpAirlineOperator(null) === null, '未指定は null');
}

// --- 2. #124: ODPT クエリに事業者 ID が入り、日付は送らない ---
{
  const { q, operator } = buildOdpFlightQuery({ arr_iata: 'HND', airline_iata: 'NH', flight_date: '2030-01-02' }, 'k');
  eq(q['odpt:operator'] === 'odpt.Operator:ANA', 'odpt:operator が ANA（実測: NH のまま送ると 0 件だった）', JSON.stringify(q));
  eq(operator === 'ANA', '変換結果を返す', String(operator));
  eq(q['odpt:arrivalAirport'] === 'odpt.Airport:HND', '到着空港は維持');
  eq(!Object.keys(q).some((k) => /date/i.test(k)), 'ODPT へ日付パラメータを送らない（#123）', JSON.stringify(Object.keys(q)));
  const { q: q2 } = buildOdpFlightQuery({ dep_iata: 'HND', airline_iata: 'MM' }, 'k');
  eq(q2['odpt:operator'] === undefined, '未対応コードでは operator を付けない', JSON.stringify(q2));
}

// --- 3. #123: AviationStack の日付フィルタ ---
{
  const rows = [{ flight_date: '2026-12-14', flight: { iata: 'NH001' } }, { flight_date: '2026-12-15' }, { flight: { iata: 'NH002' } }];
  eq(filterFlightsByDate(rows, '2026-12-14').length === 1, '指定日以外と日付なしを落とす', JSON.stringify(filterFlightsByDate(rows, '2026-12-14')));
  eq(filterFlightsByDate(rows, null).length === 3, '日付未指定なら絞り込まない');
  eq(filterFlightsByDate(null, '2026-12-14').length === 0, '配列以外は空配列');
}

// --- 4. #125: 日付を持たない時刻の遅延計算 ---
{
  const same = flightDelayDetail('11:10', '11:15');
  eq(same.minutes === 5 && !same.ambiguous, '同日の 5 分遅れ', JSON.stringify(same));
  eq(same.basis === 'same-day', 'basis=same-day', same.basis);
  eq(flightDelayDetail('10:00', '10:00').minutes === 0, '定刻は 0 分');
  const nextDay = flightDelayDetail('23:55', '00:05');
  eq(nextDay.minutes === 10, '23:55 予定 → 00:05 実績は翌日 10 分遅れ（従来どおり）', JSON.stringify(nextDay));
  eq(nextDay.ambiguous === true && nextDay.candidates.includes(-1430), '同日 1,430 分早着の可能性も候補に残す', JSON.stringify(nextDay.candidates));
  const prevDay = flightDelayDetail('00:05', '23:55');
  eq(prevDay.minutes === -10, '00:05 予定 → 23:55 実績は 10 分早着（従来は +1,430 分遅延）', JSON.stringify(prevDay));
  eq(prevDay.ambiguous === true && prevDay.candidates.includes(1430), '1,430 分遅延の可能性も候補に残す', JSON.stringify(prevDay.candidates));
  const exact = flightDelayDetail('2026-12-13T23:55:00+00:00', '2026-12-14T00:05:00+00:00');
  eq(exact.minutes === 10 && exact.ambiguous === false && exact.basis === 'datetime', '日付付きは曖昧にしない', JSON.stringify(exact));
  const longDelay = flightDelayDetail('2026-12-14T10:00:00+00:00', '2026-12-14T13:30:00+00:00');
  eq(longDelay.minutes === 210 && !longDelay.ambiguous, '日付が分かる長時間遅延は 210 分', JSON.stringify(longDelay));
  eq(calculateFlightDelayMinutes('00:05', '23:55') === -10, 'calculateFlightDelayMinutes は分を返し続ける');
  eq(calculateFlightDelayMinutes(null, '23:55') === null, '時刻欠落は null');
}

// --- 5. #123: 当日指定は ODPT を使い、返却日を明示する ---
{
  let calls = [];
  const stub = async (params) => { calls.push(params); return [odpArrival(101)]; };
  const p = sc(await searchFlight({ airport: 'HND' }, { _flightsOdp: stub }));
  eq(calls.length === 1, '当日（指定なし）は ODPT を 1 回呼ぶ', String(calls.length));
  eq(calls[0] && calls[0].flight_date === undefined, 'ODPT へ flight_date を渡さない', JSON.stringify(calls[0]));
  eq(p.flight_count === 1 && p.data_source === 'odpt', '便を返し data_source=odpt', JSON.stringify({ c: p.flight_count, s: p.data_source }));
  eq(p.flight_date_applied === getJstDateStr(), '返却日は JST 当日', String(p.flight_date_applied));
  eq(p.flights[0].delay_minutes === 5 && p.flights[0].delay_minutes_ambiguous === undefined, '遅延 5 分・曖昧フラグなし');
}

// --- 6. #123: 指定日が当日でないときは ODPT を使わない ---
{
  let calls = [];
  const stub = async (params) => { calls.push(params); return [odpArrival(101)]; };
  const future = '2030-01-02';
  const r = await searchFlight({ airport: 'HND', flight_date: future }, { _flightsOdp: stub });
  const p = sc(r);
  eq(calls.length === 0, '別日指定では ODPT を呼ばない（当日の便を返さない）', String(calls.length));
  eq(p.flight_count === undefined && p.data_source === null, '便を返さない・data_source なし', JSON.stringify({ c: p.flight_count, s: p.data_source }));
  eq(p.flight_date_requested === future, '要求日をエコーする', String(p.flight_date_requested));
  eq(p.flight_date_applied === null, '適用日は null（返した便の日付を主張しない）', String(p.flight_date_applied));
  eq(typeof p.message === 'string' && p.message.includes(future), 'message に要求日を含む', String(p.message).slice(0, 80));
  eq(typeof p.ai_transit_advice === 'string' && p.ai_transit_advice.includes(future), '留意メモにも要求日と制約を含む', String(p.ai_transit_advice).slice(0, 80));
}

// --- 7. #124: 未対応の航空会社では ODPT を呼ばず、その旨を伝える ---
{
  let calls = [];
  const stub = async (params) => { calls.push(params); return [odpArrival(101)]; };
  const p = sc(await searchFlight({ airport: 'HND', airline: 'MM' }, { _flightsOdp: stub }));
  eq(calls.length === 0, '未対応コード（MM）では ODPT を呼ばない', String(calls.length));
  eq(typeof p.ai_transit_advice === 'string' && p.ai_transit_advice.includes('MM') && p.ai_transit_advice.includes('NH'),
    '留意メモに対応航空会社（NH/JL）を示す', String(p.ai_transit_advice).slice(0, 90));
}

// --- 8. #125: 応答の遅延フィールドに曖昧さが出る ---
{
  const stub = async () => [odpArrival(7, { 'odpt:scheduledArrivalTime': '00:05', 'odpt:actualArrivalTime': '23:55' })];
  const p = sc(await searchFlight({ airport: 'HND' }, { _flightsOdp: stub }));
  const f = p.flights[0];
  eq(f.delay_minutes === -10, '予定 00:05・実績 23:55 は 10 分早着', String(f.delay_minutes));
  eq(f.delay_minutes_ambiguous === true, '曖昧フラグが立つ', String(f.delay_minutes_ambiguous));
  eq(Array.isArray(f.delay_candidates_minutes) && f.delay_candidates_minutes.includes(1430),
    '候補に 1,430 分（同日遅延）を含む', JSON.stringify(f.delay_candidates_minutes));
}

console.log('');
if (failures === 0) {
  console.log('✅ search_flight 日付・航空会社・遅延の回帰テスト: すべて成功');
  process.exit(0);
} else {
  console.log(`❌ search_flight 回帰テスト: ${failures} 件の失敗`);
  process.exit(1);
}
