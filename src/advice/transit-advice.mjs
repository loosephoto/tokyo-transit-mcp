/**
 * LLM向けの留意メモ生成（モノリス分割 Phase 4a）
 * -testモード解析・障害種別検知・留意文構築。
 * 依存: lib/lang / data/misc / advice/weather（getWeatherAdvice）
 */
import { detectLanguage } from '../lib/lang.mjs';
import { FAILURE_TYPES, MULTILINGUAL_ADVICE } from '../data/misc.mjs';
import { getWeatherAdvice } from './weather.mjs';

export function parseTestMode(args) {
  const from = (args && args.from) || '';
  const to = (args && args.to) || '';
  // 別パラメータ形式も対応: args['-test'] / args.test / args.test_mode
  const explicitTest = args && (args['-test'] || args.test || args.test_mode);
  // from 側・to 側を個別に解析し、英語複合災害（"typhoon and tsunami" 等）の空白以降を失わないようにする
  const fromTestMatch = from.match(/-+\s*test\s*-*/i);
  if (fromTestMatch) {
    const before = from.slice(0, fromTestMatch.index).trim();
    const after = from.slice(fromTestMatch.index + fromTestMatch[0].length).trim();
    return {
      from: before || args.from,
      to: args.to,
      simulatedFailure: after || '台風'
    };
  }
  const toTestMatch = to.match(/-+\s*test\s*-*/i);
  if (toTestMatch) {
    const before = to.slice(0, toTestMatch.index).trim();
    const after = to.slice(toTestMatch.index + toTestMatch[0].length).trim();
    return {
      from: args.from,
      to: before || args.to,
      simulatedFailure: after || '台風'
    };
  }
  const combined = (from + ' ' + to).trim();
  const testMatch = combined.match(/-+\s*test\s*-*/i);
  if (testMatch) {
    const beforeTest = combined.split(/-+\s*test\s*-*/i)[0].trim();
    const afterTest = combined.split(/-+\s*test\s*-*/i)[1]?.trim() || '';
    const stationParts = beforeTest.split(/\s+/);
    return {
      from: stationParts[0] || args.from,
      to: stationParts[1] || args.to,
      simulatedFailure: afterTest.split(/\s+/)[0] || '台風'
    };
  }
  if (explicitTest) {
    // from と to が両方とも明示されている場合は、ハイフン入り駅名（Shin-Yokohama 等）や
    // 「から/まで」を含む駅名（からきだ 等）を壊さないよう自然言語再抽出を行わない。
    if (from && to) {
      return {
        from,
        to,
        simulatedFailure: String(explicitTest).trim() || '台風'
      };
    }
    // 自然言語入力から from/to を抽出（「から」「到」「→」等の区切り）
    const extracted = extractStationsFromNaturalLanguage(combined);
    return {
      from: extracted.from || from,
      to: extracted.to || to,
      simulatedFailure: String(explicitTest).trim() || '台風'
    };
  }
  return { from: args.from, to: args.to, simulatedFailure: null };
}

export function extractStationsFromNaturalLanguage(text) {
  if (!text) return { from: null, to: null };
  // 中国語: 从A到B / 查询从A到B的路线
  let m = text.match(/从\s*([^\s到]+?)\s*到\s*([^\s的]+?)(?:的|$|\s)/);
  if (m) return { from: m[1], to: m[2] };
  // 日本語: AからBまで / AからBへ（文字クラス否定ではなく非貪欲一致で「はらじゅく」「かまくら」等を壊さない）
  m = text.match(/([^\s]+?)\s*から\s*([^\s]+?)(?:まで|へ|$|\s)/);
  if (m) return { from: m[1], to: m[2] };
  // 英語: from A to B
  m = text.match(/from\s+([^\s]+)\s+to\s+([^\s]+)/i);
  if (m) return { from: m[1], to: m[2] };
  // 矢印区切り（ハイフンは Shin-Yokohama 等の駅名内ハイフンと衝突するため前後に空白がある「 - 」のみ対象）
  m = text.match(/([^\s→]+)\s*(?:→|\s-\s)\s*([^\s→]+)/);
  if (m) return { from: m[1], to: m[2] };
  return { from: null, to: null };
}

function unknownFailureResult(rawKey, userLang = 'ja') {
  const messages = {
    ja: `未対応の障害種別「${rawKey}」です。運行情報への影響は反映していません。`,
    en: `Unsupported disruption type "${rawKey}". No service impact has been applied.`,
    zh: `未支持的障碍类型“${rawKey}”。未反映对运行信息的影响。`
  };
  return {
    type: 'unknown',
    adviceKey: null,
    isTrainSuspended: false,
    unsupported: true,
    weatherText: userLang === 'en' ? 'Unsupported disruption type' : userLang === 'zh' ? '未支持的障碍类型' : '未対応の障害種別',
    delayMessage: messages[userLang] || messages.ja,
    matchedLang: userLang
  };
}

function collectFailureMatches(failureText) {
  const rawKey = String(failureText || '').trim().toLowerCase();
  if (!rawKey) return [];
  const matches = [];
  for (const [id, config] of Object.entries(FAILURE_TYPES)) {
    let bestForType = null;
    for (const [lang, kwList] of Object.entries(config.keywords)) {
      for (const kw of kwList) {
        const lowerKw = kw.toLowerCase();
        // 優先度: ①完全一致 ②キーワードを含む ③キーワードが入力を含む（逆包含は最弱）
        const matchType = rawKey === lowerKw ? 0 : rawKey.includes(lowerKw) ? 1 : lowerKw.includes(rawKey) ? 2 : -1;
        if (matchType < 0) continue;
        if (!bestForType || matchType < bestForType.matchType
          || (matchType === bestForType.matchType && lowerKw.length > bestForType.len)) {
          bestForType = { id, config, lang, matchType, len: lowerKw.length, kw: lowerKw };
        }
      }
    }
    if (bestForType) matches.push(bestForType);
  }
  matches.sort((a, b) => a.matchType - b.matchType || b.len - a.len);
  // 複合障害（例: 台風と浸水）は複数採用する。ただし長い一致の部分文字列（脱線事故→事故 等）や
  // 同じ留意キーの重複は落とす。逆包含（③）は最初の 1 件だけを採用する。
  const selected = [];
  const seenAdvice = new Set();
  for (const m of matches) {
    if (m.matchType === 2 && selected.length > 0) continue;
    if (selected.some(s => s.kw.includes(m.kw) || m.kw.includes(s.kw))) continue;
    if (m.config.adviceKey && seenAdvice.has(m.config.adviceKey)) continue;
    selected.push(m);
    if (m.config.adviceKey) seenAdvice.add(m.config.adviceKey);
  }
  return selected;
}

function localizeFailureMatch(best, userLang) {
  const { config, lang } = best;
  const textLang = detectLanguage(best.kw);
  // 呼び出し側で解決済みの応答言語を最優先する。
  // 例: 「降雪」は中国語キーワード表にも存在するが、language:'ja' の詳細文まで
  // 中国語へ混在させてはならない。
  const effectiveMatchedLang = (textLang !== 'ja') ? textLang : lang;
  const effectiveLang = userLang || effectiveMatchedLang;
  const weatherText = typeof config.weatherText === 'object'
    ? (config.weatherText[effectiveLang] || config.weatherText.ja)
    : config.weatherText;
  const delayMessage = typeof config.delayMessage === 'object'
    ? (config.delayMessage[effectiveLang] || config.delayMessage.ja)
    : config.delayMessage;
  return {
    ...config,
    matchedLang: effectiveMatchedLang,
    weatherText,
    delayMessage,
    unsupported: false
  };
}

/**
 * 複合障害も含めて一致した障害種別を優先度順に返す（先頭が主種別）。
 * 一致が無い場合は unsupported:true の unknown を 1 件だけ返す。
 */
export function detectFailureTypes(failureText, userLang = 'ja') {
  if (!failureText || !String(failureText).trim()) return [];
  const rawKey = String(failureText).trim().toLowerCase();
  const selected = collectFailureMatches(failureText);
  if (!selected.length) return [unknownFailureResult(rawKey, userLang)];
  return selected.map(b => localizeFailureMatch(b, userLang));
}

export function detectFailureType(failureText, userLang = 'ja') {
  if (!failureText) return null;
  const list = detectFailureTypes(failureText, userLang);
  return list[0] || null;
}

// 複合災害時の生命安全優先順位（#156: 津波の即時移動が屋内待機・その場待機に負けないよう単一表で確定）
export const DISASTER_HAZARD_PRIORITY = ['tsunami', 'fire', 'earthquake', 'flood', 'typhoon'];

export function failureMatchToDisasterHazard(match) {
  if (!match || match.unsupported) return null;
  if (match.adviceKey === 'emergency' && match.type === 'disaster') return 'tsunami';
  if (['earthquake', 'fire', 'flood', 'typhoon'].includes(match.adviceKey)) return match.adviceKey;
  return null;
}

export function rankDisasterHazards(matches) {
  const found = new Set();
  for (const m of (Array.isArray(matches) ? matches : [])) {
    const h = failureMatchToDisasterHazard(m);
    if (h) found.add(h);
  }
  return DISASTER_HAZARD_PRIORITY.filter(h => found.has(h));
}

export function selectPrimaryDisasterHazard(matches) {
  return rankDisasterHazards(matches)[0] || null;
}

export function buildTestAdvice(simulatedFailure, userLang = 'ja') {
  if (!simulatedFailure) {
    return {
      aiAdvice: null,
      testMode: false,
      failureType: null,
      failureAdviceKey: null,
      matches: [],
      primaryDisasterHazard: null,
      compoundHazards: [],
    };
  }
  const matches = detectFailureTypes(simulatedFailure, userLang);
  const fc = matches[0] || null;
  const adviceKey = fc ? (fc.adviceKey || null) : null;
  let aiAdvice = null;
  if (adviceKey && MULTILINGUAL_ADVICE[adviceKey]) {
    aiAdvice = MULTILINGUAL_ADVICE[adviceKey][userLang] || MULTILINGUAL_ADVICE[adviceKey].ja || null;
  }
  const compoundHazards = rankDisasterHazards(matches);
  return {
    aiAdvice,
    testMode: true,
    failureType: simulatedFailure,
    failureAdviceKey: adviceKey,
    fc,
    matches,
    primaryDisasterHazard: compoundHazards[0] || null,
    compoundHazards,
  };
}

export async function getTransitAdvice(testAdv, userLang) {
  if (testAdv?.aiAdvice) return testAdv.aiAdvice;
  try {
    const weatherAdvice = await getWeatherAdvice(userLang);
    if (weatherAdvice?.advice) return weatherAdvice.advice;
  } catch (_) {
    // 🔴 v2.58.3: API 障害時に「晴れ」 (''fair'') を返していたバグを修正。
    //   従来は catch で握り潰して MULTILINGUAL_ADVICE.fair（晴れ）へフォールバックしていたため、
    //   API 障害＝晴れ という誤報が発生していた（実測）。
    //   → 取得不能であることを明示する専用メッセージへ切り替える。
    const unavailable = MULTILINGUAL_ADVICE.unavailable || MULTILINGUAL_ADVICE.fair;
    return (unavailable[userLang] || unavailable.ja);
  }
  return MULTILINGUAL_ADVICE.fair[userLang] || MULTILINGUAL_ADVICE.fair.ja;
}
