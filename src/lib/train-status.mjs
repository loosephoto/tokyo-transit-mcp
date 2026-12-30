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
  return hasActiveSuspensionText(s) || hasTurnbackOperationText(s);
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
