/**
 * 運行情報テキストの判定ヘルパー（脱線・一部運休・折り返し運転・復旧・振替輸送）
 * search-route / running-status / gtfs-realtime で共通利用する。
 * 依存方向: handlers / lib → lib/train-status（外部依存なし）
 */

// 解除・解消・否定（「見合わせを解除」「運休はありません」等）
const CLEAR_OR_NEGATED_RE = /(見合わせ|運休|停止|遅延|遅れ).{0,8}(解除|解消|終了|ありません|なし)/;

// 過去形・前置き（「運転を見合わせていましたが」「運休しておりましたが」等）
const PAST_SUSPENSION_RE = /(見合わせていましたが|見合わせておりましたが|見合わせましたが|運休していましたが|運休しておりましたが|運休しましたが)/g;

// 肯定的な運転再開・復旧表現
const RESUME_POSITIVE_RE = /(運転を再開|運転再開|運行を再開|運行再開|再開しました|復旧しました)/;

// 再開未定・見込み表現（再開済みではない）
const RESUME_UNCERTAIN_RE = /(再開は未定|再開未定|再開の見込み|再開見込み|再開予定)/;

// 折り返し運転表現
const TURNBACK_RE = /(折り返し運転|折返し運転|折り返し運行|折返し運行)/;

// 将来の保守工事・計画運休予告（現在停止中ではない）
const FUTURE_PLANNED_NOTICE_RE = /(保守工事|工事等?のため|計画運休|メンテナンス|予告|お知らせ|代行輸送を行います|運休となります|運休いたします)/;

// 脱線表現
const DERAILMENT_RE = /(脱線|derail)/i;

// 振替輸送の肯定／否定表現
const SUBSTITUTE_KEYWORD_RE = /(バス|振替|代行|輸送)/;
const SUBSTITUTE_NEGATED_RE = /(振替輸送|振替|代行輸送|代行バス|バス代行|代替輸送).{0,14}(実施してい?ません|行っていません|行いません|ありません|なし|中止|終了|未定|予定はありません|しておりません)/;

/**
 * テキストから「過去の見合わせ記述（〜していましたが）」を取り除き、
 * 現在も継続中の見合わせ・運休記述が残っているかを返す。
 */
export function hasActiveSuspensionText(text) {
  const s = String(text || '');
  if (!s) return false;
  if (CLEAR_OR_NEGATED_RE.test(s) && !/(引き続き|一部|なお).{0,20}(見合わせ|運休|停止)/.test(s)) {
    return false;
  }
  const stripped = s.replace(PAST_SUSPENSION_RE, '');
  // 将来予定の工事予告（「〜月〜日…運休となります」等）で、現在の事故・脱線・見合わせ中表現が無い場合は除外
  if (
    FUTURE_PLANNED_NOTICE_RE.test(stripped)
    && !/(運転を見合わせて|運転見合わせ中|見合わせています|運休しています|脱線|人身事故|車両故障|信号故障|折り返し|折返し)/.test(stripped)
  ) {
    return false;
  }
  return /(見合わせ|運休|運転取りやめ|運行停止|運転停止)/.test(stripped);
}

/**
 * 折り返し運転中であることを示す表現を含むか。
 */
export function hasTurnbackOperationText(text) {
  return TURNBACK_RE.test(String(text || ''));
}

/**
 * 脱線トラブルに関する記述を含むか。
 */
export function hasDerailmentText(text) {
  return DERAILMENT_RE.test(String(text || ''));
}

/**
 * 全線復旧済み（運転見合わせ解除済み）とみなせるかを判定する。
 * 「別区間で運転再開し折り返し運転・残り区間は引き続き見合わせ」のような部分再開は
 * 復旧済み（true）にしない。
 */
export function isServiceResumedText(text) {
  const s = String(text || '');
  if (!s) return false;
  if (!RESUME_POSITIVE_RE.test(s)) return false;
  if (RESUME_UNCERTAIN_RE.test(s)) return false;
  if (hasTurnbackOperationText(s)) return false;
  if (hasActiveSuspensionText(s)) return false;
  return true;
}

/**
 * 現在進行中の運転見合わせ・一部運休・折り返し運転として扱うべきか判定する。
 */
export function isActiveDisruptionForRouting(text) {
  const s = String(text || '');
  if (!s) return false;
  if (isServiceResumedText(s)) return false;
  if (hasActiveSuspensionText(s) || hasTurnbackOperationText(s)) return true;
  if (hasDerailmentText(s) && !CLEAR_OR_NEGATED_RE.test(s) && !/(復旧|解除|解消|平常)/.test(s)) {
    return true;
  }
  return false;
}

const RANGE_PAIR_RE = /([^\s、。，,：:「」()（）]+?)\s*(?:〜|～|―|—|−|‐|-|から)\s*([^\s、。，,：:「」()（）]+?)(?:駅)?間/g;

function normalizeKanaKe(s) {
  return String(s || '').replace(/ヶ/g, 'ケ');
}

function matchStationOnLine(rawToken, lineStations, sortedByLen) {
  const cleaned = String(rawToken || '').trim().replace(/駅$/, '');
  if (!cleaned) return null;
  // 1. 完全一致（ケ/ヶ揺れ許容）
  const normCleaned = normalizeKanaKe(cleaned);
  for (let i = 0; i < lineStations.length; i++) {
    const st = lineStations[i];
    if (st === cleaned || normalizeKanaKe(st) === normCleaned) {
      return { name: st, index: i };
    }
  }
  // 2. 前置き語付き（例: "脱線事故の影響で池袋" → endsWith("池袋")）を長い駅名優先で解決
  for (const { st, idx, normSt } of sortedByLen) {
    if (cleaned.endsWith(st) || normCleaned.endsWith(normSt)) {
      return { name: st, index: idx };
    }
  }
  return null;
}

function extractRangesForLine(clause, lineStations, sortedByLen) {
  const found = [];
  const seen = new Set();
  for (const m of String(clause || '').matchAll(RANGE_PAIR_RE)) {
    const a = matchStationOnLine(m[1], lineStations, sortedByLen);
    const b = matchStationOnLine(m[2], lineStations, sortedByLen);
    if (!a || !b || a.index === b.index) continue;
    const key = `${a.index}:${b.index}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ from: a.name, to: b.name, fromIdx: a.index, toIdx: b.index });
  }
  return found;
}

function addEdgesForIndexRange(edgeSet, lineName, lineStations, idxA, idxB) {
  const lo = Math.min(idxA, idxB);
  const hi = Math.max(idxA, idxB);
  for (let i = lo; i < hi; i++) {
    const a = `${lineStations[i]}@${lineName}`;
    const b = `${lineStations[i + 1]}@${lineName}`;
    edgeSet.add(`${a}|${b}`);
    edgeSet.add(`${b}|${a}`);
  }
}

/**
 * 運行情報テキストから路線内の「運転見合わせ区間」「折り返し運転区間」を構造化抽出し、
 * グラフ探索用の駅間封鎖エッジ集合（blockedEdges）を返す。
 *
 * - 運休区間が解決できた場合（かつ全線運休でない）: その区間エッジのみ封鎖（折り返し区間は通行可）
 * - 折り返し区間のみ解決できた場合: 折り返し区間外の全エッジを封鎖
 * - 区間解決不可または全線運休の場合: fullLineSuspended = true（従来どおり路線全体封鎖）
 */
export function parseLineDisruption(lineName, text, lineStations, options = {}) {
  const s = String(text || '');
  const stations = Array.isArray(lineStations) ? lineStations : [];
  const isCircular = !!options.isCircular;
  const blockedEdges = new Set();
  const suspendedSections = [];
  const turnbackSections = [];

  if (!s || stations.length < 2) {
    return { lineName, fullLineSuspended: true, blockedEdges, suspendedSections, turnbackSections };
  }

  const sortedByLen = stations
    .map((st, idx) => ({ st, idx, normSt: normalizeKanaKe(st) }))
    .sort((a, b) => b.st.length - a.st.length);

  // 文単位で分割し、1文内に「見合わせ」と「折り返し／再開」が同居する場合は読点・接続助詞でも分割
  const rawSentences = s.split(/[。\n]+/).map(x => x.trim()).filter(Boolean);
  const clauses = [];
  for (const sent of rawSentences) {
    if ((hasTurnbackOperationText(sent) || RESUME_POSITIVE_RE.test(sent)) && /(見合わせ|運休)/.test(sent)) {
      const parts = sent.split(/(?:[、，]|(?<=いましたが)|(?<=おりましたが)|(?<=ましたが))/).map(x => x.trim()).filter(Boolean);
      clauses.push(...parts);
    } else {
      clauses.push(sent);
    }
  }

  let explicitFullLineSuspended = false;
  for (const clause of clauses) {
    // 過去形の前置き節（「全線で運転を見合わせていましたが」等）は現在の運休区間としない
    if (PAST_SUSPENSION_RE.test(clause)) {
      PAST_SUSPENSION_RE.lastIndex = 0;
      const remainder = clause.replace(PAST_SUSPENSION_RE, '').trim();
      if (!remainder || !hasActiveSuspensionText(remainder)) continue;
    }
    PAST_SUSPENSION_RE.lastIndex = 0;

    const ranges = extractRangesForLine(clause, stations, sortedByLen);
    if (hasTurnbackOperationText(clause)) {
      for (const r of ranges) turnbackSections.push(r);
      continue;
    }
    if (hasActiveSuspensionText(clause)) {
      if (ranges.length > 0) {
        for (const r of ranges) suspendedSections.push(r);
      } else if (/全線/.test(clause)) {
        explicitFullLineSuspended = true;
      }
    }
  }

  // 重複排除
  const dedupeSections = (arr) => {
    const out = [];
    const seen = new Set();
    for (const r of arr) {
      const k = `${Math.min(r.fromIdx, r.toIdx)}-${Math.max(r.fromIdx, r.toIdx)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(r);
    }
    return out;
  };
  const uniqSuspended = dedupeSections(suspendedSections);
  const uniqTurnback = dedupeSections(turnbackSections);

  if (explicitFullLineSuspended && uniqSuspended.length === 0 && uniqTurnback.length === 0) {
    return { lineName, fullLineSuspended: true, blockedEdges, suspendedSections: [], turnbackSections: [] };
  }

  if (uniqSuspended.length > 0) {
    for (const r of uniqSuspended) {
      addEdgesForIndexRange(blockedEdges, lineName, stations, r.fromIdx, r.toIdx);
    }
    return {
      lineName,
      fullLineSuspended: false,
      blockedEdges,
      suspendedSections: uniqSuspended,
      turnbackSections: uniqTurnback,
    };
  }

  // 運休区間の明記は無いが折り返し運転区間が明記されている場合（非周回路線）:
  // 折り返し運転区間「外」の全隣接エッジを運休エッジとして封鎖する。
  if (uniqTurnback.length > 0 && !isCircular) {
    const operatingEdges = new Set();
    for (const r of uniqTurnback) {
      addEdgesForIndexRange(operatingEdges, lineName, stations, r.fromIdx, r.toIdx);
    }
    for (let i = 0; i < stations.length - 1; i++) {
      const a = `${stations[i]}@${lineName}`;
      const b = `${stations[i + 1]}@${lineName}`;
      if (!operatingEdges.has(`${a}|${b}`)) {
        blockedEdges.add(`${a}|${b}`);
        blockedEdges.add(`${b}|${a}`);
      }
    }
    // 折り返し区間が全線を覆っている場合はエッジ封鎖 0 件（全線折り返し相当・部分遅延）
    return {
      lineName,
      fullLineSuspended: false,
      blockedEdges,
      suspendedSections: [],
      turnbackSections: uniqTurnback,
    };
  }

  return { lineName, fullLineSuspended: true, blockedEdges, suspendedSections: [], turnbackSections: uniqTurnback };
}

/**
 * 経路セグメント（stations 配列）の連続駅ペアのいずれかが blockedEdges に含まれるか。
 */
export function segmentHitsBlockedEdges(lineName, segStations, blockedEdges) {
  if (!blockedEdges || blockedEdges.size === 0 || !Array.isArray(segStations) || segStations.length < 2) {
    return false;
  }
  for (let i = 0; i < segStations.length - 1; i++) {
    if (blockedEdges.has(`${segStations[i]}@${lineName}|${segStations[i + 1]}@${lineName}`)) {
      return true;
    }
  }
  return false;
}

/**
 * 経路セグメント（stations 配列）が折り返し運転区間内を走行しているか。
 */
export function segmentUsesTurnbackSection(lineName, segStations, lineStations, turnbackSections) {
  if (!Array.isArray(turnbackSections) || turnbackSections.length === 0) return false;
  if (!Array.isArray(segStations) || segStations.length < 2 || !Array.isArray(lineStations)) return false;
  const opEdges = new Set();
  for (const r of turnbackSections) {
    addEdgesForIndexRange(opEdges, lineName, lineStations, r.fromIdx, r.toIdx);
  }
  for (let i = 0; i < segStations.length - 1; i++) {
    if (opEdges.has(`${segStations[i]}@${lineName}|${segStations[i + 1]}@${lineName}`)) {
      return true;
    }
  }
  return false;
}

/**
 * 振替輸送・代行バスが実際に実施されている記述かを判定する（否定・終了文を除外）。
 */
export function hasSubstituteTransportText(text) {
  const s = String(text || '');
  if (!s || !SUBSTITUTE_KEYWORD_RE.test(s)) return false;
  // 否定表現を除去した後も肯定的な振替・代行・バス案内が残るか確認する
  const withoutNegated = s.replace(new RegExp(SUBSTITUTE_NEGATED_RE.source, 'g'), '');
  if (withoutNegated !== s) {
    // 否定文があった場合は、明示的な肯定表現（「実施しています」「行っています」等）が別途あるときのみ true
    return /(振替輸送|代行輸送|代行バス|バス代行).{0,12}(実施|行って|運行|利用でき)/.test(withoutNegated);
  }
  return true;
}
