/**
 * -test 障害シミュレーションの発生場所指定（#147）を解釈するヘルパー。
 * 記法: 種別@路線ヒント[:起点駅-終点駅]（全角＠／：／〜／～ も許容）
 * 例: 脱線事故@銀座線:銀座-赤坂見附 / derailment@Ginza:Ginza~Akasaka-mitsuke
 * 路線は正式名・略称（銀座線 → 東京メトロ銀座線、山手線 → JR山手線）の両方を解決する。
 * 依存: data/railway-lines / data/station-names（一方向・外部APIなし）
 */
import { RAILWAY_LINES, CIRCULAR_LINES } from '../data/railway-lines.mjs';
import { STATION_DISPLAY_NAMES, LINE_DISPLAY_NAMES } from '../data/station-names.mjs';

// 事業者プレフィックス。長いものを先に置く。
const OPERATOR_PREFIXES = [
  '東京臨海高速鉄道', '埼玉新都市交通', '埼玉高速鉄道', '伊豆箱根鉄道', '横浜市営地下鉄',
  '千葉都市モノレール', '東京メトロ', '東京モノレール', '多摩モノレール', '湘南モノレール',
  '関東鉄道', '秩父鉄道', '北総鉄道', '東葉高速鉄道', '芝山鉄道', '江ノ島電鉄',
  '東京都交通局', '都営', 'JR', '西武', '東武', '京王', '小田急', '東急', '京急', '京成', '相鉄', '山万'
];

function stripOperatorPrefix(name) {
  let s = String(name || '').trim();
  for (const p of OPERATOR_PREFIXES) {
    if (s.startsWith(p)) { s = s.slice(p.length); break; }
  }
  return s;
}

function addVariant(map, variant, line) {
  const v = String(variant || '').trim();
  if (!v) return;
  if (!map.has(v)) map.set(v, new Set());
  map.get(v).add(line);
}

const LINE_VARIANTS = new Map();
for (const line of Object.keys(RAILWAY_LINES)) {
  addVariant(LINE_VARIANTS, line, line);
  const core = stripOperatorPrefix(line);
  // 「本線」「支線」のような一般語は略称として使わない（誤マッチ防止）
  if (core && core !== line && core.length >= 3 && core !== '本線' && core !== '支線') {
    addVariant(LINE_VARIANTS, core, line);
  }
  const noParen = line.replace(/[（(][^）)]*[）)]/g, '').trim();
  if (noParen && noParen !== line && noParen.length >= 3) {
    addVariant(LINE_VARIANTS, noParen, line);
  }
}

function normHint(s) {
  return String(s || '').trim().replace(/[　\s]/g, '');
}

/**
 * 路線ヒント（正式名・略称）から路線を解決する。
 * 返り値: { line: string|null, ambiguous: boolean, candidates: string[] }
 */
export function resolveLineByHint(hint) {
  const raw = normHint(hint);
  if (!raw) return { line: null, ambiguous: false, candidates: [] };
  if (RAILWAY_LINES[raw]) return { line: raw, ambiguous: false, candidates: [raw] };
  const exact = LINE_VARIANTS.get(raw);
  if (exact) {
    const arr = [...exact];
    return arr.length === 1
      ? { line: arr[0], ambiguous: false, candidates: arr }
      : { line: null, ambiguous: true, candidates: arr };
  }
  // 部分一致: 正式名がヒントで終わる／含む
  const endsWith = [];
  const includes = [];
  for (const line of Object.keys(RAILWAY_LINES)) {
    if (line.endsWith(raw)) endsWith.push(line);
    else if (line.includes(raw)) includes.push(line);
  }
  const matches = endsWith.length ? endsWith : includes;
  if (matches.length === 1) return { line: matches[0], ambiguous: false, candidates: matches };
  if (matches.length > 1) return { line: null, ambiguous: true, candidates: matches };
  // 英語・中国語の路線表示名（Tokyo Metro Ginza Line / 东京地铁银座线 など）からの部分一致
  const aliasMatches = new Set();
  if (raw.length >= 3) {
    for (const [line, trans] of Object.entries(LINE_DISPLAY_NAMES || {})) {
      if (!RAILWAY_LINES[line]) continue;
      for (const lang of ['en', 'zh']) {
        const nm = String(trans?.[lang] || '').toLowerCase().replace(/[\s　]/g, '');
        if (!nm) continue;
        const bare = nm.replace(/line$/u, '').replace(/线$|線$/u, '');
        if (nm.includes(raw.toLowerCase()) || (bare.length >= 3 && bare.includes(raw.toLowerCase()))) {
          aliasMatches.add(line);
          break;
        }
      }
    }
  }
  const aliasArr = [...aliasMatches];
  if (aliasArr.length === 1) return { line: aliasArr[0], ambiguous: false, candidates: aliasArr };
  if (aliasArr.length > 1) return { line: null, ambiguous: true, candidates: aliasArr };
  return { line: null, ambiguous: false, candidates: [] };
}

/**
 * 障害種別テキスト（例: 「銀座線で脱線事故」）に含まれる路線名を探す。
 * 正式名の一致を最優先し、無ければ略称（事業者名を除いた線名）で一致を見る。
 */
export function findLinesMentionedInText(text) {
  const raw = String(text || '');
  if (!raw) return { line: null, ambiguous: false, candidates: [] };
  const fullMatches = [];
  for (const line of Object.keys(RAILWAY_LINES)) {
    if (raw.includes(line)) fullMatches.push(line);
  }
  if (fullMatches.length === 1) return { line: fullMatches[0], ambiguous: false, candidates: fullMatches };
  if (fullMatches.length > 1) {
    // 例: 「東京メトロ銀座線」は「銀座線」を正式名に含む路線ではないため通常は1件。
    // 複数正式名が同時に現れた場合は曖昧として返す。
    return { line: null, ambiguous: true, candidates: fullMatches };
  }
  const variantHits = new Set();
  for (const [variant, lines] of LINE_VARIANTS.entries()) {
    if (variant.length < 2) continue;
    if (raw.includes(variant)) {
      for (const l of lines) variantHits.add(l);
    }
  }
  const arr = [...variantHits];
  if (arr.length === 1) return { line: arr[0], ambiguous: false, candidates: arr };
  if (arr.length > 1) return { line: null, ambiguous: true, candidates: arr };
  return { line: null, ambiguous: false, candidates: [] };
}

/**
 * -test の障害指定トークンを「種別」「路線ヒント」「区間指定」に分解する。
 * 例: "脱線事故@銀座線:銀座-赤坂見附" → { failureSpec: "脱線事故", lineHint: "銀座線", sectionSpec: "銀座-赤坂見附" }
 */
export function parseSimulatedFailureSpec(simulatedFailure) {
  const raw = String(simulatedFailure || '').trim();
  let failureSpec = raw;
  let lineHint = null;
  let sectionSpec = null;
  const at = raw.search(/[@＠]/);
  if (at >= 0) {
    failureSpec = raw.slice(0, at).trim();
    const loc = raw.slice(at + 1).trim();
    const ci = loc.search(/[:：]/);
    if (ci >= 0) {
      lineHint = loc.slice(0, ci).trim() || null;
      sectionSpec = loc.slice(ci + 1).trim() || null;
    } else {
      lineHint = loc || null;
    }
  }
  return { raw, failureSpec: failureSpec || raw, lineHint, sectionSpec };
}

// 英語・中国語の駅表示名から日本語駅名への逆引き（初回だけ構築）
let _stationReverse = null;
function stationReverseMap() {
  if (_stationReverse) return _stationReverse;
  const map = new Map();
  for (const [ja, trans] of Object.entries(STATION_DISPLAY_NAMES)) {
    if (!trans || typeof trans !== 'object') continue;
    if (trans.en) map.set(String(trans.en).toLowerCase().replace(/\s+/g, ''), ja);
    if (trans.zh) map.set(String(trans.zh).toLowerCase().replace(/\s+/g, ''), ja);
  }
  _stationReverse = map;
  return map;
}

function normStationToken(t) {
  return String(t || '').trim().replace(/駅$/u, '').replace(/[　\s]/g, '').replace(/ヶ/g, 'ケ');
}

function matchStationIndex(token, stations) {
  const norm = normStationToken(token);
  if (!norm) return -1;
  for (let i = 0; i < stations.length; i++) {
    if (normStationToken(stations[i]) === norm) return i;
  }
  const jp = stationReverseMap().get(norm.toLowerCase());
  if (jp) {
    const normJp = normStationToken(jp);
    for (let i = 0; i < stations.length; i++) {
      if (normStationToken(stations[i]) === normJp) return i;
    }
  }
  return -1;
}

/**
 * 区間指定（"銀座-赤坂見附" 等）を路線上で駅インデックスに解決する。
 * 返り値: { ok: true, fromIdx, toIdx, from, to } または { ok: false, reason: 'LINE_NOT_FOUND'|'SECTION_UNRESOLVED' }
 */
export function resolveSectionOnLine(lineName, sectionSpec) {
  const stations = RAILWAY_LINES[lineName];
  const spec = String(sectionSpec || '').trim();
  if (!Array.isArray(stations) || stations.length < 2 || !spec) {
    return { ok: false, reason: 'SECTION_UNRESOLVED' };
  }
  // セパレータ候補。ハイフンはローマ字駅名（Akasaka-mitsuke）に含まれるため全分割位置を試す。
  const trySplit = (a, b) => {
    const i = matchStationIndex(a, stations);
    const j = matchStationIndex(b, stations);
    if (i >= 0 && j >= 0 && i !== j) {
      return { ok: true, fromIdx: i, toIdx: j, from: stations[i], to: stations[j] };
    }
    return null;
  };
  for (const sep of ['〜', '～', '~', 'から', '－', '—', '–']) {
    const idx = spec.indexOf(sep);
    if (idx > 0) {
      const r = trySplit(spec.slice(0, idx), spec.slice(idx + sep.length));
      if (r) return r;
    }
  }
  const parts = spec.split('-');
  for (let k = 1; k < parts.length; k++) {
    const r = trySplit(parts.slice(0, k).join('-'), parts.slice(k).join('-'));
    if (r) return r;
  }
  return { ok: false, reason: 'SECTION_UNRESOLVED' };
}

/**
 * 発生区間（fromIdx〜toIdx）から、区間運休＋残区間の折り返し運転という既定の仮定で
 * 障害オブジェクト（parseLineDisruption と同じ形状）を組み立てる。
 */
export function buildSectionDisruption(lineName, fromIdx, toIdx) {
  const stations = RAILWAY_LINES[lineName] || [];
  const lo = Math.min(fromIdx, toIdx);
  const hi = Math.max(fromIdx, toIdx);
  const blockedEdges = new Set();
  for (let i = lo; i < hi; i++) {
    const a = `${stations[i]}@${lineName}`;
    const b = `${stations[i + 1]}@${lineName}`;
    blockedEdges.add(`${a}|${b}`);
    blockedEdges.add(`${b}|${a}`);
  }
  const suspendedSections = [{ from: stations[lo], to: stations[hi], fromIdx: lo, toIdx: hi }];
  const turnbackSections = [];
  if (!CIRCULAR_LINES.has(lineName)) {
    if (lo > 0) turnbackSections.push({ from: stations[0], to: stations[lo], fromIdx: 0, toIdx: lo });
    if (hi < stations.length - 1) {
      turnbackSections.push({ from: stations[hi], to: stations[stations.length - 1], fromIdx: hi, toIdx: stations.length - 1 });
    }
  }
  return {
    lineName,
    fullLineSuspended: false,
    blockedEdges,
    suspendedSections,
    turnbackSections,
  };
}
