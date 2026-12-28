/**
 * 日本の国民の祝日・休日ダイヤ対象日判定（依存ゼロの純関数モジュール）
 *
 * 対応範囲: 1980〜2099 年（春分・秋分の日は天文近似式、国民の休日・振替休日・年末年始 12/30〜1/3 に対応）。
 * 2020/2021 年の五輪特例移動は現在日時以降の時刻表判定では不要だが、正確性のため含める。
 */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseYmd(dateStr) {
  const m = String(dateStr || '').trim().match(DATE_RE);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day, dow: d.getUTCDay() };
}

function fmtYmd(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function nthMonday(year, month, nth) {
  const firstDow = new Date(Date.UTC(year, month - 1, 1, 12, 0, 0)).getUTCDay();
  const firstMonday = 1 + ((8 - firstDow) % 7);
  return firstMonday + (nth - 1) * 7;
}

function vernalEquinoxDay(year) {
  // 1980〜2099 年有効の簡易式（国立天文台暦計算と同等）
  return Math.floor(20.8431 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
}

function autumnalEquinoxDay(year) {
  return Math.floor(23.2488 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
}

const yearCache = new Map();

function buildYearHolidays(year) {
  if (yearCache.has(year)) return yearCache.get(year);
  const base = new Set();
  const add = (m, d) => base.add(fmtYmd(year, m, d));

  // 固定祝日
  add(1, 1);   // 元日
  add(2, 11);  // 建国記念の日
  if (year >= 2020) add(2, 23); // 天皇誕生日（令和）
  else if (year >= 1989 && year <= 2018) add(12, 23); // 天皇誕生日（平成）
  if (year === 2019) {
    add(5, 1);   // 天皇の即位の日（国民の休日により 4/30・5/2 も自動付与）
    add(10, 22); // 即位礼正殿の儀の行われる日
  }
  add(4, 29);  // 昭和の日
  add(5, 3);   // 憲法記念日
  add(5, 4);   // みどりの日
  add(5, 5);   // こどもの日
  add(11, 3);  // 文化の日
  add(11, 23); // 勤労感謝の日

  // ハッピーマンデー
  add(1, nthMonday(year, 1, 2)); // 成人の日
  if (year === 2020) {
    add(7, 23); // 海の日（五輪特例）
    add(7, 24); // スポーツの日（五輪特例）
    add(8, 10); // 山の日（五輪特例）
  } else if (year === 2021) {
    add(7, 22); // 海の日（五輪特例）
    add(7, 23); // スポーツの日（五輪特例）
    add(8, 8);  // 山の日（五輪特例）
  } else {
    add(7, nthMonday(year, 7, 3));  // 海の日
    if (year >= 2016) add(8, 11);   // 山の日
    add(10, nthMonday(year, 10, 2)); // スポーツの日
  }
  add(9, nthMonday(year, 9, 3)); // 敬老の日

  // 春分の日・秋分の日
  if (year >= 1980 && year <= 2099) {
    add(3, vernalEquinoxDay(year));
    add(9, autumnalEquinoxDay(year));
  }

  const all = new Set(base);

  // 国民の休日（前後を祝日に挟まれた平日。例: 9月のシルバーウィーク）
  const start = Date.UTC(year, 0, 1, 12, 0, 0);
  const end = Date.UTC(year, 11, 31, 12, 0, 0);
  const dayMs = 86_400_000;
  const toStr = (ms) => {
    const d = new Date(ms);
    return fmtYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  };
  for (let ms = start + dayMs; ms <= end - dayMs; ms += dayMs) {
    const cur = toStr(ms);
    if (base.has(cur)) continue;
    const prev = toStr(ms - dayMs);
    const next = toStr(ms + dayMs);
    if (base.has(prev) && base.has(next)) {
      const dow = new Date(ms).getUTCDay();
      if (dow !== 0) all.add(cur);
    }
  }

  // 振替休日（日曜が祝日の場合、直後の非祝日平日）
  for (const h of [...base]) {
    const p = parseYmd(h);
    if (!p || p.dow !== 0) continue;
    let ms = Date.UTC(p.year, p.month - 1, p.day, 12, 0, 0) + dayMs;
    while (true) {
      const nextStr = toStr(ms);
      if (!all.has(nextStr)) {
        const d = new Date(ms);
        if (d.getUTCFullYear() === year) all.add(nextStr);
        break;
      }
      ms += dayMs;
    }
  }

  yearCache.set(year, all);
  return all;
}

/**
 * 指定日（YYYY-MM-DD）が日本の国民の祝日（振替休日・国民の休日を含む）かを返す。
 * @param {string} dateStr
 * @returns {boolean}
 */
export function isJapaneseHoliday(dateStr) {
  const p = parseYmd(dateStr);
  if (!p) return false;
  return buildYearHolidays(p.year).has(fmtYmd(p.year, p.month, p.day));
}

/**
 * 指定日（YYYY-MM-DD）が鉄道の土休日ダイヤ対象日（土日・祝日・年末年始 12/30〜1/3）かを返す。
 * @param {string} dateStr
 * @returns {boolean}
 */
export function isHolidayScheduleDate(dateStr) {
  const p = parseYmd(dateStr);
  if (!p) return false;
  if (p.dow === 0 || p.dow === 6) return true;
  if ((p.month === 12 && p.day >= 30) || (p.month === 1 && p.day <= 3)) return true;
  return buildYearHolidays(p.year).has(fmtYmd(p.year, p.month, p.day));
}
