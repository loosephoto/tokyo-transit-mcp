/**
 * 多言語表示名・翻訳（モノリス分割 Phase 3）
 * data/ の辞書（STATION_DISPLAY_NAMES / LINE_DISPLAY_NAMES / COMMUNITY_BUS_NAME_MAP /
 * BUS_STOP_SUFFIX_MAP / WEATHER_TERM_MAP / TRAIN_INFO_TERM_MAP）を import して使用する。
 */
import { STATION_DISPLAY_NAMES, LINE_DISPLAY_NAMES } from '../data/station-names.mjs';
import { BUS_STATION_DISPLAY_NAMES } from '../data/bus-station-display-names.mjs';
import { COMMUNITY_BUS_NAME_MAP, BUS_STOP_SUFFIX_MAP } from '../data/bus-routes.mjs';
import { WEATHER_TERM_MAP, TRAIN_INFO_TERM_MAP } from '../data/misc.mjs';

export function getDisplayStationName(stationName, userLang) {
  if (!stationName) return '';
  if (userLang === 'ja') return stationName;
  // A → B 形式の系統・区間表記を分割して翻訳
  if (stationName.includes(' → ') || stationName.includes(' -> ')) {
    const sep = stationName.includes(' → ') ? ' → ' : ' -> ';
    return stationName.split(sep).map(s => getDisplayStationName(s.trim(), userLang)).join(sep);
  }
  const trans = STATION_DISPLAY_NAMES[stationName];
  if (trans && trans[userLang]) return trans[userLang];
  // 駅前フォールバック（例: 浅草駅前 → Asakusa Station / 浅草站前）
  if (stationName.endsWith('駅前')) {
    const base = stationName.slice(0, -2);
    const baseTrans = STATION_DISPLAY_NAMES[base];
    if (baseTrans && baseTrans[userLang]) {
      return userLang === 'en' ? `${baseTrans.en} Station` : `${baseTrans.zh}站前`;
    }
  }
  return stationName;
}

// 🔴 v2.58.3: 英中表記 → 日本語駅名の逆引き。
//   STATION_DISPLAY_NAMES は「日本語 → 英中」の前方辞書のみで、
//   英語/中国語の駅名入力（"Yokohama" 等）を日本語駅名へ戻す手段が存在しなかった。
//   JMA 予報区・自治体解決は日本語キーの辞書で動くため、
//   英語入力が全て東京都(130000)へフォールバックしていた（実測）。
//   → 逆引き辞書（英/中 → 日本語）を_CACHE に構築して解決する。
// 🔴 逆引き Map を import 時に一度構築し、参照を O(1) にする（performance.md 推奨）。
//   重複する表示名キーは先頭の日本語駅名を保持する（既存挙動と同一）。
const _reverseStationNameMap = { en: new Map(), zh: new Map() };
const _reverseStationNameLowerEn = new Map();
const _railEntries = [];
const _busOnlyEntries = [];
for (const entry of Object.entries(STATION_DISPLAY_NAMES)) {
  const [ja] = entry;
  // バス停専用キー（「銀座駅前」「大江戸線蔵前駅」等）より純粋な鉄道駅キーを優先して逆引き登録する
  const isBusStyleKey = Object.hasOwn(BUS_STATION_DISPLAY_NAMES, ja) && /(?:駅前|駅|バス停)$/.test(ja);
  if (isBusStyleKey) _busOnlyEntries.push(entry);
  else _railEntries.push(entry);
}
for (const [ja, tr] of [..._railEntries, ..._busOnlyEntries]) {
  if (!tr) continue;
  for (const lang of ['en', 'zh']) {
    const v = tr[lang];
    if (v && !_reverseStationNameMap[lang].has(v)) {
      _reverseStationNameMap[lang].set(v, ja);
    }
  }
  if (tr.en) {
    const low = tr.en.toLowerCase();
    if (!_reverseStationNameLowerEn.has(low)) _reverseStationNameLowerEn.set(low, ja);
  }
}
export function reverseStationName(stationName, lang) {
  if (!stationName) return '';
  const m = _reverseStationNameMap[lang];
  if (!m) return '';
  const exact = m.get(stationName);
  if (exact) return exact;
  if (lang === 'en') return _reverseStationNameLowerEn.get(String(stationName).toLowerCase()) || '';
  return '';
}

// 駅名を日本語へ正規化する（英語/中国語入力 → 日本語駅名。変換不能なら元のまま）
export function toJapaneseStationName(stationName) {
  if (!stationName) return '';
  const trimmed = String(stationName).trim();
  const stripped = trimmed.replace(/\s*(Sta\.?|Station|站|駅|站前)$/i, '').trim();
  // 「Shibuya Station」「横浜站」「藏前站」等の駅接尾辞付き入力は、
  // バス停専用キー（「渋谷駅前」等）へ吸われる前に接尾辞を落として鉄道駅を優先解決する。
  if (stripped && stripped !== trimmed) {
    const zhStripped = reverseStationName(stripped, 'zh');
    if (zhStripped && !/(?:駅前|駅)$/.test(zhStripped)) return zhStripped;
    const enStripped = reverseStationName(stripped, 'en');
    if (enStripped && !/(?:駅前|駅)$/.test(enStripped)) return enStripped;
    if (/[\u3040-\u30ff]/.test(stripped) || Object.hasOwn(STATION_DISPLAY_NAMES, stripped)) {
      return stripped;
    }
  }
  // 中国語駅名（漢字を含むため CJK 早期 return の前に逆引きする）
  const zhExact = reverseStationName(trimmed, 'zh');
  if (zhExact) return zhExact;
  // 既に日本語（かなを含む、または日本語駅名辞書キーそのもの）ならそのまま
  if (/[\u3040-\u30ff]/.test(trimmed) || Object.hasOwn(STATION_DISPLAY_NAMES, trimmed)) {
    return trimmed;
  }
  const en = reverseStationName(trimmed, 'en');
  if (en) return en;
  if (stripped && stripped !== trimmed) {
    const zh2 = reverseStationName(stripped, 'zh');
    if (zh2) return zh2;
    const en2 = reverseStationName(stripped, 'en');
    if (en2) return en2;
  }
  return trimmed;
}

export function getLineDisplayName(lineName, userLang) {
  if (!lineName) return '';
  if (userLang === 'ja') return lineName;
  const trans = LINE_DISPLAY_NAMES[lineName];
  if (trans && trans[userLang]) return trans[userLang];
  const normalized = lineName.replace(/[・\s]/g, '');
  for (const [key, value] of Object.entries(LINE_DISPLAY_NAMES)) {
    if (key.replace(/[・\s]/g, '') === normalized && value[userLang]) return value[userLang];
  }
  return lineName;
}

// 🔴 v2.58.3: TOKYO_COMMUNITY_BUSES の実キーと辞書のキーの表記揺れを吸収する。
//   実データは全角英字（"Ａバス" "Ｋバス" "ＭＭシャトル" "ＣｏＣｏバス" "Ｂーぐる" "新宿ＷＥバス（運行終了）"）や
//   空白・補足表記（"すみまるくん　他" "せたがやくるりん　他" "まちっこ　他"）で、
//   辞書は半角・基本名のみのため直接参照できなかった。
//   → 正規化キーの対応表で辞書側キーへ引き当てる。
const COMMUNITY_BUS_NAME_ALIASES = {
  'Ａバス': 'Aバス',
  'りんりん号': 'りんりんGO',
  'Ｋバス': 'Kバス',
  'ＣｏＣｏバス': 'CoCoバス',
  '新宿ＷＥバス（運行終了）': '新宿WEバス',
  'すみまるくん　他': 'すみまるくん',
  'せたがやくるりん　他': 'せたがやくるりん',
  'Ｂーぐる': 'Bーぐる',
  'まちっこ　他': 'まちっこ',
  'ＭＭシャトル': 'MMシャトル',
};

export function getCommunityBusDisplayName(busName, userLang) {
  if (!busName || userLang === 'ja') return busName;
  const map = COMMUNITY_BUS_NAME_MAP[userLang] || {};
  const direct = map[busName];
  if (direct) return direct;
  const alias = COMMUNITY_BUS_NAME_ALIASES[busName];
  if (alias && map[alias]) return map[alias];
  // 全角英数字 → 半角 へ正規化してから再照合
  const half = busName.replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  if (half !== busName && map[half]) return map[half];
  // 補足表記（"　他" 等）を除去して再照合
  const trimmed = busName.replace(/[　\s]*他$/, '').trim();
  if (trimmed && trimmed !== busName && map[trimmed]) return map[trimmed];
  return busName;
}

export function getCommunityBusStopDisplayName(stopName, userLang) {
  if (!stopName || userLang === 'ja') return stopName;
  const direct = BUS_STATION_DISPLAY_NAMES[stopName]?.[userLang] || STATION_DISPLAY_NAMES[stopName]?.[userLang];
  if (direct) return direct;
  // 「新宿駅西口」→ 駅名「新宿」＋接尾辞「西口」 に分解
  for (const [suffix, trans] of Object.entries(BUS_STOP_SUFFIX_MAP[userLang] || {})) {
    if (stopName.endsWith(suffix)) {
      const stationPart = stopName.slice(0, -suffix.length);
      const stName = stationPart.replace(/駅$/, '');
      const stTrans = getDisplayStationName(stName, userLang);
      if (userLang === 'en') {
        const mid = stationPart.endsWith('駅') ? ' Sta.' : '';
        return `${stTrans}${mid} ${trans}`.replace(/\s{2,}/g, ' ').trim();
      }
      return stTrans + (stationPart.endsWith('駅') ? '站' : '') + trans;
    }
  }
  // 接尾辞なし: 駅名のみ
  if (stopName.endsWith('駅')) {
    const stTrans = getDisplayStationName(stopName.replace(/駅$/, ''), userLang);
    return stTrans + (userLang === 'en' ? ' Sta.' : '站');
  }
  return stopName;
}

export function getDisplayLineName(lineName, userLang) {
  if (!lineName || userLang === 'ja') return lineName;
  const trans = LINE_DISPLAY_NAMES[lineName];
  if (trans && trans[userLang]) return trans[userLang];
  const norm = lineName.replace(/[・\s]/g, '');
  // 1. 完全一致
  for (const [key, t] of Object.entries(LINE_DISPLAY_NAMES)) {
    if (key.replace(/[・\s]/g, '') === norm) {
      if (t[userLang]) return t[userLang];
    }
  }
  // 2. 主要プレフィックス付き完全一致（東京メトロ / 都営 / JR）
  for (const p of ['東京メトロ', '都営', 'JR']) {
    const prefixed = `${p}${norm}`;
    for (const [key, t] of Object.entries(LINE_DISPLAY_NAMES)) {
      if (key.replace(/[・\s]/g, '') === prefixed) {
        if (t[userLang]) return t[userLang];
      }
    }
  }
  // 3. 部分一致で解決（例: "丸ノ内線" → "東京メトロ丸ノ内線"）
  //
  // 🔴 v2.58.3: 部分一致の誤答を修正。
  //   従来は `keyNorm.includes(norm) || norm.includes(keyNorm)` を無条件に試していたため、
  //   「東京」→"Tokyo Metro Ginza Line"（銀座線が「東京」を含む）、
  //   「JR」→"JR Yamanote Line"、"池袋」→"Seibu Ikebukuro Line"、
  //   「上野」→"JR Ueno-Tokyo Line" のように無関係な路線へ誤答していた（実測）。
  //   → 方向を一方向（短い検索語が長い路線名の接尾辞になる）に限定し、
  //     さらに「路線名の末尾要素が検索語と一致する」ものだけを候補とする。
  //     例: 「丸ノ内線」→「東京メトロ丸ノ内線」（末尾一致）はOK、
  //         「東京」→「東京メトロ銀座線」（末尾不一致）はNG。
  const candidates = [];
  for (const [key, t] of Object.entries(LINE_DISPLAY_NAMES)) {
    const keyNorm = key.replace(/[・\s]/g, '');
    // 検索語が路線名の一部である、かつ路線名の末尾で終わる
    if (norm.length >= 2 && keyNorm.length > norm.length && keyNorm.endsWith(norm) && t[userLang]) {
      candidates.push({ keyNorm, t: t[userLang] });
    }
  }
  if (candidates.length) {
    // 最も短い（= 最も限定的な）路線名を優先
    candidates.sort((a, b) => a.keyNorm.length - b.keyNorm.length);
    return candidates[0].t;
  }
  return lineName;
}

const _weatherMatcherCache = new Map();
function getWeatherMatcher(userLang) {
  if (_weatherMatcherCache.has(userLang)) return _weatherMatcherCache.get(userLang);
  const entries = (WEATHER_TERM_MAP[userLang] || []).slice().sort((a, b) => b[0].length - a[0].length);
  const lookup = new Map(entries);
  const pattern = entries.map(e => e[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const matcher = { regex: pattern ? new RegExp(pattern, 'g') : null, lookup };
  _weatherMatcherCache.set(userLang, matcher);
  return matcher;
}

export function translateWeather(text, userLang) {
  if (!text || userLang === 'ja') return text;
  // 全角数字・小数点（JMA の「１．５メートル」「２３」等）を半角化してから翻訳する
  const normalizedInput = String(text)
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/．/g, '.');
  const { regex, lookup } = getWeatherMatcher(userLang);
  // 最長一致を優先した一括置換（置換結果が再度翻訳される二重翻訳を防ぐ）
  let t = regex ? normalizedInput.replace(regex, matched => {
    const v = lookup.get(matched);
    return v !== undefined ? ` ${v} ` : matched;
  }) : normalizedInput;
  // 全角句読点を英中で自然な形へ（読点→カンマ、句点→ピリオド）
  t = t.replace(/、/g, ', ').replace(/。/g, '. ').replace(/・/g, ' / ');
  // 余分な空白と句読点前の空白を詰める（例: 'thunder rain .' → 'thunder rain.'）
  t = t.replace(/\s+([,.;:])/g, '$1').replace(/\s{2,}/g, ' ').replace(/\s+$/, '').trim();
  // 全角スペースは英中では通常のスペースに（JMAテキスト由来の整形用スペース）
  t = t.split('\u3000').join(' ');
  t = t.trim();
  // 2026-08 天気表示障害の修正（v2.25.0）: 辞書漏れで日本語が残った場合、
  // en は漢字・かなとも NG、zh はかな NG → 未翻訳語を除去し、全体が日本語のままなら汎用メッセージへ。
  if (userLang === 'en' ? /[\u3040-\u30ff\u4e00-\u9fff]/.test(t) : /[\u3040-\u30ff]/.test(t)) {
    if (userLang === 'en') {
      // かな・漢字を含む断片を除去（例: 「thunderを伴う」→「thunder」）
      t = t.replace(/[\u3040-\u30ff\u4e00-\u9fff]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    } else {
      // かなのみ除去（漢字は中国語として通用する）
      t = t.replace(/[\u3040-\u30ff]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    }
    if (!t) {
      t = userLang === 'en'
        ? 'Weather forecast for the area is available in Japanese (see JMA).'
        : '该地区天气预报目前仅提供日语（请参阅日本气象厅）。';
    }
  }
  // 🔴 最終整形: 日本語を除去した後に残る ' .' などの余分な空白を詰める
  t = t.replace(/\s+([,.;:])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  return t;
}

// v2.58.42: 言語ごとの翻訳辞書と合成 RegExp を 1 回だけ構築して再利用する（呼び出し毎の再構築を廃止）。
const _trainInfoMatcherCache = new Map();
function getTrainInfoMatcher(userLang) {
  if (_trainInfoMatcherCache.has(userLang)) return _trainInfoMatcherCache.get(userLang);
  const dict = new Map();
  for (const [ja, disp] of Object.entries(LINE_DISPLAY_NAMES)) {
    if (disp && disp[userLang] && !dict.has(ja)) dict.set(ja, disp[userLang]);
  }
  for (const [ja, disp] of Object.entries(STATION_DISPLAY_NAMES)) {
    if (disp && disp[userLang] && !dict.has(ja)) dict.set(ja, disp[userLang]);
  }
  for (const [ja, localized] of (TRAIN_INFO_TERM_MAP[userLang] || [])) {
    if (!dict.has(ja)) dict.set(ja, localized);
  }
  const entries = [...dict.entries()].sort((a, b) => b[0].length - a[0].length);
  const pattern = entries.map(e => e[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const matcher = { dict, regex: pattern ? new RegExp(pattern, 'g') : null };
  _trainInfoMatcherCache.set(userLang, matcher);
  return matcher;
}

const _sortedStationKeys = Object.keys(STATION_DISPLAY_NAMES).sort((a, b) => b.length - a.length);

function translateStationSectionsInText(text, userLang) {
  // 「渋谷〜新橋駅間で」「新宿〜荻窪駅間は」等の区間表現を事前に構造化翻訳し、英中でも区間情報を保持する
  const sectionRe = /([^\s、。，,：:「」()（）]+?)\s*(?:〜|～|―|—)\s*([^\s、。，,：:「」()（）]+?)(?:駅)?間(で|は|の)?/g;
  const resolveEnd = (raw) => {
    const cleaned = String(raw || '').trim().replace(/駅$/, '');
    if (!cleaned) return null;
    if (STATION_DISPLAY_NAMES[cleaned]?.[userLang]) return { prefix: '', station: STATION_DISPLAY_NAMES[cleaned][userLang] };
    for (const k of _sortedStationKeys) {
      if (cleaned.endsWith(k) && STATION_DISPLAY_NAMES[k]?.[userLang]) {
        return { prefix: cleaned.slice(0, cleaned.length - k.length), station: STATION_DISPLAY_NAMES[k][userLang] };
      }
    }
    return null;
  };
  const sections = [];
  const replaced = String(text || '').replace(sectionRe, (full, rawA, rawB, particle) => {
    const a = resolveEnd(rawA);
    const b = resolveEnd(rawB);
    if (!a || !b) return full;
    sections.push({ from: a.station, to: b.station });
    if (userLang === 'en') {
      return `${a.prefix} between ${a.station} and ${b.station} stations `;
    }
    return `${a.prefix}${a.station}〜${b.station}站间${particle === 'の' ? '的' : ''}`;
  });
  return { replaced, sections };
}

export function translateTrainInfoDetail(text, userLang) {
  if (!text || userLang === 'ja') return text;
  const { dict, regex } = getTrainInfoMatcher(userLang);
  const { replaced, sections } = translateStationSectionsInText(text, userLang);
  let t = regex ? replaced.replace(regex, m => dict.get(m)) : replaced;
  // 日本語が残れば構造化サマリー付きの汎用メッセージへフォールバック（en はかな・漢字とも NG、zh はかなのみ NG）
  if (userLang === 'en' ? /[\u3040-\u30ff\u4e00-\u9fff]/.test(t) : /[\u3040-\u30ff]/.test(t)) {
    const isNotice = /お知らせ|工事|計画|予告|メンテナンス/i.test(text);
    const isDisruption = !isNotice && /遅れ|遅延|見合わせ|運休|乱れ|事故|脱線|折り返し|折返し|トラブル|振替|disrupt|suspend|derail/i.test(text);
    if (isDisruption) {
      const hasDerail = /脱線|derail/i.test(text);
      const hasTurnback = /折り返し|折返し/.test(text);
      const noSub = /(振替輸送|振替|代行輸送|代行バス).{0,14}(実施してい?ません|行っていません|ありません|なし|中止|終了)/.test(text);
      const sectionHint = sections.length
        ? (userLang === 'en'
          ? ` Affected/turn-back section(s): ${sections.map(s => `${s.from} - ${s.to}`).join(', ')}.`
          : ` 相关区间：${sections.map(s => `${s.from}〜${s.to}`).join('、')}。`)
        : '';
      if (userLang === 'en') {
        const causePart = hasDerail ? 'Train services are disrupted due to a train derailment.' : 'Train services are disrupted.';
        const tbPart = hasTurnback ? ' Turn-back operation is in effect.' : '';
        const subPart = noSub ? ' Substitute bus transport is not in operation.' : ' Substitute bus transport may be in operation.';
        t = `${causePart}${tbPart}${sectionHint}${subPart} Please follow station staff guidance.`;
      } else {
        const causePart = hasDerail ? '因列车脱轨故障，列车运行受到影响。' : '列车运行受到影响。';
        const tbPart = hasTurnback ? '部分区间正在实施折返运行。' : '';
        const subPart = noSub ? '目前未实施接驳换乘巴士。' : '可能正在实施接驳换乘巴士。';
        t = `${causePart}${tbPart}${sectionHint}${subPart}请遵从车站工作人员的指引。`;
      }
    } else if (isNotice) {
      t = userLang === 'en'
        ? 'Notice / planned maintenance announcement is available in Japanese (see official operator page).'
        : '计划施工/运营公告请参阅官方日语网页。';
    } else {
      t = userLang === 'en'
        ? 'Detailed service status is available in Japanese (see official notice).'
        : '详细运行信息请参阅官方日语公告。';
    }
  }
  return t.replace(/[ \t]+/g, ' ').replace(/\s*([,.])\s*/g, '$1 ').replace(/\.\s*\./g, '.').trim();
}

export function detectLanguage(text) {
  if (!text) return 'ja';
  const str = text.trim();
  if (!str) return 'ja';
  // かな（ひらがな・カタカナ・半角カナ）を含む → 日本語
  if (/[\u3040-\u309F\u30A0-\u30FF\uFF66-\uFF9F]/.test(str)) return 'ja';
  // 英字も漢字も含まない（日本語の句読点・記号のみ）→ 日本語として扱う
  if (!/[a-zA-Z]/.test(str) && !/[\u3400-\u9FFF\uF900-\uFAFF]/.test(str)) return 'ja';
  // 漢字（CJK）を1文字も含まない → 英語
  // （-> / → / / / ( ) などの記号を含む英字入力もすべて英語として判定される）
  if (!/[\u3400-\u9FFF\uF900-\uFAFF]/.test(str)) return 'en';
  // 中国語シグナル: 日本語に存在しない字形（簡体字・繁体字の一部）。
  // 漢字は日中で共有されるため、「日本語の常用漢字に無い字形」だけを判定に使う。
  //
  // 🔴 v2.58.3: 繁体字入力を zh と判定するために繁体字シグナルを追加。
  //   ただし「場・車・駅・点・銀・時・間・発・見・選・種・類・問・題・電・視・検・査・計・画・営・業・経・済・鉄・路」
  //   は日本語の常用漢字でもあるため、そのまま加えると「十日市場」が zh になる誤判定が生まれる。
  //   → 繁体字シグナルは「日本語ではほぼ使われない繁体字」に限定する。
  //     例: 深圳（深+圳）廣州（廣）發現（發）選擇（選）種類（種）
  //         問題（問/題）電視（電/視）檢查（檢）計劃（劃）營業（營）經濟（濟）鐵路（鐵）
  //   ※ 「場」は「十日市場」のように日本語の駅名に使われるため除外する。
  //     「機」も「小机」のように日本語の駅名に使われるため除外する。
  //     「机」は「小机」のように日本語の駅名に使われるため除外する。
  // 🔴 v2.58.12: 日本語と共有する字形（号・選・種）を除外。日本語の「種類」「選択」「一号車」が
  //   zh 判定されていた（実測: 浅草 種類 → zh）。簡体字専用字と、日本語の標準表記に無い繁体字だけを残す。
  const zhChars = /[场东门银视动关风积灾电涩沪这吗呢很从您请让说时圳廣發檢劃營濟鐵點站桥滨马岛长冈爱库贺广绳丰园稻驹馆热]/;
  // 中国語の語彙・機能語（地名・交通・天候・機能語を広くカバー）
  //
  // 🔴 v2.58.3: 日本語のランドマーク名（浅草寺・雷門・晴空塔）を語彙リストから削除。
  //   従来は部分一致判定のため、漢字のみ（かななし）の日本語入力が zh と判定され、
  //   「浅草寺」を検索した日本語ユーザーへ中国語で応答していた（実測）。
  //   判定シグナルは「日本語に存在しない字形」か「中国語に固有の語彙/助詞」に限定する。
  //
  //   繁体字の都市名（上海・北京・広州・深圳など）は字形が日本語と共有されるため
  //   字形では判別できない。専用の語彙リストで判定する。
  //   ※ ただし「京都」「大阪」「東京」等は日中共通のためここに入れない（誤判定防止）。
  // 🔴 v2.58.12: 日本語の常用漢字語を語彙から除去した。'時間' '最近' '問題' '銀行' '種類' '多少'
  //   '資料' は日本語として普通に使うため、「新宿 時間」「池袋 問題」のような日本語入力が
  //   zh 判定されていた（実測 16 ケース中 6 件 FAIL）。判定は「中国語にしか無い語・字形」に限定する。
  const zhWords = ['台风','积水','淹水','火灾','停电','酷暑','中暑','积雪','暴雨','海啸','海嘯',
    '台场','站台','换乘','票价','时刻表','地铁','电车',
    '巴士','机场','车站','线路','路线','前往','出发','到达','查询','怎么',
    '几点','航班','列车','天气','码头','碼頭','渡轮','轮渡','要多久','多少钱',
    // 交通・地名拡充（中国語ユーザーがよく使う表記。ただし東京/大阪等の大都市名は
    // 日中で表記が共通するため判定シグナルには使わない）
    '合羽桥','坐巴士','坐车','坐地铁','巴士站','千叶','秋叶原',
    '公交车','公车','捷运','高铁','火车','怎么去','怎么走','多长时间','多久','几点发车','首班车','末班车',
    '公交','前台','後台','信息','網絡','网络','軟件','软件','硬件','數據','数据','點擊','点击',
    // 繁体字の一般語（日中の漢字が同一のもの。字形では判別できないため語彙で判定）
    '車站','機場','發現','選擇','電視','檢查','計劃','營業','經濟','鐵路','幾點',
    // 繁体字の都市名（字形では日本語と共有されるため語彙で判定。ただし「安房天津」と衝突する「天津」は下の否定後読みで判定）
    '上海','北京','深圳','廣州','广州','杭州','南京','成都','武漢','武汉','西安','青島','青岛',
    '瀋陽','沈阳','大連','大连','哈爾濱','哈尔滨','長春','长春','重慶','重庆','香港'];
  if (zhWords.some(w => str.includes(w)) || /(?<!安房)天津/.test(str)) return 'zh';
  if (zhChars.test(str)) return 'zh';
  // かな無し・漢字のみの入力で中国語の方向助詞を含む場合 → 中国語
  // （例: 品川到新宿 / 从浅草出发。日本語の熟語「到着・過去・退去・撤去・除去・消去」は除外する）
  if (/(从|到(?!着)|(?<![過退撤除消])去|请|您|怎|吗|呢)/.test(str)) return 'zh';
  // かな無し・漢字のみ（英字・かな・簡体字専用字なし）の入力:
  // 日本語地名（浅草・新宿等）と中国語地名（合羽桥・道具街等）が混在し判定困難なため、
  // このヒューリスティクスでは「中国語らしい語彙/字形/助詞が無い」= 日本語（ja）とする。
  return 'ja';
}

export function resolveLang(args) {
  const raw = args?.language || args?.lang;
  if (raw === 'en' || raw === 'zh' || raw === 'ja') return raw;
  return null;
}
