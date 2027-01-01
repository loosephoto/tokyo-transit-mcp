/**
 * バス検索・横断乗り継ぎハンドラ（責務分割済み）
 * searchBusTransfer / searchBus 本体。
 * データ取得は bus-fetch.mjs、グラフ探索は bus-graph.mjs、MinHeap は lib/heap.mjs に分離し、全 export を再エクスポートする。
 * 依存: config / data / lib / advice / handlers/search-route
 */
import { cache, odptBreaker } from '../config.mjs';
import { BUS_OPERATORS, COMMUNITY_BUS_ROUTES, BUS_GTFS_SOURCES } from '../data/bus-routes.mjs';
import { RAILWAY_LINES } from '../data/railway-lines.mjs';
import { STATION_NAME_MAP, STATION_DISPLAY_NAMES } from '../data/station-names.mjs';
import { jsonResponse, buildErrorResponse, handleApiError, buildGovFacilitySearchSupport, isInternalError, isAbortError, cancelledResponse } from '../lib/common.mjs';
import { parseUserLocation, evaluateLocationQuality, formatLocationPrivacyNote, roundCoord, directionsUrl } from '../lib/geo.mjs';
import { getGtfsSqliteIndex } from '../lib/gtfs-sqlite.mjs';
import { rankNearby, walkMinutes } from './nearby-format.mjs';
import { getDisplayStationName, getCommunityBusDisplayName, resolveLang, detectLanguage } from '../lib/lang.mjs';
import { getMunicipalityDisplayName } from '../data/municipality-names.mjs';
import { MinHeap } from '../lib/heap.mjs';
import { parseTestMode, buildTestAdvice, getTransitAdvice } from '../advice/transit-advice.mjs';
import { isEarthquakeSimulation, buildEarthquakeSafetyResponse } from '../advice/earthquake.mjs';
import { normalizeStationName, resolveStation, buildCommunityBusAccessBlock } from './search-route.mjs';
import {
  buildHardCodedBusRecords, poleIdSeg, fetchAllBuses, normalizeBusStop,
  fetchBusGraph, fetchBusTimetable, fetchBusstopPoleTimetables, fetchBusStopGeo,
  fetchStationGeo, fetchBusStopStationLinks, getDisplayBusstopName, opIdOf,
} from './bus-fetch.mjs';
import {
  buildTransferGraph, buildTrainNameGraph, findTransferPath, findBusSegment,
  VEHICLE_WEIGHTS, VALID_VEHICLES, edgeTypeToMode, findWeightedPath,
  buildSegmentsFromPath, pathHasMode, scorePath, levenshteinDist,
} from './bus-graph.mjs';

export {
  buildHardCodedBusRecords, poleIdSeg, fetchAllBuses, normalizeBusStop,
  fetchBusGraph, fetchBusTimetable, fetchBusstopPoleTimetables, fetchBusStopGeo,
  fetchStationGeo, fetchBusStopStationLinks, getDisplayBusstopName, opIdOf,
  buildTransferGraph, buildTrainNameGraph, findTransferPath, findBusSegment,
  VEHICLE_WEIGHTS, edgeTypeToMode, findWeightedPath,
  buildSegmentsFromPath, pathHasMode, scorePath, levenshteinDist,
  MinHeap,
};

/**
 * #144: バス・横断乗り継ぎの所要時間目安（停留所数＋乗換ベースの概算）と乗換過多注記を返す。
 * 推定値であることを明示し、乗換 4 回以上を非現実的案として警告する。
 */
// 英語・中国語表示名 → 日本語名の O(1) 逆引き辞書（線形走査排除）
const _busDisplayNameReverse = (() => {
  const m = new Map();
  for (const [jp, trans] of Object.entries(STATION_DISPLAY_NAMES)) {
    const en = (trans?.en || '').toLowerCase();
    const zh = trans?.zh || '';
    if (en && !m.has(en)) m.set(en, jp);
    if (zh && !m.has(zh)) m.set(zh, jp);
  }
  return m;
})();

function lookupBusDisplayNameReverse(input, normInput) {
  const trimmed = String(input || '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (_busDisplayNameReverse.has(lower)) return _busDisplayNameReverse.get(lower);
  if (_busDisplayNameReverse.has(trimmed)) return _busDisplayNameReverse.get(trimmed);
  if (normInput && normInput !== trimmed) {
    const normLower = normInput.toLowerCase();
    if (_busDisplayNameReverse.has(normLower)) return _busDisplayNameReverse.get(normLower);
    if (_busDisplayNameReverse.has(normInput)) return _busDisplayNameReverse.get(normInput);
  }
  if (STATION_NAME_MAP[trimmed]) return STATION_NAME_MAP[trimmed];
  if (normInput && normInput !== trimmed && STATION_NAME_MAP[normInput]) return STATION_NAME_MAP[normInput];
  return null;
}

export function computeBusEstimate(segments, userLang = 'ja') {
  const safeSegs = Array.isArray(segments) ? segments : [];
  const pathScore = scorePath(safeSegs);
  const transfersCount = Math.max(0, safeSegs.length - 1);
  const estimatedMinutes = pathScore.estimated_minutes + transfersCount * 5;
  const estimatedMinutesNote = userLang === 'en'
    ? `Estimated ~${estimatedMinutes} min (stop-count & transfer estimate: 3 min/bus stop, 2 min/train stop, 5 min/transfer; excludes traffic and wait variations).`
    : userLang === 'zh'
      ? `预计约 ${estimatedMinutes} 分钟（按站数与换乘估算：公交每站3分钟、电车每站2分钟、换乘5分钟；不含路况及候车波动）。`
      : `所要時間目安: 約${estimatedMinutes}分（停留所数・乗換ベースの概算: バス1区間3分・電車1駅2分・乗換5分。道路状況・待ち時間変動は含みません）。`;
  const isExcessiveTransfers = transfersCount >= 4;
  const excessiveTransfersNote = isExcessiveTransfers
    ? (userLang === 'en'
      ? `⚠️ Impractical route: requires ${transfersCount} transfers. Prefer a railway route (search_route) or a closer station.`
      : userLang === 'zh'
        ? `⚠️ 不切实际的路线：需要换乘 ${transfersCount} 次。建议优先使用铁路路线（search_route）或改用更近的车站。`
        : `⚠️ 現実的でない案: 乗換が${transfersCount}回と多すぎます。鉄道経路（search_route）や別駅の利用をご検討ください。`)
    : undefined;
  return {
    transfers: transfersCount,
    estimated_minutes: estimatedMinutes,
    estimated_minutes_is_estimate: true,
    estimated_minutes_basis: 'stop_count_and_transfers',
    estimated_minutes_note: estimatedMinutesNote,
    excessive_transfers: isExcessiveTransfers || undefined,
    excessive_transfers_note: excessiveTransfersNote
  };
}

export async function searchBusTransfer(fromInput, toInput, vehiclePref, externalSignal = null) {
  const from = normalizeBusStop(fromInput);
  const to = normalizeBusStop(toInput);
  // 🔴 タイムアウト緩和: 直列 await を Promise.all で並列化（ODPT 4 API + 駅geo を同時取得）
  // さらに全体タイムアウト(25s)ガードを設け、個別フェッチが沈黙しても MCP クライアントの
  // 300s タイムアウトに到達しないよう、空データでフォールバックする。
  const BUS_TRANSFER_FETCH_TIMEOUT_MS = 25000;
  let graphData, ttData, links, stationGeoMap;
  // 🔴 タイムアウト時に元のHTTPリクエストも中断する（Promise.raceだけでは通信が継続し、
  // 遅延完了したレスポンスがキャッシュを書き換える・負荷が残る問題があった）。
  const abortController = new AbortController();
  // 🔴 v2.58.21: MCP のキャンセル（extra.signal）を内部タイムアウトの AbortController と合成する。
  //   これまでキャンセルしても通信が完走していた（bus 系は内部タイムアウトでしか中断できなかった）。
  const signal = externalSignal ? AbortSignal.any([abortController.signal, externalSignal]) : abortController.signal;
  const abortTimer = setTimeout(() => abortController.abort(new Error('bus transfer fetch timeout')), BUS_TRANSFER_FETCH_TIMEOUT_MS);
  const needsOdptFetch = !cache.get(cache.busGraph.key) || !cache.get(cache.busTimetable.key) || !cache.get(cache.stationGeo.key);
  let acquiredProbe = false;
  let breakerBlocked = false;
  if (needsOdptFetch) {
    if (odptBreaker.canExecute()) acquiredProbe = true;
    else breakerBlocked = true;
  }
  try {
    const withTimeout = (p, label) => {
      let timer;
      const timeoutP = new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error(`bus transfer fetch timeout: ${label}`)), BUS_TRANSFER_FETCH_TIMEOUT_MS);
      });
      return Promise.race([p, timeoutP]).finally(() => clearTimeout(timer));
    };
    const fetchOpts = breakerBlocked ? {} : { skipBreakerCheck: true };
    const stationGeoPromise = withTimeout(fetchStationGeo(signal, fetchOpts), 'StationGeo');
    [graphData, ttData, stationGeoMap] = await Promise.all([
      withTimeout(fetchBusGraph(signal, fetchOpts), 'BusroutePattern'),
      withTimeout(fetchBusTimetable(signal, fetchOpts), 'BusTimetable'),
      stationGeoPromise
    ]);
    links = await withTimeout(fetchBusStopStationLinks(500, signal, stationGeoMap), 'BusstopStationLinks');
  } catch (timeoutErr) {
    if (acquiredProbe) odptBreaker.releaseHalfOpenProbe();
    // 外部キャンセルは「タイムアウトで空データ」にせず、呼び出し側へ伝える
    if (externalSignal?.aborted) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    // タイムアウト時は残リクエストを中断し、空データで継続（グラフは空＝NOT_FOUND を返し、コミュニティバス接続案内は維持）
    abortController.abort(timeoutErr);
    console.error('[searchBusTransfer] fetch guard triggered:', timeoutErr.message);
    graphData = graphData || { patterns: [] };
    ttData = ttData || { nonStepByPattern: {}, nonStepByStop: {} };
    links = links || {};
    stationGeoMap = stationGeoMap || {};
  } finally {
    clearTimeout(abortTimer);
  }
  const { patterns } = graphData;
  const { nonStepByPattern, nonStepByStop } = ttData;
  const busGraph = buildTransferGraph(patterns);
  const trainAdj = buildTrainNameGraph();
  const trainLinks = links;
  // 駅ノードを trainAdj に確保（RAILWAY_LINES にない駅でも link エッジを張れるよう）
  for (const stName of Object.keys(stationGeoMap)) {
    if (!trainAdj.has(stName)) trainAdj.set(stName, new Set());
  }
  // 統合グラフ: bus停ノード + 駅ノード + link(バス停→駅 徒歩乗り継ぎ) エッジ
  const adj = new Map();
  const addEdge = (a, b, type) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a).push({ to: b, type });
  };
  // バス内エッジ
  for (const [s, neighbors] of busGraph.adj) {
    for (const n of neighbors) addEdge(s, n, 'bus');
  }
  // #24-2: ハードコード系統（空港リムジン・JRバス関東等の直行系統）もバスエッジとして組み込む。
  // これにより「羽田空港→新宿駅」等が港湾バース連鎖ではなくリムジン直行として引ける。
  for (const src of BUS_GTFS_SOURCES) {
    if (!src.hardCoded || !Array.isArray(src.routes)) continue;
    for (const [from, to] of src.routes) {
      addEdge(from, to, 'bus');
      addEdge(to, from, 'bus');
      // 🔴 入力は normalizeBusStop で「駅」サフィックスが除去されるため（例: 渋谷駅→渋谷）、
      // ハードコードバス停名（例: 渋谷駅）のままの直行エッジには到達できない。
      // 正規化後名でも直行エッジを張り、「渋谷駅→中野駅」等が鉄道ノードに解決されても
      // バス直行（京王 渋64 等）を引けるようにする（回帰テスト test-bus-routes-expansion 対応）。
      const fNorm = normalizeBusStop(from), tNorm = normalizeBusStop(to);
      if (fNorm !== from || tNorm !== to) {
        addEdge(fNorm, tNorm, 'bus');
        addEdge(tNorm, fNorm, 'bus');
      }
    }
  }
  // 電車内エッジ
  for (const [s, neighbors] of trainAdj) {
    for (const n of neighbors) addEdge(s, n, 'train');
  }
  // バス停→駅 の link エッジ（バス停と同一名の駅があれば結ぶ）
  for (const [busStop, station] of Object.entries(trainLinks)) {
    if (busGraph.adj.has(busStop) && trainAdj.has(station)) {
      addEdge(busStop, station, 'link');
      addEdge(station, busStop, 'link');
    }
  }
  // 🚌 コミュニティバスグラフ（Phase 2: 駅接続ルートを統合グラフに組み込み）
  // 駅前停留所の系統順をエッジ化し、stations 定義で駅⇔バス停を link で接続。
  const cbGraph = new Map(); // バス停名 → Set(隣接バス停)
  const cbStopToBus = {};    // バス停名 → { bus, municipality, url, route }
  const cbEdgeMeta = new Map(); // `${a}\t${b}` → [{ bus, municipality, url, route }, ...]
  const addCbEdgeMeta = (u, v, meta) => {
    const k = `${u}\t${v}`;
    if (!cbEdgeMeta.has(k)) cbEdgeMeta.set(k, []);
    const arr = cbEdgeMeta.get(k);
    if (!arr.some(m => m.bus === meta.bus && m.route === meta.route)) arr.push(meta);
  };
  for (const cb of COMMUNITY_BUS_ROUTES) {
    for (const route of cb.routes) {
      // 一方向循環（明示 oneWay または 始点===終点 の環状定義）は順方向エッジのみ張る（#140）
      // 往復運行（始点!==終点）は双方向エッジを張る
      const isOneWay = route.oneWay ?? cb.oneWay ?? (route.stops.length >= 3 && route.stops[0] === route.stops[route.stops.length - 1]);
      const meta = { bus: cb.bus, municipality: cb.municipality, url: cb.url, route: route.name };
      for (let i = 0; i < route.stops.length - 1; i++) {
        const a = route.stops[i], b = route.stops[i + 1];
        if (!cbGraph.has(a)) cbGraph.set(a, new Set());
        cbGraph.get(a).add(b);
        addCbEdgeMeta(a, b, meta);
        if (!cbGraph.has(b)) cbGraph.set(b, new Set());
        if (!isOneWay) {
          cbGraph.get(b).add(a);
          addCbEdgeMeta(b, a, meta);
        }
        for (const s of [a, b]) {
          if (!cbStopToBus[s]) cbStopToBus[s] = meta;
        }
      }
    }
  }
  cbStopToBus._edgeMeta = cbEdgeMeta;
  for (const [s, neighbors] of cbGraph) {
    for (const n of neighbors) addEdge(s, n, 'community_bus');
  }
  // コミュニティバス停 ⇔ 駅 の link エッジ（stations 定義の駅前バス停）
  for (const cb of COMMUNITY_BUS_ROUTES) {
    for (const [station, stop] of Object.entries(cb.stations)) {
      if (cbGraph.has(stop) && trainAdj.has(station)) {
        addEdge(stop, station, 'link');
        addEdge(station, stop, 'link');
      }
    }
  }
  // 部分一致でノードを特定（ODPTバス停優先、次にコミュニティバス停、最後に駅）
  const allNodes = new Set([...busGraph.adj.keys(), ...cbGraph.keys(), ...trainAdj.keys()]);
  // #24-2: ハードコード系統（空港リムジン・JRバス関東等）の stop 名もノードとして確保。
  // これがないと「羽田空港」入力が部分一致で「羽田空港第3ターミナル」等に誤解決され、
  // リムジン直行エッジ（羽田空港→新宿駅）が使われず港湾バース連鎖が選ばれる。
  for (const src of BUS_GTFS_SOURCES) {
    if (!src.hardCoded) continue;
    for (const s of (src.stops || [])) {
      if (!allNodes.has(s)) allNodes.add(s);
      if (!adj.has(s)) adj.set(s, []);
    }
  }
  // 英語・中国語のバス停名/駅名を日本語に解決（O(1) 逆引き辞書を使用）
  const resolveBusStopLang = (name) => {
    const trimmed = String(name || '').trim();
    if (!trimmed || allNodes.has(trimmed)) return trimmed;
    const norm = normalizeBusStop(trimmed);
    if (allNodes.has(norm)) return norm;
    return lookupBusDisplayNameReverse(trimmed, norm);
  };
  const resolve = (name) => {
    const langResolved = resolveBusStopLang(name) || name;
    if (allNodes.has(langResolved)) return { node: langResolved, ambiguous: false };
    // 🔴 #80: バス停・駅の部分一致は「前方一致のみ」で候補を収集し、
    // 一意のときだけ解決する。複数候補がある場合はサイレントに先頭1件を選ばず、
    // AMBIGUOUS を返して検索を中断する（鉄道駅の resolveStation と同じ安全方針）。
    const collect = (pred) => {
      const hits = [];
      for (const n of allNodes) {
        // 系統名・ID付きノイズ（「桜町病院:60008:桜町病院１」等）は候補から除外
        if (/[：:〜→|]/.test(n)) continue;
        if (pred(n)) hits.push(n);
      }
      return hits;
    };
    // 1) 前方一致（入力で始まるノード）を最優先
    let hits = collect(n => n.startsWith(langResolved));
    // 2) 前方一致が無い場合のみ、双方向包含の部分一致にフォールバック
    //   （例: 「渋谷駅」→ ノード「渋谷」、逆に「桜新町」→ 入力「新町」等の表記ゆれ吸収）
    if (hits.length === 0) hits = collect(n => n.includes(langResolved) || langResolved.includes(n));
    if (hits.length === 1) return { node: hits[0], ambiguous: false };
    if (hits.length > 1) return { node: null, ambiguous: true, candidates: hits };
    return { node: null, ambiguous: false };
  };
  const fRes = resolve(from);
  const tRes = resolve(to);
  if (fRes.ambiguous || tRes.ambiguous) {
    return { found: false, ambiguous: true, side: fRes.ambiguous ? 'from' : 'to', input: fRes.ambiguous ? fromInput : toInput, candidates: fRes.ambiguous ? fRes.candidates : tRes.candidates, allNodeNames: [...allNodes] };
  }
  const fNode = fRes.node;
  const tNode = tRes.node;
  if (!fNode || !tNode) {
    return { found: false, fromNode: fNode, toNode: tNode, allNodeNames: [...allNodes] };
  }
  // 🚌🚃 乗り物指定優先: 優先探索（重み付き）+ 通常探索（無重み）の2回実行
  const validPref = (VALID_VEHICLES.includes(vehiclePref)) ? vehiclePref : 'any';
  // 第1パス: 指定優先（vehiclePref が any でなければ重み付き）
  const prefWeights = VEHICLE_WEIGHTS[validPref] || VEHICLE_WEIGHTS.any;
  const prefResult = (validPref === 'any')
    ? null // any の場合は通常探索1回のみ
    : findWeightedPath(adj, fNode, tNode, prefWeights, busGraph, nonStepByPattern, nonStepByStop, cbStopToBus);
  // 第2パス: 通常探索（無重み＝最小エッジ数）
  const anyResult = findWeightedPath(adj, fNode, tNode, VEHICLE_WEIGHTS.any, busGraph, nonStepByPattern, nonStepByStop, cbStopToBus);
  if (!anyResult.found) {
    // どちらも見つからない
    return { found: false, fromNode: fNode, toNode: tNode, allNodeNames: [...allNodes] };
  }
  // 優先探索の結果を採用（ただし any の場合は anyResult をそのまま）
  const primaryResult = (prefResult && prefResult.found) ? prefResult : anyResult;
  const segments = primaryResult.segments;
  // 🔴 v2.58.11: vehicle:'ferry'（水上バス優先）は乗り継ぎグラフに ferry 辺が 1 本も無く
  //   絶対に達成できなかった。黙って鉄道経路へ差し替える（vehicleFallback:true）と
  //   「選べるのに絶対無理」な嘘の選択肢になるため、明示的に search_ferry へ誘導する。
  //   注: 港名と同名のバス停（例: 江東区の「大島」）が存在するため、名前空間を分けずに
  //   ferry 辺を足すと別地点へ誤接続する（実測: 竹芝→大島 が江東区のバス停に解決された）。
  if (validPref === 'ferry' && !segments.some(s => s.mode === 'ferry')) {
    return { found: false, ferryRedirect: true, fromNode: fNode, toNode: tNode, allNodeNames: [...allNodes] };
  }
  // better_alternative 進言: 指定優先経路が、通常最短路より明らかに劣る場合
  let betterAlternative = null;
  if (validPref !== 'any' && prefResult && prefResult.found && anyResult.found) {
    const prefScore = scorePath(segments);
    const altScore = scorePath(anyResult.segments);
    const transferDiff = prefScore.transfers - altScore.transfers;
    const minuteDiff = prefScore.estimated_minutes - altScore.estimated_minutes;
    // 乗換が2回以上多い、または所要目測が10分以上長い場合に進言
    if (transferDiff >= 2 || minuteDiff >= 10) {
      const altMode = anyResult.segments.some(s => s.mode === 'train') ? 'train'
        : anyResult.segments.some(s => s.mode === 'community_bus') ? 'community_bus'
        : anyResult.segments.some(s => s.mode === 'ferry') ? 'ferry' : 'bus';
      betterAlternative = {
        exists: true,
        recommended_mode: altMode,
        preferred_mode: validPref,
        transfers_saved: transferDiff,
        estimated_minutes_saved: minuteDiff,
        alt_segments: anyResult.segments,
        alt_score: altScore
      };
    }
  }
  return {
    found: true, fromNode: fNode, toNode: tNode, segments,
    isCrossModal: segments.some(s => s.mode === 'train'),
    vehicleRequested: validPref,
    // 指定乗り物（ferry等）の経路が見つからず通常探索で代替した場合
    // （優先探索は他モードでも経路を「見つけて」しまうため、採用経路に指定モードが含まれるかを判定）
    vehicleFallback: validPref !== 'any' && !segments.some(s => s.mode === validPref),
    betterAlternative,
    // #24: バス停を転々とする無意味な複雑バス連鎖（例: 羽田→新宿で港湾バースを5連続乗継）の検出。
    // バス/コミュニティバスが3つ以上連続する場合は「バス直行なし」とみなし、鉄道ルートを推奨する。
    complexBusChain: (() => {
      let busRun = 0;
      for (const s of segments) {
        if (s.mode === 'bus' || s.mode === 'community_bus') { busRun++; if (busRun >= 3) return true; }
        else busRun = 0;
      }
      return false;
    })()
  };
}


export async function searchBus(args, ctx = {}) {
  const signal = ctx?.signal || null;
  const userLocation = parseUserLocation(args?.user_location);
  let busstopName = (args.busstop_name || '').trim();
  let fromInput = (args.from || '').trim();
  const toInput = (args.to || '').trim();
  const vehicleInput = (args.vehicle || '').trim();
  let nearestBusWalk = undefined;
  let locQuality = undefined;
  let privacyNote = undefined;

  // 携帯利用時の位置情報から最寄りバス停を自動解決（from / busstop_name 未指定時）
  if (userLocation && !fromInput && !busstopName) {
    const ul = resolveLang(args) || (toInput ? detectLanguage(toInput) : 'ja') || 'ja';
    if (isAbortError(null, signal)) return cancelledResponse(ul);
    try {
      const rawGeo = ctx?._busStopGeo ? await ctx._busStopGeo(signal) : await fetchBusStopGeo(signal);
      const mergedGeo = rawGeo && typeof rawGeo === 'object' ? { ...rawGeo } : {};
      if (!ctx?._busStopGeo) {
        const gtfsIdx = getGtfsSqliteIndex();
        if (gtfsIdx.enabled) {
          for (const g of gtfsIdx.findNearbyStops(userLocation.lat, userLocation.lon, 2000, { limit: 10 })) {
            if (!g.stop_name || mergedGeo[g.stop_name]) continue;
            mergedGeo[g.stop_name] = { lat: g.lat, lon: g.lon, operator: String(g.feed_id || '').replace(/^bus:/, '') };
          }
        }
      }
      let nearest = rankNearby(userLocation.lat, userLocation.lon, mergedGeo, 1000, 1)[0] || null;
      if (!nearest) nearest = rankNearby(userLocation.lat, userLocation.lon, mergedGeo, 2000, 1)[0] || null;
      if (!nearest) {
        const msg = ul === 'en'
          ? 'No bus stops found within 2 km of your location.'
          : ul === 'zh'
            ? '您所在位置半径2公里内未找到公交站。'
            : '現在地から半径2km以内にバス停が見つかりませんでした。';
        return jsonResponse({ status: 'NO_DATA', detected_language: ul, message: msg, privacy_note: formatLocationPrivacyNote(ul) });
      }
      const originPt = { lat: roundCoord(userLocation.lat, 5), lon: roundCoord(userLocation.lon, 5) };
      const stopPt = { lat: roundCoord(nearest.lat, 5), lon: roundCoord(nearest.lon, 5) };
      nearestBusWalk = {
        stop: getDisplayStationName(nearest.name, ul),
        distance_m: nearest.distance_m,
        walk_minutes: walkMinutes(nearest.distance_m),
        directions_url: directionsUrl(originPt, stopPt),
      };
      locQuality = evaluateLocationQuality(userLocation, { lang: ul }) || undefined;
      privacyNote = formatLocationPrivacyNote(ul);
      if (toInput) fromInput = nearest.name;
      else busstopName = nearest.name;
    } catch (error) {
      if (isAbortError(error, signal)) return cancelledResponse(ul);
      if (!isInternalError(error)) odptBreaker.onFailure(error);
      return handleApiError(error, { userLang: ul });
    }
  }

  // 🔴 from のみ（または to のみ）指定では乗り継ぎ探索できないため INVALID_INPUT にする
  //   （従来はバス停検索モードに落ちて全件リストを SUCCESS で返していた）
  if ((fromInput || toInput) && !(fromInput && toInput)) {
    const ul = resolveLang(args) || detectLanguage(fromInput || toInput) || 'ja';
    const msg = ul === 'en' ? 'Please specify both from and to bus stops.' :
                ul === 'zh' ? '请同时指定出发站和到达站。' : 'from と to の両方を指定してください。';
    return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang: ul }));
  }
  // 乗り継ぎ探索モード（from + to 指定時）。案B: 異系統・異事業者間の最短経路。
  if (fromInput && toInput) {
    const fL = detectLanguage(fromInput);
    const tL = detectLanguage(toInput);
    const userLang = resolveLang(args) || (fL !== 'ja' ? fL : tL !== 'ja' ? tL : 'ja');
    const parsedTest = parseTestMode({ from: fromInput, to: toInput, '-test': args['-test'], test: args.test, test_mode: args.test_mode });
    const testAdv = buildTestAdvice(parsedTest.simulatedFailure, userLang);
    const aiAdvice = await getTransitAdvice(testAdv, userLang);
    const fromClean = (parsedTest.from ?? fromInput).trim();
    const toClean = (parsedTest.to ?? toInput).trim();
    // 津波・地震（複合災害含む）時は通常の乗り継ぎ結果を提示せず、優先順位に従って安全確保を優先する（#156）。
    if (testAdv.primaryDisasterHazard === 'tsunami' || testAdv.primaryDisasterHazard === 'earthquake' || isEarthquakeSimulation(testAdv)) {
      const busHazard = testAdv.primaryDisasterHazard === 'tsunami' ? 'tsunami' : 'earthquake';
      return await buildEarthquakeSafetyResponse('ground', userLang, {
        from: fromClean || fromInput,
        to: toClean || toInput,
        hazardType: busHazard,
        simulated_failure_type: parsedTest.simulatedFailure,
        ...(testAdv.compoundHazards.length > 1 ? { compound_hazards: testAdv.compoundHazards } : {}),
      });
    }
    // searchBusTransfer 内で個別APIの障害を縮退処理する。
    // ここで早期 return すると、hard-coded / community-bus フォールバックまで遮断される。
    try {
      const result = await searchBusTransfer(fromInput, toInput, vehicleInput, signal);
      // 駅⇔コミュニティバス接続（Phase 1: 足の悪いユーザーの駅までの足・駅からの足）
      const cbAccess = [
        buildCommunityBusAccessBlock(fromInput, userLang),
        buildCommunityBusAccessBlock(toInput, userLang)
      ].filter(Boolean);
      // 🔴 #80: 同名・類似バス停が複数ある場合はサイレントに1件選ばず、検索を中断して選択を促す。
      if (result.ambiguous) {
        const sideLabel = result.side === 'from'
          ? (userLang === 'en' ? 'departure' : userLang === 'zh' ? '出发' : '出発')
          : (userLang === 'en' ? 'arrival' : userLang === 'zh' ? '到达' : '到着');
        // 候補は再入力可能な正式名（ja）を返しつつ、言語別表示でも併記する
        const candidatesRaw = (result.candidates || []).slice(0, 10);
        const candidatesDisp = candidatesRaw.map(c => getDisplayStationName(c, userLang));
        const promptMsg = userLang === 'en'
          ? `Multiple bus stops match "${result.input}" (${sideLabel}). Please choose one: ${candidatesDisp.join(' / ')}`
          : userLang === 'zh'
            ? `「${result.input}」匹配到多个公交站（${sideLabel}）。请选择其一：${candidatesDisp.join(' / ')}`
            : `「${result.input}」に一致するバス停が複数あります（${sideLabel}）。どれかを選択してください：${candidatesDisp.join(' / ')}`;
        const disambiguation = {
          input: result.input,
          side: result.side,
          candidates: candidatesDisp,
          candidates_raw: candidatesRaw, // #80: 再入力可能な正式キー
          message: promptMsg
        };
        // 曖昧時も入力名基準で公的機関の検索案内を表示（候補確定前でも「その場所周辺の役所」を探せる）
        const ambiguousResp = buildErrorResponse('AMBIGUOUS_BUS_STOP', promptMsg, { userLang, from: fromInput, to: toInput, disambiguation });
        ambiguousResp.gov_facility_search_support = buildGovFacilitySearchSupport(null, userLang, getDisplayStationName(result.input || fromInput || toInput, userLang));
        return jsonResponse(ambiguousResp);
      }
      if (!result.found && result.ferryRedirect) {
        // 🔴 v2.58.11: 乗り継ぎグラフは水上バス・フェリーの便を持たない（港名がバス停名と
        //   衝突するため辺を張らない設計）。ferry 指定時は search_ferry を案内する。
        const ferryMsg = userLang === 'en'
          ? 'Water bus / ferry routes are not part of the bus-transfer graph. Use the search_ferry tool (it returns routes and timetables between ports).'
          : userLang === 'zh'
            ? '水上巴士、渡轮航线不在公交换乘图内。请使用 search_ferry 工具（返回港间航路与时刻表）。'
            : '水上バス・フェリーの航路は乗り継ぎグラフの対象外です。search_ferry（港間の航路と時刻表を返す）を使ってください。';
        return jsonResponse({
          status: 'NO_DATA', detected_language: userLang,
          message: ferryMsg, redirect_tool: 'search_ferry',
          vehicle_requested: 'ferry',
          data_source: 'ferry routes are served by search_ferry',
          ai_transit_advice: aiAdvice
        });
      }
      if (!result.found) {
        // 🔴 案内改善: 入力量の類似バス停を提示し、見つからない場合は徒歩・現実的アクセスを勧める
        const similarStops = [];
        const seen = new Set();
        // 乗り継ぎモードでは ODPT バス停リスト(buses) はスコープ外になるため、
        // searchBusTransfer が返す統合グラフの全ノード名(allNodeNames)をソースに使う。
        const busPool = (result.allNodeNames && result.allNodeNames.length)
          ? result.allNodeNames
          : (result.allNodeNames ?? []);
        if (fromInput && toInput) {
          for (const q of [fromInput, toInput]) {
            const qn = String(q || '').replace(/(停留所|バス停|駅)$/, '');
            for (const k of busPool) {
              // 生データの系統名・ID付きノイズ（「系統名:数字:停留所」等）は候補から除外
              if (!k || seen.has(k) || /[：:〜→|]/.test(k)) continue;
              if ((qn && k.includes(qn)) || (k.length >= 2 && qn.length >= 1 && k.includes(qn.slice(0, Math.max(1, qn.length - 1))))) {
                seen.add(k); similarStops.push(k);
              }
            }
          }
        }
        const simNote = userLang === 'en' ? 'No exact bus/train-transfer route found. Similar existing stops you can try:'
          : userLang === 'zh' ? '未找到精确的公交/电车换乘路线。可尝试以下相近的现有站名：'
          : '該当する乗り継ぎ経路が見つかりませんでした。代わりに以下の実在バス停名が利用できます：';
        const walkNote = userLang === 'en' ? 'This pair may be shorter on foot — consider walking, or search a nearby stop above.'
          : userLang === 'zh' ? '这段区间步行可能更近——建议步行，或改用上方相近的站点检索。'
          : 'この区間は徒歩の方が早い場合があります——徒歩での移動、または上記の近隣バス停での再検索をご検討ください。';
        return jsonResponse({
          // 🔴 v2.58.11: 「経路なし」は NOT_FOUND ではなく NO_DATA に統一（空結果の語彙統一）。
          status: 'NO_DATA', detected_language: userLang,
          message: userLang === 'en' ? `No bus transfer route found from "${fromInput}" to "${toInput}".`
            : userLang === 'zh' ? `未找到从「${fromInput}」到「${toInput}」的公交换乘路线。`
            : `「${fromInput}」から「${toInput}」への乗り継ぎ経路が見つかりませんでした。`,
          note: userLang === 'en' ? 'Transfer covers Toei/Seibu/Yokohama City Bus (ODPT BusroutePattern data) plus community-bus station links. JR Bus Kanto is not included (no stop-order data).'
            : userLang === 'zh' ? '换乘覆盖都营/西武/横滨市营公交（ODPT BusroutePattern 数据）及社区公交接驳。JR巴士关东不包含在内（缺少站点顺序数据）。'
            : '乗り継ぎは都営・西武・横浜市営バス＋コミュニティバス駅接続が対象（ODPT BusroutePattern データ）。JRバス関東は停留所順序データがないため対象外です。',
          data_source: 'ODPT BusroutePattern + BusTimetable',
          ai_transit_advice: aiAdvice,
          community_bus_access: cbAccess.length ? cbAccess : undefined,
          similar_stops: similarStops.length ? (() => {
            const localized = similarStops.slice(0, 10)
              .map(s => getDisplayStationName(s, userLang))
              .filter(s => userLang === 'ja' || !/[\u3040-\u30ff\u3400-\u9fff]/.test(s));
            return localized.length ? { note: simNote, stops: localized } : undefined;
          })() : undefined,
          walk_suggestion: walkNote,
          // 公的機関の検索案内（到着地バス停名を基準に表示。乗り継ぎが見つからなくても役所は探せる）
          gov_facility_search_support: buildGovFacilitySearchSupport(null, userLang, getDisplayStationName(toInput || fromInput, userLang)),
          test_mode: testAdv.testMode,
          simulated_failure_type: testAdv.failureType || undefined
            });
      }
      const opLabel = (opId) => {
        const o = BUS_OPERATORS.find(x => x.id === opId);
        return o ? (userLang === 'en' ? o.labelEn : userLang === 'zh' ? o.labelZh : o.label) : opId;
      };
      const modeLabel = (m) => userLang === 'en' ? (m === 'train' ? 'Train' : m === 'transfer' ? 'Walk transfer' : m === 'community_bus' ? 'Community bus' : 'Bus')
        : userLang === 'zh' ? (m === 'train' ? '电车' : m === 'transfer' ? '步行换乘' : m === 'community_bus' ? '社区公交' : '公交')
        : (m === 'train' ? '電車' : m === 'transfer' ? '徒歩乗り継ぎ' : m === 'community_bus' ? 'コミュニティバス' : 'バス');
      const dispName = (n) => getDisplayStationName(n, userLang);
      const segments = result.segments.map((s, i) => {
        const stops = (s.stops && s.stops.length ? s.stops : [s.fromStop, s.toStop]).map(dispName);
        const base = { step: i + 1, mode: s.mode, mode_label: modeLabel(s.mode), from: dispName(s.fromStop), to: dispName(s.toStop), stops };
        if (s.mode === 'bus') { base.operator = opLabel(s.operator); base.non_step_bus = s.non_step_bus; }
        else if (s.mode === 'train') { base.operator = userLang === 'en' ? 'Railway' : userLang === 'zh' ? '铁路' : '鉄道'; }
        else if (s.mode === 'community_bus') {
          base.operator = getCommunityBusDisplayName(s.bus, userLang);
          base.municipality = s.municipality ? getMunicipalityDisplayName(s.municipality, userLang) : s.municipality;
          base.website = s.website;
          base.non_step_bus = null;
        }
        else if (s.mode === 'transfer') { base.note = userLang === 'en' ? 'Walk transfer' : userLang === 'zh' ? '步行换乘' : s.note; }
        return base;
      });
      // コミュニティバス利用時のバリアフリー注意喚起（車椅子対応は自治体サイトで確認）
      const hasCommunityBus = segments.some(s => s.mode === 'community_bus');
      const communityBusNote = hasCommunityBus
        ? (userLang === 'en' ? '🚌 Community bus segment: small vehicles; wheelchair / low-floor availability varies — check the official municipal page.'
          : userLang === 'zh' ? '🚌 社区公交区间：多为小型车辆；轮椅/低地板车辆可用性因线路而异，请查看各自治体官网。'
          : '🚌 コミュニティバス区間: 小型車両が中心です。車椅子・低床バスの有無は系統により異なります。自治体公式サイトでご確認ください。')
        : undefined;
      // バリアフリー総評: バスセグメントのみ評価（電車は別途要確認）
      const busSegs = segments.filter(s => s.mode === 'bus');
      const allNonStep = busSegs.length > 0 && busSegs.every(s => s.non_step_bus);
      const barrierFreeNote = userLang === 'en'
        ? (allNonStep
          ? 'All bus segments operate non-step (step-free) buses — easier boarding for users with limited mobility.'
          : 'Some bus segments may not operate non-step buses. Please check with the operator or look for non-step designated services.')
        : userLang === 'zh'
          ? (allNonStep
            ? '所有公交区段均运行无障碍低地板（无台阶）巴士——便于行动不便者乘车。'
            : '部分公交区段可能未运行无障碍巴士。请向运营商确认或选择无障碍指定班次。')
          : (allNonStep
            ? '全区間でノンステップバス（段差なし）が運行されています。足の悪い方の乗車が容易です。'
            : '一部区間でノンステップバスが運行されていない可能性があります。各事業者へご確認いただくか、ノンステップ指定便をご利用ください。');
      const hasBusSeg = segments.some(s => s.mode === 'bus' || s.mode === 'community_bus');
      // バス区間のない純粋な電車フォールバックでは「バス→電車→バス」と表示しない
      const crossModal = (result.isCrossModal && hasBusSeg) ? (userLang === 'en' ? ' (bus→train→bus cross-modal)' : userLang === 'zh' ? '（公交→电车→公交 跨方式换乘）' : '（バス→電車→バスの横断乗り継ぎ）') : '';
      // 指定乗り物の経路が無く代替した場合の案内
      const vehicleFallbackNote = result.vehicleFallback ? (userLang === 'en'
        ? `No ${result.vehicleRequested} route found — substituted with another mode.`
        : userLang === 'zh'
        ? `未找到${result.vehicleRequested}路线，已用其他交通方式替代。`
        : `指定の乗り物（${result.vehicleRequested}）の経路が見つからず、他の交通手段で代替しました。`) : undefined;
      // #24: バス停を転々とする無意味な複雑バス連鎖（例: 羽田→新宿で港湾バースを5連続乗継）を
      // そのまま提示せず、「バス直行なし」を明示して鉄道ルートを推奨する。
      const noDirectBusNote = result.complexBusChain ? (userLang === 'en'
        ? '🚌 No direct bus service — the found route chains 3+ local bus segments (e.g. harbor berths), which is impractical. Prefer the railway route below (or an airport limousine bus).'
        : userLang === 'zh'
        ? '🚌 无直达公交——检索结果需连续换乘3段以上区内公交（如港区泊位），不切实际。建议优先选择下方的铁路路线（或机场利木津巴士）。'
        : '🚌 バス直行便はありません。検索された経路は3連続以上のバス乗り継ぎ（港湾バース等）で非現実的なため、下記の鉄道路線（または空港リムジンバス）をご利用ください。') : undefined;
      // 🚌 乗り物指定優先の進言ブロック（better_alternative）
      let betterAlternativeBlock = undefined;
      if (result.betterAlternative && result.betterAlternative.exists) {
        const ba = result.betterAlternative;
        const modeLabelFor = (m) => userLang === 'en'
          ? (m === 'train' ? 'Train' : m === 'community_bus' ? 'Community bus' : m === 'ferry' ? 'Ferry' : 'Bus')
          : userLang === 'zh'
            ? (m === 'train' ? '电车' : m === 'community_bus' ? '社区公交' : m === 'ferry' ? '水上巴士' : '公交')
            : (m === 'train' ? '電車' : m === 'community_bus' ? 'コミュニティバス' : m === 'ferry' ? '水上バス' : 'バス');
        const prefLabel = modeLabelFor(ba.preferred_mode);
        const altLabel = modeLabelFor(ba.recommended_mode);
        const reason = userLang === 'en'
          ? `💡 Better alternative: ${altLabel} saves ${ba.transfers_saved} transfer(s) and ~${ba.estimated_minutes_saved} min vs. your requested ${prefLabel}.`
          : userLang === 'zh'
            ? `💡 更优方案：相比您指定的${prefLabel}，使用${altLabel}可减少 ${ba.transfers_saved} 次换乘、约 ${ba.estimated_minutes_saved} 分钟。`
            : `💡 より良い案：${prefLabel}指定より${altLabel}の方が乗換 ${ba.transfers_saved} 回・約 ${ba.estimated_minutes_saved} 分短縮できます。`;
        const altSegs = (ba.alt_segments || []).map((s, i) => {
          const stops = (s.stops && s.stops.length ? s.stops : [s.fromStop, s.toStop]).map(n => getDisplayStationName(n, userLang));
          const base = { step: i + 1, mode: s.mode, mode_label: modeLabel(s.mode), from: getDisplayStationName(s.fromStop, userLang), to: getDisplayStationName(s.toStop, userLang), stops };
          if (s.mode === 'bus') { base.operator = opLabel(s.operator); base.non_step_bus = s.non_step_bus; }
          else if (s.mode === 'train') { base.operator = userLang === 'en' ? 'Railway' : userLang === 'zh' ? '铁路' : '鉄道'; }
          else if (s.mode === 'community_bus') {
            base.operator = getCommunityBusDisplayName(s.bus, userLang);
            base.municipality = s.municipality ? getMunicipalityDisplayName(s.municipality, userLang) : s.municipality;
            base.website = s.website;
            base.non_step_bus = null;
          }
          else if (s.mode === 'transfer') { base.note = userLang === 'en' ? 'Walk transfer' : userLang === 'zh' ? '步行换乘' : s.note; }
          return base;
        });
        betterAlternativeBlock = {
          note: reason,
          recommended_mode: ba.recommended_mode,
          preferred_mode: ba.preferred_mode,
          transfers_saved: ba.transfers_saved,
          estimated_minutes_saved: ba.estimated_minutes_saved,
          route: altSegs
        };
      }
      const est = computeBusEstimate(result.segments, userLang);
      const combinedNote = [crossModal, est.excessive_transfers_note].filter(Boolean).join(' ') || undefined;
      return jsonResponse({
        status: 'SUCCESS', detected_language: userLang,
        transfer: true,
        found: true,
        cross_modal: result.isCrossModal || false,
        from: getDisplayStationName(result.fromNode, userLang), to: getDisplayStationName(result.toNode, userLang),
        transfers: est.transfers, // 🔴 同一駅なら -1 にならないようにクランプ
        estimated_minutes: est.estimated_minutes,
        estimated_minutes_is_estimate: est.estimated_minutes_is_estimate,
        estimated_minutes_basis: est.estimated_minutes_basis,
        estimated_minutes_note: est.estimated_minutes_note,
        excessive_transfers: est.excessive_transfers,
        excessive_transfers_note: est.excessive_transfers_note,
        route: segments,
        barrier_free_note: barrierFreeNote,
        note: combinedNote,
        no_direct_bus: result.complexBusChain || undefined,
        no_direct_bus_note: noDirectBusNote,
        vehicle_fallback: result.vehicleFallback || undefined,
        vehicle_fallback_note: vehicleFallbackNote,
        vehicle_requested: result.vehicleRequested || 'any',
        better_alternative: betterAlternativeBlock,
        community_bus_access: cbAccess.length ? cbAccess : undefined,
        community_bus_note: communityBusNote,
        // 公的機関の検索案内（到着地バス停名を基準に表示）
        gov_facility_search_support: buildGovFacilitySearchSupport(null, userLang, getDisplayStationName(result.toNode, userLang)),
        data_source: 'ODPT BusroutePattern + BusTimetable + odpt:Station/odpt:BusstopPole (geo-link) + コミュニティバス駅接続(自治体公式データ)',
        ai_transit_advice: aiAdvice,
        test_mode: testAdv.testMode,
        simulated_failure_type: testAdv.failureType || undefined,
        origin_bus_stop_walk: nearestBusWalk,
        location_quality: locQuality,
        privacy_note: privacyNote
      });
    } catch (error) {
      // 🔴 v2.58.21: キャンセル（AbortSignal）で中断された場合は API エラーにせず CANCELLED を返す
      if (isAbortError(error, signal)) {
        return cancelledResponse(userLang);
      }
      // 🔴 #95: 内部エラー（実装バグ）はブレーカー失敗として数えない（#91 方針との整合）。
      if (!isInternalError(error)) odptBreaker.onFailure(error);
      return handleApiError(error, { userLang });
    }
  }
  const userLang = resolveLang(args) || detectLanguage(busstopName) || 'ja';
  if (isAbortError(null, signal)) return cancelledResponse(userLang);
  const parsedTest = parseTestMode({ from: busstopName, to: '', '-test': args['-test'], test: args.test, test_mode: args.test_mode });
  const testAdv = buildTestAdvice(parsedTest.simulatedFailure, userLang);
  const aiAdvice = await getTransitAdvice(testAdv, userLang);
  // バス停単体検索でも、津波・地震（複合災害含む）時は通常の乗車候補を提示しない（#156）。
  if (testAdv.primaryDisasterHazard === 'tsunami' || testAdv.primaryDisasterHazard === 'earthquake' || isEarthquakeSimulation(testAdv)) {
    const busHazard = testAdv.primaryDisasterHazard === 'tsunami' ? 'tsunami' : 'earthquake';
    return await buildEarthquakeSafetyResponse('ground', userLang, {
      busstop_name: busstopName,
      hazardType: busHazard,
      simulated_failure_type: parsedTest.simulatedFailure,
      ...(testAdv.compoundHazards.length > 1 ? { compound_hazards: testAdv.compoundHazards } : {}),
    });
  }
  // ブレーカーOPENでもハードコード（JRバス関東・コミュニティバス）は fetchAllBuses 内で提供されるため、
  // ここでは弾かない（ODPT断でも ちぃばす 等のコミュニティバス検索は可能）。
  try {
    const cached = cache.get(cache.busData.key);
    let buses, okCount, failCount, hcCount;
    if (cached) {
      buses = cached.merged; okCount = cached.okCount; failCount = cached.failCount; hcCount = cached.hcCount || 0;
      // キャッシュ命中は ODPT の成功ではない。OPEN / HALF-OPEN をここで解消しない。
    } else {
      const r = await fetchAllBuses(userLang, signal);
      buses = r.merged; okCount = r.okCount; failCount = r.failCount; hcCount = r.hcCount || 0;
      // 🔴 v2.58.40: ODPT を一度も叩いていない（ブレーカー OPEN のハードコードのみ）結果は
      //   通常 TTL（10 分）でキャッシュしない。復旧を最大 10 分遅らせ、劣化結果を固定化するため。
      //   また ODPT 未試行で odptBreaker.onSuccess() を呼ぶと OPEN を強制 CLOSED 化していた（実測）。
      if (r.degraded) {
        // ブレーカー OPEN のハードコードのみ応答は短い TTL だけ保持し、ブレーカーの状態は変更しない。
        cache.set(cache.busData.key, r, 5000);
      } else if (okCount > 0) {
        cache.set(cache.busData.key, r, cache.busData.ttl);
        odptBreaker.onSuccess();
      }
    }
    // 取得できた事業者ラベル（ODPT 3社 + hardCoded GTFSソース）
    const operatorSumm = [
      ...BUS_OPERATORS.map(o => ({ operator: o.id, label: userLang === 'en' ? o.labelEn : userLang === 'zh' ? o.labelZh : o.label, website: o.website })),
      ...BUS_GTFS_SOURCES.filter(s => s.hardCoded).map(s => ({ operator: s.operatorId, label: userLang === 'en' ? s.labelEn : userLang === 'zh' ? s.labelZh : s.label, website: s.website, hardcoded: true })),
      ...BUS_GTFS_SOURCES.filter(s => !s.hardCoded && s.url).map(s => ({ operator: s.operatorId, label: userLang === 'en' ? s.labelEn : userLang === 'zh' ? s.labelZh : s.label, website: s.website, gtfs: true }))
    ];
    const dataSourceNote = `ODPT Bus (${okCount}/${BUS_OPERATORS.length} 事業者取得成功)` + (failCount > 0 ? ` / ${failCount}社取得失敗` : '') + (hcCount > 0 ? ` + GTFS-JP(${hcCount}ソース: JRバス関東・都内コミュニティバス・川崎市バス・関東バス等)` : '');

    // 🔴 足の悪いユーザー向けバリアフリー注意喚起（odpt:Bus に車椅子/低床情報は無いため案内のみ）
    const barrierFreeNote = userLang === 'en'
      ? 'Note: ODPT bus data does not include wheelchair/low-floor info. Please check the operator website or contact the bus office for step-free / priority-seat availability.'
      : userLang === 'zh'
        ? '注意：ODPT 公交数据不含轮椅/低地板车辆信息。无障碍乘车（有无台阶、优先座位）请在各公司官网或致电营业所确认。'
        : 'ご案内：ODPTのバスデータには車椅子対応・低床バス等の情報は含まれません。段差の有無や優先席の利用は、各事業者ウェブサイトまたは営業所へお問い合わせください。';

    if (!busstopName) {
      return jsonResponse({
        status: "SUCCESS", detected_language: userLang,
        total: buses.length,
        operators: operatorSumm,
        bus_routes: buses.slice(0, 20).map(b => ({
          note: getDisplayStationName(b['odpt:note'] || b._displayNote, userLang), route: (b['odpt:busroute'] && !b['odpt:busroute'].includes('stop-fallback') && !b._busstopFallback) ? b['odpt:busroute'] : undefined, number: b['odpt:busNumber'],
          operator: b._communityBus
            ? getCommunityBusDisplayName(b._operatorLabel.label, userLang)
            : (userLang === 'en' ? b._operatorLabel.labelEn : userLang === 'zh' ? b._operatorLabel.labelZh : b._operatorLabel.label),
          website: b._communityBusUrl || b._operatorLabel.website || undefined,
          community_bus: b._communityBus ? true : undefined,
          municipality: b._municipality ? getMunicipalityDisplayName(b._municipality, userLang) : undefined
        })),
        barrier_free_note: barrierFreeNote,
        data_source: dataSourceNote,
        fallback_url: "https://www.kotsu.metro.tokyo.jp/bus/",
        ai_transit_advice: aiAdvice,
        test_mode: testAdv.testMode,
        simulated_failure_type: testAdv.failureType || undefined
      });
    }
    // 英語・中国語のバス停名を日本語に解決（O(1) 逆引き辞書を使用）
    const resolveBusStopLang = (input) => {
      const trimmed = String(input || '').trim();
      if (!trimmed) return trimmed;
      const norm = normalizeBusStop(trimmed);
      return lookupBusDisplayNameReverse(trimmed, norm) || trimmed;
    };
    const resolvedBusstop = resolveBusStopLang(busstopName);
    const busstopVariants = (input) => {
      const norm = normalizeStationName(input);
      return [input, norm].filter((v, i, a) => a.indexOf(v) === i);
    };
    // 🔴 前方一致（入力で始まるバス停）を最優先。部分一致のみの同名ノイズ
    // （例: 「大門」検索で埼玉の「野火止大門」「高松大門通り」が混ざる問題）を除外する。
    // 前方一致にヒットが無い場合のみ、従来の部分一致にフォールバックする。
    const matchedAll = buses.filter(b => {
      return busstopVariants(resolvedBusstop).some(v => {
        const stripped = v.replace(/(停留所|バス停|駅)$/, '');
        return b._searchKeys.some(k => k.includes(v) || (stripped !== v && k.includes(stripped)));
      });
    });
    const matchedPrefix = buses.filter(b => {
      return busstopVariants(resolvedBusstop).some(v => {
        const stripped = v.replace(/(停留所|バス停|駅)$/, '');
        return b._searchKeys.some(k => k.startsWith(v) || (stripped !== v && k.startsWith(stripped)));
      });
    });
    // 「駅前」サフィックスのバス停（例: 大門駅前）を先頭に並べ替え。
    // 同名バス停が複数地域にある場合、駅に直結するバス停が最上位に来るようにする。
    const matchedPrefixSorted = [...matchedPrefix].sort((a, b) => {
      const aKey = String((a._searchKeys || [])[0] || '');
      const bKey = String((b._searchKeys || [])[0] || '');
      const aStation = /駅前$/.test(aKey) ? 0 : 1;
      const bStation = /駅前$/.test(bKey) ? 0 : 1;
      return aStation - bStation;
    });
    let matched = matchedPrefixSorted.length > 0 ? matchedPrefixSorted : matchedAll;
    // 完全一致を前方一致候補より優先する。
    const exactQueryVariants = busstopVariants(resolvedBusstop).map(v => v.replace(/(停留所|バス停|駅)$/, ''));
    const exact = matched.filter(b => {
      const names = [b['odpt:note'], b._displayNote].filter(Boolean);
      return names.some(name => exactQueryVariants.includes(name))
        || (b._searchKeys || []).some(key => exactQueryVariants.includes(key));
    });
    let exactAmbiguous = false;
    if (exact.length > 0) {
      const exactNames = [...new Set(exact.map(b => b['odpt:note'] || b._displayNote).filter(Boolean))];
      const exactOperators = [...new Set(exact.map(b => b._operatorId).filter(Boolean))];
      exactAmbiguous = exactOperators.length > 1;
      matched = exact;
    }
    // 一意に解決できないバス停は先頭候補を勝手に採用しない。
    // 同一停名が複数事業者・地域に存在する場合は、候補を返して再入力を促す。
    const matchedNames = [...new Set(matched.map(b => b['odpt:note'] || b._displayNote).filter(Boolean))];
    const matchedOperators = [...new Set(matched.map(b => b._operatorId).filter(Boolean))];
    // 同じ停留所名が複数レコードに現れるのは、同一事業者の別系統が
    // 同じ停留所を共有している場合がある。その場合は曖昧扱いにしない。
    if (exactAmbiguous || (matchedNames.length > 1 && matchedOperators.length > 1)) {
      const label = userLang === 'en' ? 'Multiple bus stops match the input. Please choose one.'
        : userLang === 'zh' ? '有多个公交站符合输入，请选择一个。'
        : '複数のバス停が一致しました。候補を選択してください。';
      const ambiguousResp = buildErrorResponse('AMBIGUOUS_BUS_STOP', label, {
        userLang,
        disambiguation: {
          input: busstopName,
          candidates: matchedNames.slice(0, 20).map(name => getDisplayStationName(name, userLang))
        }
      });
      ambiguousResp.detected_language = userLang;
      ambiguousResp.busstop = busstopName;
      ambiguousResp.data_source = dataSourceNote;
      ambiguousResp.fallback_url = 'https://www.kotsu.metro.tokyo.jp/bus/';
      return jsonResponse(ambiguousResp);
    }
    // 🔴 0件時の案内改善: 入力に部分一致する実在バス停を類似候補として提示
    // （例: 「合羽橋」→「合羽坂下」「浅草」→「浅草雷門」等）。
    // ODPT に同名バス停が無い場合でも、最寄りの実在バス停名を教えることで
    // ユーザーが正しい乗車バス停を特定できる。
    let nearbySuggestions = undefined;
    if (matched.length === 0) {
      const q = resolvedBusstop.replace(/(停留所|バス停|駅)$/, '');
      // #46: 類似候補をスコアリングして上位のみ提示（先頭1文字だけの雑な一致を排除）。
      // 1) 入力が停名に含まれる 2) 共通接頭辞長 3) 編集距離（Levenshtein）
      // 4) 「駅前」「駅」サフィックス付き停名を優先 5) 上位5件に制限
      if (q.length >= 2) {
        const seen = new Set();
        const cands = [];
        for (const b of buses) {
          for (const k of (b._searchKeys || [])) {
            // 生データの系統名・ID付きノイズ（「系統名:数字:停留所」等）は候補から除外
            if (!k || seen.has(k) || /[：:〜→|]/.test(k)) continue;
            const stripped = k.replace(/(停留所|バス停|駅)$/, '');
            let prefixLen = 0;
            const maxP = Math.min(q.length, stripped.length);
            while (prefixLen < maxP && q[prefixLen] === stripped[prefixLen]) prefixLen++;
            const dist = levenshteinDist(q, stripped);
            let score = 0;
            if (stripped.includes(q)) score += 20;          // 入力が停名の一部（「浅草」→「浅草雷門」）
            if (prefixLen >= 2) score += prefixLen * 4;     // 共通接頭辞2文字以上は強い一致
            else if (prefixLen === 1) score += 1;           // 1文字一致は最低限のみ
            if (dist === 0) score += 15;
            else if (dist <= 1) score += 10;
            else if (dist === 2) score += 5;
            else if (dist === 3) score += 2;
            if (/駅前$/.test(k)) score += 2;                // 駅直結バス停を優先
            else if (/駅$/.test(k)) score += 1;
            // 閾値: 関連が薄い候補（例: 「佐倉」→「阿佐ヶ谷駅前」「越生」→「鶴見駅」の
            // 1文字一致・編集距離2のみ）は除外。2文字クエリで距離2はほぼ無関係。
            if (score >= 8) {
              seen.add(k);
              cands.push({ k, score });
            }
          }
        }
        if (cands.length) {
          cands.sort((a, b) => b.score - a.score);
          const label = userLang === 'en' ? 'Similar nearby bus stops'
            : userLang === 'zh' ? '相近的公交站名' : '類似する近隣のバス停';
          const localized = cands.slice(0, 5)
            .map(c => getDisplayStationName(c.k, userLang))
            .filter(s => userLang === 'ja' || (userLang === 'zh' ? !/[\u3040-\u30ff]/.test(s) : !/[\u3040-\u30ff\u3400-\u9fff]/.test(s)));
          nearbySuggestions = localized.length ? { note: label, stops: localized } : undefined;
        }
      }
    }
    // 🔴 標柱別時刻表（odpt:BusstopPoleTimetable）: 一致したバス停の標柱ごとの発車時刻を補足。
    // 取得失敗や該当なしは従来どおり応答（stop_timetable を出さない）。
    let stopTimetable;
    // 🔴 v2.58.40: 標柱時刻表（ODPT）はブレーカー OPEN 中は取得しない（ハードコード検索を OPEN 中に ODPT へ繋げない）。
    if (matched.length > 0 && odptBreaker.canExecute()) {
      const poleCached = cache.get(cache.busPoleTimetable.key);
      if (poleCached) odptBreaker.releaseHalfOpenProbe();
      try {
        const poleEntries = poleCached || await fetchBusstopPoleTimetables(signal);
        const stopKey = (resolvedBusstop || busstopName).replace(/(停留所|バス停|駅)$/, '');
        const filtered = poleEntries.filter((e) => e.stop.includes(stopKey) || (stopKey.length >= 2 && stopKey.includes(e.stop)));
        if (filtered.length) {
          const poleOpLabel = (opId) => { const o = BUS_OPERATORS.find((x) => x.id === opId); return o ? (userLang === 'en' ? o.labelEn : userLang === 'zh' ? o.labelZh : o.label) : opId; };
          stopTimetable = {
            note: userLang === 'en' ? 'Per-bus-stop-pole timetable (odpt:BusstopPoleTimetable)'
              : userLang === 'zh' ? '各公交站牌时刻表（odpt:BusstopPoleTimetable）'
              : 'バス停(標柱)別の時刻表（odpt:BusstopPoleTimetable）',
            entries: filtered.slice(0, 15).map((e) => ({
              stop: getDisplayStationName(e.stop, userLang),
              direction: getDisplayStationName(e.direction, userLang),
              route: e.route && !e.route.includes('stop-fallback') ? e.route : undefined,
              operator: poleOpLabel(e.operator),
              departures: e.departures.slice(0, 12),
              non_step_bus: e.non_step_known ? e.non_step : undefined
            }))
          };
        }
      } catch (_) { /* 標柱時刻表の取得失敗は無視（従来どおり応答） */ }
    }
    return jsonResponse({
      status: "SUCCESS", detected_language: userLang,
      busstop: busstopName,
      resolved_busstop: resolvedBusstop !== busstopName ? resolvedBusstop : undefined,
      total: matched.length,
      nearby_suggestions: nearbySuggestions,
      stop_timetable: stopTimetable,
      // 公的機関の検索案内: バス停名を基準に表示する（ご老人等が「バス停名」で公的機関を探すケースに対応。v2.36.3）
      // 多言語チェック（probe-all-lang）が英語・中国語応答に日本語名が残るのを弾くため、言語別表示名で渡す。
      gov_facility_search_support: buildGovFacilitySearchSupport(null, userLang, getDisplayStationName(resolvedBusstop || busstopName, userLang)),
      operators: operatorSumm,
      bus_routes: matched.slice(0, 20).map(b => ({
        note: getDisplayStationName(b['odpt:note'] || b._displayNote, userLang), route: (b['odpt:busroute'] && !b['odpt:busroute'].includes('stop-fallback') && !b._busstopFallback) ? b['odpt:busroute'] : undefined, number: b['odpt:busNumber'],
        frequency: b['odpt:frequency'],
        operator: b._communityBus
          ? getCommunityBusDisplayName(b._operatorLabel.label, userLang)
          : (userLang === 'en' ? b._operatorLabel.labelEn : userLang === 'zh' ? b._operatorLabel.labelZh : b._operatorLabel.label),
        website: b._communityBusUrl || b._operatorLabel.website || undefined,
        community_bus: b._communityBus ? true : undefined,
        municipality: b._municipality ? getMunicipalityDisplayName(b._municipality, userLang) : undefined
      })),
      barrier_free_note: barrierFreeNote,
      data_source: dataSourceNote,
      fallback_url: "https://www.kotsu.metro.tokyo.jp/bus/",
      ai_transit_advice: aiAdvice,
      test_mode: testAdv.testMode,
      simulated_failure_type: testAdv.failureType || undefined,
      nearest_bus_stop_walk: nearestBusWalk,
      location_quality: locQuality,
      privacy_note: privacyNote
    });
    } catch (error) {
      // 🔴 v2.58.21: キャンセル（AbortSignal）で中断された場合は API エラーにせず CANCELLED を返す
      if (isAbortError(error, signal)) {
        return cancelledResponse(userLang);
      }
      // 🔴 #95: 内部エラー（実装バグ）はブレーカー失敗として数えない（#91 方針との整合）。
      if (!isInternalError(error)) odptBreaker.onFailure(error);
      return handleApiError(error, { userLang });
    }
}

