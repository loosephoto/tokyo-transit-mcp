// v2.58.39 回帰テスト（Issues #127〜#140 全14件・完全オフライン決定的）
// 実行: node tests/v25839-regression.test.mjs
import assert from 'node:assert/strict';
import axios from 'axios';
import { odptBreaker, jmaBreaker, cache } from '../src/config.mjs';
import { RAILWAY_LINES } from '../src/data/railway-lines.mjs';
import { STATION_DISPLAY_NAMES } from '../src/data/station-names.mjs';
import { toJapaneseStationName } from '../src/lib/lang.mjs';
import { normalizeStationName, computeRoutes } from '../src/handlers/search-route.mjs';
import { searchBusTransfer } from '../src/handlers/bus.mjs';
import { resolveJmaArea, placeToSubarea, getWeather } from '../src/advice/weather.mjs';
import { searchFerry, filterTripsByPortOrder } from '../src/handlers/ferry.mjs';
import { buildOdpFlightQuery, filterFlightsByAirport, searchFlight } from '../src/handlers/flight.mjs';
import { getTimetable, matchTimetableRailwayIds } from '../src/handlers/timetable.mjs';
import { parseToeiGtfsRecords, buildToeiGtfsStationTimetable } from '../src/lib/toei-gtfs-timetable.mjs';
import { getStationInfo, resolveStationOperator } from '../src/handlers/station-info.mjs';
import { searchFare } from '../src/handlers/fare.mjs';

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

console.log('=== v2.58.39 回帰テスト（#127〜#140） ===');

const origAxiosGet = axios.get;

try {
  console.log('-- #135: search_route 正式駅名の誤変換防止 --');
  await test('全正式駅名が normalizeStationName で別名に書き換わらない', () => {
    const formal = [...new Set(Object.values(RAILWAY_LINES).flat())];
    const rewritten = formal.filter(st => normalizeStationName(st) !== st);
    assert.deepEqual(rewritten, []);
    assert.equal(normalizeStationName('テレコムセンター駅'), 'テレコムセンター');
    assert.equal(normalizeStationName('新宿西口駅'), '新宿西口');
  });

  await test('テレコムセンター駅→東京ビッグサイト駅 / 新宿西口駅→都庁前駅 が元駅のまま解決', () => {
    const r1 = computeRoutes('テレコムセンター駅', '東京ビッグサイト駅');
    assert.equal(r1.from, 'テレコムセンター');
    assert.equal(r1.to, '東京ビッグサイト');
    assert.equal(r1.routes[0].summary.total_stops, 2);

    const r2 = computeRoutes('新宿西口駅', '都庁前駅');
    assert.equal(r2.from, '新宿西口');
    assert.equal(r2.to, '都庁前');
    assert.equal(r2.routes[0].summary.transfers, 0);
    assert.equal(r2.routes[0].summary.total_stops, 1);
  });

  console.log('-- #138: search_route 同駅乗換の乗車駅数重複計上修正 --');
  await test('外苑前→乃木坂（1乗換）は 2駅・9分・重複駅名なし', () => {
    const r = computeRoutes('外苑前', '乃木坂');
    const s = r.routes[0];
    assert.equal(s.summary.transfers, 1);
    assert.equal(s.summary.total_stops, 2);
    assert.equal(s.summary.estimated_minutes, 9);
    assert.deepEqual(s.segments.map(x => [x.from, x.to, x.stops]), [
      ['外苑前', '表参道', 1],
      ['表参道', '乃木坂', 1]
    ]);
    assert.deepEqual(s.path, ['外苑前', '表参道', '乃木坂']);
  });

  await test('0乗換・2乗換・徒歩連絡で total_stops が乗車区間 stops 合計と一致', () => {
    for (const [f, t] of [['外苑前', '表参道'], ['外苑前', '神谷町'], ['牛田', '矢切']]) {
      const r = computeRoutes(f, t);
      const s = r.routes[0];
      const rideStops = s.segments.filter(x => !x.walk).reduce((a, b) => a + b.stops, 0);
      assert.equal(s.summary.total_stops, rideStops, `${f}→${t}`);
    }
  });

  console.log('-- #136 & #140: search_bus 最終区間欠落修正・一方向循環方向尊重 --');
  odptBreaker.setState('OPEN');
  await test('#136 原宿→羽田空港(bus) と 武蔵野市役所→吉祥寺(community_bus) で全区間連続・終点到達', async () => {
    const r1 = await searchBusTransfer('原宿', '羽田空港', 'bus');
    assert.equal(r1.found, true);
    assert.equal(r1.vehicleFallback, false);
    assert.equal(r1.segments[0].fromStop, r1.fromNode);
    assert.equal(r1.segments.at(-1).toStop, r1.toNode);
    assert.ok(r1.segments.some(s => s.mode === 'bus'));
    for (let i = 0; i < r1.segments.length - 1; i++) {
      assert.equal(r1.segments[i].toStop, r1.segments[i + 1].fromStop);
    }

    const r2 = await searchBusTransfer('武蔵野市役所', '吉祥寺', 'community_bus');
    assert.equal(r2.found, true);
    assert.equal(r2.segments[0].fromStop, r2.fromNode);
    assert.equal(r2.segments.at(-1).toStop, r2.toNode);
    for (let i = 0; i < r2.segments.length - 1; i++) {
      assert.equal(r2.segments[i].toStop, r2.segments[i + 1].fromStop);
    }
  });

  await test('#140 北めぐりん一方向循環は順方向直結・逆方向直結なし・一周つなぎ目接続・双方向路線維持', async () => {
    const fwd = await searchBusTransfer('今戸一丁目', '今戸二丁目', 'community_bus');
    assert.equal(fwd.found, true);
    assert.equal(fwd.segments.length, 1);
    assert.deepEqual(fwd.segments[0].stops, ['今戸一丁目', '今戸二丁目']);

    const rev = await searchBusTransfer('今戸二丁目', '今戸一丁目', 'community_bus');
    assert.equal(rev.found, true);
    assert.equal(rev.segments[0].fromStop, '今戸二丁目');
    assert.equal(rev.segments.at(-1).toStop, '今戸一丁目');
    assert.equal(rev.segments.length === 1 && rev.segments[0].stops.length === 2, false);

    const wrap = await searchBusTransfer('浅草松屋西', '花川戸', 'community_bus');
    assert.equal(wrap.found, true);
    assert.deepEqual(wrap.segments[0].stops, ['浅草松屋西', '浅草駅前', '花川戸']);

    const bi1 = await searchBusTransfer('田町駅前', '三田駅前', 'community_bus');
    const bi2 = await searchBusTransfer('三田駅前', '田町駅前', 'community_bus');
    assert.deepEqual(bi1.segments[0].stops, ['田町駅前', '三田駅前']);
    assert.deepEqual(bi2.segments[0].stops, ['三田駅前', '田町駅前']);
  });
  odptBreaker.onSuccess();

  console.log('-- #137 & #139: get_weather 大島駅/伊豆大島分離・都内英語駅名解決 --');
  const mockTokyoForecast = [{
    timeSeries: [{
      areas: [
        { area: { name: '東京地方', code: '130010' }, weathers: ['晴れ'], winds: ['北の風'], waves: ['０．５メートル'] },
        { area: { name: '伊豆諸島北部', code: '130020' }, weathers: ['くもり　時々　雨'], winds: ['西の風　非常に強く'], waves: ['４メートル'] }
      ]
    }, {
      areas: [
        { area: { name: '東京' }, temps: ['12', '20'] },
        { area: { name: '大島' }, temps: ['14', '18'] }
      ]
    }]
  }];

  await test('#137 大島駅/Ojima は東京地方、伊豆大島は伊豆諸島北部、大島単独は離島維持＋区別案内', async () => {
    assert.equal(resolveJmaArea('大島駅'), '130000');
    assert.equal(placeToSubarea('大島駅'), null);
    assert.equal(resolveJmaArea('Ojima'), '130000');
    assert.equal(placeToSubarea('Ojima'), null);
    assert.equal(resolveJmaArea('伊豆大島'), '130000');
    assert.equal(placeToSubarea('伊豆大島'), '130020');
    assert.equal(placeToSubarea('大島'), '130020'); // フェリー港の大島を維持
    assert.equal(placeToSubarea('越谷駅'), '110010'); // 本土細分区域は維持

    const wStation = (await getWeather({ area_name: '大島駅', language: 'ja' }, { _jmaForecast: mockTokyoForecast })).structuredContent;
    assert.equal(wStation.status, 'SUCCESS');
    assert.equal(wStation.region, '東京地方');
    assert.equal(wStation.is_severe_weather, undefined);
    assert.equal(wStation.max_temp, 20);

    const wOjima = (await getWeather({ area_name: 'Ojima', language: 'en' }, { _jmaForecast: mockTokyoForecast })).structuredContent;
    assert.equal(wOjima.status, 'SUCCESS');
    assert.equal(wOjima.region, '東京地方');
    assert.equal(wOjima.is_severe_weather, undefined);

    const wIzu = (await getWeather({ area_name: '伊豆大島', language: 'ja' }, { _jmaForecast: mockTokyoForecast })).structuredContent;
    assert.equal(wIzu.status, 'SUCCESS');
    assert.equal(wIzu.region, '伊豆諸島北部');
    assert.equal(wIzu.is_severe_weather, true);
    assert.equal(wIzu.max_temp, 18);

    const wBare = (await getWeather({ area_name: '大島', language: 'ja' }, { _jmaForecast: mockTokyoForecast })).structuredContent;
    assert.equal(wBare.status, 'SUCCESS');
    assert.equal(wBare.region, '伊豆諸島北部');
    assert.ok(wBare.note && wBare.note.includes('大島駅'));
  });

  await test('#139 東京に解決し英名逆引き可能な全駅が resolveJmaArea で 130000 になり海外都市は null', async () => {
    const stations = [...new Set(Object.values(RAILWAY_LINES).flat())];
    let checked = 0;
    const failedStations = [];
    for (const ja of stations) {
      if (resolveJmaArea(ja) !== '130000') continue;
      const en = STATION_DISPLAY_NAMES[ja]?.en;
      if (!en || toJapaneseStationName(en) !== ja) continue;
      checked++;
      if (resolveJmaArea(en) !== '130000') failedStations.push([ja, en]);
    }
    assert.ok(checked >= 600, `checked=${checked}`);
    assert.deepEqual(failedStations, []);
    assert.equal(resolveJmaArea('Ueno'), '130000');
    assert.equal(resolveJmaArea('Ueno Station'), '130000');
    assert.equal(resolveJmaArea('Seoul'), null);
    assert.equal(resolveJmaArea('Shanghai'), null);

    const wUeno = (await getWeather({ area_name: 'Ueno', language: 'en' }, { _jmaForecast: mockTokyoForecast })).structuredContent;
    assert.equal(wUeno.status, 'SUCCESS');
    assert.equal(wUeno.area_code, '130000');
    assert.equal(wUeno.region, '東京地方');
  });

  console.log('-- #127 & #134: search_ferry 寄港順序フィルタ・同一港オフライン判定 --');
  await test('#134 同一港は JMA 通信 0 回で INVALID_INPUT、異港は通信不能時に安全ゲート維持', async () => {
    let calls = 0;
    axios.get = async () => { calls++; throw new Error('network blocked'); };
    jmaBreaker.onSuccess();
    const same = (await searchFerry({ from_port: '竹芝', to_port: '竹芝', language: 'ja' })).structuredContent;
    assert.equal(same.status, 'ERROR');
    assert.equal(same.error_type, 'INVALID_INPUT');
    assert.equal(calls, 0);

    jmaBreaker.setState('OPEN');
    const diff = (await searchFerry({ from_port: '竹芝', to_port: '大島', language: 'ja' })).structuredContent;
    assert.equal(diff.status, 'MARITIME_SAFETY_UNKNOWN');
    jmaBreaker.onSuccess();
  });

  await test('#127 往路と再訪便のみ採用し、逆方向・片港のみの便を除外、0件時は NO_DATA', async () => {
    const mockData = {
      stops: [
        { stop_id: 'S_ASAKUSA', stop_name: '浅草' },
        { stop_id: 'S_HINODE', stop_name: '日の出桟橋' },
        { stop_id: 'S_ODAIBA', stop_name: 'お台場海浜公園' }
      ],
      routes: [{ route_id: 'R1', route_short_name: '隅田川ライン', route_long_name: '浅草〜日の出〜お台場', _source: '東京クルーズ' }],
      trips: [
        { route_id: 'R1', trip_id: 'T_FWD', trip_headsign: '日の出桟橋', _source: '東京クルーズ' },
        { route_id: 'R1', trip_id: 'T_REV', trip_headsign: '浅草', _source: '東京クルーズ' },
        { route_id: 'R1', trip_id: 'T_ONE', trip_headsign: '日の出桟橋', _source: '東京クルーズ' },
        { route_id: 'R1', trip_id: 'T_LOOP', trip_headsign: '循環', _source: '東京クルーズ' }
      ],
      stopTimes: [
        { trip_id: 'T_FWD', stop_id: 'S_ASAKUSA', stop_sequence: '1', arrival_time: '10:00', departure_time: '10:00' },
        { trip_id: 'T_FWD', stop_id: 'S_HINODE', stop_sequence: '2', arrival_time: '10:40', departure_time: '10:45' },
        { trip_id: 'T_REV', stop_id: 'S_HINODE', stop_sequence: '1', arrival_time: '11:00', departure_time: '11:00' },
        { trip_id: 'T_REV', stop_id: 'S_ASAKUSA', stop_sequence: '2', arrival_time: '11:40', departure_time: '11:40' },
        { trip_id: 'T_ONE', stop_id: 'S_ODAIBA', stop_sequence: '1', arrival_time: '12:00', departure_time: '12:00' },
        { trip_id: 'T_ONE', stop_id: 'S_HINODE', stop_sequence: '2', arrival_time: '12:20', departure_time: '12:20' },
        { trip_id: 'T_LOOP', stop_id: 'S_HINODE', stop_sequence: '10', arrival_time: '14:00', departure_time: '14:00' },
        { trip_id: 'T_LOOP', stop_id: 'S_HINODE', stop_sequence: '1', arrival_time: '13:00', departure_time: '13:00' },
        { trip_id: 'T_LOOP', stop_id: 'S_ASAKUSA', stop_sequence: '2', arrival_time: '13:30', departure_time: '13:30' }
      ]
    };
    const safeCtx = {
      _tsunamiSafety: { active: false, available: true },
      _waterWeather: { available: true, isSevereWind: false, isHighWave: false },
      _aiAdvice: '',
      _ferryData: mockData
    };
    const okRes = (await searchFerry({ from_port: '浅草', to_port: '日の出桟橋', language: 'ja' }, safeCtx)).structuredContent;
    assert.equal(okRes.status, 'SUCCESS');
    assert.deepEqual(okRes.routes.flatMap(r => r.trips.map(t => t.trip_id)), ['T_FWD', 'T_LOOP']);

    const noRes = (await searchFerry({ from_port: 'お台場海浜公園', to_port: '浅草', language: 'ja' }, safeCtx)).structuredContent;
    assert.equal(noRes.status, 'NO_DATA');

    const map = new Map([['T1', [{ stop_id: 'A', stop_sequence: '2' }, { stop_id: 'B', stop_sequence: '10' }]]]);
    assert.equal(filterTripsByPortOrder([{ trip_id: 'T1' }], map, 'A', 'B').length, 1);
    assert.equal(filterTripsByPortOrder([{ trip_id: 'T1' }], map, 'B', 'A').length, 0);
  });

  console.log('-- #128: search_flight 空港＋便名併記 --');
  await test('#128 クエリに両条件を含め、別空港便と別空港アクセス経路を返さない', async () => {
    const { q: qArr } = buildOdpFlightQuery({ flight_iata: 'nh4782', arr_iata: 'NRT' }, 'KEY');
    assert.equal(qArr['odpt:flightNumber'], 'NH4782');
    assert.equal(qArr['odpt:arrivalAirport'], 'odpt.Airport:NRT');

    const { q: qDep } = buildOdpFlightQuery({ flight_iata: 'jl123', dep_iata: 'HND' }, 'KEY');
    assert.equal(qDep['odpt:flightNumber'], 'JL123');
    assert.equal(qDep['odpt:departureAirport'], 'odpt.Airport:HND');

    const hndRow = {
      '@type': 'odpt:FlightInformationArrival',
      'odpt:flightNumber': ['NH4782'],
      'odpt:arrivalAirport': 'odpt.Airport:HND',
      'odpt:arrivalAirportTerminal': 'odpt.AirportTerminal:HND.DomesticTerminal2',
      'odpt:airline': 'odpt.Operator:ANA',
      'odpt:scheduledArrivalTime': '14:00'
    };
    assert.equal(filterFlightsByAirport([hndRow], 'NRT', 'arrival').length, 0);

    let capturedParams = null;
    const nrtRes = (await searchFlight(
      { airport: 'NRT', flight_number: 'NH4782', direction: 'arrival', language: 'ja' },
      { _flightsOdp: async (p) => { capturedParams = p; return [hndRow]; } }
    )).structuredContent;
    assert.equal(capturedParams.flight_iata, 'NH4782');
    assert.equal(capturedParams.arr_iata, 'NRT');
    assert.equal(nrtRes.mode, 'graceful_degradation');
    assert.equal(nrtRes.flights, undefined);
    const access = nrtRes.access_routes || (nrtRes.access_route ? [nrtRes.access_route] : []);
    assert.ok(access.length > 0 && access.every(r => r.from.includes('成田')));

    const hndOk = (await searchFlight(
      { airport: 'HND', flight_number: 'NH4782', direction: 'arrival', language: 'ja' },
      { _flightsOdp: async () => [hndRow] }
    )).structuredContent;
    assert.equal(hndOk.status, 'SUCCESS');
    assert.equal(hndOk.flights.length, 1);
    assert.equal(hndOk.flights[0].airport_iata, 'HND');
  });

  console.log('-- #129, #131, #133: get_timetable & 都営GTFS --');
  await test('#133 実在しない日付は通信 0 回で INVALID_INPUT', async () => {
    let calls = 0;
    axios.get = async () => { calls++; return { data: [] }; };
    for (const d of ['2026-02-29', '2026-13-01', '2026-04-31', 'invalid']) {
      const r = (await getTimetable({ station_name: '銀座', railway: '銀座線', date: d, language: 'ja' })).structuredContent;
      assert.equal(r.status, 'ERROR', d);
      assert.equal(r.error_type, 'INVALID_INPUT', d);
    }
    const rCal = (await getTimetable({ station_name: '銀座', calendar: 'Weekday', date: '2026-02-29', language: 'en' })).structuredContent;
    assert.equal(rCal.error_type, 'INVALID_INPUT');
    assert.equal(calls, 0);
  });

  await test('#131 出力路線名・英中名・別名を解決し、支線指定時に本線が混ざらない', () => {
    const all = [
      'odpt.Railway:TokyoMetro.Ginza',
      'odpt.Railway:TokyoMetro.Marunouchi',
      'odpt.Railway:TokyoMetro.MarunouchiBranch',
      'odpt.Railway:YokohamaMunicipal.Blue',
      'odpt.Railway:YokohamaMunicipal.Green',
      'odpt.Railway:Toei.Oedo'
    ];
    assert.deepEqual(matchTimetableRailwayIds('横浜市営地下鉄ブルーライン', all), ['odpt.Railway:YokohamaMunicipal.Blue']);
    assert.deepEqual(matchTimetableRailwayIds('丸ノ内線支線', all), ['odpt.Railway:TokyoMetro.MarunouchiBranch']);
    assert.deepEqual(matchTimetableRailwayIds('MarunouchiBranch', all), ['odpt.Railway:TokyoMetro.MarunouchiBranch']);
    assert.deepEqual(matchTimetableRailwayIds('東京メトロ丸ノ内線', all), ['odpt.Railway:TokyoMetro.Marunouchi']);
    assert.deepEqual(matchTimetableRailwayIds('メトロ銀座線', all), ['odpt.Railway:TokyoMetro.Ginza']);
    assert.deepEqual(matchTimetableRailwayIds('G線', all), ['odpt.Railway:TokyoMetro.Ginza']);
    assert.deepEqual(matchTimetableRailwayIds('东京地铁银座线', all), ['odpt.Railway:TokyoMetro.Ginza']);
    assert.deepEqual(matchTimetableRailwayIds('Tokyo Metro Ginza Line', all), ['odpt.Railway:TokyoMetro.Ginza']);
    assert.deepEqual(matchTimetableRailwayIds('JR山手線', all), []);
  });

  await test('#129 都営GTFS は calendar.txt / calendar_dates.txt で有効便のみ返し、期間外は null', () => {
    const g = parseToeiGtfsRecords({
      stops: [['stop_id', 'stop_name'], ['S1', '都庁前']],
      routes: [['route_id', 'route_long_name'], ['R_OEDO', '都営大江戸線']],
      trips: [
        ['route_id', 'service_id', 'trip_id', 'trip_headsign'],
        ['R_OEDO', 'WD', 'T_WD', '光が丘'],
        ['R_OEDO', 'WE', 'T_WE', '光が丘（土休日）'],
        ['R_OEDO', 'SAT', 'T_SAT', '光が丘（土曜限定）']
      ],
      stopTimes: [
        ['trip_id', 'departure_time', 'stop_id'],
        ['T_WD', '08:00:00', 'S1'],
        ['T_WE', '09:00:00', 'S1'],
        ['T_SAT', '10:00:00', 'S1']
      ],
      calendar: [
        ['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'],
        ['WD', '1', '1', '1', '1', '1', '0', '0', '20261121', '20271231'],
        ['WE', '0', '0', '0', '0', '0', '1', '1', '20261121', '20271231'],
        ['SAT', '0', '0', '0', '0', '0', '1', '0', '20261121', '20271231']
      ],
      calendarDates: [
        ['service_id', 'date', 'exception_type'],
        ['WD', '20261123', '2'],
        ['WE', '20261123', '1']
      ]
    });

    const fri = buildToeiGtfsStationTimetable(g, '都庁前', { date: '2026-12-18' });
    assert.deepEqual(fri.map(x => [x.destination, x.departure_time]), [['光が丘', '08:00']]);

    const sat = buildToeiGtfsStationTimetable(g, '都庁前', { date: '2026-12-19' });
    assert.deepEqual(sat.map(x => x.destination).sort(), ['光が丘（土休日）', '光が丘（土曜限定）']);

    const sun = buildToeiGtfsStationTimetable(g, '都庁前', { date: '2026-12-20' });
    assert.deepEqual(sun.map(x => x.destination), ['光が丘（土休日）']);

    const hol = buildToeiGtfsStationTimetable(g, '都庁前', { date: '2026-11-23' });
    assert.deepEqual(hol.map(x => x.destination), ['光が丘（土休日）']);

    const out = buildToeiGtfsStationTimetable(g, '都庁前', { date: '2025-01-01' });
    assert.equal(out, null);
  });

  console.log('-- #130: get_station_info operator 解決・内蔵グラフ絞り込み --');
  await test('#130 yurikamome / odakyu / 非対応 operator / ブレーカー OPEN 時フォールバック', async () => {
    assert.equal(resolveStationOperator('yurikamome').opId, 'Yurikamome');
    assert.equal(resolveStationOperator('toden').railwayId, 'Toei.Arakawa');
    assert.equal(resolveStationOperator('toei_bus').supported, false);

    let calls = 0;
    axios.get = async () => { calls++; return { data: [] }; };
    for (const op of ['toei_bus', 'tokaikisen', 'nosuchop']) {
      const r = (await getStationInfo({ station_name: '新橋', operator: op, language: 'ja' })).structuredContent;
      assert.equal(r.error_type, 'INVALID_INPUT', op);
    }
    assert.equal(calls, 0);

    let lastParams = null;
    odptBreaker.onSuccess();
    axios.get = async (url, cfg) => {
      lastParams = cfg.params;
      return { data: [{ '@id': 'odpt:Station:Yurikamome.Yurikamome.Shimbashi', 'dc:title': '新橋', 'odpt:stationCode': 'U01' }] };
    };
    const rYuri = (await getStationInfo({ station_name: '新橋', operator: 'yurikamome', language: 'ja' })).structuredContent;
    assert.equal(lastParams['odpt:operator'], 'odpt.Operator:Yurikamome');
    assert.equal(rYuri.status, 'SUCCESS');
    assert.equal(rYuri.results.length, 1);

    axios.get = async (url, cfg) => { lastParams = cfg.params; return { data: [] }; };
    const rOdaShim = (await getStationInfo({ station_name: '新橋', operator: 'odakyu', language: 'ja' })).structuredContent;
    assert.equal(rOdaShim.status, 'ERROR');
    assert.equal(rOdaShim.error_type, 'STATION_NOT_FOUND');

    const rOdaShinjuku = (await getStationInfo({ station_name: '新宿', operator: 'odakyu', language: 'ja' })).structuredContent;
    assert.equal(rOdaShinjuku.status, 'SUCCESS');
    assert.equal(rOdaShinjuku.source, 'internal_graph_fallback');
    assert.ok(rOdaShinjuku.results.every(x => x.line.startsWith('小田急')));

    odptBreaker.setState('OPEN');
    const rOpenYuri = (await getStationInfo({ station_name: '新橋', operator: 'yurikamome', language: 'ja' })).structuredContent;
    assert.equal(rOpenYuri.status, 'SUCCESS');
    assert.deepEqual(rOpenYuri.results.map(x => x.line), ['ゆりかもめ']);

    const rOpenOda = (await getStationInfo({ station_name: '新橋', operator: 'odakyu', language: 'ja' })).structuredContent;
    assert.equal(rOpenOda.error_type, 'CIRCUIT_BREAKER_OPEN');
    odptBreaker.onSuccess();
  });

  console.log('-- #132: search_fare HALF-OPEN 復旧 --');
  await test('#132 HALF-OPEN 成功・キャッシュ命中解放・通信失敗・同時2件目拒否', async () => {
    const makeExpiredOpen = () => {
      odptBreaker.onSuccess();
      odptBreaker.setState('OPEN');
      odptBreaker.lastStateChanged = Date.now() - odptBreaker.cooldownPeriod - 1000;
    };

    cache._store.clear();
    let fareReqs = 0;
    axios.get = async (url, cfg) => {
      fareReqs++;
      if (url.includes('odpt:Station')) {
        const title = cfg.params['dc:title'];
        return { data: [{ 'owl:sameAs': `odpt.Station:TokyoMetro.Ginza.${title}`, 'odpt:operator': 'odpt.Operator:TokyoMetro', 'dc:title': title }] };
      }
      return { data: [{ 'odpt:operator': 'odpt.Operator:TokyoMetro', 'odpt:fromStation': 'odpt.Station:TokyoMetro.Ginza.京橋', 'odpt:toStation': 'odpt.Station:TokyoMetro.Ginza.銀座', 'odpt:ticketFare': 180, 'odpt:icCardFare': 178 }] };
    };

    makeExpiredOpen();
    const f1 = (await searchFare({ from: '京橋', to: '銀座', language: 'ja' })).structuredContent;
    assert.equal(f1.status, 'SUCCESS');
    assert.equal(f1.fare.ticket, 180);
    assert.ok(fareReqs >= 3);
    assert.equal(odptBreaker.state, 'CLOSED');
    assert.equal(odptBreaker.halfOpenProbeInFlight, false);

    // キャッシュ命中時でも確認中フラグを残さない
    fareReqs = 0;
    makeExpiredOpen();
    const fCached = (await searchFare({ from: '京橋', to: '銀座', language: 'ja' })).structuredContent;
    assert.equal(fCached.status, 'SUCCESS');
    assert.equal(fareReqs, 0);
    assert.equal(odptBreaker.state, 'HALF-OPEN');
    assert.equal(odptBreaker.halfOpenProbeInFlight, false);

    // 通信失敗時は NO_DATA ではなく ERROR で再 OPEN
    cache._store.clear();
    axios.get = async () => { const e = new Error('connect ETIMEDOUT'); e.code = 'ECONNABORTED'; throw e; };
    makeExpiredOpen();
    const fFail1 = (await searchFare({ from: '京橋', to: '銀座', language: 'ja' })).structuredContent;
    assert.equal(fFail1.status, 'ERROR');
    assert.equal(odptBreaker.state, 'OPEN');
    assert.equal(odptBreaker.halfOpenProbeInFlight, false);

    const fFail2 = (await searchFare({ from: '京橋', to: '銀座', language: 'ja' })).structuredContent;
    assert.equal(fFail2.error_type, 'CIRCUIT_BREAKER_OPEN');

    // 探査進行中の同時 2 件目は CIRCUIT_BREAKER_OPEN
    cache._store.clear();
    let releaseFirst;
    const gate = new Promise(r => { releaseFirst = r; });
    let idx = 0;
    axios.get = async (url, cfg) => {
      idx++;
      if (idx === 1) await gate;
      if (url.includes('odpt:Station')) {
        const title = cfg.params['dc:title'];
        return { data: [{ 'owl:sameAs': `odpt.Station:TokyoMetro.Ginza.${title}`, 'odpt:operator': 'odpt.Operator:TokyoMetro', 'dc:title': title }] };
      }
      return { data: [{ 'odpt:operator': 'odpt.Operator:TokyoMetro', 'odpt:fromStation': 'odpt.Station:TokyoMetro.Ginza.京橋', 'odpt:toStation': 'odpt.Station:TokyoMetro.Ginza.銀座', 'odpt:ticketFare': 180, 'odpt:icCardFare': 178 }] };
    };
    makeExpiredOpen();
    const p1 = searchFare({ from: '京橋', to: '銀座', language: 'ja' });
    const p2 = searchFare({ from: '京橋', to: '銀座', language: 'ja' });
    assert.equal((await p2).structuredContent.error_type, 'CIRCUIT_BREAKER_OPEN');
    releaseFirst();
    assert.equal((await p1).structuredContent.status, 'SUCCESS');
    assert.equal(odptBreaker.state, 'CLOSED');
  });
} finally {
  axios.get = origAxiosGet;
  odptBreaker.onSuccess();
  jmaBreaker.onSuccess();
  cache._store.clear();
}

console.log('');
if (failed === 0) {
  console.log(`✅ v2.58.39 回帰テスト: ${passed}/${passed} PASS`);
  process.exit(0);
} else {
  console.error(`❌ v2.58.39 回帰テスト: ${failed} 件の失敗（成功 ${passed}）`);
  process.exit(1);
}
