/**
 * 経路探索グラフ・駅名解決エンジン（search-route.mjs から分割）
 * 駅名正規化・曖昧さ解決・かな解決索引・ダイクストラ経路探索・特急駅判定・ランドマーク解決。
 * 依存方向: route-graph → data / lib（他ハンドラ非依存）
 */
import { RAILWAY_LINES, WALK_TRANSFERS, LIGHT_TRANSFER_EDGES, CIRCULAR_LINES,
         AMBIGUOUS_STATION_NAMES, AMBIGUOUS_STATION_LINES, STATION_COORDS } from '../data/railway-lines.mjs';
import { STATION_COORDS_EXTRA } from '../data/station-coords-extra.mjs';
import { STATION_NAME_MAP, STATION_DISPLAY_NAMES, RAILWAY_NAME_MAP, ODPT_RAILWAY_NAME_MAP } from '../data/station-names.mjs';
import { LANDMARK_DEFS, LANDMARK_LOOKUP, DESTINATION_CULTURAL_FACILITIES,
         CULTURAL_CATEGORY_NAMES, DERIVED_CULTURAL_FACILITIES } from '../data/landmarks.mjs';
import { LIMITED_EXPRESS_KEYWORDS, LIMITED_EXPRESS_STATION_GUIDE, PRIVATE_EXPRESS_GUIDE } from '../data/misc.mjs';
import { getDisplayStationName, getLineDisplayName, reverseStationName } from '../lib/lang.mjs';
import { MinHeap } from '../lib/heap.mjs';
import { buildKanaIndex, kanaToStationCandidates } from '../lib/kana.mjs';

// かな（ひらがな・カタカナ）入力の解決索引を構築（ローマ字 en 表示名 → 日本語駅名）。
// 駅名辞書は不変データのため、モジュール読み込み時に1回だけ構築する。
buildKanaIndex(STATION_DISPLAY_NAMES);

export function resolveSuspendedLineNames(railwayId) {
  // 🔴 旧実装は ODPT 鉄道ID末尾ローマ字（例: TobuSkytree）と RAILWAY_NAME_MAP の値
  // （日本語路線名とローマ字が混在）を直接比較しており、決して一致しないため常に [] を返していた。
  // ODPT 鉄道ID → 日本語標準路線名の明示辞書 ODPT_RAILWAY_NAME_MAP を第一参照に修正（v2.51.0）。
  const rwKey = String(railwayId || '').replace(/^odpt\.Railway:/, '');
  if (!rwKey) return [];
  const canonicalName = ODPT_RAILWAY_NAME_MAP[rwKey];
  if (!canonicalName) return [];
  // グラフ内路線名（RAILWAY_LINES のキー）と一致するものを返す。
  // ODPT の路線IDがグラフの1路線に厳密対応する前提。RAILWAY_NAME_MAP は
  // 「駅名エイリアス／入力正規化」用なので、ここでは使わない（旧実装の混在値が原因）。
  return Object.keys(RAILWAY_LINES).filter(line => line === canonicalName);
}


export const STATION_TO_LINES = {};
for (const [lineName, stations] of Object.entries(RAILWAY_LINES)) {
  stations.forEach((st, idx) => {
    if (!STATION_TO_LINES[st]) STATION_TO_LINES[st] = [];
    STATION_TO_LINES[st].push({ line: lineName, index: idx, total: stations.length });
  });
}

// グラフ構築
// ハイパーノード方式: 各(駅, 路線)をノードとし、同一路線内の隣接駅を重み1の「乗車エッジ」、
// 同一駅での路線間を重み TRANSFER_PENALTY の「乗換エッジ」で結ぶ。
// これによりダイクストラは「乗換を避ける・最短時間」の経路を選べる。
const TRANSFER_PENALTY = 10; // 乗換1回 ≈ 駅数10個分（所要時間ペナルティ：実乗換5〜10分相当。v2.28.0で3→10に増強、乗換多数の遠回りを抑制しつつ「1乗換で大幅短縮」を正しく評価する）

// 軽量乗換（同一ホーム・改札内直結等で乗換負担が極めて軽い駅の路線ペア）。
// 通常の乗換エッジ（TRANSFER_PENALTY・乗換1回カウント）の代わりに、軽いコストのみ加算し
// 「乗換回数」にはカウントしない。これにより同コスト帯で乗換回数が少ない遠回りに
// 負ける問題を解消する（例: 新宿→多摩センター が 京王線→高幡不動→多摩モノレール の
// 乗換1回・92分 ではなく 京王線→調布→京王相模原線→京王多摩センター→徒歩連絡 の
// 約70分 を選べるようになる。v2.38.1 新規導入）
const GRAPH = {}; // キー: "駅@路線" または "駅"（隣接駅探索用に駅のみのインデックスも保持）
function addEdge(a, b, w) {
  if (!GRAPH[a]) GRAPH[a] = {};
  if (!GRAPH[b]) GRAPH[b] = {};
  GRAPH[a][b] = w;
  GRAPH[b][a] = w;
}
// 同一路線内の隣接駅を結ぶ（乗車エッジ）。重みは駅数ベース（隣接駅1駅=1）。
// 実距離ベースは座標未登録駅で不均一になるため使用しない。
function stationEdgeWeight(a, b) {
  return 1; // 均等重み（駅数ベース）。距離ベースは座標未登録駅で不均一になるため使用しない
}
// 周回路線（リング状に運行する路線）: 末尾駅と先頭駅も隣接エッジで結ぶ。
// 2026-08 v2.26.0: ディズニーリゾートライン（4駅を周回・1周約13分）で初適用。
for (const [lineName, stations] of Object.entries(RAILWAY_LINES)) {
  for (let i = 0; i < stations.length - 1; i++) {
    const a = `${stations[i]}@${lineName}`;
    const b = `${stations[i + 1]}@${lineName}`;
    addEdge(a, b, stationEdgeWeight(stations[i], stations[i + 1]));
  }
  // 周回: 最終駅 → 先頭駅 も隣接エッジ（例: 東京ディズニーシー・ステーション ⇔ リゾートゲートウェイ・ステーション）
  if (CIRCULAR_LINES.has(lineName) && stations.length >= 3) {
    const last = `${stations[stations.length - 1]}@${lineName}`;
    const first = `${stations[0]}@${lineName}`;
    addEdge(last, first, stationEdgeWeight(stations[stations.length - 1], stations[0]));
  }
}
// 6の字運転（都営大江戸線）: 環状部の起点・終点「都庁前」と「新宿西口」を接続する
// （駅列内重複を避けつつ、光が丘〜西新宿五丁目〜都庁前〜新宿西口〜東新宿〜…〜都庁前の実構造を再現）
if (RAILWAY_LINES['都営大江戸線']) {
  addEdge('都庁前@都営大江戸線', '新宿西口@都営大江戸線', stationEdgeWeight('都庁前', '新宿西口'));
}
// ラケット型環状運転（山万ユーカリが丘線）: 井野→公園を接続
if (RAILWAY_LINES['山万ユーカリが丘線']) {
  addEdge('井野@山万ユーカリが丘線', '公園@山万ユーカリが丘線', stationEdgeWeight('井野', '公園'));
}
// 同一駅での路線間を結ぶ（乗換エッジ）
for (const [st, entries] of Object.entries(STATION_TO_LINES)) {
  const nodes = entries.map(e => `${st}@${e.line}`);
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      // 軽量乗換（同一ホーム等）: 乗換1回としてカウントせず軽いコストのみ（v2.38.1）
      // 例: 調布 京王線⇔京王相模原線（相模原線は調布始発・同一ホーム乗換）で
      //     新宿→多摩センターが高幡不動経由のモノレール遠回りを選ばず、
      //     京王相模原線経由（約70分）を選べるようにする。
      const lightKey = `${st}|${entries[i].line}|${entries[j].line}`;
      const lightCost = LIGHT_TRANSFER_EDGES[lightKey];
      addEdge(nodes[i], nodes[j], lightCost !== undefined ? lightCost : TRANSFER_PENALTY);
    }
  }
}

// ==========================================
// 近接異名駅（連絡駅）: 名称は異なるが、連絡通路・地下通路・至近距離の徒歩で
// 実質1つの乗換駅として機能する駅の組（例: 牛田(東武伊勢崎線)⇔京成関屋(京成本線)）。
// ルート検索では「徒歩連絡」セグメントとして扱い、乗換1回としてカウントする。
// ※ 公式の連絡駅案内（JR東日本乗換案内・各社連絡駅表）に基づく。
// ==========================================
// 双方向ルックアップ（buildRouteSegments での徒歩連絡検出と徒歩時間取得に使用）
const WALK_TRANSFER_LOOKUP = new Map();
for (const w of WALK_TRANSFERS) {
  WALK_TRANSFER_LOOKUP.set(`${w.from}|${w.to}`, w);
  WALK_TRANSFER_LOOKUP.set(`${w.to}|${w.from}`, w);
}

// 近接異名駅ペアを乗換エッジで接続（全路線ノード間を WALK_TRANSFER_COST で結ぶ）
// 徒歩連絡は「乗換1回」としてカウントする（同駅乗換と同じコスト）。
// ※ これより軽いコストにすると、秋葉原⇔岩本町 等で「徒歩→徒歩の往復」により
//   同駅乗換を回避するバウンス経路が発生するため、必ず TRANSFER_PENALTY 以上とする。
const WALK_TRANSFER_COST = TRANSFER_PENALTY;
for (const w of WALK_TRANSFERS) {
  const fromNodes = (STATION_TO_LINES[w.from] || []).map(e => `${w.from}@${e.line}`);
  const toNodes = (STATION_TO_LINES[w.to] || []).map(e => `${w.to}@${e.line}`);
  for (const a of fromNodes) {
    for (const b of toNodes) {
      // 🔴 既存エッジ（同一路線の乗車エッジ等）を上書きしない。
      // 例: 汐留⇔新橋は両方ゆりかもめに在線し、新橋@ゆりかもめ⇔汐留@ゆりかもめ は
      // 乗車エッジ(重み1)が先に張られている。徒歩エッジで上書きすると
      // 「ゆりかもめ1駅」が消えて徒歩連絡(乗換1回)だけになる（本セッションで実証）。
      // 東京⇔大手町（丸ノ内線）も同類。同路線の徒歩エッジは不要（乗車が最適）なので
      // スキップし、跨路線ペア（例: 新橋@山手線⇔汐留@大江戸線）のみ徒歩エッジを張る。
      if (GRAPH[a] && GRAPH[a][b] !== undefined) continue;
      addEdge(a, b, WALK_TRANSFER_COST);
    }
  }
}

// 同一駅での路線間エッジ（ここまでで全エッジの構築完了）
// ダイクストラ内部ループでの Object.entries / split('@') を排除する事前構築済み隣接リスト
const NODE_LINE = new Map();
const GRAPH_ADJ = new Map();
for (const [node, neighbors] of Object.entries(GRAPH)) {
  const line = node.split('@')[1] || '';
  NODE_LINE.set(node, line);
  const adjList = [];
  for (const [next, w] of Object.entries(neighbors)) {
    const nextLine = next.split('@')[1] || '';
    if (!NODE_LINE.has(next)) NODE_LINE.set(next, nextLine);
    adjList.push({
      next,
      nextLine,
      w,
      isTransfer: w >= TRANSFER_PENALTY,
      edgeKey: `${node}|${next}`,
    });
  }
  GRAPH_ADJ.set(node, adjList);
}

// ==========================================
// 同名別駅: 同じ駅名だが別の場所にある駅（乗換不可・誤認リスク大）。
// グラフ上はマイナー側に識別子を付与して分離済み（例: 小川町（東武東上線））。
// 入力時はサイレント推測せず、検索を中断して候補を提示する（disambiguation）。
// candidates は再入力可能な正式キー（グラフ上の駅名）で返す。
// ==========================================

// #64: 曖昧駅の候補ごとの所属路線名（AMBIGUOUS_STATION_NAMES の候補配列とインデックス対応）。
// 「駅名＋路線名」スペース区切り指定（例: 入谷 相模線）の解決と、
// 候補表示への路線名併記（多言語）に使用する。

// #64: 路線名ヒントの正規化（「線」等のサフィックス除去・大文字小文字統一）。
// 「入谷 相模」と「JR相模線」のような表記差を吸収して部分一致判定を安定させる。

export function normalizeLineHint(s) {
  return String(s || '')
    .replace(/[線线]$/, '')
    .replace(/\s*line$/i, '')
    .replace(/jr/i, '')
    .replace(/東京メトロ|tokyo\s*metro|东京地铁/gi, '')
    .trim()
    .toLowerCase();
}

const AMBIGUOUS_OPERATOR_TRANSLATIONS = {
  '東京メトロ': ['Tokyo Metro', '东京地铁'],
};

function resolveAmbiguousWithLineHint(stationPartRaw, lineHintRaw) {
  const baseVariants = [
    stationPartRaw,
    normalizeStationName(stationPartRaw),
    reverseStationName(stationPartRaw, 'en'),
    reverseStationName(stationPartRaw, 'zh'),
  ].filter(Boolean);
  const stationVariants = [];
  for (const v of baseVariants) {
    for (const alt of [v, v.replace(/ケ/g, 'ヶ'), v.replace(/ヶ/g, 'ケ')]) {
      if (alt && !stationVariants.includes(alt)) stationVariants.push(alt);
    }
  }
  const ambKey = stationVariants.find((v) => AMBIGUOUS_STATION_NAMES[v]);
  if (!ambKey) return null;
  const ambBase = AMBIGUOUS_STATION_NAMES[ambKey];
  const lineRefs = AMBIGUOUS_STATION_LINES[ambKey] || [];
  const lineHint = String(lineHintRaw || '').trim().toLowerCase();
  const normHint = normalizeLineHint(lineHint);
  const matched = ambBase.filter((cand, i) => {
    const refJa = lineRefs[i] || '';
    if (!refJa) return false;
    const refs = [
      refJa,
      getLineDisplayName(refJa, 'en'),
      getLineDisplayName(refJa, 'zh'),
      ...(AMBIGUOUS_OPERATOR_TRANSLATIONS[refJa] || []),
    ];
    // 括弧付き実キーの表示名（en/zh）の括弧内も候補に含める
    for (const lg of ['en', 'zh']) {
      const disp = getDisplayStationName(cand, lg);
      const pm = disp && disp.match(/[（(]([^（()（）]+)[）)]$/);
      if (pm && pm[1]) refs.push(pm[1].trim());
    }
    return refs.some((r) => {
      const refLine = String(r || '').trim().toLowerCase();
      if (!refLine) return false;
      if (refLine.includes(lineHint) || lineHint.includes(refLine)) return true;
      const normRef = normalizeLineHint(refLine);
      return !!(normRef && normHint && (normRef.includes(normHint) || normHint.includes(normRef)));
    });
  });
  return { ambBase, matched };
}

// 路線指定付き駅名（例:「江ノ電 藤沢」「藤沢 江ノ電」）を扱う。
// 江ノ電はJR線と駅名が重なるため、路線指定がある場合は必ず江ノ電を優先する。
const RAILWAY_HINT_ALIASES = [
  { line: '江ノ島電鉄', aliases: ['江ノ電', '江ノ島電鉄', '江の島電鉄', '江ノ電線'] },
  { line: 'JR山手線', aliases: ['山手線', '山の手線', '山の手', '山手'] },
  { line: '京浜東北線', aliases: ['京浜東北線', '京浜東北'] }
];

export function extractRailwayHint(rawName) {
  const input = String(rawName || '').trim();
  // 「山手」「山手駅」単体はJR根岸線の実在駅なので、路線指定と誤認しない
  if (input === '山手' || input === '山手駅') {
    return { line: null, stationName: input };
  }
  for (const { line, aliases } of RAILWAY_HINT_ALIASES) {
    for (const alias of aliases) {
      if (alias === '山手' && (input === '山手' || input === '山手駅')) continue;
      if (input.toLowerCase().includes(alias.toLowerCase())) {
        const cleaned = aliases.reduce((v, a) => v.replace(new RegExp('(^|\\s|・)' + a + '($|\\s|・)', 'ig'), ' ').replace(new RegExp(a, 'ig'), ' '), input).replace(/[\s・]+/g, ' ').trim();
        if (cleaned) {
          return { line, stationName: cleaned };
        }
      }
    }
  }
  return { line: null, stationName: input };
}

export function resolveStation(rawName) {
  if (!rawName) return { station: null, candidates: [], ambiguous: false, exact: false, landmark: null };
  const hint = extractRailwayHint(rawName);
  const key = hint.stationName || rawName.trim();

  if (hint.line) {
    const normalized = normalizeStationName(key);
    const candidates = Object.keys(STATION_TO_LINES).filter(st => st === normalized &&
      (STATION_TO_LINES[st] || []).some(e => e.line === hint.line));
    if (candidates.length === 1) return { station: candidates[0], candidates, ambiguous: false, exact: true, landmark: null, railwayHint: hint.line };
  }

  // かな入力が複数の駅に当たる場合（例: 「せんがわ」→ 仙川／千川）は、
  // サイレント推測せずグラフに実在する候補を提示する。
  const kanaCands = kanaToStationCandidates(key);
  if (kanaCands) {
    const inGraph = kanaCands.filter((c) => STATION_TO_LINES[c]);
    if (inGraph.length > 1) {
      return { station: null, candidates: inGraph, ambiguous: true, exact: false, landmark: null };
    }
  }

  // 同名別駅（小川町・両国・霞ヶ関等）: 完全一致より先に判定し、サイレント推測せず候補を提示する。
  // 例: 「霞ヶ関」は東京メトロ（霞ケ関）と東武東上線（川越市）の2駅がある。
  if (AMBIGUOUS_STATION_NAMES[key]) {
    return { station: null, candidates: AMBIGUOUS_STATION_NAMES[key], ambiguous: true, exact: false, landmark: null };
  }
  if (STATION_TO_LINES[key]) return { station: key, candidates: [key], ambiguous: false, exact: true, landmark: null };

  // 🔴 v2.58.32 / v2.58.35: 曖昧駅の候補表示ラベル「駅名（路線名）」「Station (Line)」を
  // 日英中すべての言語でそのまま再入力可能にする。
  // スペース区切り判定より先に評価することで、"Ogawamachi (Toei Shinjuku Line)" のような
  // 括弧内にスペースを含む英語ラベルがスペース分割に奪われるのを防ぐ。
  const parenParts = key.match(/^(.+?)[（(]([^（()（）]+)[）)]$/);
  if (parenParts) {
    const res = resolveAmbiguousWithLineHint(parenParts[1].trim(), parenParts[2].trim());
    if (res && res.matched.length === 1) {
      return { station: res.matched[0], candidates: [res.matched[0]], ambiguous: false, exact: true, landmark: null };
    }
  }

  // #64: 「駅名＋路線名」のスペース区切り指定（例: 入谷 相模線 / Ryogoku JR Sobu Line）で、
  // 曖昧駅を路線名から一意に解決する。候補が1件に絞れた場合のみ解決し、
  // 絞り込めない場合は通常の曖昧応答（候補提示）にフォールバックする。
  const spaceParts = key.split(/\s+/).filter(Boolean);
  if (spaceParts.length >= 2) {
    const res = resolveAmbiguousWithLineHint(spaceParts[0], spaceParts.slice(1).join(' '));
    if (res) {
      if (res.matched.length === 1) {
        return { station: res.matched[0], candidates: [res.matched[0]], ambiguous: false, exact: true, landmark: null };
      }
      if (res.matched.length > 1) {
        return { station: null, candidates: res.matched, ambiguous: true, exact: false, landmark: null };
      }
      // 路線名で絞り込めなかった場合: 駅名部分のみの曖昧応答にフォールバック
      return { station: null, candidates: res.ambBase, ambiguous: true, exact: false, landmark: null };
    }
  }

  // ランドマーク完全一致を駅名エイリアス正規化より先に評価する。
  // 例: Yomiuriland は「読売ランド前」ではなく「京王よみうりランド」を優先。
  // ※ exactOnly: 部分一致まで先に評価すると旧駅名エイリアス（例「成田空港(旧)」→東成田）が
  //    ランドマーク「成田空港」に奪われるため、ここでは完全一致のみを評価する（#26）。
  const landmarkExact = resolveLandmark(key, true);
  if (landmarkExact && STATION_TO_LINES[landmarkExact.station]) {
    return { station: landmarkExact.station, candidates: [landmarkExact.station], ambiguous: false, exact: false, landmark: landmarkExact.landmark, landmarkNote: landmarkExact.note, walk_min: landmarkExact.walk_min };
  }

  // 完全一致（正規化後）
  const norm = normalizeStationName(key);
  // ローマ字・英語別名を日本語駅名へ正規化した後も、同名駅の曖昧性を必ず再評価する。
  // 例: Ryogoku / Ogawamachi / Iriya は日本語入力と同じ候補提示が必要。
  if (AMBIGUOUS_STATION_NAMES[norm]) {
    return { station: null, candidates: AMBIGUOUS_STATION_NAMES[norm], ambiguous: true, exact: false, landmark: null };
  }
  if (STATION_TO_LINES[norm]) return { station: norm, candidates: [norm], ambiguous: false, exact: true, landmark: null };

  // ランドマーク（施設名）から最寄り駅への変換
  // ※ 前方一致（駅名の部分一致）より先に評価する。理由: 「羽田空港」のように
  // 実在しない駅名だが施設名としては有効な入力を、駅名前方一致の「曖昧」で
  // 止めずに最寄り駅へ変換するため。駅名として完全一致する入力は上の分岐で
  // 既に処理済みなので、ここで駅名を誤って上書きすることはない。
  const lm = resolveLandmark(key);
  if (lm && STATION_TO_LINES[lm.station]) {
    return { station: lm.station, candidates: [lm.station], ambiguous: false, exact: false, landmark: lm.landmark, landmarkNote: lm.note, walk_min: lm.walk_min };
  }

  const searchKeys = [key, norm].filter((v, i, a) => a.indexOf(v) === i); // key と norm の重複排除

  // 前方一致（入力が候補の接頭辞）: 誤認を防ぐため substring 包含は使わない
  const prefixMatches = [];
  for (const s of Object.keys(STATION_TO_LINES)) {
    for (const k of searchKeys) {
      if (s === k) { if (!prefixMatches.includes(s)) prefixMatches.push(s); }
      else if (s.startsWith(k)) { if (!prefixMatches.includes(s)) prefixMatches.push(s); }
    }
  }
  if (prefixMatches.length === 1) {
    return { station: prefixMatches[0], candidates: prefixMatches, ambiguous: false, exact: false, landmark: null };
  }
  if (prefixMatches.length > 1) {
    // 複数候補 → 曖昧。ただし「入力そのものが別路線で実在する駅」なら完全一致優先済みのためここには来ない。
    return { station: null, candidates: prefixMatches, ambiguous: true, exact: false, landmark: null };
  }

  // 後方一致・その他の部分一致は「誤認」の元なので使用しない。
  // 正規化名で再試行（STATION_NAME_MAP に旧名がある場合）
  if (norm !== key && STATION_TO_LINES[normalizeStationName(key)]) {
    const nm = normalizeStationName(key);
    return { station: nm, candidates: [nm], ambiguous: false, exact: false, landmark: null };
  }
  return { station: null, candidates: [], ambiguous: false, exact: false, landmark: null };
}

// #93: 二分ヒープ（MinHeap）— ダイクストラ法の優先度付きキューを配列の毎回ソート（O(N log N)）から

export function findShortestPath(start, goal, options = {}) {
  const blockedLines = options.blockedLines instanceof Set ? options.blockedLines : new Set(options.blockedLines || []);
  const blockedEdges = options.blockedEdges instanceof Set ? options.blockedEdges : new Set(options.blockedEdges || []);
  const startLine = options.preferredStartLine;
  const goalLine = options.preferredGoalLine;
  const allStartNodes = (STATION_TO_LINES[start] || []).map(e => `${start}@${e.line}`);
  const allGoalNodes = (STATION_TO_LINES[goal] || []).map(e => `${goal}@${e.line}`);
  let startNodes = allStartNodes;
  let goalNodes = allGoalNodes;
  if (startLine && !blockedLines.has(startLine)) {
    const filtered = allStartNodes.filter(n => n.split('@')[1] === startLine);
    if (filtered.length > 0) startNodes = filtered;
  }
  if (goalLine && !blockedLines.has(goalLine)) {
    const filtered = allGoalNodes.filter(n => n.split('@')[1] === goalLine);
    if (filtered.length > 0) goalNodes = filtered;
  }
  if (!startNodes.length || !goalNodes.length) return null;
  if (start === goal) return { path: [start], lines: [] };

  const runDijkstra = (sNodes, gNodes) => {
    const goalSet = new Set(gNodes);
    const costOf = (n) => n.dist + n.transfers * TRANSFER_PENALTY;
    const betterThan = (a, b) => {
      const ca = costOf(a), cb = costOf(b);
      return ca < cb || (ca === cb && a.transfers < b.transfers);
    };
    const best = {};
    const prev = {};
    const visited = new Set();
    let seq = 0;
    const pq = new MinHeap((a, b) => costOf(a) - costOf(b) || a.transfers - b.transfers || a.seq - b.seq);
    for (const n of sNodes) {
      if (!blockedLines.has(NODE_LINE.get(n) ?? n.split('@')[1])) {
        best[n] = { transfers: 0, dist: 0 };
        pq.push({ node: n, transfers: 0, dist: 0, seq: seq++ });
      }
    }
    let bestGoal = null;
    while (pq.length) {
      const { node, transfers, dist } = pq.pop();
      if (bestGoal && !betterThan({ transfers, dist }, bestGoal)) break;
      if (visited.has(node)) continue;
      visited.add(node);
      if (goalSet.has(node)) {
        if (!bestGoal || betterThan({ transfers, dist }, bestGoal)) {
          bestGoal = { transfers, dist, node };
        }
        continue;
      }
      const curLine = NODE_LINE.get(node);
      if (blockedLines.size > 0 && blockedLines.has(curLine)) continue;
      const adjList = GRAPH_ADJ.get(node);
      if (!adjList) continue;
      for (let i = 0; i < adjList.length; i++) {
        const edge = adjList[i];
        if (blockedLines.size > 0 && blockedLines.has(edge.nextLine)) continue;
        if (blockedEdges.size > 0 && blockedEdges.has(edge.edgeKey)) continue;
        const nTransfers = transfers + (edge.isTransfer ? 1 : 0);
        const nDist = dist + (edge.isTransfer ? 0 : edge.w);
        const cur = best[edge.next];
        if (!cur || betterThan({ transfers: nTransfers, dist: nDist }, cur)) {
          best[edge.next] = { transfers: nTransfers, dist: nDist };
          prev[edge.next] = node;
          pq.push({ node: edge.next, transfers: nTransfers, dist: nDist, seq: seq++ });
        }
      }
    }
    if (!bestGoal) return null;
    const node = bestGoal.node;
    const nodePath = [];
    let cur = node;
    while (cur !== undefined) {
      nodePath.unshift(cur);
      if (sNodes.includes(cur)) break;
      cur = prev[cur];
    }
    if (!nodePath.length || nodePath[0].split('@')[0] !== start) return null;
    return nodePath;
  };

  let nodePath = runDijkstra(startNodes, goalNodes);
  // 路線指定付き入力が区間運休（blockedEdges）等で通行不能になった場合は、同駅の他路線へフォールバックして迂回を探す
  if (!nodePath && (startNodes !== allStartNodes || goalNodes !== allGoalNodes) && (blockedLines.size > 0 || blockedEdges.size > 0)) {
    nodePath = runDijkstra(allStartNodes, allGoalNodes);
  }
  if (!nodePath) return null;
  const path = [];
  const lines = [];
  const walkEdges = [];
  for (let i = 0; i < nodePath.length; i++) {
    const [st, ln] = nodePath[i].split('@');
    path.push(st);
    if (i > 0) lines.push(nodePath[i - 1].split('@')[1]);
  }
  // 徒歩連絡（近接異名駅）エッジの判定: 「駅名が異なる」かつ「重みが乗換ペナルティ以上」のエッジ。
  // 乗車エッジは重み1、同一駅の乗換エッジは駅名が同一のため、この条件で一意に判別できる。
  // ※ 駅名ペアだけで判定すると、新橋⇔汐留のような「同一路線の隣接駅が近接異名駅でもある」ケースで
  //    乗車エッジ（ゆりかもめ1駅）を徒歩連絡と誤表示する（v2.22.0 の実バグ・v2.22.1で修正）。
  for (let i = 0; i < nodePath.length - 1; i++) {
    const a = nodePath[i], b = nodePath[i + 1];
    const w = (GRAPH[a] && GRAPH[a][b] !== undefined) ? GRAPH[a][b] : (GRAPH[b] && GRAPH[b][a] !== undefined ? GRAPH[b][a] : 0);
    walkEdges.push(a.split('@')[0] !== b.split('@')[0] && w >= TRANSFER_PENALTY);
  }
  return { path, lines, walkEdges };
}

export function buildRouteSegments(path, lines, walkEdges = []) {
  if (!path || path.length < 2) return [];
  const segments = [];
  // walkEdges[i] = エッジ i（path[i]→path[i+1]）が徒歩連絡（近接異名駅）かどうか。
  // findShortestPath が「駅名が異なる & 重み>=乗換ペナルティ」で一意に判定した値を使う
  // （駅名ペアだけで判定すると同一路線の乗車エッジを徒歩と誤表示する）。
  const isWalkEdge = (i) => !!(walkEdges && walkEdges[i]);
  const walkInfo = (i) => {
    const w = WALK_TRANSFER_LOOKUP.get(`${path[i]}|${path[i + 1]}`);
    return { line: '🚶 徒歩連絡', from: path[i], to: path[i + 1], count: 1, walk: true, minutes: w ? w.minutes : undefined };
  };
  let cur = null;
  let curIsWalk = false;
  for (let i = 0; i < lines.length; i++) {
    const isWalk = isWalkEdge(i);
    // 同一駅での路線乗換エッジ（駅名が同一かつ徒歩連絡でない）は乗車駅数に数えない（#138）
    if (!isWalk && path[i] === path[i + 1]) continue;
    const ln = lines[i];
    if (!cur) {
      cur = isWalk ? walkInfo(i) : { line: ln, from: path[i], to: path[i + 1], count: 1, stations: [path[i], path[i + 1]] };
      curIsWalk = isWalk;
    } else if (ln === cur.line && !curIsWalk && !isWalk) {
      cur.to = path[i + 1];
      cur.count++;
      if (cur.stations) cur.stations.push(path[i + 1]);
    } else {
      segments.push({ ...cur });
      cur = isWalk ? walkInfo(i) : { line: ln, from: path[i], to: path[i + 1], count: 1, stations: [path[i], path[i + 1]] };
      curIsWalk = isWalk;
    }
  }
  if (cur) segments.push({ ...cur });
  return segments.filter(s => s.from && s.to);
}

export function commonLines(a, b) {
  const la = (STATION_TO_LINES[a] || []).map(x => x.line);
  const lb = (STATION_TO_LINES[b] || []).map(x => x.line);
  const shared = la.filter(l => lb.includes(l));
  // 共通路線がなければ（乗り換え駅など）それぞれの路線を返す
  return shared.length ? shared : [...new Set([...la, ...lb])];
}

export function computeRoutes(fromRaw, toRaw, options = {}) {
  const fromHint = extractRailwayHint(fromRaw);
  const toHint = extractRailwayHint(toRaw);
  const fromRes = resolveStation(fromHint.stationName || fromRaw);
  const toRes = resolveStation(toHint.stationName || toRaw);
  const preferredStartLine = fromHint.line || options.preferredStartLine;
  const preferredGoalLine = toHint.line || options.preferredGoalLine;
  // 曖昧（複数候補がありどれが正解か確定できない）の場合は検索を中断し選択を促す
  if (fromRes.ambiguous) {
    return { error: 'AMBIGUOUS_STATION', side: 'from', input: fromRaw, candidates: fromRes.candidates };
  }
  if (toRes.ambiguous) {
    return { error: 'AMBIGUOUS_STATION', side: 'to', input: toRaw, candidates: toRes.candidates };
  }
  const from = fromRes.station;
  const to = toRes.station;
  if (!from || !to) {
    return { error: 'STATION_NOT_FOUND', from, to, suggestion_from: fromRaw, suggestion_to: toRaw };
  }
  const result = findShortestPath(from, to, { ...options, preferredStartLine, preferredGoalLine });
  if (!result || !result.path) {
    return { error: 'NO_ROUTE', from, to, fromLandmark: fromRes.landmark, toLandmark: toRes.landmark };
  }
  const { path, lines, walkEdges } = result;
  const segments = buildRouteSegments(path, lines, walkEdges);
  // 徒歩連絡（近接異名駅）も乗換1回としてカウントする（WALK_TRANSFER_COST = TRANSFER_PENALTY）
  const walkSegs = segments.filter(s => s.walk);
  const transfers = Math.max(0, segments.length - 1);
  // 徒歩連絡と同一駅乗換エッジは「乗車駅数」に含めず、実徒歩時間を推定所要に加算する（#138）
  const walkMinutes = walkSegs.reduce((sum, s) => sum + (s.minutes || 0), 0);
  const rideStops = segments.reduce((sum, s) => sum + (s.walk ? 0 : s.count), 0);
  const totalStops = rideStops;
  const estimatedMinutes = Math.round(rideStops * 2.5 + transfers * 4 + walkMinutes);
  const cleanPath = path.filter((st, idx) => idx === 0 || st !== path[idx - 1]);

  const routes = [{
    summary: {
      from,
      to,
      transfers,
      total_stops: totalStops,
      estimated_minutes: estimatedMinutes,
      // 徒歩連絡が先頭でもメイン路線は最初の乗車路線とする
      main_line: segments.find(s => !s.walk)?.line || segments[0]?.line || null,
      terminal_station: cleanPath[cleanPath.length - 1]
    },
    segments: segments.map(seg => ({
      line: seg.line,
      from: seg.from,
      to: seg.to,
      stops: seg.count,
      ...(seg.stations ? { stations: seg.stations } : {}),
      // 近接異名駅（徒歩連絡）セグメントは walk フラグと徒歩時間を保持する
      ...(seg.walk ? { walk: true, minutes: seg.minutes } : {})
    })),
    path: cleanPath
  }];
  return { routes, from, to, fromLandmark: fromRes.landmark, toLandmark: toRes.landmark, fromLandmarkNote: fromRes.landmarkNote, toLandmarkNote: toRes.landmarkNote };
}

// STATION_COORDS（主要駅）と STATION_COORDS_EXTRA（ODPT geo + JR検証済み）を統合（weather.mjs と同一パターン）。

export function getDestinationCulturalFacilities(station, userLang = 'ja') {
  const langIndex = userLang === 'en' ? 1 : userLang === 'zh' ? 2 : 0;
  // 明示定義 + LANDMARK_DEFS 自動導出 を名前重複なしでマージ
  const explicit = DESTINATION_CULTURAL_FACILITIES[station] || [];
  const derived = DERIVED_CULTURAL_FACILITIES[station] || [];
  const seen = new Set(explicit.map(e => e[0]));
  const all = [...explicit];
  for (const d of derived) {
    if (!seen.has(d[0])) { seen.add(d[0]); all.push(d); }
  }
  return all.map(([ja, en, zh, category, walk_min]) => ({
    name: [ja, en, zh][langIndex],
    category: userLang === 'ja' ? category : (CULTURAL_CATEGORY_NAMES[category]?.[userLang] || category),
    walk_min
  }));
}

export function resolveLandmark(rawName, exactOnly = false) {
  if (!rawName) return null;
  const key = rawName.trim();
  const lower = key.toLowerCase();
  // 1. 完全一致（全言語）
  if (LANDMARK_LOOKUP[lower]) {
    const { defKey, lang, original } = LANDMARK_LOOKUP[lower];
    const def = LANDMARK_DEFS[defKey];
    return { station: def.station, note: def.note, walk_min: def.walk_min, landmark: original, landmarkLang: lang };
  }
  if (exactOnly) return null; // 完全一致のみ要求時は部分一致系を評価しない（旧駅名エイリアスとの衝突防止: 例「成田空港(旧)」）
  // 2. サフィックス除去（日本語の「駅」「公園」等を除去して再一致）
  const stripped = key.replace(/(駅|バス停|停留所|公園|競技場|ドーム|タワー|テーマパーク)$/, '');
  if (stripped !== key) {
    const sl = stripped.toLowerCase();
    if (LANDMARK_LOOKUP[sl]) {
      const { defKey, lang, original } = LANDMARK_LOOKUP[sl];
      const def = LANDMARK_DEFS[defKey];
      return { station: def.station, note: def.note, walk_min: def.walk_min, landmark: original, landmarkLang: lang };
    }
  }
  // 3. 部分一致（入力がいずれかの名称を含む）: 長い名称を優先（「東京ディズニーランド」が「ディズニー」より優先）
  const contained = Object.keys(LANDMARK_LOOKUP)
    .filter(k => lower.includes(k))
    .sort((a, b) => b.length - a.length);
  if (contained.length) {
    const { defKey, lang, original } = LANDMARK_LOOKUP[contained[0]];
    const def = LANDMARK_DEFS[defKey];
    return { station: def.station, note: def.note, walk_min: def.walk_min, landmark: original, landmarkLang: lang };
  }
  return null;
}

export const STATION_NAME_MAP_LOWER = new Map(
  Object.entries(STATION_NAME_MAP).map(([k, v]) => [k.toLowerCase(), v])
);

// 🔴 v2.58.7: 英語・中国語表示名 → 日本語駅名の逆引き辞書。
//   従来は normalizeStationName の中で STATION_DISPLAY_NAMES（約2,000駅）の全エントリを
//   線形走査していたため、1回の呼び出しに最大2,000回の文字列比較が発生していた。
//   バス経路探索では停留所名が約76,000回正規化され（＝1.5億回の比較）、
//   buildTransferGraph だけで57.4秒を要していた（実測）。
//   → 逆引き Map を構築済みのものを使って O(1) で引く。
const _railDisplayNameReverse = (() => {
  const m = new Map();
  // Pass 1: 鉄道グラフ（STATION_TO_LINES）に実在する駅を最優先登録（バス停辞書・非鉄道キーに奪われないようにする）
  for (const [ja, display] of Object.entries(STATION_DISPLAY_NAMES)) {
    if (!STATION_TO_LINES[ja]) continue;
    if (display.en) {
      const k = display.en.toLowerCase();
      if (!m.has(k)) m.set(k, ja);
    }
    if (display.zh && !m.has(display.zh)) m.set(display.zh, ja);
  }
  return m;
})();

const _displayNameReverse = (() => {
  const m = new Map(_railDisplayNameReverse);
  for (const [ja, display] of Object.entries(STATION_DISPLAY_NAMES)) {
    if (STATION_TO_LINES[ja]) continue;
    if (display.en) {
      const k = display.en.toLowerCase();
      if (!m.has(k)) m.set(k, ja);
    }
    if (display.zh && !m.has(display.zh)) m.set(display.zh, ja);
  }
  return m;
})();

export function normalizeStationName(name) {
  const trimmed = String(name || '').trim();
  // グラフ上に実在する正式駅名は別名辞書で他駅に書き換えない（#135）
  if (STATION_TO_LINES[trimmed]) return trimmed;
  const lower = trimmed.toLowerCase();
  // 🔴 v2.58.40: ランドマーク名は resolveStation の「ランドマーク完全一致優先」に委ねる。
  //   ただし Shibuya / Roppongi / Akihabara / 涩谷 のようにランドマーク先駅と実在鉄道駅が一致するものは
  //   get_station_info / get_timetable / search_fare でもそのまま解決できるよう日本語駅名を返す。
  const lm = LANDMARK_LOOKUP[trimmed] || LANDMARK_LOOKUP[lower];
  if (lm) {
    const lmStation = LANDMARK_DEFS[lm.defKey]?.station;
    const railMatch = _railDisplayNameReverse.get(lower) || _railDisplayNameReverse.get(trimmed);
    if (railMatch && lmStation && railMatch === lmStation) return railMatch;
    return trimmed;
  }
  // 「Ginza Station」「藏前站」「しぶや駅」等の駅サフィックス付き入力は、
  // バス停専用キー（「銀座駅前」等）に吸われる前にサフィックス除去後の実在鉄道駅を優先評価する。
  const withoutSuffix = trimmed.replace(/\s*(?:駅|站|station|sta\.?)$/iu, '').trim();
  if (withoutSuffix && withoutSuffix !== trimmed) {
    if (STATION_TO_LINES[withoutSuffix]) return withoutSuffix;
    const wsLower = withoutSuffix.toLowerCase();
    const wsRail = _railDisplayNameReverse.get(wsLower) || _railDisplayNameReverse.get(withoutSuffix);
    if (wsRail) return wsRail;
    const wsMapped = STATION_NAME_MAP[withoutSuffix] || STATION_NAME_MAP_LOWER.get(wsLower);
    if (wsMapped) return wsMapped;
    const wsKana = kanaToStationCandidates(withoutSuffix);
    if (wsKana) {
      if (wsKana.length === 1) return wsKana[0];
      const inGraph = wsKana.filter((c) => STATION_TO_LINES[c]);
      if (inGraph.length === 1) return inGraph[0];
    }
  }
  if (STATION_NAME_MAP[trimmed]) return STATION_NAME_MAP[trimmed];
  // かな（ひらがな・カタカナ）入力: ローマ字索引から日本語駅名へ解決する。
  // 候補が複数ある場合はグラフに実在する駅で絞り、それでも複数なら呼び出し側
  // （resolveStation）に曖昧提示を任せるため、ここでは返さない。
  const kanaCands = kanaToStationCandidates(trimmed);
  if (kanaCands) {
    if (kanaCands.length === 1) return kanaCands[0];
    const inGraph = kanaCands.filter((c) => STATION_TO_LINES[c]);
    if (inGraph.length === 1) return inGraph[0];
  }
  const mapped = STATION_NAME_MAP_LOWER.get(lower);
  if (mapped) return mapped;
  // 英語・中国語の表示名も駅名解決に利用する（鉄道駅優先 Map を O(1) 参照）。
  const rev = _displayNameReverse.get(lower) || _displayNameReverse.get(trimmed);
  if (rev) return rev;
  if (withoutSuffix && withoutSuffix !== trimmed) {
    return withoutSuffix;
  }
  return trimmed;
}

/**
 * 曖昧駅の候補表示ラベル（例: 「小川町（都営新宿線）」「Ogawamachi (Toei Shinjuku Line)」）を
 * 単一駅クエリ（get_station_info / get_timetable / search_fare）向けの
 * { stationName, lineHint } へ分解・正規化する。
 */
export function resolveStationQueryName(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { stationName: '', lineHint: null };
  const parenParts = trimmed.match(/^(.+?)[（(]([^（()（）]+)[）)]$/);
  if (parenParts) {
    const basePart = parenParts[1].trim();
    const hintPart = parenParts[2].trim();
    const res = resolveAmbiguousWithLineHint(basePart, hintPart);
    if (res && res.matched.length === 1) {
      const baseName = res.matched[0].replace(/[（(][^（()（）]+[）)]$/, '').trim();
      return { stationName: baseName, lineHint: hintPart };
    }
  }
  return { stationName: normalizeStationName(trimmed), lineHint: null };
}

export function detectPrivateExpressOperator(fromInput, toInput) {
  const combined = `${fromInput || ''} ${toInput || ''}`.toLowerCase();
  for (const op of PRIVATE_EXPRESS_GUIDE) {
    if (op.keywords.some(kw => combined.includes(kw))) return op;
  }
  return null;
}

export function detectLimitedExpressRequest(fromInput, toInput) {
  const combined = `${fromInput || ''} ${toInput || ''}`.toLowerCase();
  // 駅名に含まれるキーワード（例: 「西武秩父」の「秩父」）は特急リクエストと誤判定しない。
  // 解決済み駅名を入力から除去してから判定する（例: 「池袋 秩父特急」→ 秩父 が残る→特急案内）。
  let residue = combined;
  for (const s of [fromInput, toInput]) {
    const r = resolveStation(s);
    if (r && r.station) {
      residue = residue.replace(r.station.toLowerCase(), ' ');
      for (const cand of (r.candidates || [])) {
        residue = residue.replace(String(cand).toLowerCase(), ' ');
      }
    }
  }
  return LIMITED_EXPRESS_KEYWORDS.some(kw => residue.includes(kw));
}

export function findLimitedExpressStation(fromInput, toInput) {
  const inputs = [fromInput, toInput];
  const candidates = [];
  for (const input of inputs) {
    const s = String(input || '').trim();
    if (!s) continue;
    // キーワード（列車名・種別）を除去した残りを駅名候補にする（大文字小文字を無視）
    let stripped = s;
    for (const kw of LIMITED_EXPRESS_KEYWORDS) {
      try { stripped = stripped.replace(new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' '); } catch (_) {}
    }
    stripped = stripped.replace(/[、。・\s]+/g, ' ').trim();
    if (stripped) candidates.push(stripped);
  }
  for (const c of candidates) {
    const r = resolveStation(c);
    if (r && r.station) return r.station;
    // グラフに存在しない新幹線駅（新大阪等）は窓口ガイドのキーと直接照合
    if (LIMITED_EXPRESS_STATION_GUIDE[c]) return c;
  }
  return null;
}

