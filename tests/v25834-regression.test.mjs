// v2.58.34 回帰テスト — 留意メモ（【留意】/[Note]）への文面統一
// 実行: node tests/v25834-regression.test.mjs
//
// 背景:
//   以前の ai_transit_advice は「🤖 【AIからのインテリジェントアドバイス】」で始まる
//   利用者向けの会話文だった。content が要約式 Markdown になり LLM がそれを読んで
//   回答を組む前提に変わったため、出力は「LLM に渡す留意」に統一する。
//   このテストは (1) 全アドバイス文の見出しと語調 (2) content/JSON での扱い
//   (3) ツール説明文の出力指示 が元に戻らないことを固定する。
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { MULTILINGUAL_ADVICE } from '../src/data/misc.mjs';
import { toMarkdown } from '../src/lib/markdown.mjs';
import { jsonResponse } from '../src/lib/common.mjs';
import { buildDisplayText } from '../src/handlers/search-route.mjs';

let failures = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const fail = (m) => { failures++; console.error(`  ✗ ${m}`); };
const eq = (cond, m, extra) => { if (cond) ok(m); else fail(extra ? `${m} — ${extra}` : m); };

const KANA = /[\u3041-\u3096\u30a1-\u30f6]/;
const OLD_HEADER = 'AIからのインテリジェントアドバイス';
const OLD_EMOJI = '\u{1F916}';
const EXPECTED_KEYS = [
  'fair', 'unavailable', 'rainy', 'hot', 'typhoon', 'fallen_tree', 'flood', 'earthquake',
  'snow', 'accident', 'derailment', 'fire', 'infrastructure', 'emergency', 'service_suspension',
  'service_resumed', 'vehicle_failure', 'vehicle_delay', 'gate_baggage_delay',
  'bus_traffic_jam', 'ferry_rough_seas'
];

console.log('=== v2.58.34: 留意メモ（LLM向け）への統一（回帰） ===');

// --- 1. 全アドバイス文の見出し・語調 ---
{
  const keys = Object.keys(MULTILINGUAL_ADVICE);
  eq(keys.length === EXPECTED_KEYS.length && EXPECTED_KEYS.every(k => keys.includes(k)),
    `アドバイスのキー集合が ${EXPECTED_KEYS.length} 件で一致`, keys.join(','));

  const bad = [];
  for (const [key, entry] of Object.entries(MULTILINGUAL_ADVICE)) {
    for (const lang of ['ja', 'en', 'zh']) {
      const text = entry[lang];
      const where = `${key}.${lang}`;
      if (typeof text !== 'string' || !text.trim()) { bad.push(`${where}: 空`); continue; }
      const prefix = lang === 'en' ? '[Note]' : '【留意】';
      if (!text.startsWith(prefix)) bad.push(`${where}: 見出しが ${prefix} でない`);
      if (text.includes(OLD_EMOJI)) bad.push(`${where}: 絵文字が残る`);
      if (text.includes('インテリジェント') || text.includes('アドバイス')) bad.push(`${where}: 旧文言が残る`);
      if (text.includes('\n')) bad.push(`${where}: 改行を含む（1行1留意に揃える）`);
      if (text.length > 220) bad.push(`${where}: 長すぎる (${text.length} 字)`);
      if (lang === 'ja' && !KANA.test(text)) bad.push(`${where}: 日本語の文面でない`);
      if (lang === 'zh' && KANA.test(text)) bad.push(`${where}: 中国語にかな混入`);
      if (lang === 'en' && KANA.test(text)) bad.push(`${where}: 英語にかな混入`);
      if (lang === 'en' && /[^\x20-\x7E]/.test(text.replace('[Note]', ''))) bad.push(`${where}: 英語に非ASCII`);
    }
  }
  eq(bad.length === 0, '全 60 文が【留意】/[Note] で始まり、旧文言・絵文字・長文混入なし', bad.slice(0, 6).join(' / '));
}

// --- 2. content（Markdown）ではメタ情報の後・本文の前に独立ブロックで出る ---
{
  const note = MULTILINGUAL_ADVICE.rainy.ja;
  const md = toMarkdown({
    status: 'SUCCESS',
    warning: { level: 'high' },
    ai_transit_advice: note,
    routes: [{ line: 'JR山手線', stops: 3 }]
  });
  const noteIdx = md.indexOf('【留意】');
  const routeIdx = md.indexOf('routes（全 1 件）');
  eq(noteIdx >= 0, 'Markdown に留意メモが含まれる');
  eq(noteIdx >= 0 && routeIdx >= 0 && noteIdx < routeIdx, '留意メモは本文より前に出る');
  eq(md.includes(note), '留意メモは加工されずそのまま出る');
}

// --- 3. JSON ブロックからは除外し、structuredContent には残す ---
{
  const note = MULTILINGUAL_ADVICE.typhoon.en;
  const r = jsonResponse({ status: 'SUCCESS', ai_transit_advice: note, from: 'a', to: 'b' });
  eq(r.content.length === 2, 'content は Markdown と JSON の 2 ブロック');
  eq(r.content[0].text.includes('[Note]'), 'content[0]（Markdown）に留意メモが入る');
  let parsed = null;
  try { parsed = JSON.parse(r.content[1].text); } catch { /* noop */ }
  eq(parsed !== null && !Object.hasOwn(parsed, 'ai_transit_advice'), 'JSON ブロックには留意メモを入れない');
  eq(r.structuredContent?.ai_transit_advice === note, 'structuredContent には留意メモを残す');
}

// --- 4. search_route の表示テキストでもルートの直後に出る ---
{
  const display = buildDisplayText({
    routes: [{ summary: { from: '渋谷', to: '新宿', estimated_minutes: 7, transfers: 0 }, segments: [] }],
    ai_transit_advice: MULTILINGUAL_ADVICE.rainy.ja,
    emergency_alert: { reason: 'テスト用の運転見合わせ' }
  }, 'ja');
  const noteIdx = display.indexOf('【留意】');
  const routeIdx = display.indexOf('渋谷 から 新宿 までの経路');
  const alertIdx = display.indexOf('テスト用の運転見合わせ');
  eq(noteIdx > routeIdx, '表示テキスト: 実ルート → 留意メモの順');
  eq(alertIdx > noteIdx, '表示テキスト: 留意メモ → 緊急アラートの順');
  // emergency_alert.note が留意メモと同一文面でも二重に出さない
  const note = MULTILINGUAL_ADVICE.typhoon.ja;
  const dup = buildDisplayText({
    routes: [{ summary: { from: '東京', to: '新宿', estimated_minutes: 10, transfers: 0 }, segments: [] }],
    ai_transit_advice: note,
    emergency_alert: { reason: '鉄道路線の運行不能を検知', note }
  }, 'ja');
  eq(dup.split(note).length - 1 === 1, '留意メモが緊急アラート注記と同一でも 1 回だけ出す');
}

// --- 5. ツール説明文の出力指示が「貼らずに織り込む」になっている ---
{
  const indexSrc = readFileSync(new URL('../src/index.mjs', import.meta.url), 'utf8');
  const routeBlock = indexSrc.slice(indexSrc.indexOf("registerTool('search_route'"), indexSrc.indexOf("registerTool('get_station_info'"));
  eq(routeBlock.includes('【留意の扱い/NOTE HANDLING】'), 'search_route: 留意の扱いルールを含む');
  eq(routeBlock.includes('自分の言葉で回答に織り込む'), 'search_route: そのまま貼らず織り込ませる');
  eq(!routeBlock.includes(OLD_HEADER), 'search_route: 旧文言を説明文に含まない');
  const weatherBlock = indexSrc.slice(indexSrc.indexOf("registerTool('get_weather'"), indexSrc.indexOf("registerTool('search_fare'"));
  eq(weatherBlock.includes('留意メモ'), 'get_weather: 説明文が留意メモを指す');
}

// --- 6. src/ と scripts/ に旧文言・旧絵文字が残っていない ---
{
  const roots = ['src', 'scripts', 'tests'];
  const hits = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) { walk(p); continue; }
      if (!['.mjs', '.js', '.json'].includes(extname(p))) continue;
      const text = readFileSync(p, 'utf8');
      if (text.includes(OLD_HEADER) || text.includes(OLD_EMOJI)) hits.push(p);
    }
  };
  for (const root of roots) walk(new URL(`../${root}`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  // このテストファイル自身は旧文言を定数として持つため除外する
  const offenders = hits.filter(p => !p.endsWith('v25834-regression.test.mjs'));
  eq(offenders.length === 0, 'src/scripts/tests に旧ヘッダー・絵文字が残っていない', offenders.join(', '));
}

console.log(failures ? `\n❌ ${failures} 件失敗` : '\n✅ すべて通過');
process.exit(failures ? 1 : 0);
