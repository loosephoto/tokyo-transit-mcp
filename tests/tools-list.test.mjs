// MCP tools/list 応答の決定的な自動テスト（#109 受け入れ条件5）
// 全ツールの列挙・annotations の存在・4項目すべての boolean を検証する。
// 実行: node tests/tools-list.test.mjs
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { server } from '../src/index.mjs';

// 期待する全15ツール（#103 で列挙、#121 で find_nearby_stops、2027-01 で find_nearby_shelters を追加）
const EXPECTED_TOOLS = [
  'search_route',
  'get_station_info',
  'get_weather',
  'list_ferry_ports',
  'search_ferry',
  'list_transit_operators',
  'list_community_buses',
  'get_operator_routes',
  'search_flight',
  'search_fare',
  'get_timetable',
  'search_bus',
  'get_running_status',
  'find_nearby_stops',
  'find_nearby_shelters',
];

const ANNOTATION_KEYS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'];

let failures = 0;
const fail = (msg) => { failures++; console.error(`  ✗ ${msg}`); };
const ok = (msg) => console.log(`  ✓ ${msg}`);

async function main() {
  console.log('=== MCP tools/list 検証テスト ===');

  const client = new Client({ name: 'tools-list-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  // 🔴 #104: capabilities.logging が宣言されているか（sendLoggingMessage で通知可能）
  // McpServer は内部の低レベル Server（server.server）の getCapabilities() で capabilities を公開する
  const innerServer = server.server || server;
  const caps = innerServer.getCapabilities ? innerServer.getCapabilities() : null;
  const loggingDeclared = !!(caps && caps.logging);
  if (loggingDeclared) {
    ok('capabilities.logging が宣言されている');
  } else {
    fail('capabilities.logging が宣言されていない');
  }

  const { tools } = await client.listTools();
  console.log(`listTools() が返したツール数: ${tools.length}`);

  // 1) 全14ツールが列挙される
  const listedNames = tools.map(t => t.name);
  const missing = EXPECTED_TOOLS.filter(n => !listedNames.includes(n));
  const extra = listedNames.filter(n => !EXPECTED_TOOLS.includes(n));
  if (missing.length === 0 && extra.length === 0) {
    ok(`全${EXPECTED_TOOLS.length}ツールが列挙されている（重複・欠落なし）`);
  } else {
    if (missing.length) fail(`列挙されていないツール: ${missing.join(', ')}`);
    if (extra.length) fail(`想定外のツール: ${extra.join(', ')}`);
  }

  // 2) 各ツールに annotations が存在し、4項目すべて boolean
  let annotationsPresent = 0;
  for (const tool of tools) {
    const ann = tool.annotations;
    if (!ann || typeof ann !== 'object') {
      fail(`${tool.name}: annotations が存在しない`);
      continue;
    }
    let valid = true;
    for (const key of ANNOTATION_KEYS) {
      const v = ann[key];
      if (typeof v !== 'boolean') {
        fail(`${tool.name}.annotations.${key} が boolean でない: ${JSON.stringify(v)}`);
        valid = false;
      }
    }
    if (valid) annotationsPresent++;
  }
  if (annotationsPresent === EXPECTED_TOOLS.length) {
    ok(`全${annotationsPresent}ツールに annotations が存在し、4項目すべて boolean`);
  } else {
    fail(`annotations 正常: ${annotationsPresent}/${EXPECTED_TOOLS.length}`);
  }

  // 3) 読み取り専用ツールの期待値: readOnlyHint=true / destructiveHint=false / idempotentHint=true
  //    openWorldHint は外部 API を参照するツールで true、端末内の静的データのみのツールで false
  //    （v2.58.42: list_transit_operators / list_community_buses は静的一覧なので false）。
  const STATIC_ONLY_TOOLS = new Set(['list_transit_operators', 'list_community_buses', 'find_nearby_shelters']);
  let readonlyOk = 0;
  for (const tool of tools) {
    const a = tool.annotations || {};
    const expected = {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: !STATIC_ONLY_TOOLS.has(tool.name),
    };
    const actual = {
      readOnlyHint: a.readOnlyHint,
      destructiveHint: a.destructiveHint,
      idempotentHint: a.idempotentHint,
      openWorldHint: a.openWorldHint,
    };
    if (JSON.stringify(actual) === JSON.stringify(expected)) {
      readonlyOk++;
    } else {
      fail(`${tool.name}: annotations 期待値と不一致 ${JSON.stringify(actual)}`);
    }
  }
  if (readonlyOk === EXPECTED_TOOLS.length) {
    ok(`全${readonlyOk}ツールの annotations が期待値と一致（静的2ツールのみ openWorldHint=false）`);
  } else {
    fail(`annotations 期待値一致: ${readonlyOk}/${EXPECTED_TOOLS.length}`);
  }

  // 4) 各ツールに inputSchema が存在し、name が非空
  let schemaOk = 0;
  for (const tool of tools) {
    if (tool.name && tool.inputSchema && typeof tool.inputSchema === 'object' && tool.inputSchema.type === 'object') {
      schemaOk++;
    } else {
      fail(`${tool.name || '(name無し)'}: inputSchema が不正`);
    }
  }
  ok(`全${schemaOk}ツールに有効な inputSchema（type=object）`);

  // 5) #102/#106: zod スキーマの制約が tools/list に反映されているか
  //    （McpServer + registerTool 移行後のスキーマネイティブ化検証）
  const byName = {};
  for (const t of tools) byName[t.name] = t.inputSchema;

  // additionalProperties: false が全ツールで付与されている
  const allNoExtra = tools.every(t => t.inputSchema.additionalProperties === false);
  if (allNoExtra) ok('全ツールの inputSchema に additionalProperties: false');
  else fail('一部ツールに additionalProperties: false がない');

  // #144: search_route は駅名(from/to)または座標(from_location/to_location)のどちらでも検索可能
  const sr = byName['search_route'];
  const srProps = sr && sr.properties || {};
  const srCoordOk = srProps.from_location?.properties?.lat?.minimum === -90
    && srProps.from_location?.properties?.lon?.maximum === 180
    && srProps.to_location?.properties?.lat?.minimum === -90
    && srProps.to_location?.properties?.lon?.maximum === 180
    && !!srProps.to_name;
  if (srCoordOk && srProps.from && srProps.to) ok('search_route が from/to および from_location/to_location/to_name に対応');
  else fail(`search_route のスキーマが不正: ${JSON.stringify(Object.keys(srProps))}`);

  // search_flight は全引数 optional → required が undefined/空
  const sf = byName['search_flight'];
  if (!sf.required || sf.required.length === 0) ok('search_flight は全引数 optional（required なし）');
  else fail(`search_flight の required が不正: ${JSON.stringify(sf.required)}`);

  // flight_date の日付パターン
  const fdPattern = sf.properties && sf.properties.flight_date && sf.properties.flight_date.pattern;
  if (fdPattern === '^\\d{4}-\\d{2}-\\d{2}$' || (fdPattern && /^\\d{4}/.test(fdPattern))) {
    ok('search_flight.flight_date に日付パターンが付与');
  } else {
    fail(`search_flight.flight_date のパターンが不正: ${JSON.stringify(fdPattern)}`);
  }

  // user_location.lat/lon の範囲制約
  const ul = byName['search_route'].properties && byName['search_route'].properties.user_location;
  const latMinOk = ul && ul.properties && ul.properties.lat && ul.properties.lat.minimum === -90;
  const lonMaxOk = ul && ul.properties && ul.properties.lon && ul.properties.lon.maximum === 180;
  if (latMinOk && lonMaxOk) ok('search_route.user_location に lat/lon 範囲制約が付与');
  else fail(`search_route.user_location の範囲制約が不正: ${JSON.stringify(ul)}`);

  // find_nearby_stops (#121): lat/lon が必須・範囲制約付き、type が enum
  const fns = byName['find_nearby_stops'];
  const fnsReqOk = Array.isArray(fns.required) && fns.required.includes('lat') && fns.required.includes('lon');
  if (fnsReqOk) ok('find_nearby_stops の required に lat/lon が付与');
  else fail(`find_nearby_stops の required が不正: ${JSON.stringify(fns.required)}`);
  const fnsLatOk = fns.properties && fns.properties.lat && fns.properties.lat.minimum === -90
    && fns.properties.lon && fns.properties.lon.maximum === 180;
  if (fnsLatOk) ok('find_nearby_stops に lat/lon の範囲制約が付与');
  else fail(`find_nearby_stops の lat/lon 範囲制約が不正: ${JSON.stringify(fns.properties)}`);
  const fnsTypeEnum = fns.properties && fns.properties.type && fns.properties.type.enum
    && JSON.stringify(fns.properties.type.enum) === JSON.stringify(['station', 'busstop', 'bike', 'ferry', 'all']);
  if (fnsTypeEnum) ok('find_nearby_stops.type が enum（station/busstop/bike/ferry/all）');
  else fail(`find_nearby_stops.type の enum が不正: ${JSON.stringify(fns.properties && fns.properties.type)}`);

  // find_nearby_shelters: lat/lon 範囲制約・hazard_type / shelter_type enum
  const fnsh = byName['find_nearby_shelters'];
  const fnshLatOk = fnsh.properties?.lat?.minimum === -90 && fnsh.properties?.lon?.maximum === 180;
  const fnshHazardOk = Array.isArray(fnsh.properties?.hazard_type?.enum)
    && fnsh.properties.hazard_type.enum.includes('earthquake')
    && fnsh.properties.hazard_type.enum.includes('volcanic')
    && fnsh.properties.hazard_type.enum.includes('all');
  const fnshShelterTypeOk = JSON.stringify(fnsh.properties?.shelter_type?.enum) === JSON.stringify(['emergency', 'designated', 'both']);
  if (fnshLatOk && fnshHazardOk && fnshShelterTypeOk) ok('find_nearby_shelters の inputSchema（lat/lon・hazard_type・shelter_type）が正常');
  else fail(`find_nearby_shelters の inputSchema が不正: ${JSON.stringify(fnsh.properties)}`);

  // 5) 版表記の同期: package.json / package-lock.json / src/index.mjs の serverInfo
  //    版上げのたびに lock だけ取り残される事故を止める。
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const serverInfo = typeof client.getServerVersion === 'function' ? client.getServerVersion() : null;
  const serverVersion = serverInfo && serverInfo.version;
  const lockEntry = lock.packages && lock.packages[''] ? lock.packages[''].version : undefined;
  const versions = { package_json: pkg.version, package_lock_root: lock.version, package_lock_entry: lockEntry, server_info: serverVersion };
  const uniq = new Set([pkg.version, lock.version, lockEntry, serverVersion]);
  if (uniq.size === 1 && /^\d+\.\d+\.\d+$/.test(pkg.version)) {
    ok(`版表記が同期している（${pkg.version}）`);
  } else {
    fail(`版表記が不一致: ${JSON.stringify(versions)}`);
  }

  await client.close();
  await server.close();

  console.log('');
  if (failures === 0) {
    console.log('✅ tools/list 検証テスト: すべて成功');
    process.exit(0);
  } else {
    console.log(`❌ tools/list 検証テスト: ${failures} 件の失敗`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error('テスト実行中に例外:', e);
  process.exit(1);
});
