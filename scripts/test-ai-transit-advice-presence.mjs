// 全交通検索の通常成功レスポンスで、LLM 向けの留意メモ（【留意】/[Note]）が
// 先頭テキストブロックに入り、JSON ブロックからは分離されていることを検証する回帰テスト。
import * as mod from '../src/index.mjs';

function assert(condition, message) {
  if (!condition) {
    console.error('❌ FAIL:', message);
    process.exitCode = 1;
  } else {
    console.log('✅', message);
  }
}

// v2.58.34: 留意メモは ja/zh が【留意】、en が [Note]。zh は ja と同じ見出しなので、
// 言語判定は「かなを含まないこと」（zh/en）と「かなを含むこと」（ja）で補う。
const KANA = /[\u3041-\u3096\u30a1-\u30f6]/;
const ADVICE_MARKER = {
  ja: '【留意】',
  en: '[Note]',
  zh: '【留意】'
};
// 本文全体には駅名など他言語の語が混ざるため、留意行（先頭の 1 行）だけを見る。
function adviceLine(text, language) {
  const prefix = ADVICE_MARKER[language];
  return String(text || '').split('\n').find(line => line.trim().startsWith(prefix)) || '';
}
function looksLikeLanguage(text, language) {
  const line = adviceLine(text, language);
  if (!line) return false;
  const hasKana = KANA.test(line);
  return language === 'ja' ? hasKana : !hasKana;
}

async function assertAdvice(toolName, language, invoke) {
  const response = await invoke();
  const texts = (response?.content || []).map(item => item.text || '');
  const jsonText = texts.find(text => text.trim().startsWith('{')) || '{}';
  const data = JSON.parse(jsonText);

  assert(
    texts.length >= 2 && looksLikeLanguage(texts[0], language),
    `${toolName} [${language}]: 留意メモを先頭の独立テキストブロックで返す`
  );
  assert(
    !Object.hasOwn(data, 'ai_transit_advice'),
    `${toolName} [${language}]: JSON本体から留意メモを分離する`
  );
}

for (const language of ['ja', 'en', 'zh']) {
  await assertAdvice('search_ferry（通常成功）', language, () =>
    mod.searchFerry({ from_port: '浅草', to_port: 'お台場', language })
  );
  await assertAdvice('search_bus（通常成功）', language, () =>
    mod.searchBus({ busstop_name: '新橋', language })
  );
}

console.log('done');
process.exit(process.exitCode || 0);
