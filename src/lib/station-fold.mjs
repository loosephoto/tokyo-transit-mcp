/**
 * 駅名の表記ゆれ吸収（茅ヶ崎／茅ケ崎／茅が崎、四ツ谷／四ッ谷、笹塚の異体字など）
 *
 * 駅名は「正式表記」と「利用者・他システムが使う表記」が一致しないことが多い。
 * 例: JR の正式表記は「茅ケ崎」だが、国土数値情報・地図・自治体は「茅ヶ崎」。
 * 個別の別名登録では必ず漏れるため、比較用のキーに畳み込んでから照合する。
 * 完全一致・別名辞書で解決できなかった場合の最後の手段としてのみ使うこと。
 */
const VARIANTS = {
  '竜': '龍', '曾': '曽', '麴': '麹', '桧': '檜', '澤': '沢', '濱': '浜', '瀨': '瀬', '嶋': '島', '髙': '高', '﨑': '崎',
  '國': '国', '廣': '広', '邉': '辺', '邊': '辺', '齊': '斉', '齋': '斎', '櫻': '桜', '壽': '寿', '學': '学', '應': '応',
  '會': '会', '惠': '恵', '區': '区', '臺': '台', '榮': '栄', '圓': '円', '鐵': '鉄', '澁': '渋', '藏': '蔵', '橫': '横',
  '驛': '駅', '黑': '黒', '德': '徳', '眞': '真', '鷗': '鴎', '龜': '亀', '龝': '秋', '鹽': '塩', '鹼': '塩', '莊': '荘'
};
const KANJI_DIGIT = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

export function foldStationName(name) {
  let s = String(name || '').normalize('NFKC').trim().toLowerCase();
  s = s.replace(/[\s・･·]/g, '');
  s = s.replace(/[‐‑‒–—―−]/g, 'ー');
  s = s.replace(/([1-9])丁目/g, (_, d) => `${KANJI_DIGIT[Number(d)]}丁目`);
  s = s.replace(/^お茶/, '御茶');
  s = s.replace(/[ヶケヵカがガ]/g, 'ケ').replace(/[ノの之乃]/g, 'の').replace(/[ッツっつ]/g, 'ツ');
  s = [...s].map((c) => VARIANTS[c] || c).join('');
  return s.length > 1 ? s.replace(/(?:駅|站)$/, '') : s;
}

/**
 * 畳み込みキー → 駅名 の索引を作る。
 * @param {string[][]} groups 優先順の駅名リスト。同じキーは先のグループを優先し、
 *   同一グループ内で別の駅が衝突した場合は推測を避けるため null を入れて解決対象から外す。
 * @returns {Map<string, string|null>}
 */
export function buildFoldIndex(...groups) {
  const index = new Map();
  for (const names of groups) {
    const local = new Map();
    for (const n of names) {
      const [key, value] = Array.isArray(n) ? n : [n, n];
      const f = foldStationName(key);
      if (!f) continue;
      local.set(f, local.has(f) && local.get(f) !== value ? null : value);
    }
    for (const [f, v] of local) if (!index.has(f)) index.set(f, v);
  }
  return index;
}
