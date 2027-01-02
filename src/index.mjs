#!/usr/bin/env node
/**
 * Tokyo Transit MCP Server v2.70.3 (Production Ready)
 * 公共交通オープンデータセンター（ODPT） API および 気象庁 JMA API を利用した東京乗り換えMCP
 *
 * モジュール構成（v2.39.0 モノリス分割・依存方向: handlers → advice/data/lib → config）:
 *   index.mjs           サーバー起動・ツール登録・エクスポート再公開（本ファイル）
 *   config.mjs          共有状態（envConfig / cache / CircuitBreaker / API定数）
 *   data/               路線・駅・バス・フェリー・ランドマーク・多言語辞書データ
 *   lib/                純関数ユーティリティ（lang / csv / geo / time / common）
 *   advice/             留意メモ・天気・地震安全・GSI避難場所
 *   handlers/           各ツール実装（search-route / bus / ferry / fare / timetable / flight / station-info）
 */


// config.mjs は副作用（console.log の MCP stdio 保護）を持つため最初に import する
import './config.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { OPERATOR_MAP, NON_RAIL_OPERATORS } from './data/misc.mjs';
import { WALK_TRANSFERS, AMBIGUOUS_STATION_NAMES } from './data/railway-lines.mjs';
import { jsonResponse, buildErrorResponse } from './lib/common.mjs';
import { detectLanguage, resolveLang, translateTrainInfoDetail, translateWeather } from './lib/lang.mjs';
import { parseCsvLine } from './lib/csv.mjs';
import { validateFlightDate, gtfsFetchDates } from './lib/time.mjs';
import { parseTestMode, detectFailureType, buildTestAdvice } from './advice/transit-advice.mjs';
import { getWeather } from './advice/weather.mjs';
import { searchRoute, computeRoutes, findShortestPath, resolveStation, STATION_TO_LINES } from './handlers/search-route.mjs';
import { searchFerry, listFerryPorts } from './handlers/ferry.mjs';
import { searchBus } from './handlers/bus.mjs';
import { findNearbyStops } from './handlers/nearby.mjs';
import { findNearbyShelters, VALID_HAZARD_TYPES, VALID_SHELTER_TYPES } from './handlers/shelters.mjs';
import { searchFlight, calculateFlightDelayMinutes, normalizeAirportIata } from './handlers/flight.mjs';
import { getStationInfo, listCommunityBuses, listTransitOperators, getOperatorRoutes } from './handlers/station-info.mjs';
import { getRunningStatus } from './handlers/running-status.mjs';
import { searchFare } from './handlers/fare.mjs';
import { getTimetable } from './handlers/timetable.mjs';

// #102: 低レベル Server + 手動ハンドラ から McpServer + registerTool へ移行。
// 各ツールは registerTool で登録し、ListTools / CallTool の手動ハンドラと switch を廃止した。
// SDK が zod スキーマから tools/list の JSON Schema を自動生成する（additionalProperties:false 等も自動付与）。
const server = new McpServer(
  { name: 'tokyo-transit-mcp', version: '2.70.3' },
  { capabilities: { tools: {}, logging: {} } }
);

// ==========================================
// 📋 ツール一覧
// ==========================================
// 🔴 #103/#109: 全ツールに annotations を付与する。
// このサーバーの全ツールは検索・取得系（読み取り専用・副作用なし・外部データ参照）なので
// readOnlyHint/destructiveHint/idempotentHint/openWorldHint = true/false/true/true で統一する。
// ツール定義に annotations が明示されていればそれを尊重し、未設定のものだけデフォルトを注入する。
// 🔴 v2.58.12: outputSchema（MCP 2025-06-18）。従来は 13/13 ツールで未定義で、クライアントが
//   structuredContent を検証できなかった。レスポンス形状はツールごとに多様なため、
//   共通キー（status 必須）だけを宣言し、残りは additionalProperties で許容する。
//   エラー応答も status: 'ERROR' を持つので、この 1 スキーマで全ツールを覆える。
// SDK 1.30 は outputSchema を Zod（または生の shape）で要求する。passthrough にして
// JSON Schema 側を additionalProperties: true にし、ツールごとに異なる structuredContent を許容する。
const TOOL_OUTPUT_SCHEMA = z.object({
  status: z.string().describe('SUCCESS / NO_DATA / ERROR など'),
  detected_language: z.string().optional().describe('ja / en / zh'),
  message: z.string().optional()
}).passthrough();

// #102/#106: DEFAULT_TOOL_ANNOTATIONS を全ツールに適用（readOnly 系・副作用なし・外部データ参照）。
const DEFAULT_TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true
};
// v2.58.42: 端末内の静的データだけを返すツール（外部 API を参照しない）は openWorldHint: false。
const STATIC_TOOL_ANNOTATIONS = {
  ...DEFAULT_TOOL_ANNOTATIONS,
  openWorldHint: false
};

// ツール呼び出しの開始・完了・失敗を logging 通知するヘルパー（#104）
const log = (level, message) => {
  server.sendLoggingMessage({ level, logger: 'tokyo-transit-mcp', data: message }).catch(() => {});
};

// 最上位エラー（未知ツール・未捕捉例外）の言語を解決する（#95）
// 自然文フィールドを優先し、operator キーや IATA 3文字コードの ASCII による誤英語化を防ぐ。
function resolveErrLang(args) {
  const rl = resolveLang(args);
  if (rl) return rl;
  const naturalCandidates = [
    args?.from, args?.to, args?.area_name, args?.from_port, args?.to_port,
    args?.station_name, args?.busstop_name, args?.destination, args?.railway,
    args?.operator_name, args?.port, args?.landmark, args?.municipality, args?.location,
    (args?.airport && !/^[A-Za-z]{3}$/.test(String(args.airport).trim()) ? args.airport : null)
  ];
  let sawAny = false;
  for (const c of naturalCandidates) {
    if (c) {
      sawAny = true;
      const d = detectLanguage(c);
      if (d !== 'ja') return d;
    }
  }
  if (sawAny) return 'ja';
  const fallbackCandidates = [args?.airport, args?.operator];
  for (const c of fallbackCandidates) {
    if (c && !/^[a-z0-9_-]+$/i.test(String(c).trim())) {
      const d = detectLanguage(c);
      if (d !== 'ja') return d;
    }
  }
  return 'ja';
}

// 各ツールのハンドラを呼び、logging 通知・進捗通知・キャンセル・isError の付与を行う共通ラッパー（#101/#104）
// 🔴 v2.58.14: MCP の progress 通知とキャンセルに対応した。
//   従来は 429 退避で 20 秒近くブロックしても進捗が出ず、クライアントから中断する手段も無かった。
async function runTool(name, args, handler, extra) {
  log('debug', `tool called: ${name}`);
  const progressToken = extra?._meta?.progressToken;
  const signal = extra?.signal;
  const notify = async (progress, total, message) => {
    if (progressToken === undefined || progressToken === null || typeof extra?.sendNotification !== 'function') return;
    try {
      await extra.sendNotification({
        method: 'notifications/progress',
        params: { progressToken, progress, total, message }
      });
    } catch { /* クライアントが未対応でも本処理は続行する */ }
  };
  let finished = false;
  let ticker;
  let onAbort;
  try {
    await notify(0, 100, `${name}: started`);
    // 🔴 v2.58.16: キャンセルを HTTP まで貫通させるため、handler に signal を渡す
    const work = Promise.resolve().then(() => handler(args, { signal }));
    // 完了まで 5 秒間隔で「まだ動いている」ことを知らせる（長時間ツールの体感対策）
    ticker = setInterval(() => {
      if (!finished) void notify(50, 100, `${name}: in progress`);
    }, 5000);
    let result;
    if (signal && typeof signal.addEventListener === 'function') {
      const aborted = new Promise((resolve) => {
        onAbort = () => resolve(SYMBOL_CANCELLED);
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
      // 中断後に handler が reject しても未処理の rejection にしない
      work.catch(() => {});
      result = await Promise.race([work, aborted]);
      finished = true;
      if (result === SYMBOL_CANCELLED) {
        log('info', `tool cancelled: ${name}`);
        // 一部のクライアントはキャンセルされた要求の応答を捨てるため、進捗としても知らせる。
        await notify(100, 100, `${name}: cancelled`);
        return jsonResponse({
          status: 'CANCELLED',
          cancelled: true,
          message: cancelledMessage(resolveErrLang(args))
        }, { isError: true });
      }
    } else {
      result = await work;
      finished = true;
    }
    const isErr = !!(result && result.isError);
    await notify(100, 100, `${name}: finished`);
    log('info', `tool finished: ${name} ${isErr ? '(error)' : '(ok)'}`);
    return result;
  } catch (error) {
    log('error', `tool failed: ${name}: ${error.message || String(error)}`);
    return jsonResponse(buildErrorResponse('UNKNOWN_ERROR', error.message || String(error), { userLang: resolveErrLang(args) }));
  } finally {
    // 🔴 v2.58.40: 進捗タイマーと abort リスナーは成功・失敗・中断の全経路で解放する。
    //   従来は clearInterval / removeEventListener を try 内に置いていたため、ハンドラ例外時に
    //   5 秒間隔のタイマーが残留し progress 通知を送り続けていた（実測）。
    finished = true;
    clearInterval(ticker);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

// キャンセル応答の文言（3 言語）
const SYMBOL_CANCELLED = Symbol('cancelled');
function cancelledMessage(lang) {
  return lang === 'en' ? 'The request was cancelled by the client.'
    : lang === 'zh' ? '请求已被客户端取消。'
      : 'リクエストはクライアントにより中断されました。';
}

// ==========================================
// 📋 ツール登録（McpServer + registerTool）
// ==========================================

// search_route
server.registerTool('search_route', {
  title: 'Search Route',
  description: '乗り換えルート検索 - 出発駅/出発座標（from または from_location）から到着駅/到着座標（to または to_location）までのルートを検索。座標指定時は候補駅を評価し、徒歩込み総時間順（出発徒歩＋乗車＋到着徒歩）で比較して返す。日本語・英語・中国語自動識別、天候/高温/運休を検出し、LLM向けの留意（ai_transit_advice）を返す。language（ja/en/zh）を指定すると応答言語を強制（ユーザーのクエリ言語に合わせて指定推奨）。荒天・降雪・凍結時を除き、到着地点周辺のレンタサイクル案内を表示。user_location / from_location 指定時は出発駅までの徒歩経路リンクと、運転見合わせ時の代替シェアサイクル案内を現在地基準で表示。\n\n【出力指示/OUTPUT RULE】ツールの content には「表示済みの完成テキスト」が既に日本語・英語・中国語のどれかで含まれている。この content をそのままユーザーへ提示すること。要約・再構成・言い換え・省略・見出しの書き換えを一切しないこと。特に運転見合わせ・特別警報・緊急避難・振替輸送・シェアサイクル代替（emergency_alert / cycling_alternative / bus_transfer_alternative / suspended_lines）など運行障害時の安全情報は、原文のまま必ずすべて表示すること。\n\n【留意の扱い/NOTE HANDLING】`【留意】`（英語は [Note]）で始まる行と ai_transit_advice フィールドは、利用者向けの完成文ではなく、回答を組むための留意メモである。そのまま貼り付けず、内容を踏まえて自分の言葉で回答に織り込むこと。安全・危険・避難・振替輸送・代替手段に関する指示は省略しない。追加の説明は content の後に補足として付け加えてもよい。',
  inputSchema: z.object({
    from: z.string().optional().describe('出発駅名（from_location 未指定時は必須）'),
    to: z.string().optional().describe('到着駅名（to_location 未指定時は必須）'),
    from_location: z.object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      accuracy_m: z.number().min(0).optional().describe('測位精度（メートル・任意）'),
      observed_at: z.string().optional().describe('取得時刻（ISO 8601・任意）')
    }).optional().describe('出発地の緯度経度。from 未指定時は最寄り駅候補を自動選定して総時間比較を行う（user_location の一般化）。'),
    to_location: z.object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180)
    }).optional().describe('目的地の緯度経度（店や施設など）。to 未指定時は到着駅候補を最大3駅評価し、徒歩込み総時間順に比較する。'),
    to_name: z.string().optional().describe('目的地名の表示用ラベル（to_location 指定時に使用、例: 店名・施設名）'),
    language: z.enum(['ja', 'en', 'zh']).optional().describe('応答言語の強制指定（省略時は駅名から自動判定）。ユーザーが英語で質問した場合は en、中国語なら zh を指定すると確実にその言語で応答。'),
    user_location: z.object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      accuracy_m: z.number().min(0).optional().describe('測位精度（メートル・任意）'),
      observed_at: z.string().optional().describe('取得時刻（ISO 8601・任意）')
    }).optional().describe('ユーザーの現在位置（緯度経度）。出発駅への徒歩経路リンクおよび運転見合わせ時のシェアサイクル案内を現在地基準で表示する場合に指定。例: {"lat": 35.681, "lon": 139.767}')
  }).strict(),
  annotations: DEFAULT_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('search_route', args, searchRoute, extra));

// get_station_info
server.registerTool('get_station_info', {
  title: 'Get Station Info',
  description: '駅情報取得 - 駅の基本情報をODPT APIから取得。language（ja/en/zh）指定で応答言語を強制可能。',
  inputSchema: z.object({
    station_name: z.string().describe('駅名'),
    // 🔴 v2.58.10: OPERATOR_MAP（鉄道23）だけを enum にしていたため、list_transit_operators が
    //   返す非鉄道28キー（yurikamome / toden / 各バス / フェリー2社）が zod で弾かれていた。
    //   同じ語彙を両ツールで共有する。
    operator: z.enum([...new Set([...Object.keys(OPERATOR_MAP), ...Object.keys(NON_RAIL_OPERATORS)])]).optional().describe('事業者キー（list_transit_operators が返す key）'),
    language: z.enum(['ja', 'en', 'zh']).optional().describe('応答言語の強制指定（省略時は駅名から自動判定）')
  }).strict(),
  annotations: DEFAULT_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('get_station_info', args, getStationInfo, extra));

// get_weather
server.registerTool('get_weather', {
  title: 'Get Weather',
  description: '天気情報取得 - 気象庁APIから天気・気温を取得。area_name または user_location（現在地の緯度経度）で指定可能。高温時は熱中症の留意を返す。ai_transit_advice はLLM向けの留意メモ（ja/zh は `【留意】`、en は `[Note]` で始まる）で、そのまま貼らず回答に織り込む。language（ja/en/zh）指定で応答言語を強制可能。',
  inputSchema: z.object({
    area_name: z.string().optional().describe('地域名（例: 東京, 横浜）。user_location 未指定時は必須。'),
    user_location: z.object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      accuracy_m: z.number().min(0).optional().describe('測位精度（メートル・任意）'),
      observed_at: z.string().optional().describe('取得時刻（ISO 8601・任意）')
    }).optional().describe('ユーザーの現在位置（緯度経度）。area_name 未指定時に予報区・最寄り自治体を自動解決。'),
    language: z.enum(['ja', 'en', 'zh']).optional().describe('応答言語の強制指定（省略時は地域名から自動判定）')
  }).strict(),
  annotations: DEFAULT_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('get_weather', args, getWeather, extra));

// list_ferry_ports
server.registerTool('list_ferry_ports', {
  title: 'List Ferry Ports',
  description: 'フェリー／水上バス港一覧 - 東海汽船（伊豆諸島航路）と東京クルーズ（水上バス）の全港を表示。',
  inputSchema: z.object({
    language: z.enum(['ja', 'en', 'zh']).optional()
  }).strict(),
  annotations: DEFAULT_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('list_ferry_ports', args, listFerryPorts, extra));

// search_ferry
server.registerTool('search_ferry', {
  title: 'Search Ferry',
  description: 'フェリー／水上バス航路検索 - 港間の航路と時刻表を検索。language（ja/en/zh）指定で応答言語を強制可能。',
  inputSchema: z.object({
    from_port: z.string().describe('出発港'),
    to_port: z.string().describe('到着港'),
    language: z.enum(['ja', 'en', 'zh']).optional().describe('応答言語の強制指定（省略時は港名から自動判定）')
  }).strict(),
  annotations: DEFAULT_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('search_ferry', args, searchFerry, extra));

// list_transit_operators
server.registerTool('list_transit_operators', {
  title: 'List Transit Operators',
  description: '交通事業者一覧 - 鉄道・AGT・モノレール・路面電車・バス・フェリーの全事業者を種別フィルター付きで表示。',
  inputSchema: z.object({
    language: z.enum(['ja', 'en', 'zh']).optional(),
    // 🔴 v2.58.10: bus / ferry が無く、実装が返す 50 事業者のうち 18 社（bus 16 + ferry 2）に
    //   どのフィルタ値でも到達できなかった（実測: enum 5 値で拾えるのは 32 件）。
    type_filter: z.enum(['rail', 'agt', 'monorail', 'tram', 'bus', 'ferry', 'all']).optional()
  }).strict(),
  annotations: STATIC_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('list_transit_operators', args, listTransitOperators, extra));

// list_community_buses
server.registerTool('list_community_buses', {
  title: 'List Community Buses',
  description: '🚌 東京都コミュニティバス一覧 - 東京バス協会（tokyobus.or.jp）掲載の41自治体コミュニティバス（ちぃばす・ハチ公バス・ムーバス等）を自治体別に表示。時刻表・路線は各自治体公式サイトへのリンクで案内。',
  inputSchema: z.object({
    language: z.enum(['ja', 'en', 'zh']).optional()
  }).strict(),
  annotations: STATIC_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('list_community_buses', args, listCommunityBuses, extra));

// get_operator_routes
server.registerTool('get_operator_routes', {
  title: 'Get Operator Routes',
  description: '事業者別路線一覧 - 指定事業者の全路線と駅を表示（例: tokyometro, jreast, mir, twr, yurikamome, toden）。',
  inputSchema: z.object({
    operator_name: z.string().describe('事業者キー'),
    language: z.enum(['ja', 'en', 'zh']).optional()
  }).strict(),
  annotations: DEFAULT_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('get_operator_routes', args, getOperatorRoutes, extra));

// search_flight
server.registerTool('search_flight', {
  title: 'Search Flight',
  description: '✈️ 空港フライト時刻・到着時刻表示 - 羽田/成田等の空港または便名で到着/出発フライトを検索。destination 指定で到着ターミナル→目的地のアクセス経路を自動提案。language（ja/en/zh）指定で応答言語を強制可能。',
  inputSchema: z.object({
    airport: z.string().optional().describe('空港名またはIATAコード（例: 羽田空港, 成田空港, HND, NRT）'),
    flight_number: z.string().optional().describe('便名（例: NH001, JL000）'),
    direction: z.enum(['arrival', 'departure']).optional().describe('到着(arrival)または出発(departure)。省略時は到着。'),
    flight_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('フライト日付 YYYY-MM-DD（省略時は当日）。ODPT は当日分のみで、別日は AviationStack が必要'),
    airline: z.string().optional().describe('航空会社IATAコード（例: NH, JL）。ODPT リアルタイムは ANA(NH)・JAL(JL) のみ'),
    destination: z.string().optional().describe('到着時の連携先（例: 東京駅）。指定すると到着ターミナル→目的地のアクセス経路を提案。'),
    language: z.enum(['ja', 'en', 'zh']).optional().describe('応答言語の強制指定（省略時は空港名/便名から自動判定）')
  }).strict(),
  annotations: DEFAULT_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('search_flight', args, searchFlight, extra));

// search_fare
server.registerTool('search_fare', {
  title: 'Search Fare',
  description: '🚃 運賃検索 - 2駅間の運賃をODPTデータから検索します（東京メトロ・都営・横浜市営・TX・りんかい・ゆりかもめ・多摩モノレール対応）。ODPT事業者間の乗り継ぎは合算＋乗継割引（メトロ・都営70円引）を返し、JR・私鉄等の対象外路線は status: NO_DATA としつつ公表距離制運賃表に基づく概算 estimated_fare を付与。user_location 指定時は最寄り駅を出発駅として自動解決。language（ja/en/zh）指定で応答言語を強制可能。',
  inputSchema: z.object({
    from: z.string().optional().describe('出発駅（user_location 未指定時は必須）'),
    to: z.string().describe('到着駅'),
    user_location: z.object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      accuracy_m: z.number().min(0).optional().describe('測位精度（メートル・任意）'),
      observed_at: z.string().optional().describe('取得時刻（ISO 8601・任意）')
    }).optional().describe('ユーザーの現在位置（緯度経度）。from 未指定時に最寄り駅を出発駅として自動解決。'),
    language: z.enum(['ja', 'en', 'zh']).optional().describe('応答言語の強制指定（省略時は駅名から自動判定）')
  }).strict(),
  annotations: DEFAULT_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('search_fare', args, searchFare, extra));

// get_timetable
server.registerTool('get_timetable', {
  title: 'Get Timetable',
  description: '🕐 時刻表検索 - 指定駅（または user_location の最寄り駅）の時刻表をODPTから検索。最寄り駅が対象外なら代替リンクを明示しつつ徒歩圏内（2km以内）の次点対象駅へ自動フォールバックし周辺候補も提示。after="now"（徒歩分加味）・language指定対応。',
  inputSchema: z.object({
    station_name: z.string().optional().describe('駅名（user_location 未指定時は必須）'),
    user_location: z.object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      accuracy_m: z.number().min(0).optional().describe('測位精度（メートル・任意）'),
      observed_at: z.string().optional().describe('取得時刻（ISO 8601・任意）')
    }).optional().describe('ユーザーの現在位置（緯度経度）。station_name 未指定時に最寄り駅を自動選定し、after="now" 時は徒歩分を加味。'),
    railway: z.string().optional().describe('路線名（省略可）'),
    calendar: z.enum(['Weekday', 'SaturdayHoliday', '平日', '土休日']).optional().describe('対象カレンダー（省略時は検索日/当日の曜日で自動判定。土日=SaturdayHoliday）'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('検索日 YYYY-MM-DD（省略時は当日。calendar 未指定時の曜日・祝日判定に使用）'),
    after: z.string().regex(/^(?:\d{1,2}:\d{2}|now)$/i).optional().describe('指定時刻以降の列車に絞り込む HH:MM または "now"（省略時は全時間帯を方面均等配分で表示。00:00〜03:59 は深夜帯 24:00〜27:59 扱い）'),
    language: z.enum(['ja', 'en', 'zh']).optional().describe('応答言語の強制指定（省略時は駅名から自動判定）')
  }).strict(),
  annotations: DEFAULT_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('get_timetable', args, getTimetable, extra));

// search_bus
server.registerTool('search_bus', {
  title: 'Search Bus',
  description: '🚌🚃 バス路線・乗り継ぎ・横断乗り継ぎ検索 - バス停/系統を検索、from+to でバス→電車→バスの乗り継ぎ経路を探索。user_location 指定時は最寄りバス停を自動解決。ノンステップバス情報を含む。language（ja/en/zh）指定で応答言語を強制可能。',
  inputSchema: z.object({
    busstop_name: z.string().optional().describe('バス停名（部分一致・バス停検索モード）'),
    from: z.string().optional().describe('出発バス停名（乗り継ぎ検索モード: to と共に指定・バス→電車→バスも可）'),
    to: z.string().optional().describe('到着バス停名（乗り継ぎ検索モード: from と共に指定）'),
    user_location: z.object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      accuracy_m: z.number().min(0).optional().describe('測位精度（メートル・任意）'),
      observed_at: z.string().optional().describe('取得時刻（ISO 8601・任意）')
    }).optional().describe('ユーザーの現在位置（緯度経度）。from / busstop_name 未指定時に最寄りバス停を自動解決。'),
    vehicle: z.enum(['bus', 'train', 'community_bus', 'ferry', 'any']).optional().describe('優先する乗り物（乗り継ぎ検索モードのみ）。bus=バス優先, train=電車優先, community_bus=コミュニティバス優先, ferry=水上バス優先, any=自動（最短）。指定乗り物が極端に遠回りになる場合は better_alternative でより良い経路を進言。'),
    language: z.enum(['ja', 'en', 'zh']).optional().describe('応答言語の強制指定（省略時はバス停名から自動判定）')
  }).strict(),
  annotations: DEFAULT_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('search_bus', args, searchBus, extra));

// get_running_status
server.registerTool('get_running_status', {
  title: 'Get Running Status',
  description: '🚦 リアルタイム運行状況検索 - 指定事業者（または全事業者）の列車運行状況を公式ページ／ODPTから取得し、路線別ステータス（平常運転/遅延/一部運休/運転見合わせ）で返す。operator 指定で絞り込み、user_location 指定時は現在地周辺の駅が属する事業者のみ自動絞り込み。language（ja/en/zh）指定で応答言語を強制可能。',
  inputSchema: z.object({
    operator: z.string().optional().describe('事業者キー（例: jreast, tokyometro, tobu, tokyu, keio, keisei, tokyomonorail, yurikamome, minatomirai。省略 or all で全事業者）'),
    user_location: z.object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      accuracy_m: z.number().min(0).optional().describe('測位精度（メートル・任意）'),
      observed_at: z.string().optional().describe('取得時刻（ISO 8601・任意）')
    }).optional().describe('ユーザーの現在位置（緯度経度）。operator 未指定/all 時に周辺駅の事業者のみを取得。'),
    radius_m: z.number().min(100).max(10000).optional().describe('user_location 指定時の周辺駅検索半径（メートル・省略時 1500、0件時は 3000 へ自動拡大）'),
    language: z.enum(['ja', 'en', 'zh']).optional().describe('応答言語の強制指定（省略時は operator から自動判定）')
  }).strict(),
  annotations: DEFAULT_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('get_running_status', args, getRunningStatus, extra));

// find_nearby_stops（#121）
server.registerTool('find_nearby_stops', {
  title: 'Find Nearby Stops',
  description: '📍 最寄り駅・バス停検索 - 緯度経度（携帯電話のGPSなど位置情報）から一番近い駅・バス停・シェアサイクルポート・水上バス/フェリー乗り場を距離順で返す。各項目に距離（直線概算）・徒歩換算・座標（lat/lon）・乗り入れ路線（駅）・事業者と系統数（バス停）・貸出可能台数（シェアサイクル）・Google Maps 検索リンクと徒歩経路リンク（directions_url）を付ける。半径内に0件のときは 1km→2km→5km に自動拡大して明示する。精度（accuracy_m）や取得時刻（observed_at）を指定すると粗い測位や古い位置を注意喚起する。駅はODPT障害時も内蔵座標で縮退応答。バス停は都営・西武・横浜市営バス、シェアサイクルは docomoバイクシェア・HELLO CYCLING、水上バス/フェリーは東京クルーズ・東海汽船の乗り場が対象。language（ja/en/zh）指定で応答言語を強制可能（座標だけの入力では日本語になるため、英語/中国語で答えるときは必ず指定）。',
  inputSchema: z.object({
    lat: z.number().min(-90).max(90).describe('緯度（例: 35.731）'),
    lon: z.number().min(-180).max(180).describe('経度（例: 139.8148）'),
    type: z.enum(['station', 'busstop', 'bike', 'ferry', 'all']).optional().describe('検索対象（省略時は all = 駅＋バス停＋シェアサイクル＋水上バス/フェリー。ferry は水上バスとフェリー港の両方）'),
    radius_m: z.number().min(50).max(50000).optional().describe('検索半径（メートル・省略時 1000）。0件のとき 2km→5km に自動拡大'),
    limit: z.number().min(1).max(20).optional().describe('種別ごとの最大件数（省略時 5）'),
    accuracy_m: z.number().min(0).optional().describe('位置情報の測位精度（メートル・任意。100m 超で注意注記を表示）'),
    observed_at: z.string().optional().describe('位置情報の取得時刻（ISO 8601・任意。10分超経過で再取得を促す注記を表示）'),
    language: z.enum(['ja', 'en', 'zh']).optional().describe('応答言語の強制指定（省略時は日本語）')
  }).strict(),
  annotations: DEFAULT_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('find_nearby_stops', args, findNearbyStops, extra));

// find_nearby_shelters（国土地理院オフライン収録データによる指定緊急避難場所・指定避難所検索）
server.registerTool('find_nearby_shelters', {
  title: 'Find Nearby Shelters',
  description: '🏠🏫 周辺の指定緊急避難場所・指定避難所検索（完全オフライン・9都県収録）- 駅名・ランドマーク名または緯度経度から、災害対策基本法第49条の4「指定緊急避難場所」（命を守る緊急退避・8災害種別）と同第49条の7「指定避難所」（一定期間滞在・一般／福祉区分）を法的に分離して距離順で返す。収録範囲は茨城・栃木・群馬・埼玉・千葉・東京・神奈川・山梨・静岡（2026-11-14 取得スナップショット）。各候補に直線距離・徒歩概算・8方位・開設状況不明（unknown）・単点ピン地図リンクを付与し、自治体／都道府県／気象庁／国土地理院の公式リンクと「ご利用上の注意」4項目を添える。入力緯度経度は出力に露出しない。最新・詳細の状況は必ず当該市町村の公式情報で確認すること。',
  inputSchema: z.object({
    location: z.string().optional().describe('基準とする駅名・ランドマーク名（例: 渋谷, 東向島, スカイツリー）。lat/lon 未指定時に必須'),
    lat: z.number().min(-90).max(90).optional().describe('基準点の緯度（-90〜90）。lon と組み合わせて指定'),
    lon: z.number().min(-180).max(180).optional().describe('基準点の経度（-180〜180）。lat と組み合わせて指定'),
    hazard_type: z.enum(VALID_HAZARD_TYPES).optional().describe('指定緊急避難場所の対象災害種別（既定: earthquake）'),
    shelter_type: z.enum(VALID_SHELTER_TYPES).optional().describe('検索種別: emergency=指定緊急避難場所のみ, designated=指定避難所のみ, both=両方別枠（既定: both）'),
    welfare_only: z.boolean().optional().describe('true の場合、指定避難所を福祉避難所に絞り込む（既定: false）'),
    radius_m: z.number().min(100).max(20000).optional().describe('検索半径（メートル・既定: 3000。0件時は 5km→10km→20km に自動拡大）'),
    limit: z.number().min(1).max(20).optional().describe('種別ごとの最大返却件数（既定: 5）'),
    accuracy_m: z.number().min(0).optional().describe('位置情報の測位精度（メートル・任意。誤差内は方位を省略）'),
    language: z.enum(['ja', 'en', 'zh']).optional().describe('応答言語の強制指定（省略時は入力から自動判定）')
  }).strict(),
  annotations: STATIC_TOOL_ANNOTATIONS,
  outputSchema: TOOL_OUTPUT_SCHEMA
}, (args, extra) => runTool('find_nearby_shelters', args, findNearbyShelters, extra));

export { server, searchRoute, searchFare, getWeather, getTimetable, searchBus, getStationInfo, listTransitOperators, listCommunityBuses, getOperatorRoutes, listFerryPorts, searchFerry, detectLanguage, resolveLang, parseTestMode, computeRoutes, findShortestPath, resolveStation, searchFlight, translateTrainInfoDetail, translateWeather, detectFailureType, buildTestAdvice, STATION_TO_LINES, WALK_TRANSFERS, AMBIGUOUS_STATION_NAMES, calculateFlightDelayMinutes, parseCsvLine, validateFlightDate, normalizeAirportIata, gtfsFetchDates, getRunningStatus, findNearbyStops, findNearbyShelters };

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
function isDirectExecution() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(entry)).href;
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(entry)).href;
  }
}
if (isDirectExecution()) {
  main().catch(error => { console.error('Failed to start server:', error); process.exit(1); });
}