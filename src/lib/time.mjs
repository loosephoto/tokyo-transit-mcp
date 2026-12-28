// 時刻・日付ユーティリティ（モノリス分割 Phase 3）— 依存ゼロの純関数
export function validateFlightDate(value) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// 🔴 v2.50.1: 日本標準時（JST = UTC+9）ベースの「今日の日付」を返す。
// 従来は new Date().toISOString().slice(0,10)（UTC日付）を使っていたため、
// JST 0:00〜9:00 の時間帯は「昨日」の日付になり、GTFS取得日・サービス日付表示が1日ずれていた。
// このサーバーのユーザーは日本国内の交通機関を使うため、基準時区は常に JST。
export function getJstDateStr(now = new Date()) {
  // 🔴 不正な Date（new Date(NaN) 等）は例外を投げず null を返す
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

// JST日付の YYYYMMDD 形式（GTFS date パラメータ・フェリーGTFS取得日）
export function getJstDateCompact(now = new Date()) {
  const s = getJstDateStr(now);
  return s ? s.replace(/-/g, '') : null;
}

// JST の曜日（0=日 6=土）。時刻表の平日/土休日判定は日本基準である必要がある。
export function getJstDay(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getTime() + 9 * 3600 * 1000).getUTCDay();
}

// GTFS 取得試行の日付リスト。
// 🔴 v2.58.1: ODPT の GTFS 固定 URL は `date=current` で「現在の有効リソース」を返す。
// 固定日（例: '20260815'）の有効期間が切れると 404 になり、GTFS が恒久的に
// 取得できなくなる（実測: 2026-10 時点で京王バス・関東バス・西東京バス・
// 川崎市バス・京成バス千葉ウェストが全て 404 になっていた）。
// そのため source.date が未指定の場合は 'current' を最優先で試し、
// 失敗したときだけ日付形式にフォールバックする。
export function gtfsFetchDates(fixedDate) {
  const today = getJstDateCompact();
  // 特殊値 'current' / 'next' は ODPT が解釈する固定キーワード（日付形式ではない）
  if (fixedDate === 'current' || fixedDate === 'next') return [fixedDate, today];
  // 🔴 'current' / 'next' 以外の非文字列（undefined 等）は 'current' にフォールバック
  const fixed = (typeof fixedDate === 'string' && fixedDate) ? fixedDate : 'current';
  const dates = [fixed, today];
  if (!dates.includes(today)) dates.push(today);
  return [...new Set(dates)];
}

export function normalizeOvernightTime(timeStr) {
  if (!timeStr) return null;
  // GTFS の生文字列（11:00:00 / 34:59:00）にも対応するため秒を落とす
  const m = String(timeStr).match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return String(timeStr);
  let h = parseInt(m[1], 10);
  const min = m[2];
  if (h >= 24) h = h % 24; // 24時超は翌日扱い（0時台に戻す）
  return `${String(h).padStart(2, '0')}:${min}`;
}

export function timeToSortMinutes(timeStr) {
  if (!timeStr) return null;
  const m = String(timeStr).match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  const sec = m[3] !== undefined ? parseInt(m[3], 10) : 0;
  if (min < 0 || min > 59 || sec < 0 || sec > 59) return null;
  return { minutes: h * 60 + min, nextDay: h >= 24 };
}
