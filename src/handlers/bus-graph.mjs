/**
 * バス・横断乗り継ぎグラフ構築・経路探索モジュール（bus.mjs から分割）
 * 転送グラフ・鉄道名グラフ・重み付きダイクストラ・セグメント構築・スコア計算・レーベンシュタイン距離。
 * 依存方向: bus-graph → bus-fetch / search-route / data / lib/heap
 */
import { RAILWAY_LINES } from '../data/railway-lines.mjs';
import { MinHeap } from '../lib/heap.mjs';
import { normalizeBusStop } from './bus-fetch.mjs';
import { findShortestPath } from './search-route.mjs';

export { MinHeap };

const _transferGraphCache = new WeakMap();

export function buildTransferGraph(patterns) {
  if (Array.isArray(patterns) && _transferGraphCache.has(patterns)) {
    return _transferGraphCache.get(patterns);
  }
  const adj = new Map(); // stopName -> Set(neighborStopName)
  const stopToPatterns = new Map(); // stopName -> [{operator, patternId, stops: [normName,...]}]
  const addEdge = (a, b) => {
    // 有向エッジ: 路線の進行方向（a→b）のみ。無向にすると逆走区間を提案してしまう。
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a).add(b);
  };
  for (const p of patterns) {
    // 停留所名を正規化。空文字（odpt:note 欠損等）はスキップし、前の有効停留所から
    // 次の有効停留所へエッジを張る（中間欠損による「飛び越し隣接」を防ぐ）。
    // 正規化済みの停車順は系統ごとに1回だけ計算して全停留所で共有する。
    const normStops = p.stops.map(x => normalizeBusStop(x.name)).filter(Boolean);
    let prevValid = null;
    for (const raw of p.stops) {
      const s = normalizeBusStop(raw.name);
      if (!s) continue; // 空名称はスキップ
      if (!stopToPatterns.has(s)) stopToPatterns.set(s, []);
      stopToPatterns.get(s).push({ operator: p.operator, patternId: p.patternId, stops: normStops });
      if (prevValid) addEdge(prevValid, s);
      prevValid = s;
    }
  }
  const graph = { adj, stopToPatterns };
  if (Array.isArray(patterns)) {
    _transferGraphCache.set(patterns, graph);
  }
  return graph;
}

let _baseTrainNameGraph = null;

export function buildTrainNameGraph() {
  if (!_baseTrainNameGraph) {
    const adj = new Map(); // stationName -> Set(neighborStationName)
    const add = (a, b) => {
      if (!adj.has(a)) adj.set(a, new Set());
      if (!adj.has(b)) adj.set(b, new Set());
      adj.get(a).add(b);
      adj.get(b).add(a);
    };
    for (const stations of Object.values(RAILWAY_LINES)) {
      for (let i = 0; i < stations.length - 1; i++) add(stations[i], stations[i + 1]);
    }
    // 路線間乗換: 同一駅名に複数路線が来る場合、それらの隣接を駅名レベルで統合
    const stationToLines = {};
    for (const [line, stations] of Object.entries(RAILWAY_LINES)) {
      for (const st of stations) {
        if (!stationToLines[st]) stationToLines[st] = [];
        stationToLines[st].push(line);
      }
    }
    for (const [st, lines] of Object.entries(stationToLines)) {
      if (lines.length >= 2) {
        const neighbors = new Set();
        for (const line of lines) {
          const arr = RAILWAY_LINES[line];
          const idx = arr.indexOf(st);
          if (idx > 0) neighbors.add(arr[idx - 1]);
          if (idx < arr.length - 1) neighbors.add(arr[idx + 1]);
        }
        neighbors.delete(st);
        for (const n of neighbors) add(st, n);
      }
    }
    _baseTrainNameGraph = adj;
  }
  // 呼び出し側（bus.mjs）が駅ノードを追加するため、キャッシュ本体を汚染しない浅いクローンを返す
  const clone = new Map();
  for (const [k, s] of _baseTrainNameGraph) {
    clone.set(k, new Set(s));
  }
  return clone;
}

// ---------- 標柱時刻表（odpt:BusstopPoleTimetable） ----------
// バス停(標柱)ごとの発車時刻・ノンステップ有無を ODPT から取得・索引化（統一キャッシュ L1/L2・10分TTL）。
// 取得失敗時は stale キャッシュ、無ければ空配列を返し、searchBus の stop検索モードで `stop_timetable` を補足する。

export function findTransferPath(graph, fromStop, toStop, nonStepByPattern, nonStepByStop) {
  const { adj, stopToPatterns } = graph;
  if (!adj.has(fromStop) || !adj.has(toStop)) return null;
  // BFS（各ノードに到達するまでの親情報を保持）
  const prev = new Map(); // stop -> parentStop
  const q = [fromStop];
  prev.set(fromStop, null);
  while (q.length) {
    const cur = q.shift();
    if (cur === toStop) break;
    for (const nb of (adj.get(cur) || [])) {
      if (!prev.has(nb)) {
        prev.set(nb, cur);
        q.push(nb);
      }
    }
  }
  if (!prev.has(toStop)) return null;
  // 最短ノード列を逆順に復元
  const nodePath = [];
  let cur = toStop;
  while (cur !== null) {
    nodePath.unshift(cur);
    cur = prev.get(cur);
  }
  // 連続するノードを同一路線パターンでグループ化 → 1系統＝1セグメント
  const segments = [];
  let i = 0;
  while (i < nodePath.length - 1) {
    const a = nodePath[i], b = nodePath[i + 1];
    // a→b をカバーする路線パターンを探す（aの次がbであるもの）
    // 注意: buildTransferGraph で stops は normalizeBusStop 済み文字列配列に統一済み
    const via = (stopToPatterns.get(a) || []).find(p =>
      p.stops.some((s, idx) => idx < p.stops.length - 1 &&
        s === a && p.stops[idx + 1] === b)
    ) || (stopToPatterns.get(a) || []).find(p =>
      p.stops.some((s, idx) => idx < p.stops.length - 1 &&
        normalizeBusStop(s) === a && normalizeBusStop(p.stops[idx + 1]) === b)
    );
    if (!via) { i++; continue; }
    // このパターンで進めるだけ進む（連続区間を1セグメントに）
    const stops = via.stops.map(s => normalizeBusStop(s));
    let end = i + 1;
    while (end < nodePath.length - 1) {
      const c = nodePath[end], d = nodePath[end + 1];
      const ci = stops.indexOf(c), di = stops.indexOf(d);
      if (ci >= 0 && di === ci + 1) end++;
      else break;
    }
    const segStops = nodePath.slice(i, end + 1);
    const nonStepMap = nonStepByPattern[via.patternId] || {};
    // ノンステップ判定: その系統で「情報が得られた停留所のうち全てがノンステップ」なら true
    // （timetable カバレッジ不足で undefined の停留所は無視。一部でも非ノンステップがあれば false）
    const nonStep = segStops.every(s => {
      let v = nonStepMap[s];
      if (v === undefined && nonStepByStop) v = nonStepByStop[s];
      return v === true; // undefined / false は false 扱い
    });
    segments.push({
      operator: via.operator, patternId: via.patternId,
      fromStop: segStops[0], toStop: segStops[segStops.length - 1],
      stops: segStops,
      nonStep
    });
    i = end;
  }
  return segments.length ? segments : null;
}

export function findBusSegment(busGraph, a, b, nonStepByPattern, nonStepByStop) {
  const { stopToPatterns } = busGraph;
  const via = (stopToPatterns.get(a) || []).find(p =>
    p.stops.some((s, idx) => idx < p.stops.length - 1 && s === a && p.stops[idx + 1] === b)
  ) || (stopToPatterns.get(a) || []).find(p =>
    p.stops.some((s, idx) => idx < p.stops.length - 1 && normalizeBusStop(s) === a && normalizeBusStop(p.stops[idx + 1]) === b)
  );
  if (!via) return null;
  const nonStepMap = nonStepByPattern[via.patternId] || {};
  // 乗車区間 [a, b] の停留所のみを評価する（系統末端の欠損で全区間 false になるのを防止）
  const nonStep = [a, b].every(s => {
    let v = nonStepMap[s];
    if (v === undefined && nonStepByStop) v = nonStepByStop[s];
    return v === true;
  });
  return {
    operator: via.operator, patternId: via.patternId,
    fromStop: a, toStop: b, stops: [a, b], non_step_bus: nonStep
  };
}

export const VEHICLE_WEIGHTS = {
  bus:            { bus: 1, train: 3, link: 1, community_bus: 1, ferry: 3 },
  train:          { train: 1, bus: 3, link: 1, community_bus: 3, ferry: 3 },
  community_bus:  { community_bus: 1, bus: 2, train: 3, link: 1, ferry: 3 },
  ferry:          { ferry: 1, bus: 3, train: 3, link: 1, community_bus: 3 },
  any:            { bus: 1, train: 1, link: 1, community_bus: 1, ferry: 1 }
};
export const VALID_VEHICLES = ['bus', 'train', 'community_bus', 'ferry', 'any'];

export function edgeTypeToMode(type) {
  if (type === 'link' || type === 'transfer') return 'link';
  return type; // bus / train / community_bus / ferry はそのまま
}

export function findWeightedPath(adj, fromNode, toNode, weights, busGraph, nonStepByPattern, nonStepByStop, cbStopToBus) {
  const dist = new Map(); // node -> best cost
  const prev = new Map(); // node -> parentNode
  const pq = new MinHeap();
  dist.set(fromNode, 0);
  prev.set(fromNode, null);
  pq.push({ node: fromNode, cost: 0 });
  while (pq.size()) {
    const { node: cur, cost: curCost } = pq.pop();
    if (curCost > (dist.get(cur) ?? Infinity)) continue;
    if (cur === toNode) break;
    for (const e of (adj.get(cur) || [])) {
      const mode = edgeTypeToMode(e.type);
      const w = weights[mode] !== undefined ? weights[mode] : 1;
      const nc = curCost + w;
      if (nc < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, nc);
        prev.set(e.to, { from: cur, edgeType: e.type });
        pq.push({ node: e.to, cost: nc });
      }
    }
  }
  if (!prev.has(toNode)) return { found: false, score: Infinity };
  // ノード列を復元
  const nodePath = [];
  const edgePath = [];
  let cur = toNode;
  while (cur !== null) {
    nodePath.unshift(cur);
    const p = prev.get(cur);
    if (p) edgePath.unshift({ from: p.from, to: cur, type: p.edgeType });
    cur = p ? p.from : null;
  }
  // 探索時に選択したエッジ種別をそのまま使ってセグメント化する。
  // 同一ノード間に train/link 等が複数存在しても、隣接リストの先頭を再推測しない。
  const segments = buildSegmentsFromPath(nodePath, edgePath, adj, busGraph, nonStepByPattern, nonStepByStop, cbStopToBus);
  return { found: true, nodePath, edgePath, segments, score: dist.get(toNode) };
}

export function buildSegmentsFromPath(nodePath, edgePath, adj, busGraph, nonStepByPattern, nonStepByStop, cbStopToBus) {
  const segments = [];
  let i = 0;
  while (i < nodePath.length - 1) {
    const a = nodePath[i], b = nodePath[i + 1];
    const selectedEdge = edgePath?.[i];
    const type = selectedEdge?.type || 'bus';
    if (type === 'link') {
      segments.push({ mode: 'transfer', fromStop: a, toStop: b, note: '徒歩乗り継ぎ' });
      i++;
    } else if (type === 'train') {
      let end = i + 1;
      while (end < nodePath.length - 1) {
        const nextType = edgePath?.[end]?.type;
        if (nextType === 'train') end++;
        else break;
      }
      const stops = nodePath.slice(i, end + 1);
      // 鉄道ルートエンジンで路線単位に分割（乗換回数を正確に表示するため）。
      // バスグラフの train エッジは路線情報を持たないため、区間両端を再ルーティングする。
      const rr = findShortestPath(stops[0], stops[stops.length - 1]);
      if (rr && rr.path && rr.path.length >= 2 && rr.lines && rr.lines.length >= 1 && rr.path[0] === stops[0] && rr.path[rr.path.length - 1] === stops[stops.length - 1]) {
        let curLine = null;
        let curStops = null;
        for (let k = 0; k < rr.lines.length; k++) {
          const isWalk = !!(rr.walkEdges && rr.walkEdges[k]);
          if (!isWalk && rr.path[k] === rr.path[k + 1]) continue;
          const ln = isWalk ? '🚶 徒歩連絡' : rr.lines[k];
          if (curLine === null) {
            curLine = ln;
            curStops = [rr.path[k], rr.path[k + 1]];
          } else if (ln === curLine && !isWalk) {
            curStops.push(rr.path[k + 1]);
          } else {
            segments.push({ mode: curLine === '🚶 徒歩連絡' ? 'transfer' : 'train', fromStop: curStops[0], toStop: curStops[curStops.length - 1], stops: curStops });
            curLine = ln;
            curStops = [rr.path[k], rr.path[k + 1]];
          }
        }
        if (curStops && curStops.length >= 2) {
          segments.push({ mode: curLine === '🚶 徒歩連絡' ? 'transfer' : 'train', fromStop: curStops[0], toStop: curStops[curStops.length - 1], stops: curStops });
        }
      } else {
        segments.push({ mode: 'train', fromStop: stops[0], toStop: stops[stops.length - 1], stops });
      }
      // end は鉄道区間の終点ノードであり、後続の異モードエッジ edgePath[end] の始点（#136）
      i = end;
    } else if (type === 'community_bus') {
      const edgeMetaMap = cbStopToBus?._edgeMeta instanceof Map ? cbStopToBus._edgeMeta : null;
      let activeCands = edgeMetaMap?.get(`${nodePath[i]}\t${nodePath[i + 1]}`) || null;
      let end = i + 1;
      while (end < nodePath.length - 1) {
        const nextType = edgePath?.[end]?.type;
        // 🔴 末尾条件を外す（末尾ノードに達しただけで後続の bus 区間を飲み込んでいた）
        if (nextType !== 'community_bus') break;
        if (edgeMetaMap && activeCands && activeCands.length > 0) {
          const nextCands = edgeMetaMap.get(`${nodePath[end]}\t${nodePath[end + 1]}`) || [];
          const shared = activeCands.filter(c => nextCands.some(n => n.bus === c.bus && n.route === c.route));
          if (shared.length === 0) break; // 異系統へ移るため別セグメントとして分割
          activeCands = shared;
        }
        end++;
      }
      const stops = nodePath.slice(i, end + 1);
      const meta = (activeCands && activeCands[0]) || cbStopToBus[stops[0]] || cbStopToBus[stops[stops.length - 1]] || {};
      segments.push({
        mode: 'community_bus', fromStop: stops[0], toStop: stops[stops.length - 1], stops,
        bus: meta.bus, municipality: meta.municipality, website: meta.url, route: meta.route, non_step_bus: null
      });
      // end はコミュニティバス区間の終点ノードであり、後続エッジ edgePath[end] の始点（#136）
      i = end;
    } else {
      // bus区間: 同一系統（patternId）で連続する通常バスエッジは 1 セグメントへ結合する
      const busSeg = findBusSegment(busGraph, a, b, nonStepByPattern, nonStepByStop);
      if (busSeg) {
        const mergedStops = [a, b];
        let end = i + 1;
        while (end < nodePath.length - 1 && (edgePath?.[end]?.type || 'bus') === 'bus') {
          const nextA = nodePath[end];
          const nextB = nodePath[end + 1];
          const nextSeg = findBusSegment(busGraph, nextA, nextB, nonStepByPattern, nonStepByStop);
          if (nextSeg && nextSeg.patternId === busSeg.patternId && nextSeg.operator === busSeg.operator) {
            mergedStops.push(nextB);
            end++;
          } else {
            break;
          }
        }
        const nonStepMap = nonStepByPattern[busSeg.patternId] || {};
        const allNonStep = mergedStops.every(s => {
          let v = nonStepMap[s];
          if (v === undefined && nonStepByStop) v = nonStepByStop[s];
          return v === true;
        });
        segments.push({
          mode: 'bus',
          operator: busSeg.operator,
          patternId: busSeg.patternId,
          fromStop: mergedStops[0],
          toStop: mergedStops[mergedStops.length - 1],
          stops: mergedStops,
          non_step_bus: allNonStep
        });
        i = end;
      } else {
        segments.push({ mode: 'bus', fromStop: a, toStop: b, stops: [a, b], non_step_bus: null });
        i++;
      }
    }
  }
  return segments;
}

export function pathHasMode(segments, mode) {
  return segments.some(s => s.mode === mode);
}

export function scorePath(segments) {
  let transfers = 0, busStops = 0, trainStops = 0;
  for (const s of segments) {
    if (s.mode === 'bus' || s.mode === 'community_bus' || s.mode === 'ferry') {
      transfers++;
      if (s.mode === 'bus' || s.mode === 'community_bus') {
        busStops += Math.max(1, (s.stops ? s.stops.length : 2) - 1);
      }
    } else if (s.mode === 'train') {
      transfers++;
      trainStops += (s.stops ? s.stops.length : 2) - 1;
    } else if (s.mode === 'transfer') { /* link — 乗換カウント外 */ }
  }
  const estimatedMinutes = trainStops * 2 + busStops * 3;
  return { transfers: Math.max(0, transfers - 1), estimated_minutes: estimatedMinutes, bus_count: segments.filter(s => s.mode === 'bus').length, train_count: segments.filter(s => s.mode === 'train').length };
}


export function levenshteinDist(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return curr[b.length];
}

