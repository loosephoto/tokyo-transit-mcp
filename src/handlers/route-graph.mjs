/**
 * 経路探索グラフ・駅名解決エンジン（search-route.mjs から分割）
 * 駅名正規化・曖昧さ解決・かな解決索引・ダイクストラ経路探索・特急駅判定・ランドマーク解決。
 * 依存方向: route-graph → data / lib / advice（他ハンドラ非依存）
 */
import { RAILWAY_LINES, WALK_TRANSFERS, LIGHT_TRANSFER_EDGES, CIRCULAR_LINES,
         AMBIGUOUS_STATION_NAMES, AMBIGUOUS_STATION_LINES, STATION_COORDS,
         DISTANCE_TIMED_LINES, LONG_TERM_SUSPENSIONS, LINE_EXTRA_EDGES } from '../data/railway-lines.mjs';
import { STATION_COORDS_EXTRA } from '../data/station-coords-extra.mjs';
import { STATION_NAME_MAP, STATION_DISPLAY_NAMES, RAILWAY_NAME_MAP, ODPT_RAILWAY_NAME_MAP } from '../data/station-names.mjs';
import { LANDMARK_DEFS, LANDMARK_LOOKUP, DESTINATION_CULTURAL_FACILITIES,
         CULTURAL_CATEGORY_NAMES, DERIVED_CULTURAL_FACILITIES } from '../data/landmarks.mjs';
import { LIMITED_EXPRESS_KEYWORDS, LIMITED_EXPRESS_STATION_GUIDE, PRIVATE_EXPRESS_GUIDE, JMA_AREA_MAP } from '../data/misc.mjs';
import { getDisplayStationName, getLineDisplayName, reverseStationName } from '../lib/lang.mjs';
import { MinHeap } from '../lib/heap.mjs';
import { haversineDistance } from '../lib/geo.mjs';
import { buildKanaIndex, kanaToStationCandidates } from '../lib/kana.mjs';
import { foldStationName, buildFoldIndex } from '../lib/station-fold.mjs';
import { stationToJmaArea } from '../advice/weather.mjs';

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
// STATION_COORDS（主要駅）と STATION_COORDS_EXTRA（ODPT geo + JR検証済み）を統合（weather.mjs と同一パターン）。
const COORD_LOOKUP = {};
for (const [k, v] of Object.entries(STATION_COORDS)) COORD_LOOKUP[k] = v;
for (const [k, v] of Object.entries(STATION_COORDS_EXTRA)) {
  const [lat, lon] = Array.isArray(v) ? v : [v.lat, v.lon];
  if (!COORD_LOOKUP[k]) COORD_LOOKUP[k] = { lat, lon };
}

// 1駅間の所要時間（分）。駅間距離から「停車時間 + 走行時間」で概算する。直線距離を 1.15 倍して線路長に近づけている。
//   - 郊外路線（DISTANCE_TIMED_LINES）の40km圏外: 区分（trunk / local）の係数をそのまま使う
//   - それ以外: 2.5分/駅 を下限に、駅間が長い区間だけ幹線の係数で延ばす
//     （快速の川崎→横浜 のような長い駅間を 2.5分 と見積もらないため。実際は約8分）
const HOP_TIME = { trunk: { stop: 0.8, kmh: 75 }, local: { stop: 1.0, kmh: 50 } };
const DEFAULT_HOP_MINUTES = 2.5;
const CORE_RADIUS_M = 40000;
const isCoreArea = (c) => haversineDistance(c.lat, c.lon, STATION_COORDS['東京'].lat, STATION_COORDS['東京'].lon) <= CORE_RADIUS_M;
function hopMinutes(a, b, line) {
  const ca = COORD_LOOKUP[a], cb = COORD_LOOKUP[b];
  if (!ca || !cb) return DEFAULT_HOP_MINUTES;
  const km = haversineDistance(ca.lat, ca.lon, cb.lat, cb.lon) / 1000 * 1.15;
  const suburban = HOP_TIME[DISTANCE_TIMED_LINES[line]];
  if (suburban && !(isCoreArea(ca) && isCoreArea(cb))) return suburban.stop + km / suburban.kmh * 60;
  return Math.max(DEFAULT_HOP_MINUTES, HOP_TIME.trunk.stop + km / HOP_TIME.trunk.kmh * 60);
}

// 同一路線内の隣接駅を結ぶ（乗車エッジ）。重みは標準の1駅（2.5分）を 1 とし、それより長い分を上乗せする。
// 駅数だけで比べると、駅間の長い路線が近道と誤認されるため。
//   - 40km圏外: 所要時間に比例させる
//   - 両駅とも40km圏内: 上乗せを3割に抑える。乗換1回を駅10個分（25分相当）と重く見ているので、
//     そのまま比例させると、快速を避けて乗換の少ない各駅停車で大回りする経路が選ばれてしまう
// 0〜1 を実列車の所要時間と比べて決めた値（30km圏・150km圏の各5,000組で最も遠回りが少なかった）。
// 乗換判定（>= TRANSFER_PENALTY）に掛からないよう上限を設ける。
const CORE_WEIGHT_FACTOR = 0.3;
function stationEdgeWeight(a, b, line) {
  const ca = COORD_LOOKUP[a], cb = COORD_LOOKUP[b];
  const extra = Math.max(0, hopMinutes(a, b, line) / DEFAULT_HOP_MINUTES - 1);
  const factor = ca && cb && isCoreArea(ca) && isCoreArea(cb) ? CORE_WEIGHT_FACTOR : 1;
  return Math.min(TRANSFER_PENALTY - 1, 1 + extra * factor);
}
// 長期運休区間（LONG_TERM_SUSPENSIONS）の隣接駅ペア → 運休情報。
// 重みは乗換判定（>= TRANSFER_PENALTY）に掛からない範囲で大きくする。
const SUSPENDED_EDGE_WEIGHT = TRANSFER_PENALTY - 1;
const SUSPENDED_EDGES = new Map();
for (const info of LONG_TERM_SUSPENSIONS) {
  const sts = RAILWAY_LINES[info.line] || [];
  const [lo, hi] = [sts.indexOf(info.from), sts.indexOf(info.to)].sort((x, y) => x - y);
  if (lo < 0) throw new Error(`LONG_TERM_SUSPENSIONS の駅が路線に無い: ${info.line}`);
  for (let i = lo; i < hi; i++) {
    SUSPENDED_EDGES.set(`${sts[i]}|${sts[i + 1]}@${info.line}`, info);
    SUSPENDED_EDGES.set(`${sts[i + 1]}|${sts[i]}@${info.line}`, info);
  }
}
// 周回路線（リング状に運行する路線）: 末尾駅と先頭駅も隣接エッジで結ぶ。
// 2026-08 v2.26.0: ディズニーリゾートライン（4駅を周回・1周約13分）で初適用。
for (const [lineName, stations] of Object.entries(RAILWAY_LINES)) {
  for (let i = 0; i < stations.length - 1; i++) {
    const a = `${stations[i]}@${lineName}`;
    const b = `${stations[i + 1]}@${lineName}`;
    // 長期運休区間は、他に経路があれば避け、無い場合だけ注意付きで通す
    const suspended = SUSPENDED_EDGES.has(`${stations[i]}|${stations[i + 1]}@${lineName}`);
    addEdge(a, b, suspended ? SUSPENDED_EDGE_WEIGHT : stationEdgeWeight(stations[i], stations[i + 1], lineName));
  }
  // 駅列だけでは表せない隣接（大江戸線の都庁前⇔新宿西口）
  for (const [x, y] of LINE_EXTRA_EDGES[lineName] || []) {
    addEdge(`${x}@${lineName}`, `${y}@${lineName}`, stationEdgeWeight(x, y, lineName));
  }
  // 周回: 最終駅 → 先頭駅 も隣接エッジ（例: 東京ディズニーシー・ステーション ⇔ リゾートゲートウェイ・ステーション）
  if (CIRCULAR_LINES.has(lineName) && stations.length >= 3) {
    const last = `${stations[stations.length - 1]}@${lineName}`;
    const first = `${stations[0]}@${lineName}`;
    addEdge(last, first, stationEdgeWeight(stations[stations.length - 1], stations[0], lineName));
  }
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
  // 根岸線の山手駅があるため、京浜東北線を山手線より先に判定する（「山手 京浜東北線」）
  { line: '京浜東北線', aliases: ['京浜東北線', '京浜東北'] },
  { line: 'JR山手線', aliases: ['山手線', '山の手線', '山の手', '山手'] }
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
        const cleaned = aliases.reduce((v, a) => v.replace(new RegExp('(^|\\s|・)' + a + '($|\\s|・)', 'ig'), ' ').replace(new RegExp(a, 'ig'), ' '), input).replace(/[\s・]+/g, ' ').replace(/(^|\s)JR(?=\s|$)/ig, ' ').trim();
        if (cleaned) {
          return { line, stationName: cleaned };
        }
      }
    }
  }
  return { line: null, stationName: input };
}

// かな候補のうちグラフに実在する駅。識別子付きの同名駅は、代表駅も候補にあり曖昧駅に指定していなければ除く
// （なかの → 中野。漢字入力と同じ扱い）
function kanaCandidatesInGraph(cands) {
  return cands.filter((c) => STATION_TO_LINES[c]).filter((c, _, all) => {
    const base = c.replace(/（[^）]*）$/, '');
    return base === c || !all.includes(base) || AMBIGUOUS_STATION_NAMES[base];
  });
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
    const inGraph = kanaCandidatesInGraph(kanaCands);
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

  // 代表駅を既定とする同名駅（中野・大和・平和台など）は曖昧提示の対象外のため、
  // 「中野 わたらせ渓谷線」「大和（水戸線）」のような路線指定をここで解決する。
  const lineSpec = parenParts ? [parenParts[1], parenParts[2]]
    : spaceParts.length >= 2 ? [spaceParts[0], spaceParts.slice(1).join(' ')] : null;
  if (lineSpec) {
    const base = normalizeStationName(lineSpec[0].trim().replace(/駅$/, ''));
    const want = normalizeLineHint(lineSpec[1]);
    const hits = want ? Object.keys(STATION_TO_LINES).filter((st) => (st === base || st.startsWith(`${base}（`))
      && STATION_TO_LINES[st].some((e) => normalizeLineHint(e.line).includes(want))) : [];
    if (hits.length === 1) return { station: hits[0], candidates: hits, ambiguous: false, exact: true, landmark: null };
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

  // 事業者名・路線名・市区町村名が付いた入力（JR小田原 / 東海道線 小田原 / 小田原市）
  const decorated = resolveDecoratedStation(key);
  if (decorated) return { station: decorated, candidates: [decorated], ambiguous: false, exact: false, landmark: null };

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
  // 関東圏外の都市名が、前方一致で関東の別の駅へ無言で解決されるのを防ぐ（長野 → 長野原草津口、神戸 → わたらせ渓谷線の神戸）
  if (prefixMatches.length === 1 && JMA_AREA_MAP[key] && JMA_AREA_MAP[key] !== stationToJmaArea(prefixMatches[0])) {
    return { station: null, candidates: prefixMatches, ambiguous: true, exact: false, landmark: null };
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
  const startLine = options.preferredStartLine;
  const goalLine = options.preferredGoalLine;
  let startNodes = (STATION_TO_LINES[start] || []).map(e => `${start}@${e.line}`);
  let goalNodes = (STATION_TO_LINES[goal] || []).map(e => `${goal}@${e.line}`);
  if (startLine) {
    const filtered = startNodes.filter(n => n.split('@')[1] === startLine);
    if (filtered.length > 0) startNodes = filtered;
  }
  if (goalLine) {
    const filtered = goalNodes.filter(n => n.split('@')[1] === goalLine);
    if (filtered.length > 0) goalNodes = filtered;
  }
  if (!startNodes.length || !goalNodes.length) return null;
  const goalSet = new Set(goalNodes);
  if (start === goal) return { path: [start], lines: [] };
  // best[node] = { transfers, dist }。比較: 総コスト = dist + transfers × TRANSFER_PENALTY で最小を選ぶ。
// （v2.28.0 変更: 従来は transfers 優先の辞書順だったため、0乗換の遠回り（85分）が 1乗換の直通（25分）に
//   常に勝ってしまう問題があった。乗換ペナルティ加算方式にすることで「乗換1回で大幅短縮」を正しく評価する。
//   Issue #37 対応）
const costOf = (n) => n.dist + n.transfers * TRANSFER_PENALTY;
// 同コストなら乗換数の少ない方を優先（例: 大宮→船橋 は 野田線直通(cost34・0乗換) と
//   湘南新宿ライン→中央線→総武線快速(cost34・2乗換) が同コストになるため、直通を選ぶ）
const betterThan = (a, b) => {
  const ca = costOf(a), cb = costOf(b);
  return ca < cb || (ca === cb && a.transfers < b.transfers);
};
  const best = {};
  const prev = {};
  const visited = new Set();
  // #93: 配列の全体ソート（O(N log N)）を二分ヒープ（MinHeap）で置換し、ダイクストラを高速化。
  // 元の安定ソート＋shift（FIFO）と同一のタイブレークを再現するため、挿入順序 seq で
  // コスト・乗換数が完全に等しいエントリは挿入の古い順（FIFO）に pop する。
  // （これにより「北千住→綾瀬」のような等コスト並列ルートの選択が従来どおりになる）
  let seq = 0;
  const pq = new MinHeap((a, b) => costOf(a) - costOf(b) || a.transfers - b.transfers || a.seq - b.seq);
  for (const n of startNodes) {
    if (!blockedLines.has(n.split('@')[1])) {
      best[n] = { transfers: 0, dist: 0 };
      pq.push({ node: n, transfers: 0, dist: 0, seq: seq++ });
    }
  }
  let bestGoal = null; // { transfers, dist, node }
  while (pq.length) {
    const { node, transfers, dist } = pq.pop();
    // 確定的打ち切り: 既に見つけたゴール解が、これから pop する全ノードより優秀なら終了
    if (bestGoal && !betterThan({ transfers, dist }, bestGoal)) break;
    if (visited.has(node)) continue;
    visited.add(node);
    if (goalSet.has(node)) {
      if (!bestGoal || betterThan({ transfers, dist }, bestGoal)) {
        bestGoal = { transfers, dist, node };
      }
      continue; // ゴールノードからの先は探索しない（到着済み）
    }
    for (const [next, w] of Object.entries(GRAPH[node] || {})) {
      if (blockedLines.has(node.split('@')[1]) || blockedLines.has(next.split('@')[1])) continue;
      const isTransfer = w >= TRANSFER_PENALTY;
      const nTransfers = transfers + (isTransfer ? 1 : 0);
      const nDist = dist + (isTransfer ? 0 : w);
      const cur = best[next];
      if (!cur || betterThan({ transfers: nTransfers, dist: nDist }, cur)) {
        best[next] = { transfers: nTransfers, dist: nDist };
        prev[next] = node;
        pq.push({ node: next, transfers: nTransfers, dist: nDist, seq: seq++ });
      }
    }
  }
  if (!bestGoal) return null;
  // ゴールノードからパスを復元
  const node = bestGoal.node;
  const nodePath = [];
  let cur = node;
  while (cur !== undefined) {
    nodePath.unshift(cur);
    if (startNodes.includes(cur)) break;
    cur = prev[cur];
  }
  if (!nodePath.length || nodePath[0].split('@')[0] !== start) return null;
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
      cur = isWalk ? walkInfo(i) : { line: ln, from: path[i], to: path[i + 1], count: 1 };
      curIsWalk = isWalk;
    } else if (ln === cur.line && !curIsWalk && !isWalk) {
      cur.to = path[i + 1];
      cur.count++;
    } else {
      segments.push({ ...cur });
      cur = isWalk ? walkInfo(i) : { line: ln, from: path[i], to: path[i + 1], count: 1 };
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
  let rideMinutes = 0;
  const suspensions = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (walkEdges[i] || path[i] === path[i + 1]) continue;
    rideMinutes += hopMinutes(path[i], path[i + 1], lines[i]);
    const info = SUSPENDED_EDGES.get(`${path[i]}|${path[i + 1]}@${lines[i]}`);
    if (info) suspensions.add(info);
  }
  const estimatedMinutes = Math.round(rideMinutes + transfers * 4 + walkMinutes);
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
      // 近接異名駅（徒歩連絡）セグメントは walk フラグと徒歩時間を保持する
      ...(seg.walk ? { walk: true, minutes: seg.minutes } : {})
    })),
    path: cleanPath,
    ...(suspensions.size ? { suspensions: [...suspensions] } : {})
  }];
  return { routes, from, to, fromLandmark: fromRes.landmark, toLandmark: toRes.landmark, fromLandmarkNote: fromRes.landmarkNote, toLandmarkNote: toRes.landmarkNote };
}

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
const _displayNameReverse = (() => {
  const m = new Map();
  for (const [ja, display] of Object.entries(STATION_DISPLAY_NAMES)) {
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
  // 🔴 v2.58.40: ランドマーク名は resolveStation の「ランドマーク完全一致優先」に委ねる。
  //   従来は searchRouteInner が先に normalizeStationName を通すため、別名辞書が
  //   Yanaka（谷中→日暮里）を栃木県の「家中」へ、Yomiuriland を「読売ランド前」へ書き換えていた（実測）。
  if (LANDMARK_LOOKUP[trimmed] || LANDMARK_LOOKUP[trimmed.toLowerCase()]) return trimmed;
  if (STATION_NAME_MAP[trimmed]) return STATION_NAME_MAP[trimmed];
  // かな（ひらがな・カタカナ）入力: ローマ字索引から日本語駅名へ解決する。
  // 候補が複数ある場合はグラフに実在する駅で絞り、それでも複数なら呼び出し側
  // （resolveStation）に曖昧提示を任せるため、ここでは返さない。
  const kanaCands = kanaToStationCandidates(trimmed);
  if (kanaCands) {
    if (kanaCands.length === 1) return kanaCands[0];
    const inGraph = kanaCandidatesInGraph(kanaCands);
    if (inGraph.length === 1) return inGraph[0];
  }
  const lower = trimmed.toLowerCase();
  const mapped = STATION_NAME_MAP_LOWER.get(lower);
  if (mapped) return mapped;
  // 英語・中国語の表示名も駅名解決に利用する（STATION_DISPLAY_NAMESは表示専用だが、
  // 英語入力から日本語の路線グラフへ戻すため逆引きが必要）。
  // 🔴 v2.58.7: 逆引き Map を使う（従来は全エントリを線形走査していた）。
  //   キーは小文字で登録。英語は小文字・中国語は原文のまま引く。
  const rev = _displayNameReverse.get(lower) || _displayNameReverse.get(trimmed);
  if (rev) return rev;
  // 一般的な駅名サフィックスは辞書登録の有無にかかわらず除去する。
  // 先に完全一致と辞書を評価しているため、正式名称の一部を壊さない。
  const withoutSuffix = trimmed.replace(/(?:駅|站|station)$/iu, '').trim();
  if (withoutSuffix !== trimmed) {
    if (STATION_TO_LINES[withoutSuffix]) return withoutSuffix;
    if (STATION_NAME_MAP[withoutSuffix]) return STATION_NAME_MAP[withoutSuffix];
    const lowerHit = STATION_NAME_MAP_LOWER.get(withoutSuffix.toLowerCase());
    if (lowerHit) return lowerHit;
  }
  // 表記ゆれ（茅ヶ崎 → 茅ケ崎、四ッ谷 → 四ツ谷、異体字の笹塚 など）は畳み込みキーで照合する
  return getStationFoldIndex().get(foldStationName(trimmed)) || withoutSuffix;
}

// 駅名の表記ゆれ索引（実在駅 → 曖昧駅の基本名 → 別名の優先順。初回利用時に構築）
let _stationFoldIndex = null;
function getStationFoldIndex() {
  _stationFoldIndex ||= buildFoldIndex(
    Object.keys(AMBIGUOUS_STATION_NAMES),
    Object.keys(STATION_TO_LINES),
    Object.entries(STATION_NAME_MAP).filter(([k, v]) => /[\u3400-\u9fff]/.test(k) && STATION_TO_LINES[v]),
  );
  return _stationFoldIndex;
}

// 事業者名 → 路線名の判定。「JR小田原」「東武船橋」のように事業者名を付けた入力の解決に使う
const OPERATOR_PREFIX_LINES = [
  [/^(?:JR東日本|JR東海|JR線|JR)(?=.)/i, (l) => l.startsWith('JR') || l === '京浜東北線'],
  [/^(?:東京メトロ|メトロ|地下鉄)/, (l) => l.startsWith('東京メトロ') || l.startsWith('丸ノ内線') || l.startsWith('都営') || l.startsWith('横浜市営')],
  [/^(?:都営地下鉄|都営線|都営)/, (l) => l.startsWith('都営')],
  [/^横浜市営(?:地下鉄)?/, (l) => l.startsWith('横浜市営')],
  ...['東武', '西武', '京成', '京王', '小田急', '東急', '京急', '相鉄'].map((op) =>
    [new RegExp(`^${op}(?:電鉄|鉄道|線)?`), (l) => l.startsWith(op)]),
];

// 飾りの付いた駅名（JR小田原 / 東海道線 小田原 / 小田原 東海道線 / 小田原市）から駅を特定する。
// 駅名そのものとして解決できなかった場合にだけ呼ぶ。確定できないときは null（推測しない）。
function resolveDecoratedStation(key) {
  const s = key.normalize('NFKC').replace(/駅$/, '').trim();
  const pick = (rest, onLine) => {
    const name = rest.replace(/^[\s・の]+|[\s・]+$/g, '');
    if (!name) return null;
    const res = resolveStation(name);
    const found = res.station ? (res.exact || res.station.startsWith(`${name}（`) ? [res.station] : [])
      : res.candidates.filter((c) => foldStationName(c.replace(/（.*）$/, '')) === foldStationName(name)); // 前方一致の候補は採らない
    // 識別子付きの同名駅も対象にする（JR水戸線 大和 → 大和（水戸線））
    const homonyms = found.flatMap((st) => Object.keys(STATION_TO_LINES).filter((k) => k.startsWith(`${st}（`)));
    const hits = [...new Set([...found, ...homonyms])]
      .filter((st) => (STATION_TO_LINES[st] || []).some((e) => onLine(e.line)));
    return hits.length === 1 ? hits[0] : null;
  };
  // 路線名が前か後ろに付いている（空白の有無は問わない）
  for (const [alias, lineSet] of getLineAliases()) {
    const rest = s.startsWith(alias) ? s.slice(alias.length) : s.endsWith(alias) ? s.slice(0, -alias.length) : null;
    if (!rest) continue;
    const hit = pick(rest, (l) => lineSet.has(l));
    if (hit) return hit;
  }
  for (const [re, onLine] of OPERATOR_PREFIX_LINES) {
    if (!re.test(s)) continue;
    const hit = pick(s.replace(re, ''), onLine);
    if (hit) return hit;
  }
  // 自治体名（小田原市・品川区）: 同名の駅が実在する場合だけ。1文字の区（旭区・緑区など）は別の街の駅に当たるため対象外
  const city = s.replace(/^(?:東京都|神奈川県|埼玉県|千葉県|茨城県|栃木県|群馬県)/, '').match(/^(.{2,})[市区町村]$/);
  if (city) return pick(city[1], () => true);
  return null;
}

// 入力 → 正式な駅名。normalizeStationName に加えて JR小田原 / 東海道線 小田原 / 小田原市 のような飾り付きの入力も解決する。
// 路線指定（藤沢 江ノ電）とランドマーク名は resolveStation 側の専用処理に任せるため、そのまま返す。
export function canonicalStationName(name) {
  const n = normalizeStationName(name);
  if (!n || STATION_TO_LINES[n] || AMBIGUOUS_STATION_NAMES[n] || LANDMARK_LOOKUP[n] || extractRailwayHint(n).line) return n;
  return resolveDecoratedStation(n) || n;
}

// 路線の呼び名 → 路線の集合（長い名前から順に照合）。RAILWAY_NAME_MAP には事業者キーを値に持つ項目があり、
// 「東海道線」「中央線」などが路線に対応しないため、路線一覧そのものから作る。
let _lineAliases = null;
function getLineAliases() {
  if (_lineAliases) return _lineAliases;
  const map = new Map();
  const add = (alias, line) => {
    if (!alias || alias.length < 3 || /^(?:本線|線)$/.test(alias)) return;
    if (!map.has(alias)) map.set(alias, new Set());
    map.get(alias).add(line);
  };
  for (const line of Object.keys(RAILWAY_LINES)) {
    const bare = line.replace(/（.*）$/, '');
    for (const n of [line, bare, bare.replace(/(?:快速|各停)$/, '')]) {
      add(n, line);
      add(n.replace(/^(?:JR|東京メトロ|都営|横浜市営地下鉄|東武|西武|京成|京王|小田急|東急|京急|相鉄)/, ''), line);
    }
  }
  for (const [alias, line] of Object.entries(RAILWAY_NAME_MAP)) if (RAILWAY_LINES[line] && /(?:線|ライン|電鉄|鉄道|鐵道)$/.test(alias)) add(alias, line);
  add('根岸線', '京浜東北線');
  _lineAliases = [...map].sort((a, b) => b[0].length - a[0].length);
  return _lineAliases;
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

